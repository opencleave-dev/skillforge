import { spawn } from "node:child_process";

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const server = spawn(pnpmCmd, ["--filter", "@skillforge/server", "dev"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
const web = spawn(pnpmCmd, ["--filter", "@skillforge/web", "dev"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

function shutdown() {
  server.kill();
  web.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
