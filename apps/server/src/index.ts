import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createAsyncSkillStoreFromEnv } from "@skillforge/db";
import { EvaluationWorkerClient } from "@skillforge/worker";
import { createApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const port = Number(process.env.PORT ?? 4310);
const host = process.env.HOST ?? "127.0.0.1";
const fallbackDbPath = path.join(repoRoot, "data/skillforge.db");
const shouldSeed = (process.env.SKILLFORGE_SEED_DEMO ?? "true") !== "false";

async function start() {
  const store = await createAsyncSkillStoreFromEnv(process.env, fallbackDbPath);
  if (shouldSeed) {
    await store.seedIfEmpty();
  }

  const webDistCandidate = path.join(repoRoot, "apps/web/dist");
  const app = createApp({
    store,
    workerClient: new EvaluationWorkerClient(),
    allowedImportRoot: repoRoot,
    sampleRepoDir: path.join(repoRoot, "fixtures/sample-repo"),
    webDistDir: fs.existsSync(webDistCandidate) ? webDistCandidate : undefined,
  });

  const server = serve(
    {
      fetch: app.fetch,
      port,
      hostname: host,
    },
    (info) => {
      console.log(
        `SkillForge server listening at http://${host}:${info.port} (Store: ${store.driver})`,
      );
    },
  );

  const shutdown = () => {
    server.close();
    void store.close().finally(() => process.exit(0));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((err) => {
  console.error("Failed to start SkillForge server:", err);
  process.exit(1);
});
