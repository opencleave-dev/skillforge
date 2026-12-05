import {
  evaluateSkillPackage,
  type EvaluationReport,
  type SandboxStatus,
  type SkillPackage,
} from "@skillforge/core";
import { detectContainerRuntime } from "@skillforge/core/node";

export interface WorkerEvalRequest {
  requestId: string;
  skill: SkillPackage;
  benchmarkId?: string;
  seed?: number;
  existingSkillVersions?: Record<string, string>;
  sandboxModeOverride?: string;
}

export interface WorkerEvalResponse {
  requestId: string;
  ok: boolean;
  report?: EvaluationReport;
  sandboxStatus?: SandboxStatus;
  error?: string;
}

process.on("message", async (msg: WorkerEvalRequest) => {
  try {
    const sandboxStatus = await detectContainerRuntime(msg.sandboxModeOverride);
    const report = evaluateSkillPackage(msg.skill, {
      benchmarkId: msg.benchmarkId,
      seed: msg.seed,
      sandboxStatus,
      existingSkillVersions: msg.existingSkillVersions,
    });
    const response: WorkerEvalResponse = {
      requestId: msg.requestId,
      ok: true,
      report,
      sandboxStatus,
    };
    process.send?.(response);
  } catch (err) {
    const response: WorkerEvalResponse = {
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    process.send?.(response);
  }
});
