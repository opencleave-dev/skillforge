import { describe, expect, it } from "vitest";
import { SEEDED_DEMO_SKILLS } from "@skillforge/core";
import { EvaluationWorkerClient } from "../src/index.js";

describe("@skillforge/worker EvaluationWorkerClient", () => {
  it("runs evaluation inside an isolated child process boundary", async () => {
    const client = new EvaluationWorkerClient({ timeoutMs: 10000 });
    const skill = SEEDED_DEMO_SKILLS[0]!;
    const res = await client.runEvaluation({
      skill,
      benchmarkId: "core-skill-quality",
      seed: 42,
      sandboxModeOverride: "static-only",
    });

    expect(res.workerPid).toBeGreaterThan(0);
    expect(res.workerPid).not.toBe(process.pid);
    expect(res.sandboxStatus.mode).toBe("static-only");
    expect(res.report.skillId).toBe(skill.id);
    expect(res.report.metrics.compositeScore).toBeGreaterThan(70);
  });

  it("rejects live llm adapterMode inside worker when provider env vars are unset", async () => {
    const client = new EvaluationWorkerClient({ timeoutMs: 10000 });
    const skill = SEEDED_DEMO_SKILLS[0]!;
    await expect(
      client.runEvaluation({
        skill,
        benchmarkId: "core-skill-quality",
        seed: 42,
        adapterMode: "llm",
      }),
    ).rejects.toThrow(/SKILLFORGE_LLM_PROVIDER/i);
  });
});
