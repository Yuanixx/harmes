// Orchestrates the real-host, NO-MODEL preflight:
//   1. isolated config/data/state/cache dirs + local OpenAI-compatible stub (no real model)
//   2. real `opencode serve` with the local Harmes plugin
//   3. verify.mjs  — plugin active, 14 team_* tools exposed, closure flow, lifecycle, rejections
//   4. stop + restart the host on the same data dir
//   5. persist.mjs — team state and synthetic deliveries survived the restart
//   6. teardown
//
// Usage:  node tools/preflight-stub/run.mjs
// Env:    OPENCODE_BIN (default: desktop opencode-cli.exe), STUB_PORT (4199), HOST_PORT (4198),
//         HARMES_EVIDENCE_DIR, HARMES_KEEP_TEMP=1 to keep the temp dir.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "../..")
const PLUGIN = path.join(REPO, "plugin")
const OPENCODE_BIN =
  process.env.OPENCODE_BIN || "C:/Users/faker/AppData/Local/Programs/ai.opencode.desktop/opencode-cli.exe"
const STUB_PORT = Number(process.env.STUB_PORT || 4199)
const HOST_PORT = Number(process.env.HOST_PORT || 4198)
const PASSWORD = process.env.HARMES_PASS || "stub-pass"
const EVIDENCE_DIR = path.resolve(process.env.HARMES_EVIDENCE_DIR || path.join(REPO, "out/first-task/C/preflight-stub-closure"))
const KEEP_TEMP = process.env.HARMES_KEEP_TEMP === "1"
const BASE = `http://127.0.0.1:${HOST_PORT}`
const AUTH = "Basic " + Buffer.from("opencode:" + PASSWORD).toString("base64")

if (!fs.existsSync(OPENCODE_BIN)) {
  console.error(`opencode CLI not found at ${OPENCODE_BIN}; set OPENCODE_BIN`)
  process.exit(1)
}
fs.mkdirSync(EVIDENCE_DIR, { recursive: true })

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "harmes-preflight-"))
const configDir = path.join(tempRoot, "config")
const dataDir = path.join(tempRoot, "data")
const stateDir = path.join(tempRoot, "state")
const cacheDir = path.join(tempRoot, "cache")
const workDir = path.join(tempRoot, "work")
for (const dir of [configDir, dataDir, stateDir, cacheDir, workDir]) fs.mkdirSync(dir, { recursive: true })

// Skills: real OpenCode v2.7.0 discovers <configDir>/skills/<name>/SKILL.md (global) and
// <workdir>/.opencode/skills/<name>/SKILL.md (project). Put one skill in each so the preflight
// verifies both discovery paths without touching the user's real config.
const copySkill = (name, destRoot) => {
  const from = path.join(REPO, "skills", name, "SKILL.md")
  const to = path.join(destRoot, name, "SKILL.md")
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
}
copySkill("harmes", path.join(configDir, "skills"))
copySkill("team-collaboration", path.join(workDir, ".opencode", "skills"))

fs.writeFileSync(
  path.join(configDir, "opencode.json"),
  JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      plugins: [pathToFileURL(PLUGIN).href],
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: {
        build: { model: "stub/stub-model" },
        title: { model: "stub/stub-model" },
      },
      providers: {
        stub: {
          name: "Local Stub (no model)",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${STUB_PORT}/v1` },
          models: {
            "stub-model": {
              name: "Stub Model (no real LLM)",
              settings: { apiKey: "stub-key-not-a-secret" },
              limit: { context: 32000, output: 4096 },
              capabilities: { tools: true, input: ["text"], output: ["text"] },
            },
          },
        },
      },
    },
    null,
    2,
  ),
  "utf8",
)

const stubLog = path.join(EVIDENCE_DIR, "stub-requests.log")
fs.writeFileSync(stubLog, "", "utf8")
const hostLog = path.join(EVIDENCE_DIR, "host-server.log")
fs.writeFileSync(hostLog, "", "utf8")
const appendHostLog = (chunk) => fs.appendFileSync(hostLog, chunk)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(fn, label, timeoutMs = 60000, intervalMs = 300) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn()
      if (value) return value
    } catch {
      // not ready yet
    }
    await sleep(intervalMs)
  }
  throw new Error(`timeout waiting for ${label}`)
}

const stub = spawn(process.execPath, [path.join(HERE, "stub-server.mjs")], {
  env: { ...process.env, STUB_PORT: String(STUB_PORT), STUB_LOG: stubLog },
  stdio: ["ignore", "pipe", "pipe"],
})
stub.stderr.on("data", (chunk) => process.stderr.write(`[stub] ${chunk}`))

const hostEnv = {
  ...process.env,
  OPENCODE_CONFIG_DIR: configDir,
  XDG_DATA_HOME: dataDir,
  XDG_STATE_HOME: stateDir,
  XDG_CACHE_HOME: cacheDir,
  OPENCODE_SERVER_PASSWORD: PASSWORD,
}
let host

function startHost() {
  host = spawn(OPENCODE_BIN, ["serve", "--hostname", "127.0.0.1", "--port", String(HOST_PORT)], {
    cwd: workDir,
    env: hostEnv,
    stdio: ["ignore", "pipe", "pipe"],
  })
  host.stdout.on("data", appendHostLog)
  host.stderr.on("data", appendHostLog)
}

async function waitHostReady() {
  await waitFor(
    async () => {
      const res = await fetch(BASE + "/api/plugin", { headers: { authorization: AUTH } })
      if (!res.ok) return false
      const json = await res.json()
      const list = Array.isArray(json) ? json : (json.data ?? [])
      return list.some((entry) => entry.id === "harmes.team" && entry.state?.status === "active")
    },
    "real host + harmes.team plugin active",
    60000,
  )
}

function stopHost() {
  return new Promise((resolve) => {
    if (!host || host.exitCode !== null) return resolve()
    const timer = setTimeout(() => {
      try {
        host.kill("SIGKILL")
      } catch {}
      resolve()
    }, 5000)
    host.once("exit", () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      host.kill()
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

function runScript(script, extraEnv) {
  const result = spawnSync(process.execPath, [path.join(HERE, script)], {
    cwd: REPO,
    env: { ...process.env, HARMES_BASE: BASE, HARMES_PASS: PASSWORD, HARMES_EVIDENCE_DIR: EVIDENCE_DIR, ...extraEnv },
    stdio: "inherit",
  })
  return result.status === 0
}

let ok = false
let exitCode = 1
try {
  await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${STUB_PORT}/v1/models`)
      return res.ok
    },
    "stub server",
    15000,
  )
  startHost()
  await waitHostReady()
  console.log(`\n=== verify (real host, no model) ===`)
  const verified = runScript("verify.mjs", { HARMES_STUB_LOG: stubLog })

  console.log(`\n=== restart host (same data dir) ===`)
  await stopHost()
  startHost()
  await waitHostReady()
  const persisted = runScript("persist.mjs", {})

  ok = verified && persisted
  exitCode = ok ? 0 : 1
} catch (error) {
  console.error(`preflight orchestration failed: ${String(error)}`)
  try {
    const tail = fs.readFileSync(hostLog, "utf8").slice(-2000)
    console.error(`--- host log tail ---\n${tail}`)
  } catch {}
} finally {
  await stopHost()
  try {
    stub.kill()
  } catch {}
  if (!KEEP_TEMP) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {}
  } else {
    console.log(`kept temp dir: ${tempRoot}`)
  }
}

console.log(`\n${ok ? "REAL_HOST_PREFLIGHT_OK" : "REAL_HOST_PREFLIGHT_FAILED"} · evidence: ${EVIDENCE_DIR}`)
process.exit(exitCode)
