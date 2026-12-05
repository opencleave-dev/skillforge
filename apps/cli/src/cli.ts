import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import {
  SEEDED_DEMO_SKILLS,
  analyzeRepositoryFiles,
  buildDependencyGraph,
  detectFormatFromPath,
  diffSkillPackages,
  exportSkillForTarget,
  packSkillPackage,
  parseAgentsOrClaudeMarkdown,
  parseCursorRules,
  parseSkillForgeManifest,
  parseSkillMarkdown,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
  type ExportTarget,
  type SkillPackage,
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
    .version("0.1.0");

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
    .description("Run deterministic evaluation benchmark against a skill inside isolated worker")
    .option("-b, --benchmark <id>", "Benchmark suite id", "core-skill-quality")
    .option("-s, --seed <number>", "Deterministic evaluation seed", "42")
    .option("--json", "Emit JSON output", false)
    .action(async (target: string, opts: { benchmark: string; seed: string; json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const worker = new EvaluationWorkerClient();
      const existingSkillVersions = Object.fromEntries(
        SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]),
      );
      const { report, sandboxStatus, workerPid } = await worker.runEvaluation({
        skill: loaded.skill,
        benchmarkId: opts.benchmark,
        seed: Number(opts.seed) || 42,
        existingSkillVersions,
      });

      if (opts.json) {
        out(JSON.stringify({ report, sandboxStatus, workerPid }, null, 2));
      } else {
        out(
          `Evaluation: ${report.skillId}@${report.skillVersion} [${report.benchmarkId}@${report.benchmarkVersion}]`,
        );
        out(`Sandbox:    ${sandboxStatus.mode} (worker PID ${workerPid})`);
        out(
          `Scores:     Composite=${report.metrics.compositeScore} | PassRate=${report.metrics.passRate}% | Correctness=${report.metrics.correctness} | Safety=${report.metrics.safety} | Reliability=${report.metrics.reliability} | Latency=${report.metrics.latencyMs}ms`,
        );
        for (const c of report.caseResults) {
          out(`  ${c.passed ? "PASS" : "FAIL"} ${c.caseId}: ${c.name} — ${c.details}`);
        }
      }
      if (report.metrics.passRate < 100) {
        process.exitCode = 1;
      }
    });

  program
    .command("pack <target>")
    .description("Validate and package a skill into a checksummed .skillpack.zip archive")
    .option("-o, --out <file>", "Output archive path")
    .option("--json", "Emit JSON output", false)
    .action(async (target: string, opts: { out?: string; json: boolean }) => {
      const loaded = await loadSkillFromTarget(target);
      const packed = await packSkillPackage(loaded.skill);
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
              files: Object.keys(packed.files).sort(),
            },
            null,
            2,
          ),
        );
      } else {
        out(`Packed ${loaded.skill.id}@${loaded.skill.version} -> ${outPath}`);
        out(`Files: ${Object.keys(packed.files).sort().join(", ")}`);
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
      "Check host environment, sandbox container runtime, and static-only safety posture",
    )
    .option("--json", "Emit JSON diagnostics", false)
    .action(async (opts: { json: boolean }) => {
      const sandbox = await detectContainerRuntime();
      const diagnostics = {
        nodeVersion: process.version,
        platform: process.platform,
        sandbox,
      };
      if (opts.json) {
        out(JSON.stringify(diagnostics, null, 2));
      } else {
        out(`Node:    ${diagnostics.nodeVersion} (${diagnostics.platform})`);
        out(`Sandbox: ${sandbox.mode} (${sandbox.reason})`);
      }
    });

  return program;
}
