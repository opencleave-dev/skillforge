import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr && typeof addr === "object") {
          resolve(addr.port);
        } else {
          reject(new Error("Could not acquire free port"));
        }
      });
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

async function launchBrowser() {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {
      // try next channel
    }
  }
  return chromium.launch({ headless: true });
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillforge-e2e-"));
  const dbPath = path.join(tmpDir, "e2e.db");
  const screenshotsDir = path.join(repoRoot, "docs", "screenshots");
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const serverProc = spawn(process.execPath, [path.join(repoRoot, "apps/server/dist/index.js")], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SKILLFORGE_DB_PATH: dbPath,
      SKILLFORGE_SEED_DEMO: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  serverProc.stdout.on("data", (d) => {
    serverLogs += d.toString();
  });
  serverProc.stderr.on("data", (d) => {
    serverLogs += d.toString();
  });

  let browser;
  try {
    await waitForHealth(baseUrl);
    browser = await launchBrowser();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 920 },
    });

    const pageErrors = [];
    const consoleErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    // 1. Marketplace initial load
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByText("PR Review Gatekeeper").waitFor({ state: "visible" });
    await page
      .getByText(/Static-Only Mode|Sandbox: (docker|podman)/i)
      .waitFor({ state: "visible" });

    // Verify search filter
    await page.getByLabel("Search skills").fill("ssrf");
    await page.getByText("Secrets & SSRF Static Guard").waitFor({ state: "visible" });
    await page.getByLabel("Search skills").fill("");

    // Select a skill to inspect in side panel & check V3 Workspace SBOM
    await page.getByRole("button", { name: "PR Review Gatekeeper" }).click();
    await page.getByText("Permissions & Tool Contract").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Workspace SBOM" }).click();
    await page.getByText(/skillforge-sbom\/v1/i).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.getByText(/skillforge-sbom\/v1/i).waitFor({ state: "hidden" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(screenshotsDir, "marketplace.png"),
      fullPage: false,
    });

    // 2. Import & Analyze sample-repo fixture
    await page.getByRole("button", { name: /Import & Analyze/i }).click();
    await page.getByLabel("Expected Ed25519 public key PEM").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Analyze Bundled Sample Repo/i }).click();
    await page.getByText(/Static Analysis: sample-repo/i).waitFor({ state: "visible" });
    await page.getByText("executionPerformed=false").waitFor({ state: "visible" });
    await page.getByText("API Idempotency Guard").waitFor({ state: "visible" });

    // Open proposed skill in Studio
    await page.getByRole("button", { name: "Review & Edit" }).first().click();

    // 3. Authoring Studio: bump minor version, test contract playground, validate, save, sign & pack, lockfile, verify roundtrip
    await page.getByRole("button", { name: "+minor" }).click();
    await page.getByRole("button", { name: /2\. Contracts, Tools & Permissions/i }).click();
    await page.getByRole("button", { name: "Generate Sample Input" }).click();
    await page.getByRole("button", { name: "Test Input Payload" }).click();
    await page
      .getByText(/VALID — Payload satisfies contracts\.inputSchema\./i)
      .waitFor({ state: "visible" });

    await page.getByRole("button", { name: /Validate Schema & Security/i }).click();
    await page.getByText(/VALID — 0 errors/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Save Version/i }).click();
    await page.getByText(/Saved .* cleanly/i).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /Pack & Export/i }).click();
    await page.getByRole("button", { name: /Generate Dev Ed25519 Key/i }).click();
    await page.getByText(/Ed25519 Dev Key:/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Copy Public Key" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Build \.skillpack\.zip/i }).click();
    await page.getByRole("button", { name: /Re-Import & Verify/i }).click();
    await page
      .getByText(/Round-Trip Verification: PASSED .*Ed25519 Signature/i)
      .waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Resolve Lockfile" }).click();
    await page.getByText(/"lockfileVersion": "1\.0\.0"/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Build Release Bundle" }).click();
    await page.getByRole("button", { name: "Verify Bundle" }).click();
    await page.getByText(/Bundle Verification: PASSED/i).waitFor({ state: "visible" });
    await page.getByLabel("Close export modal").click();

    // 4. Evaluation Lab + Trends + Policy Gate + Regression Diff
    await page.getByRole("button", { name: /Evaluation Lab/i }).click();
    await page.getByRole("button", { name: /Run Benchmark Evaluation/i }).click();
    await page.getByText(/worker PID \d+/i).waitFor({ state: "visible" });
    await page.getByText(/Transparent Score Breakdown/i).waitFor({ state: "visible" });
    await page.getByText(/Evaluation History Trend/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Run Policy Gate" }).click();
    await page.getByText(/POLICY (PASSED|FAILED)/i).waitFor({ state: "visible" });
    await page.getByLabel("Policy compliance profile").selectOption("strict-enterprise");
    await page.getByLabel("Signed release").check();
    await page.getByRole("button", { name: "Run Policy Gate" }).click();
    await page.getByText(/POLICY (PASSED|FAILED) \(strict-enterprise\)/i).waitFor({
      state: "visible",
    });
    await page.getByText(/Model\/Runtime Compatibility Matrix/i).waitFor({
      state: "visible",
    });
    await page.screenshot({
      path: path.join(screenshotsDir, "eval-lab.png"),
      fullPage: false,
    });

    // 5. Dependency Graph + Transitive Lockfile + Cycle Preview
    await page.getByRole("button", { name: /Dependency Graph/i }).click();
    await page.getByText(/Healthy DAG/i).waitFor({ state: "visible" });
    await page.getByLabel("Inspect node PR Review Gatekeeper").click();
    await page.getByRole("button", { name: "Resolve Transitive Lockfile" }).click();
    await page.getByText(/\d+ locked skill\(s\)/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Preview Cycle & Conflict Fixture/i }).click();
    await page.getByText("Dependency Cycle Detected").waitFor({ state: "visible" });
    await page.screenshot({
      path: path.join(screenshotsDir, "dependency-graph.png"),
      fullPage: false,
    });

    // 6. Schema & CLI + Interactive Adversarial Probe
    await page.getByRole("button", { name: /Schema & CLI/i }).click();
    await page.getByText("Published Package JSON Schema (v1.0.0)").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Probe: path-traversal/i }).click();
    await page.getByText(/PATH_TRAVERSAL_RISK/i).waitFor({ state: "visible" });

    // 7. V3 Workspace Switcher (create staging -> verify isolated empty catalog -> switch back to default)
    await page.getByRole("button", { name: /Marketplace/i }).click();
    await page.getByLabel("Create workspace").click();
    await page.getByLabel("New workspace slug").fill("staging");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByText("This workspace has no skills yet").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Open Authoring Studio" }).waitFor({ state: "visible" });
    await page.getByLabel("Active workspace").selectOption("default");
    await page.getByText("PR Review Gatekeeper").waitFor({ state: "visible" });

    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      throw new Error(
        `Browser errors detected. pageErrors=${JSON.stringify(pageErrors)}, consoleErrors=${JSON.stringify(consoleErrors)}`,
      );
    }

    console.log("E2E PASS: All 6 workbench flows & screenshots verified cleanly!");
  } catch (err) {
    console.error("E2E FAILURE. Server logs:\n", serverLogs);
    throw err;
  } finally {
    await browser?.close();
    if (serverProc.exitCode === null) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        serverProc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
        serverProc.kill();
      });
    }
    try {
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 120,
      });
    } catch {
      // Ignore transient Windows temp handle lock after exit
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
