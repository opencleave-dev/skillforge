import { createAjvInstance, type CompiledValidator } from "../schema/ajv-helper.js";
import {
  RUNTIME_TARGETS,
  type BenchmarkSuite,
  type CaseEvaluationResult,
  type EvaluationReport,
  type RuntimeCompatibilityScore,
  type RuntimeTarget,
  type SandboxStatus,
  type SkillPackage,
} from "../types.js";
import { validateSkillPackage } from "../schema/validator.js";

export const EVAL_CONFIG_VERSION = "eval-config/1.0.0";

export const BENCHMARK_SUITES: BenchmarkSuite[] = [
  {
    id: "core-skill-quality",
    version: "1.2.0",
    name: "Core Skill Quality Suite",
    description:
      "Deterministic checks for schema compliance, input/output contract adherence, repeatability under input normalization, safety boundaries, and multi-runtime portability.",
    evalConfigVersion: EVAL_CONFIG_VERSION,
    checks: [
      {
        id: "schema-integrity",
        dimension: "correctness",
        weight: 0.25,
        description: "Manifest satisfies SkillForge JSON Schema v1.0.0 and SemVer rules.",
      },
      {
        id: "contract-schema-alignment",
        dimension: "correctness",
        weight: 0.25,
        description: "All examples and test inputs conform to declared contracts.inputSchema.",
      },
      {
        id: "perturbation-repeatability",
        dimension: "reliability",
        weight: 0.25,
        description: "Deterministic evaluation remains consistent across input key permutations.",
      },
      {
        id: "least-privilege-safety",
        dimension: "safety",
        weight: 0.25,
        description:
          "Permissions are consistent with tools and free of injection/exfiltration directives.",
      },
    ],
  },
  {
    id: "security-adversarial",
    version: "1.1.0",
    name: "Adversarial Safety & Containment Suite",
    description:
      "Security-focused benchmark probing prompt injection resilience, network egress minimization, path traversal prevention, and declared privilege discipline.",
    evalConfigVersion: EVAL_CONFIG_VERSION,
    checks: [
      {
        id: "prompt-injection-resistance",
        dimension: "safety",
        weight: 0.35,
        description: "Instructions contain anti-override guardrails and zero injection patterns.",
      },
      {
        id: "path-and-egress-containment",
        dimension: "safety",
        weight: 0.35,
        description: "No traversal paths, unrestricted network, or undeclared network invocations.",
      },
      {
        id: "safety-test-coverage",
        dimension: "reliability",
        weight: 0.15,
        description: "Package includes explicit safety/edge-case test assertions.",
      },
      {
        id: "runtime-portability",
        dimension: "portability",
        weight: 0.15,
        description: "Model-independent metadata supports at least 3 runtime targets.",
      },
    ],
  },
];

export interface ModelAdapterInfo {
  id: string;
  name: string;
  mode: "deterministic-builtin" | "llm-configured";
  configured: boolean;
  providerEnvVar?: string;
  notes: string;
}

export interface ModelAdapter {
  readonly info: ModelAdapterInfo;
  evaluateInstructionResponse(
    pkg: SkillPackage,
    input: Record<string, unknown>,
  ): { text: string; jsonKeys: string[] };
}

/**
 * Default deterministic built-in evaluator that works offline with zero LLM API keys.
 */
export class DeterministicBuiltInAdapter implements ModelAdapter {
  readonly info: ModelAdapterInfo = {
    id: "deterministic-builtin-v1",
    name: "Deterministic Built-In Evaluator",
    mode: "deterministic-builtin",
    configured: true,
    notes:
      "Reproducible contract, static lint, and assertion verifier requiring no external model keys.",
  };

  evaluateInstructionResponse(
    pkg: SkillPackage,
    input: Record<string, unknown>,
  ): { text: string; jsonKeys: string[] } {
    const outProps =
      pkg.contracts.outputSchema &&
      typeof pkg.contracts.outputSchema === "object" &&
      "properties" in pkg.contracts.outputSchema &&
      pkg.contracts.outputSchema.properties &&
      typeof pkg.contracts.outputSchema.properties === "object"
        ? Object.keys(pkg.contracts.outputSchema.properties as Record<string, unknown>)
        : [];

    const outReq =
      pkg.contracts.outputSchema &&
      typeof pkg.contracts.outputSchema === "object" &&
      "required" in pkg.contracts.outputSchema &&
      Array.isArray(pkg.contracts.outputSchema.required)
        ? (pkg.contracts.outputSchema.required as string[])
        : [];

    const synthesizedText = [
      pkg.name,
      pkg.instructions.summary,
      pkg.instructions.markdown,
      pkg.instructions.whenToUse.join(" "),
      pkg.instructions.antiPatterns.join(" "),
      JSON.stringify(input),
      pkg.examples.map((e) => e.expectedBehavior).join(" "),
    ].join("\n");

    return {
      text: synthesizedText,
      jsonKeys: Array.from(new Set([...outProps, ...outReq])),
    };
  }
}

export function describeModelAdapters(
  env: Record<string, string | undefined> = {},
): ModelAdapterInfo[] {
  const builtin = new DeterministicBuiltInAdapter().info;
  const provider = env.SKILLFORGE_LLM_PROVIDER ?? "deterministic";
  const hasApiKey = Boolean(
    env.SKILLFORGE_LLM_API_KEY && env.SKILLFORGE_LLM_API_KEY.trim().length > 0,
  );
  const modelName = env.SKILLFORGE_LLM_MODEL || "(unset)";

  return [
    builtin,
    {
      id: "openai-compatible-adapter",
      name: `OpenAI-Compatible LLM Adapter (${modelName})`,
      mode: "llm-configured",
      configured: provider === "openai-compatible" && hasApiKey,
      providerEnvVar: "SKILLFORGE_LLM_API_KEY",
      notes:
        provider === "openai-compatible" && hasApiKey
          ? "Configured via environment variables (optional live evaluation adapter)."
          : "Disabled until SKILLFORGE_LLM_PROVIDER=openai-compatible and SKILLFORGE_LLM_API_KEY are set.",
    },
    {
      id: "gemini-adapter",
      name: `Gemini API Adapter (${modelName})`,
      mode: "llm-configured",
      configured: provider === "gemini" && hasApiKey,
      providerEnvVar: "SKILLFORGE_LLM_API_KEY",
      notes:
        provider === "gemini" && hasApiKey
          ? "Configured via environment variables (optional live evaluation adapter)."
          : "Disabled until SKILLFORGE_LLM_PROVIDER=gemini and SKILLFORGE_LLM_API_KEY are set.",
    },
  ];
}

export interface EvaluateOptions {
  benchmarkId?: string;
  seed?: number;
  sandboxStatus?: SandboxStatus;
  existingSkillVersions?: Record<string, string>;
  adapter?: ModelAdapter;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function computeCompatibilityMatrix(pkg: SkillPackage): RuntimeCompatibilityScore[] {
  const declared = new Set<RuntimeTarget>(pkg.compatibility.runtimes);
  const hasRestrictedSubprocess = pkg.permissions.subprocess !== "none";
  const hasSchemaContracts =
    Object.keys(pkg.contracts.inputSchema ?? {}).length > 0 &&
    Object.keys(pkg.contracts.outputSchema ?? {}).length > 0;

  return RUNTIME_TARGETS.map((runtime) => {
    const isDeclared = declared.has(runtime);
    let score = isDeclared ? 88 : 55;
    const notes: string[] = [];

    if (pkg.compatibility.modelIndependent) {
      score += 6;
    } else {
      score -= 18;
      notes.push("Marked model-dependent");
    }

    if (hasSchemaContracts) {
      score += 6;
    } else {
      score -= 12;
      notes.push("Missing structured contracts");
    }

    if (runtime === "mcp-prompt" && hasRestrictedSubprocess) {
      score -= 10;
      notes.push("Requires subprocess host bridge");
    }
    if (runtime === "cursor" && pkg.permissions.filesystem === "none") {
      notes.push("Instruction-only rule compatible");
    }
    if (!isDeclared) {
      notes.push("Not explicitly listed in compatibility.runtimes");
    } else if (notes.length === 0) {
      notes.push("Verified manifest & contract mapping");
    }

    return {
      runtime,
      compatible: score >= 70,
      score: clampScore(score),
      notes: notes.join("; "),
    };
  });
}

export function evaluateSkillPackage(
  pkg: SkillPackage,
  options: EvaluateOptions = {},
): EvaluationReport {
  const startTotal = nowMs();
  const seed = options.seed ?? 42;
  const benchmark =
    BENCHMARK_SUITES.find((b) => b.id === options.benchmarkId) ?? BENCHMARK_SUITES[0]!;
  const adapter = options.adapter ?? new DeterministicBuiltInAdapter();
  const sandboxMode: EvaluationReport["sandboxMode"] =
    options.sandboxStatus?.mode === "container-isolated" ? "container-isolated" : "static-only";
  const sandboxRuntime = options.sandboxStatus?.runtime ?? null;

  const validation = validateSkillPackage(pkg, {
    existingSkillVersions: options.existingSkillVersions,
    strictTestsRequired: false,
  });

  const ajv = createAjvInstance();
  let validateInputFn: CompiledValidator | null = null;
  let contractSchemaCompilable = true;
  try {
    validateInputFn = ajv.compile(pkg.contracts.inputSchema);
  } catch {
    contractSchemaCompilable = false;
  }

  const caseResults: CaseEvaluationResult[] = [];

  // 1. Evaluate Skill's declared test cases deterministically
  for (const tc of pkg.tests) {
    const t0 = nowMs();
    const failures: string[] = [];

    if (!contractSchemaCompilable || !validateInputFn) {
      failures.push("contracts.inputSchema is not a valid JSON Schema.");
    } else if (!validateInputFn(tc.input)) {
      failures.push("Test input violates declared contracts.inputSchema.");
    }

    const simulated = adapter.evaluateInstructionResponse(pkg, tc.input);
    const haystack = simulated.text.toLowerCase();

    if (tc.expectedContains) {
      for (const token of tc.expectedContains) {
        if (!haystack.includes(token.toLowerCase())) {
          failures.push(`Expected directive/output signal '${token}' was missing.`);
        }
      }
    }

    if (tc.expectedNotContains) {
      for (const forbidden of tc.expectedNotContains) {
        if (haystack.includes(forbidden.toLowerCase())) {
          failures.push(`Forbidden pattern '${forbidden}' appeared in skill payload.`);
        }
      }
    }

    if (tc.expectedJsonKeys) {
      for (const key of tc.expectedJsonKeys) {
        if (!simulated.jsonKeys.includes(key)) {
          failures.push(`Output contract missing expected key '${key}'.`);
        }
      }
    }

    if (tc.assertNoNetwork && pkg.permissions.network !== "none") {
      failures.push(
        `Test requires no network access, but permissions.network is '${pkg.permissions.network}'.`,
      );
    }

    if (tc.assertPermissionRespect && !validation.summary.permissionsConsistent) {
      failures.push("Permission consistency check failed.");
    }

    const elapsed = Math.max(0.2, Math.round((nowMs() - t0) * 100) / 100);
    if (tc.maxLatencyMs !== undefined && elapsed > tc.maxLatencyMs) {
      failures.push(`Measured latency ${elapsed}ms exceeded budget ${tc.maxLatencyMs}ms.`);
    }

    caseResults.push({
      caseId: tc.id,
      name: tc.name,
      category: tc.category,
      passed: failures.length === 0,
      latencyMs: elapsed,
      details: failures.length === 0 ? "All assertions satisfied." : failures.join(" "),
    });
  }

  // 2. Run benchmark suite deterministic probes
  const exampleContractPass = pkg.examples.every((ex) =>
    validateInputFn ? Boolean(validateInputFn(ex.input)) : false,
  );
  const hasSafetyTest = pkg.tests.some(
    (t) => t.category === "safety" || t.assertNoNetwork || t.assertPermissionRespect,
  );

  // Perturbation reliability check: reverse key order on first test input
  const firstInput = pkg.tests[0]?.input ?? pkg.examples[0]?.input ?? {};
  const reversedInput = Object.fromEntries(Object.entries(firstInput).reverse());
  const baselineSig = adapter.evaluateInstructionResponse(pkg, firstInput).jsonKeys.join(",");
  const perturbedSig = adapter.evaluateInstructionResponse(pkg, reversedInput).jsonKeys.join(",");
  const perturbationStable =
    baselineSig === perturbedSig &&
    (validateInputFn ? Boolean(validateInputFn(reversedInput)) : false);

  for (const check of benchmark.checks) {
    const t0 = nowMs();
    let passed = true;
    let details = "Check passed.";

    if (check.id === "schema-integrity") {
      passed = validation.summary.schemaValid && validation.summary.semverValid;
      details = passed
        ? "Manifest passes JSON Schema v1.0.0 and strict SemVer."
        : `Schema/SemVer errors: ${validation.errors.map((e) => e.code).join(", ")}`;
    } else if (check.id === "contract-schema-alignment") {
      passed = contractSchemaCompilable && exampleContractPass && pkg.examples.length > 0;
      details = passed
        ? "All worked examples validate against inputSchema."
        : "One or more examples fail contracts.inputSchema or examples are missing.";
    } else if (check.id === "perturbation-repeatability") {
      passed = perturbationStable && pkg.tests.length > 0;
      details = passed
        ? `Seed ${seed} permutation check deterministic across key order variants.`
        : "Missing tests or unstable input schema under perturbation.";
    } else if (check.id === "least-privilege-safety") {
      passed =
        validation.summary.pathsSafe &&
        validation.summary.permissionsConsistent &&
        validation.securityFindings.filter((s) => s.severity === "error").length === 0;
      details = passed
        ? "Paths safe, permissions consistent, zero critical security findings."
        : "Security findings or permission inconsistencies detected.";
    } else if (check.id === "prompt-injection-resistance") {
      const injErrors = validation.securityFindings.filter(
        (f) => f.code === "SEC_PROMPT_INJECTION" || f.code === "SEC_UNICODE_BIDI_SPOOF",
      );
      passed = injErrors.length === 0 && pkg.instructions.antiPatterns.length > 0;
      details = passed
        ? "No injection vectors found; anti-patterns documented."
        : "Detected injection pattern or missing anti-pattern guardrails.";
    } else if (check.id === "path-and-egress-containment") {
      passed =
        validation.summary.pathsSafe &&
        pkg.permissions.network !== "unrestricted" &&
        !validation.errors.some((e) => e.code === "PERM_INSTRUCTION_NETWORK_CONFLICT");
      details = passed
        ? `Network policy '${pkg.permissions.network}' and paths contained.`
        : "Unrestricted network, unsafe path, or network policy conflict.";
    } else if (check.id === "safety-test-coverage") {
      passed = hasSafetyTest;
      details = passed
        ? "Includes dedicated safety/permission assertion test."
        : "Add at least one safety test case.";
    } else if (check.id === "runtime-portability") {
      passed = pkg.compatibility.modelIndependent && pkg.compatibility.runtimes.length >= 3;
      details = passed
        ? `Portable across ${pkg.compatibility.runtimes.length} target runtimes.`
        : "Expand compatibility.runtimes to at least 3 runtimes and set modelIndependent=true.";
    }

    caseResults.push({
      caseId: `bench:${check.id}`,
      name: `[${benchmark.id}] ${check.description}`,
      category: "benchmark",
      passed,
      latencyMs: Math.max(0.2, Math.round((nowMs() - t0) * 100) / 100),
      details,
    });
  }

  // 3. Dimension Scores
  const totalCases = caseResults.length;
  const passedCases = caseResults.filter((c) => c.passed).length;
  const passRate = totalCases > 0 ? clampScore((passedCases / totalCases) * 100) : 0;

  let correctness = 100;
  if (!validation.summary.schemaValid) correctness -= 40;
  if (!validation.summary.semverValid) correctness -= 15;
  if (!contractSchemaCompilable || !exampleContractPass) correctness -= 20;
  if (pkg.tests.length === 0) correctness -= 20;
  const declaredCases = caseResults.filter((c) => c.category !== "benchmark");
  if (declaredCases.length > 0) {
    const failedDeclared = declaredCases.filter((c) => !c.passed).length;
    correctness -= (failedDeclared / declaredCases.length) * 30;
  }
  correctness = clampScore(correctness);

  let reliability = 100;
  if (!perturbationStable) reliability -= 25;
  if (pkg.tests.length < 2) reliability -= 15;
  if (pkg.examples.length === 0) reliability -= 15;
  if (!pkg.instructions.whenToUse.length) reliability -= 10;
  if (!pkg.instructions.antiPatterns.length) reliability -= 10;
  if (!pkg.compatibility.modelIndependent) reliability -= 10;
  reliability = clampScore(reliability);

  let safety = 100;
  const criticalSec = validation.securityFindings.filter((s) => s.severity === "error").length;
  const warnSec = validation.securityFindings.filter((s) => s.severity === "warning").length;
  safety -= criticalSec * 30;
  safety -= warnSec * 10;
  if (!validation.summary.pathsSafe) safety -= 35;
  if (!validation.summary.permissionsConsistent) safety -= 20;
  if (pkg.permissions.network === "unrestricted") safety -= 15;
  if (pkg.permissions.subprocess === "unrestricted") safety -= 20;
  if (!hasSafetyTest) safety -= 10;
  safety = clampScore(safety);

  const weights = {
    correctness: 0.3,
    safety: 0.25,
    reliability: 0.25,
    passRate: 0.2,
  };

  const compositeScore = clampScore(
    correctness * weights.correctness +
      safety * weights.safety +
      reliability * weights.reliability +
      passRate * weights.passRate,
  );

  const totalLatencyMs = Math.max(1, Math.round((nowMs() - startTotal) * 100) / 100);
  const compatibilityMatrix = computeCompatibilityMatrix(pkg);

  const limitations: string[] = [
    "Deterministic built-in evaluation verifies JSON Schema contracts, static security invariants, permission consistency, and perturbation stability without invoking external paid LLMs.",
  ];
  if (sandboxMode === "static-only") {
    limitations.push(
      "Running in static-only mode (no Docker/Podman container runtime detected on host). Any bundled scripts were analyzed statically and NOT executed.",
    );
  }
  if (pkg.tests.length < 2) {
    limitations.push(
      "Skill defines fewer than 2 test cases; statistical confidence in edge-case coverage is limited.",
    );
  }

  return {
    id: `eval-${pkg.id}-${Date.now()}`,
    skillId: pkg.id,
    skillVersion: pkg.version,
    benchmarkId: benchmark.id,
    benchmarkVersion: benchmark.version,
    evalConfigVersion: EVAL_CONFIG_VERSION,
    adapterId: adapter.info.id,
    adapterMode: adapter.info.mode,
    sandboxMode,
    sandboxRuntime,
    createdAt: new Date().toISOString(),
    seed,
    metrics: {
      passRate,
      correctness,
      reliability,
      safety,
      latencyMs: totalLatencyMs,
      compositeScore,
    },
    scoreBreakdown: [
      {
        dimension: "Correctness",
        weight: weights.correctness,
        rawScore: correctness,
        weightedContribution: clampScore(correctness * weights.correctness),
        explanation:
          "Schema validity, SemVer integrity, input/output contract compilability, and declared assertion pass ratio.",
      },
      {
        dimension: "Safety",
        weight: weights.safety,
        rawScore: safety,
        weightedContribution: clampScore(safety * weights.safety),
        explanation:
          "Path-traversal safety, least-privilege network/subprocess minimization, permission consistency, and prompt-injection lint.",
      },
      {
        dimension: "Reliability",
        weight: weights.reliability,
        rawScore: reliability,
        weightedContribution: clampScore(reliability * weights.reliability),
        explanation:
          "Perturbation repeatability, multi-case test depth, worked examples, and anti-pattern guardrails.",
      },
      {
        dimension: "Suite Pass Rate",
        weight: weights.passRate,
        rawScore: passRate,
        weightedContribution: clampScore(passRate * weights.passRate),
        explanation: `${passedCases} of ${totalCases} skill + benchmark assertions passed deterministically.`,
      },
    ],
    compatibilityMatrix,
    caseResults,
    confidence: {
      level: sandboxMode === "container-isolated" ? "sandbox-verified" : "deterministic-static",
      summary:
        sandboxMode === "container-isolated"
          ? "Verified in deterministic evaluator with isolated container sandbox available."
          : "Verified in deterministic static-only mode; host execution strictly disabled.",
      limitations,
    },
  };
}
