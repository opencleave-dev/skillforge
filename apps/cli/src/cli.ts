import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import {
  SEEDED_DEMO_SKILLS,
  analyzeRepositoryFiles,
  buildDependencyGraph,
  buildWorkspaceBundle,
  compareEvaluationRuns,
  describeModelAdapters,
  detectFormatFromPath,
  diffSkillPackages,
  evaluateSkillPolicy,
  exportSkillForTarget,
  generateSigningKeyPair,
  generateWorkspaceSbom,
  packSkillPackage,
  parseAgentsOrClaudeMarkdown,
  parseCursorRules,
  parseSkillForgeManifest,
  parseSkillMarkdown,
  resolveSkillLockfile,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
  verifyWorkspaceBundle,
  type EvaluationReport,
  type ExportTarget,
  type PolicyProfileId,
  type SkillPackage,
  type WorkspaceReleaseBundle,
} from "@skillforge/core";
import { detectContainerRuntime, readSafeLocalDirectory } from "@skillforge/core/node";
import { EvaluationWorkerClient } from "@skillforge/worker";

async function loadSkillFromTarget(target: string): Promise<{
  skill: SkillPackage;
  integrityVerified?: boolean;
  checksumErrors?: string[];
}> {
  const seeded = SEEDED_DEMO_SKILLS.find((s) => s.id === target);
  if (seeded) {
    return { skill: seeded };
  }

  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Target '${target}' not found as a file or seeded skill id.`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const manifestPath = path.join(resolved, "skillforge.json");
    if (fs.existsSync(manifestPath)) {
      const parsed = parseSkillForgeManifest(fs.readFileSync(manifestPath, "utf8"));
      if (!parsed.ok) throw new Error(parsed.error);
      return { skill: parsed.manifest };
    }
    const skillMdPath = path.join(resolved, "SKILL.md");
    if (fs.existsSync(skillMdPath)) {
      return {
        skill: parseSkillMarkdown(fs.readFileSync(skillMdPath, "utf8"), {
          sourcePath: "SKILL.md",
        }),
      };
    }
    throw new Error(`Directory '${target}' contains neither 'skillforge.json' nor 'SKILL.md'.`);
  }

  if (resolved.endsWith(".zip")) {
    const bytes = fs.readFileSync(resolved);
    const unpacked = await verifyAndUnpackSkillArchive(new Uint8Array(bytes));
    return {
      skill: unpacked.skill,
      integrityVerified: unpacked.integrityVerified,
      checksumErrors: unpacked.checksumErrors,
    };
  }

  const raw = fs.readFileSync(resolved, "utf8");
  const fmt = detectFormatFromPath(resolved.replace(/\\/g, "/")) ?? "skillforge-json";
  if (fmt === "skillforge-json" || resolved.endsWith(".json")) {
    const parsed = parseSkillForgeManifest(raw);
    if (!parsed.ok) {
      throw new Error(`Malformed JSON manifest in '${target}': ${parsed.error}`);
    }
    return { skill: parsed.manifest };
  }
  if (fmt === "skill-md") {
    return {
      skill: parseSkillMarkdown(raw, { sourcePath: path.basename(resolved) }),
    };
  }
  if (fmt === "agents-md" || fmt === "claude-md") {
    return {
      skill: parseAgentsOrClaudeMarkdown(raw, fmt, {
        sourcePath: path.basename(resolved),
      }),
    };
  }
  return {
    skill: parseCursorRules(raw, { sourcePath: path.basename(resolved) }),
  };
}

export function createCliProgram(
  options: {
    stdout?: (msg: string) => void;
    stderr?: (msg: string) => void;
  } = {},
): Command {
  const out = options.stdout ?? ((msg: string) => console.log(msg));
  const errOut = options.stderr ?? ((msg: string) => console.error(msg));

  const program = new Command();
  program
    .name("skillforge")
    .description("Build, test, and ship agent skills like software.")
    .version("0.3.0");

  program
    .command("validate <target>")
    .description("Validate a SkillForge manifest, .skillpack.zip, SKILL.md, or skill directory")
    .option("--strict", "Require at least one test case", false)
    .option("--json", "Emit JSON output", false)
    .action(async (target: string, opts: { strict: boolean; json: boolean }) => {
      try {
        const loaded = await loadSkillFromTarget(target);
        const validation = validateSkillPackage(loaded.skill, {
          strictTestsRequired: opts.strict,
        });
        const integrityOk = loaded.integrityVerified ?? true;
        const ok = validation.valid && integrityOk;

        if (opts.json) {
          out(
            JSON.stringify(
              {
                valid: ok,
                skillId: loaded.skill.id,
                version: loaded.skill.version,
                integrityVerified: loaded.integrityVerified,
                checksumErrors: loaded.checksumErrors ?? [],
                validation,
              },
              null,
              2,
            ),
          );
        } else {
          out(
            `${ok ? "VALID" : "INVALID"}: ${loaded.skill.id}@${loaded.skill.version} (${validation.summary.errorCount} errors, ${validation.summary.warningCount} warnings, ${validation.summary.securityFindingCount} security findings)`,
          );
          if (loaded.checksumErrors && loaded.checksumErrors.length > 0) {
            for (const cErr of loaded.checksumErrors) {
              out(`  [CHECKSUM] ${cErr}`);
            }
          }
          for (const issue of [...validation.errors, ...validation.warnings]) {
            out(
              `  [${issue.severity.toUpperCase()}] ${issue.code} (${issue.path}): ${issue.message}\n    Fix: ${issue.remediation}`,
            );
          }
        }
        if (!ok) {
          process.exitCode = 1;
        }
      } catch (err) {
        if (opts.json) {
          out(
            JSON.stringify(
              { valid: false, error: err instanceof Error ? err.message : String(err) },
              null,
              2,
            ),
          );
        } else {
          errOut(`Error: ${err instanceof Error ? err.message : String(err)}`);
        }
        process.exitCode = 1;
      }
    });

  program
    .command("inspect <target>")
    .description("Inspect capabilities, contracts, tools, permissions, and provenance of a skill")
    .option("--json", "Emit JSON output", false)
    .action(async (target: string, opts: { json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const s = loaded.skill;
      if (opts.json) {
        out(JSON.stringify(s, null, 2));
        return;
      }
      out(`Skill:       ${s.name} (${s.id}@${s.version})`);
      out(`Category:    ${s.category}`);
      out(`Summary:     ${s.instructions.summary}`);
      out(`Runtimes:    ${s.compatibility.runtimes.join(", ")}`);
      out(`Tools:       ${s.requiredTools.map((t) => t.name).join(", ") || "none"}`);
      out(
        `Dependencies:${s.dependencies.map((d) => `${d.skillId}@${d.versionRange}`).join(", ") || " none"}`,
      );
      out(
        `Permissions: fs=${s.permissions.filesystem}, net=${s.permissions.network}, subprocess=${s.permissions.subprocess}, risk=${s.permissions.riskClass}`,
      );
      out(`Test Cases:  ${s.tests.length}`);
    });

  program
    .command("test <target>")
    .description("Run evaluation benchmark against a skill inside isolated worker")
    .option("-b, --benchmark <id>", "Benchmark suite id", "core-skill-quality")
    .option("-s, --seed <number>", "Deterministic evaluation seed", "42")
    .option("-a, --adapter <mode>", "Evaluation adapter mode: deterministic|llm", "deterministic")
    .option("-o, --out <reportJson>", "Write full evaluation report JSON to path")
    .option("--baseline <reportJson>", "Compare against baseline evaluation report JSON")
    .option("--fail-on-regression", "Exit 1 when baseline comparison shows regressions", false)
    .option("--json", "Emit JSON output", false)
    .action(
      async (
        target: string,
        opts: {
          benchmark: string;
          seed: string;
          adapter: string;
          out?: string;
          baseline?: string;
          failOnRegression: boolean;
          json: boolean;
        },
      ) => {
        const loaded = await loadSkillFromTarget(target);
        const worker = new EvaluationWorkerClient();
        const existingSkillVersions = Object.fromEntries(
          SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]),
        );
        const adapterMode = opts.adapter === "llm" ? "llm" : "deterministic";
        const { report, sandboxStatus, workerPid } = await worker.runEvaluation({
          skill: loaded.skill,
          benchmarkId: opts.benchmark,
          seed: Number(opts.seed) || 42,
          existingSkillVersions,
          adapterMode,
        });

        const comparison = opts.baseline
          ? compareEvaluationRuns(
              JSON.parse(fs.readFileSync(path.resolve(opts.baseline), "utf8")) as EvaluationReport,
              report,
            )
          : undefined;

        if (opts.out) {
          const outPath = path.resolve(opts.out);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
        }

        if (opts.json) {
          out(JSON.stringify({ report, sandboxStatus, workerPid, comparison }, null, 2));
        } else {
          out(
            `Evaluation: ${report.skillId}@${report.skillVersion} [${report.benchmarkId}@${report.benchmarkVersion}]`,
          );
          out(`Sandbox:    ${sandboxStatus.mode} (worker PID ${workerPid})`);
          out(
            `Scores:     Composite=${report.metrics.compositeScore} | PassRate=${report.metrics.passRate}% | Correctness=${report.metrics.correctness} | Safety=${report.metrics.safety} | Reliability=${report.metrics.reliability} | Latency=${report.metrics.latencyMs}ms`,
          );
          if (report.usage) {
            out(
              `Usage:      ${report.usage.totalTokens} tokens | Est. Cost $${report.usage.estimatedCostUsd.toFixed(6)} (${report.usage.costMethod})`,
            );
          }
          if (comparison) {
            out(`Regression: ${comparison.summary}`);
          }
          for (const c of report.caseResults) {
            out(`  ${c.passed ? "PASS" : "FAIL"} ${c.caseId}: ${c.name} — ${c.details}`);
          }
        }
        if (
          report.metrics.passRate < 100 ||
          (opts.failOnRegression && comparison?.regressionDetected)
        ) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command("policy <target>")
    .description("Check a skill against a SkillForge governance policy profile")
    .option(
      "-p, --profile <id>",
      "Policy profile: strict-enterprise|standard-team|permissive-oss",
      "standard-team",
    )
    .option("--signed", "Assert release archive carries a verified Ed25519 signature", false)
    .option("--eval <reportJson>", "Optional evaluation report JSON to include in score gates")
    .option("--json", "Emit JSON policy result", false)
    .action(
      async (
        target: string,
        opts: { profile: string; signed: boolean; eval?: string; json: boolean },
      ) => {
        const loaded = await loadSkillFromTarget(target);
        const latestEvaluation = opts.eval
          ? (JSON.parse(fs.readFileSync(path.resolve(opts.eval), "utf8")) as EvaluationReport)
          : undefined;
        const catalog = SEEDED_DEMO_SKILLS.some((s) => s.id === loaded.skill.id)
          ? [...SEEDED_DEMO_SKILLS]
          : [...SEEDED_DEMO_SKILLS, loaded.skill];
        const graph = buildDependencyGraph(catalog);
        const result = evaluateSkillPolicy(loaded.skill, opts.profile as PolicyProfileId, {
          latestEvaluation,
          dependencyGraph: graph,
          archiveSigned: opts.signed ? true : undefined,
        });
        if (opts.json) {
          out(JSON.stringify(result, null, 2));
        } else {
          out(
            `Policy ${result.profileId}: ${result.passed ? "PASS" : "FAIL"} (score=${result.score}/100) for ${result.skillId}@${result.skillVersion}`,
          );
          for (const f of result.findings) {
            out(
              `  [${f.severity.toUpperCase()}] ${f.ruleId}: ${f.message}\n    Fix: ${f.remediation}`,
            );
          }
        }
        if (!result.passed) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command("eval-diff <baseline> <current>")
    .description("Compare baseline and current evaluation report JSONs for regressions")
    .option("--fail-on-regression", "Exit 1 when regressions are detected", false)
    .option("--json", "Emit JSON comparison report", false)
    .action(
      (
        baselinePath: string,
        currentPath: string,
        opts: { failOnRegression: boolean; json: boolean },
      ) => {
        const base = JSON.parse(
          fs.readFileSync(path.resolve(baselinePath), "utf8"),
        ) as EvaluationReport;
        const curr = JSON.parse(
          fs.readFileSync(path.resolve(currentPath), "utf8"),
        ) as EvaluationReport;
        const comparison = compareEvaluationRuns(base, curr);
        if (opts.json) {
          out(JSON.stringify(comparison, null, 2));
        } else {
          out(`${comparison.skillId}: ${comparison.summary}`);
          out(
            `Deltas: composite=${comparison.compositeDelta} safety=${comparison.safetyDelta} correctness=${comparison.correctnessDelta} reliability=${comparison.reliabilityDelta}`,
          );
        }
        if (opts.failOnRegression && comparison.regressionDetected) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command("bundle <target>")
    .description("Create or verify a transitive .skillbundle.json release with in-toto provenance")
    .option("-o, --out <file>", "Output release bundle JSON path")
    .option("-s, --sign <privateKeyPem>", "Sign bundle digests with Ed25519 private key PEM")
    .option("-w, --workspace <id>", "Workspace identifier", "default")
    .option("--verify", "Verify an existing .skillbundle.json file instead of creating one", false)
    .option("-k, --pubkey <publicKeyPem>", "Verify bundle against expected Ed25519 SPKI public key")
    .option("--json", "Emit JSON output", false)
    .action(
      async (
        target: string,
        opts: {
          out?: string;
          sign?: string;
          workspace: string;
          verify: boolean;
          pubkey?: string;
          json: boolean;
        },
      ) => {
        if (opts.verify) {
          const bundle = JSON.parse(
            fs.readFileSync(path.resolve(target), "utf8"),
          ) as WorkspaceReleaseBundle;
          const expectedPublicKeyPem = opts.pubkey
            ? fs.readFileSync(path.resolve(opts.pubkey), "utf8")
            : undefined;
          const result = await verifyWorkspaceBundle(bundle, { expectedPublicKeyPem });
          if (opts.json) {
            out(JSON.stringify(result, null, 2));
          } else {
            out(
              `Bundle ${result.bundleId}: valid=${result.valid}, digest=${result.digestMatches}, signed=${result.signaturePresent}, sigValid=${result.signatureVerified}`,
            );
            for (const err of result.errors) {
              out(`  [ERROR] ${err}`);
            }
          }
          if (!result.valid) {
            process.exitCode = 1;
          }
          return;
        }

        const loaded = await loadSkillFromTarget(target);
        const catalog = SEEDED_DEMO_SKILLS.some((s) => s.id === loaded.skill.id)
          ? [...SEEDED_DEMO_SKILLS]
          : [...SEEDED_DEMO_SKILLS, loaded.skill];
        const signingKey = opts.sign
          ? { privateKeyPem: fs.readFileSync(path.resolve(opts.sign), "utf8") }
          : undefined;
        const bundle = await buildWorkspaceBundle(loaded.skill.id, catalog, {
          workspaceId: opts.workspace,
          signingKey,
        });
        if (opts.out) {
          const dest = path.resolve(opts.out);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, JSON.stringify(bundle, null, 2), "utf8");
        }
        if (opts.json || !opts.out) {
          out(JSON.stringify(bundle, null, 2));
        } else {
          out(
            `Wrote ${bundle.bundleId} (${bundle.skills.length} skills, signed=${Boolean(bundle.signature)}) -> ${path.resolve(opts.out)}`,
          );
        }
      },
    );

  program
    .command("sbom [dir]")
    .description("Emit a Skill & Tool Inventory SBOM JSON for a local project or seeded catalog")
    .option("-w, --workspace <id>", "Workspace identifier", "default")
    .option("-o, --out <file>", "Write SBOM JSON to path")
    .option("--json", "Emit JSON SBOM", false)
    .action(
      async (dir: string | undefined, opts: { workspace: string; out?: string; json: boolean }) => {
        const skills: SkillPackage[] = dir
          ? analyzeRepositoryFiles(readSafeLocalDirectory(dir), {
              sourceLabel: path.basename(path.resolve(dir)),
              sourceType: "local",
            }).proposedSkills
          : [...SEEDED_DEMO_SKILLS];
        const sbom = generateWorkspaceSbom(skills, opts.workspace);
        if (opts.out) {
          const dest = path.resolve(opts.out);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, JSON.stringify(sbom, null, 2), "utf8");
        }
        if (opts.json || !opts.out) {
          out(JSON.stringify(sbom, null, 2));
        } else {
          out(
            `Wrote SBOM (${sbom.totalSkills} skills, healthyDag=${sbom.healthyDag}) -> ${path.resolve(opts.out)}`,
          );
        }
      },
    );

  program
    .command("pack <target>")
    .description(
      "Validate and package a skill into a checksummed (optionally signed) .skillpack.zip",
    )
    .option("-o, --out <file>", "Output archive path")
    .option(
      "-s, --sign <privateKeyPem>",
      "Sign package CHECKSUMS.sha256 with Ed25519 private key PEM",
    )
    .option("--json", "Emit JSON output", false)
    .action(async (target: string, opts: { out?: string; sign?: string; json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const signingKey = opts.sign
        ? { privateKeyPem: fs.readFileSync(path.resolve(opts.sign), "utf8") }
        : undefined;
      const packed = await packSkillPackage(loaded.skill, { signingKey });
      const outPath = path.resolve(opts.out ?? packed.packageFilename);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, packed.archiveBytes);

      if (opts.json) {
        out(
          JSON.stringify(
            {
              packageFilename: path.basename(outPath),
              outputPath: outPath,
              checksums: packed.checksums,
              signature: packed.signature,
              files: Object.keys(packed.files).sort(),
            },
            null,
            2,
          ),
        );
      } else {
        out(`Packed ${loaded.skill.id}@${loaded.skill.version} -> ${outPath}`);
        if (packed.signature) {
          out(`Signed with Ed25519 key fingerprint: ${packed.signature.fingerprint}`);
        }
        out(`Files: ${Object.keys(packed.files).sort().join(", ")}`);
      }
    });

  program
    .command("keygen")
    .description("Generate an Ed25519 signing keypair (.pub.pem + .key.pem) for skill attestations")
    .option("-o, --out-dir <dir>", "Directory to write key files", ".")
    .option("-p, --prefix <name>", "Key filename prefix", "skillforge-signing")
    .option("--json", "Emit JSON keypair metadata", false)
    .action(async (opts: { outDir: string; prefix: string; json: boolean }) => {
      const pair = await generateSigningKeyPair();
      const outDir = path.resolve(opts.outDir);
      fs.mkdirSync(outDir, { recursive: true });
      const privPath = path.join(outDir, `${opts.prefix}.key.pem`);
      const pubPath = path.join(outDir, `${opts.prefix}.pub.pem`);
      fs.writeFileSync(privPath, pair.privateKeyPem, { encoding: "utf8", mode: 0o600 });
      fs.writeFileSync(pubPath, pair.publicKeyPem, "utf8");
      if (opts.json) {
        out(
          JSON.stringify(
            {
              algorithm: pair.algorithm,
              fingerprint: pair.fingerprint,
              privateKeyPath: privPath,
              publicKeyPath: pubPath,
            },
            null,
            2,
          ),
        );
      } else {
        out(`Generated Ed25519 keypair (fingerprint: ${pair.fingerprint})`);
        out(`Private key: ${privPath}`);
        out(`Public key:  ${pubPath}`);
      }
    });

  program
    .command("verify <archive>")
    .description("Verify SHA-256 checksums, JSON Schema, and Ed25519 signature of a .skillpack.zip")
    .option(
      "-k, --pubkey <publicKeyPem>",
      "Verify signer matches an expected Ed25519 SPKI public key PEM",
    )
    .option("--json", "Emit JSON verification report", false)
    .action(async (archive: string, opts: { pubkey?: string; json: boolean }) => {
      const resolved = path.resolve(archive);
      const bytes = fs.readFileSync(resolved);
      const expectedPublicKeyPem = opts.pubkey
        ? fs.readFileSync(path.resolve(opts.pubkey), "utf8")
        : undefined;
      const result = await verifyAndUnpackSkillArchive(new Uint8Array(bytes), {
        expectedPublicKeyPem,
      });
      if (opts.json) {
        out(JSON.stringify(result, null, 2));
      } else {
        out(
          `Verify ${result.skill.id}@${result.skill.version}: integrity=${result.integrityVerified}, signed=${result.signaturePresent}, sigValid=${result.signatureVerified}`,
        );
        if (result.signerFingerprint) {
          out(`Signer fingerprint: ${result.signerFingerprint}`);
        }
        for (const err of [...result.checksumErrors, ...result.signatureErrors]) {
          out(`  [ERROR] ${err}`);
        }
      }
      if (!result.integrityVerified) {
        process.exitCode = 1;
      }
    });

  program
    .command("lock <target>")
    .description("Resolve transitive dependency closure into skillforge.lock.json")
    .option("-o, --out <file>", "Write lockfile JSON to path")
    .option("--json", "Emit JSON lockfile", false)
    .action(async (target: string, opts: { out?: string; json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const catalog = [...SEEDED_DEMO_SKILLS];
      if (!catalog.some((s) => s.id === loaded.skill.id)) {
        catalog.push(loaded.skill);
      }
      const lockfile = await resolveSkillLockfile(loaded.skill.id, catalog);
      if (opts.out) {
        const dest = path.resolve(opts.out);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, JSON.stringify(lockfile, null, 2), "utf8");
      }
      if (opts.json || !opts.out) {
        out(JSON.stringify(lockfile, null, 2));
      } else {
        out(
          `Wrote lockfile (${lockfile.resolvedSkills.length} skills, healthy=${lockfile.healthy}) -> ${path.resolve(opts.out)}`,
        );
      }
      if (!lockfile.healthy) {
        process.exitCode = 1;
      }
    });

  program
    .command("export <target>")
    .description(
      "Export a skill for a target agent runtime (skillforge, skill-md, agents-md, cursor, mcp)",
    )
    .requiredOption(
      "-t, --target <format>",
      "Target format: skillforge|skill-md|agents-md|cursor|mcp",
    )
    .option("-o, --out <dir>", "Output directory (prints to stdout if omitted)")
    .option("--json", "Emit JSON metadata + content", false)
    .action(async (target: string, opts: { target: ExportTarget; out?: string; json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const exported = exportSkillForTarget(loaded.skill, opts.target);

      if (opts.out) {
        const outDir = path.resolve(opts.out);
        fs.mkdirSync(outDir, { recursive: true });
        const dest = path.join(outDir, exported.filename);
        fs.writeFileSync(dest, exported.content, "utf8");
        if (opts.json) {
          out(JSON.stringify({ ...exported, outputPath: dest }, null, 2));
        } else {
          out(`Exported ${opts.target} -> ${dest}`);
        }
        return;
      }

      if (opts.json) {
        out(JSON.stringify(exported, null, 2));
      } else {
        out(exported.content);
      }
    });

  program
    .command("import <dir>")
    .description(
      "Statically analyze a local project directory and propose SkillForge skills (zero script execution)",
    )
    .option("--json", "Emit JSON report", false)
    .action((dir: string, opts: { json: boolean }) => {
      const files = readSafeLocalDirectory(dir);
      const report = analyzeRepositoryFiles(files, {
        sourceLabel: path.basename(path.resolve(dir)),
        sourceType: "local",
      });
      if (opts.json) {
        out(JSON.stringify(report, null, 2));
      } else {
        out(
          `Analyzed ${report.filesScanned} files (executionPerformed=${report.executionPerformed})`,
        );
        out(`Formats: ${report.formatsFound.join(", ") || "none"}`);
        out(`Proposed skills (${report.proposedSkills.length}):`);
        for (const s of report.proposedSkills) {
          out(`  - ${s.id}@${s.version} [${s.category}] risk=${s.permissions.riskClass}`);
        }
      }
    });

  program
    .command("graph [target]")
    .description("Analyze dependency cycles, version conflicts, and transitive permissions")
    .option("--json", "Emit JSON graph report", false)
    .action((target: string | undefined, opts: { json: boolean }) => {
      let skills: SkillPackage[] = [...SEEDED_DEMO_SKILLS];
      if (target) {
        const resolved = path.resolve(target);
        const stat = fs.statSync(resolved);
        if (stat.isDirectory()) {
          const collected: SkillPackage[] = [];
          for (const entry of fs.readdirSync(resolved).sort()) {
            const full = path.join(resolved, entry);
            if (!fs.statSync(full).isFile()) continue;
            if (entry.endsWith(".json")) {
              const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as
                SkillPackage | SkillPackage[];
              collected.push(...(Array.isArray(parsed) ? parsed : [parsed]));
            } else if (entry === "SKILL.md") {
              collected.push(
                parseSkillMarkdown(fs.readFileSync(full, "utf8"), { sourcePath: entry }),
              );
            }
          }
          skills = collected;
        } else {
          const raw = fs.readFileSync(resolved, "utf8");
          const parsed = JSON.parse(raw) as SkillPackage | SkillPackage[];
          skills = Array.isArray(parsed) ? parsed : [parsed];
        }
      }
      const graph = buildDependencyGraph(skills);
      if (opts.json) {
        out(JSON.stringify(graph, null, 2));
      } else {
        out(
          `Graph: ${graph.nodes.length} nodes, ${graph.edges.length} edges | healthy=${graph.healthy}`,
        );
        if (graph.cycles.length > 0) {
          out(`Cycles: ${graph.cycles.map((c) => c.join(" -> ")).join("; ")}`);
        }
        if (graph.versionConflicts.length > 0) {
          out(`Version conflicts: ${graph.versionConflicts.map((v) => v.reason).join("; ")}`);
        }
      }
      if (!graph.healthy) {
        process.exitCode = 1;
      }
    });

  program
    .command("diff <fromTarget> <toTarget>")
    .description("Compare metadata and markdown instructions between two skill manifests or files")
    .option("--json", "Emit JSON diff report", false)
    .action(async (fromTarget: string, toTarget: string, opts: { json: boolean }) => {
      const fromLoaded = await loadSkillFromTarget(fromTarget);
      const toLoaded = await loadSkillFromTarget(toTarget);
      const diff = diffSkillPackages(fromLoaded.skill, toLoaded.skill);
      if (opts.json) {
        out(JSON.stringify(diff, null, 2));
        return;
      }
      out(
        `Diff ${fromLoaded.skill.id}@${diff.fromVersion} -> ${toLoaded.skill.id}@${diff.toVersion}`,
      );
      out(`Metadata changes (${diff.metadataChanges.length}):`);
      for (const ch of diff.metadataChanges) {
        out(`  ~ ${ch.field}: ${ch.before} -> ${ch.after}`);
      }
      out("Instruction diff:");
      for (const line of diff.instructionDiff) {
        const prefix = line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  ";
        out(`${prefix}${line.line}`);
      }
    });

  program
    .command("doctor")
    .description(
      "Check host environment, sandbox container runtime, storage backend, and adapter configuration",
    )
    .option("--json", "Emit JSON diagnostics", false)
    .action(async (opts: { json: boolean }) => {
      const sandbox = await detectContainerRuntime();
      const dbUrl = process.env.DATABASE_URL?.trim() ?? "";
      const storeDriver = /^postgres(ql)?:\/\//i.test(dbUrl) ? "postgres" : "sqlite";
      const adapters = describeModelAdapters(process.env);
      const diagnostics = {
        nodeVersion: process.version,
        platform: process.platform,
        storeDriver,
        sandbox,
        modelAdapters: adapters,
      };
      if (opts.json) {
        out(JSON.stringify(diagnostics, null, 2));
      } else {
        out(`Node:     ${diagnostics.nodeVersion} (${diagnostics.platform})`);
        out(`Store:    ${storeDriver}`);
        out(`Sandbox:  ${sandbox.mode} (${sandbox.reason})`);
        out(
          `Adapters: ${adapters.map((a) => `${a.id}=${a.configured ? "configured" : "off"}`).join(", ")}`,
        );
      }
    });

  return program;
}
