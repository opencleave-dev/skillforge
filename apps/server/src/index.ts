import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { SqliteSkillStore } from "@skillforge/db";
import { EvaluationWorkerClient } from "@skillforge/worker";
import { createApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const port = Number(process.env.PORT ?? 4310);
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.SKILLFORGE_DB_PATH ?? path.join(repoRoot, "data/skillforge.db");
const shouldSeed = (process.env.SKILLFORGE_SEED_DEMO ?? "true") !== "false";

const store = new SqliteSkillStore(dbPath);
if (shouldSeed) {
  store.seedIfEmpty();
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
    console.log(`SkillForge server listening at http://${host}:${info.port} (DB: ${dbPath})`);
  },
);

process.on("SIGINT", () => {
  server.close();
  store.close();
  process.exit(0);
});

process.on("SIGTERM", () => {
  server.close();
  store.close();
  process.exit(0);
});
