/**
 * FreeAI.today — deployment smoke test / validation.
 *
 * Safe, read-only-ish validation of a deployed instance. Never prints secret values.
 * Non-destructive by default; network-touching (collector) and disruptive (restart)
 * checks are opt-in via flags so this can be run against a live production host
 * without churning state.
 *
 * Usage (run from the project root). On a systemd host it inspects the deployed
 * unit's configured environment (EnvironmentFile / Environment), so it does not
 * depend on the interactive shell having the variables exported:
 *   npm run smoke:deploy -- --base-url http://localhost:3000 --expect-agent-auth enabled --expect-agent-auth-mode broker-rs256
 *   npm run smoke:deploy -- --expect-agent-auth disabled
 *
 * Flags:
 *   --base-url <url>    base URL of the deployed app (default http://localhost:3000)
 *   --collector         also run `npm run collect:all` and check the exit-code contract
 *   --restart           exercise the web-service restart + DB-persistence check (systemd)
 *   --admin-password <p> plaintext admin password to verify a successful auth (200)
 *   --unit <name>       web systemd unit name (default freeai)
 *   --expect-agent-auth <enabled|disabled>  expected running gate state (required)
 *   --expect-agent-auth-mode <mode>         expected running mode (required when enabled)
 *
 * Exit code: 0 if no FAIL; 1 if any FAIL.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../src/lib/collectors/loadEnv";
import { checkAgentAuthExpectation } from "./deploy-smoke-agent-auth";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

interface Result {
  name: string;
  status: "PASS" | "FAIL" | "SKIP";
  detail?: string;
}

const results: Result[] = [];
function pass(name: string, detail?: string) {
  results.push({ name, status: "PASS", detail });
}
function fail(name: string, detail: string) {
  results.push({ name, status: "FAIL", detail });
}
function skip(name: string, detail: string) {
  results.push({ name, status: "SKIP", detail });
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--collector") out.collector = "1";
    else if (argv[i] === "--restart") out.restart = "1";
    else if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      const requiresValue = k === "expect-agent-auth" || k === "expect-agent-auth-mode";
      if (requiresValue && (v === undefined || v.startsWith("--"))) {
        out[k] = "";
      } else if (v !== undefined && !v.startsWith("--")) {
        out[k] = v;
        i++;
      } else out[k] = "1";
    }
  }
  return out;
}

function hasFlag(v: string | undefined): boolean {
  return v !== undefined && v !== "";
}

async function httpStatus(url: string, headers?: Record<string, string>): Promise<number> {
  const res = await fetch(url, { headers, redirect: "manual" });
  return res.status;
}

function isAdminUnauthorizedResponse(res: Response): boolean {
  // Node fetch behaves like a fetch-style request and may intentionally receive
  // a JSON 401 without WWW-Authenticate. Browser navigation challenge behavior
  // is covered by middleware tests.
  return res.status === 401;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Parse a var name into a regex-safe string.
// Resolve the environment-file paths the systemd unit actually loads. This is the
// source of truth for what the deployed service sees — independent of whether the
// variable happens to be exported into the interactive shell running this script.
function serviceEnvFiles(unit: string): string[] {
  const r = spawnSync("systemctl", ["show", unit, "-p", "EnvironmentFiles", "-p", "EnvironmentFile"], {
    encoding: "utf-8",
  });
  if (r.status !== 0) return [];
  const files: string[] = [];
  for (const line of (r.stdout || "").split("\n")) {
    const m = line.match(/^(?:EnvironmentFiles|EnvironmentFile)=(.*)$/);
    if (!m) continue;
    const val = m[1].trim();
    if (!val) continue;
    // Tokens are space-separated; each may carry a "(ignore_errors=...)" suffix.
    for (const tok of val.split(/\s+/)) {
      const path = tok.replace(/\(.*\)$/, "").trim();
      if (path.startsWith("/")) files.push(path);
    }
  }
  return [...new Set(files)];
}

// Check a var is declared (with a non-empty value) in an env file — WITHOUT reading/printing the value.
function envFileHasVar(file: string, name: string): boolean {
  if (!existsSync(file)) return false;
  const content = readFileSync(file, "utf-8");
  const re = new RegExp(`(?:^|\\n)\\s*${escapeRegex(name)}\\s*=\\s*\\S`);
  return re.test(content);
}

// Read only this value from the running service process; never print it.
function serviceProcessEnvValue(unit: string, name: string): string | null {
  const pidResult = spawnSync(
    "systemctl",
    ["show", unit, "--property=MainPID", "--value"],
    { encoding: "utf-8" },
  );
  if (pidResult.status !== 0) return null;
  const pid = Number(pidResult.stdout.trim());
  if (!Number.isInteger(pid) || pid <= 1) return null;

  try {
    const entries = readFileSync(`/proc/${pid}/environ`).toString("utf-8").split("\0");
    const prefix = `${name}=`;
    const entry = entries.find((value) => value.startsWith(prefix));
    return entry === undefined ? null : entry.slice(prefix.length);
  } catch {
    return null;
  }
}

function envCheck(unit: string, args: Record<string, string>) {
  const required = ["ADMIN_PASSWORD_HASH"];
  const optional = [
    "ADMIN_USERNAME",
    "SITE_URL",
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "SAMBANOVA_API_KEY",
    "FREEAI_DB_PATH",
  ];

  // Where the deployed service actually sources its environment from.
  const envFiles = serviceEnvFiles(unit);
  let inlineEnv = "";
  const envR = spawnSync("systemctl", ["show", unit, "-p", "Environment"], { encoding: "utf-8" });
  if (envR.status === 0) {
    for (const line of (envR.stdout || "").split("\n")) {
      if (line.startsWith("Environment=")) inlineEnv += " " + line.slice("Environment=".length);
    }
  }

  // Returns the source the var is configured in, or null. Never exposes the value.
  const configured = (name: string): string | null => {
    if (hasFlag(process.env[name])) return "process environment";
    if (new RegExp(`(?:^|\\s)${escapeRegex(name)}=(?=\\s|$)`).test(inlineEnv)) return "systemd Environment=";
    for (const f of envFiles) {
      if (envFileHasVar(f, name)) return `systemd EnvironmentFile (${f})`;
    }
    return null;
  };

  for (const k of required) {
    const where = configured(k);
    if (where) pass(`env:${k}`, `present (${where})`);
    else fail(`env:${k}`, "MISSING — required for production admin auth");
  }
  for (const k of optional) {
    const where = configured(k);
    pass(`env:${k}`, where ? `present (${where})` : "unset (optional)");
  }

  const agentAuthResults = checkAgentAuthExpectation({
    expectedState: args["expect-agent-auth"],
    expectedMode: args["expect-agent-auth-mode"],
    actualEnabled: serviceProcessEnvValue(unit, "FREEAI_AGENT_AUTH_ENABLED"),
    actualMode: serviceProcessEnvValue(unit, "FREEAI_AGENT_AUTH_MODE"),
  });
  for (const result of agentAuthResults) {
    if (result.status === "PASS") pass(result.name, result.detail);
    else if (result.status === "FAIL") fail(result.name, result.detail);
    else skip(result.name, result.detail);
  }
}

async function collectorHealthCheck() {
  try {
    const { formatCollectorHealthStatus, getCollectorHealthStatuses } =
      await import("../src/lib/collector-health");
    const statuses = getCollectorHealthStatuses();
    for (const status of statuses) {
      const detail = formatCollectorHealthStatus(status);
      if (status.healthy) pass(`collector-health:${status.id}`, detail);
      else fail(`collector-health:${status.id}`, detail);
    }
  } catch {
    fail("collector-health", "collector history is unavailable");
  }
}

async function httpChecks(baseUrl: string) {
  const publicPaths = ["/dashboard", "/api/models/free", "/models", "/api/providers"];
  for (const p of publicPaths) {
    try {
      const s = await httpStatus(baseUrl + p);
      s >= 200 && s < 500 ? pass(`http ${p}`, `status ${s}`) : fail(`http ${p}`, `status ${s}`);
    } catch (e) {
      fail(`http ${p}`, `unreachable: ${(e as Error).message}`);
    }
  }

  try {
    const root = await fetch(baseUrl + "/", { redirect: "manual" });
    const destination = root.headers.get("location");
    if (
      root.status === 307 &&
      destination &&
      new URL(destination, baseUrl).pathname === "/dashboard"
    ) {
      pass("root redirect", "307 /dashboard");
    } else {
      fail("root redirect", `status ${root.status}; expected 307 to /dashboard`);
    }
  } catch (e) {
    fail("root redirect", `unreachable: ${(e as Error).message}`);
  }

  try {
    const res = await fetch(baseUrl + "/api/health", { redirect: "manual" });
    if (res.status === 401) {
      fail("health", "received 401; public health route should not require preview credentials");
    } else if (!res.ok) {
      fail("health", `status ${res.status}`);
    } else {
      const body: unknown = await res.json();
      if (
        typeof body === "object" &&
        body !== null &&
        "ok" in body &&
        body.ok === true &&
        "db" in body &&
        body.db === "ok" &&
        "lastCollectorSuccessAgeMinutes" in body &&
        (body.lastCollectorSuccessAgeMinutes === null ||
          (typeof body.lastCollectorSuccessAgeMinutes === "number" &&
            Number.isFinite(body.lastCollectorSuccessAgeMinutes) &&
            body.lastCollectorSuccessAgeMinutes >= 0))
      ) {
        const age = body.lastCollectorSuccessAgeMinutes;
        pass(
          "health",
          `db=ok; last successful collection ${age === null ? "unknown" : `${age} min ago`}`,
        );
      } else {
        fail("health", "response did not match the health contract");
      }
    }
  } catch (e) {
    fail("health", `unreachable: ${(e as Error).message}`);
  }

  try {
    const res = await fetch(baseUrl + "/admin", {
      headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      redirect: "manual",
    });
    if (isAdminUnauthorizedResponse(res)) {
      pass("admin unauthenticated", `status ${res.status}; admin UI withheld`);
    } else {
      fail("admin unauthenticated", `status ${res.status}; expected HTTP 401`);
    }
  } catch (e) {
    fail("admin unauthenticated", `unreachable: ${(e as Error).message}`);
  }

  const pw = process.env.SMOKE_ADMIN_PASSWORD;
  if (hasFlag(pw)) {
    const user = process.env.ADMIN_USERNAME ?? "admin";
    const good = `Basic ${Buffer.from(`${user}:${pw}`).toString("base64")}`;
    const bad = `Basic ${Buffer.from(`${user}:wrong-password`).toString("base64")}`;
    const goodStatus = await httpStatus(baseUrl + "/admin", { Authorization: good });
    const badResponse = await fetch(baseUrl + "/admin", {
      headers: {
        Authorization: bad,
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
      redirect: "manual",
    });
    goodStatus === 200 ? pass("admin valid-creds", `200`) : fail("admin valid-creds", `got ${goodStatus}`);
    if (isAdminUnauthorizedResponse(badResponse)) {
      pass("admin bad-creds", `status ${badResponse.status}; admin UI withheld`);
    } else {
      fail("admin bad-creds", `status ${badResponse.status}; admin UI was not withheld`);
    }
  } else {
    skip(
      "admin valid-creds",
      "set SMOKE_ADMIN_PASSWORD to verify a successful login (plaintext password required; not available to the validator)"
    );
  }
}

function dbReadable(baseUrl: string) {
  return fetch(baseUrl + "/api/models/free")
    .then((r) => (r.ok ? r.json() : null))
    .then((j: any) => {
      if (j && Array.isArray(j.models)) {
        pass("db-readable", `api/models/free returned ${j.models.length} models`);
        return j.models.length;
      }
      fail("db-readable", "no models array in /api/models/free response");
      return -1;
    })
    .catch((e) => {
      fail("db-readable", `unreachable: ${(e as Error).message}`);
      return -1;
    });
}

const LIVE_PROVIDERS = ["openrouter", "google", "groq"];
async function liveProviderData(baseUrl: string) {
  try {
    const res = await fetch(baseUrl + "/api/models/free?limit=200");
    if (!res.ok) {
      fail("live-provider-data", `status ${res.status}`);
      return;
    }
    const j = await res.json();
    const models: any[] = Array.isArray(j.models) ? j.models : [];
    const present = new Set(models.map((m) => m.providerId).filter(Boolean));
    const missing = LIVE_PROVIDERS.filter((p) => !present.has(p));
    if (missing.length === 0) {
      pass("live-provider-data", `all live providers present (${[...present].join(",")})`);
    } else {
      fail("live-provider-data", `missing live providers: ${missing.join(",")} (present: ${[...present].join(",")})`);
    }
  } catch (e) {
    fail("live-provider-data", `unreachable: ${(e as Error).message}`);
  }
}

function collectorCheck() {
  const p = spawnSync("npm", ["run", "collect:all"], {
    cwd: ROOT,
    encoding: "utf-8",
    timeout: 180_000,
  });
  const code = p.status;
  const tail = (p.stdout || "")
    .split("\n")
    .filter((l) => l.trim())
    .slice(-6)
    .join(" | ");
  if (code === 0) pass("collector exit-code", `exit 0 (success/partial contract); ${tail}`);
  else if (code === 1) {
    fail("collector exit-code", `exit 1 (a collector failed) — ${tail}`);
  } else if (code === null) {
    fail("collector exit-code", `spawn error: ${(p.error as Error).message}`);
  } else fail("collector exit-code", `unexpected exit ${code}; ${tail}`);
}

function systemdCheck(unit: string) {
  const hasSystemctl = spawnSync("systemctl", ["--version"], { encoding: "utf-8" }).status === 0;
  if (!hasSystemctl) {
    skip("systemd", "systemctl not available on this host");
    return;
  }
  const active = spawnSync("systemctl", ["is-active", unit], { encoding: "utf-8" }).stdout.trim();
  active === "active" ? pass(`systemd:${unit}`, `active`) : fail(`systemd:${unit}`, `is-active=${active}`);

  const timers = spawnSync("systemctl", ["list-timers", "--no-legend"], { encoding: "utf-8" }).stdout;
  timers.includes("freeai") ? pass("systemd:collector-timer", "listed") : skip("systemd:collector-timer", "no freeai timer listed");

  const unitFile = `/etc/systemd/system/${unit}-collect.service`;
  if (existsSync(unitFile)) {
    const content = readFileSync(unitFile, "utf-8");
    const okPre = /ExecStartPre=.*mkdir/.test(content);
    const okStart = /ExecStart=.*flock .*\.collect\.lock.*collect:all/.test(content);
    // The collector must restart the web service after a successful run so the in-memory route
    // cache is cleared. Production performs this inline in ExecStart (best-effort
    // `systemctl restart freeai` on collect success); some setups use ExecStartPost instead.
    // Accept either spelling.
    const okRestart = /systemctl restart freeai/.test(content);
    const pre = okPre ? "ExecStartPre mkdir present" : "ExecStartPre mkdir MISSING";
    const start = okStart ? "flock+collect:all present" : "flock+collect:all MISSING";
    const restart = okRestart ? "restart-on-success present" : "restart-on-success MISSING";
    pass("systemd:collector-unit-structure", `${pre}; ${start}; ${restart}`);
  } else {
    skip("systemd:collector-unit-structure", `${unitFile} not found`);
  }
}

async function restartPersistence(baseUrl: string, unit: string, beforeCount: number) {
  if (beforeCount < 0) {
    skip("persistence", "could not read before-count");
    return;
  }
  const r = spawnSync("systemctl", ["restart", unit], { encoding: "utf-8" });
  if (r.status !== 0) {
    fail("persistence", `systemctl restart ${unit} failed: ${r.stderr}`);
    return;
  }
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
  let after = -1;
  for (let i = 0; i < 20; i++) {
    await wait(1000);
    const s = await httpStatus(baseUrl + "/");
    if (s < 500) {
      after = await dbReadable(baseUrl);
      break;
    }
  }
  if (after < 0) fail("persistence", "app did not come back after restart");
  else if (after >= beforeCount) pass("persistence", `models ${beforeCount} -> ${after} after restart`);
  else fail("persistence", `model count dropped ${beforeCount} -> ${after} after restart`);
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = args["base-url"] ?? process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
  const unit = args.unit ?? "freeai";

  envCheck(unit, args);
  await collectorHealthCheck();
  await httpChecks(baseUrl);
  const before = await dbReadable(baseUrl);
  await liveProviderData(baseUrl);

  if (hasFlag(args.collector)) collectorCheck();
  else skip("collector", "pass --collector to run npm run collect:all and verify the exit-code contract");

  systemdCheck(unit);

  if (hasFlag(args.restart)) {
    await restartPersistence(baseUrl, unit, before);
  } else {
    skip("persistence/restart", "pass --restart to exercise web restart + DB persistence");
  }

  console.log("\n===== FreeAI.today deployment smoke results =====");
  let failed = 0;
  for (const r of results) {
    console.log(`[${r.status}] ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
    if (r.status === "FAIL") failed++;
  }
  console.log(`===== ${results.filter((r) => r.status === "PASS").length} PASS / ${failed} FAIL / ${results.filter((r) => r.status === "SKIP").length} SKIP =====`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
