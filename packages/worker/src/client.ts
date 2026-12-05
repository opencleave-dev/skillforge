import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type EvaluationReport, type SandboxStatus, type SkillPackage } from "@skillforge/core";
import { detectContainerRuntime } from "@skillforge/core/node";
import type { WorkerEvalRequest, WorkerEvalResponse } from "./worker-process.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface RunEvaluationParams {
  skill: SkillPackage;
  benchmarkId?: string;
  seed?: number;
  existingSkillVersions?: Record<string, string>;
  timeoutMs?: number;
  sandboxModeOverride?: string;
  adapterMode?: "deterministic" | "llm";
}

/**
 * Isolated worker client executing skill evaluations in a dedicated child process
 * boundary with strict timeout enforcement and container runtime detection.
 */
export class EvaluationWorkerClient {
  private readonly defaultTimeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.defaultTimeoutMs =
      options.timeoutMs ?? Number(process.env.SKILLFORGE_EVAL_WORKER_TIMEOUT_MS ?? 20000);
  }

  async getSandboxStatus(modeOverride?: string): Promise<SandboxStatus> {
    return detectContainerRuntime(modeOverride);
  }

  async runEvaluation(params: RunEvaluationParams): Promise<{
    report: EvaluationReport;
    sandboxStatus: SandboxStatus;
    workerPid: number;
  }> {
    const distWorkerPath = path.resolve(__dirname, "../dist/worker-process.js");
    const tsWorkerPath = path.resolve(__dirname, "./worker-process.ts");
    const useCompiled = fs.existsSync(distWorkerPath);
    const entryPath = useCompiled ? distWorkerPath : tsWorkerPath;
    const execArgv = useCompiled ? [] : ["--import", "tsx"];

    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    return new Promise((resolve, reject) => {
      const child = fork(entryPath, [], {
        execArgv,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...process.env,
          SKILLFORGE_WORKER_ISOLATED: "1",
        },
      });

      const workerPid = child.pid ?? -1;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(
          new Error(`Evaluation worker timed out after ${timeoutMs}ms for '${params.skill.id}'.`),
        );
      }, timeoutMs);

      let stderrLog = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrLog += chunk.toString("utf8").slice(0, 1000);
      });

      child.on("message", (msg: WorkerEvalResponse) => {
        if (settled || msg.requestId !== requestId) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        if (msg.ok && msg.report && msg.sandboxStatus) {
          resolve({
            report: msg.report,
            sandboxStatus: msg.sandboxStatus,
            workerPid,
          });
        } else {
          reject(new Error(msg.error ?? "Worker failed without an error message."));
        }
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.on("exit", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(`Evaluation worker exited unexpectedly (code ${String(code)}): ${stderrLog}`),
        );
      });

      const payload: WorkerEvalRequest = {
        requestId,
        skill: params.skill,
        benchmarkId: params.benchmarkId,
        seed: params.seed,
        existingSkillVersions: params.existingSkillVersions,
        sandboxModeOverride: params.sandboxModeOverride,
        adapterMode: params.adapterMode,
      };
      child.send(payload);
    });
  }
}
