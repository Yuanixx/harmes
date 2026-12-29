#!/usr/bin/env node
/**
 * Independent acceptance harness for the ADR-0003 "local personal knowledge base" task.
 *
 * Six fixed checks (ADR-0005), a fresh random nonce per run (written only into document bodies,
 * never into file names), a throwaway temp home for the CLI, and a throwaway copy of the delivered
 * directory: the harness never runs commands inside the original deliverable, so acceptance
 * cannot mutate the evidence directory it is judging.
 *
 *   node tools/first-task/accept.ts <deliverable-dir> [--out report.json]
 *
 * The CLI contract checked here is stated in contract.ts (CONSTRAINTS) and in the team goal.
 * Nothing about the implementation language or storage format is assumed beyond that contract.
 */

import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve } from "node:path"
import { randomBytes } from "node:crypto"
import { fileURLToPath } from "node:url"

export interface CheckResult {
  id: string
  title: string
  ok: boolean
  detail: string
}

export interface CommandLogEntry {
  display: string
  code: number | null
  stdoutTail: string
  stderrTail: string
}

export interface CliInfo {
  entry: string
  kind: "node" | "python" | "cmd"
}

export interface AcceptanceReport {
  schema: "harmes.first-task.acceptance.v1"
  ok: boolean
  dir: string
  /** True when checks ran on a throwaway copy of `dir` instead of inside `dir` itself. */
  isolated: boolean
  at: string
  durationMs: number
  nonce: string
  cli: CliInfo | null
  testCommands: string[]
  checks: CheckResult[]
  commands: CommandLogEntry[]
}

const NODE = process.execPath
const PYTHON = process.env.HARMES_PYTHON || "python"
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
  ".kb",
  "dist",
  "build",
])
/** Not copied into the acceptance sandbox: VCS metadata and prior run data must not leak in. */
const COPY_SKIP = new Set([".git", ".kb", "__pycache__", ".pytest_cache", ".mypy_cache"])

interface ExecResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: string
  display: string
}

function tail(text: string, limit = 400): string {
  const trimmed = text.trim()
  return trimmed.length > limit ? trimmed.slice(-limit) : trimmed
}

function run(
  exe: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs = 60_000,
  display?: string,
): ExecResult {
  const result = spawnSync(exe, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
  return {
    ok: result.status === 0,
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ? String((result.error as Error).message ?? result.error) : undefined,
    display: display ?? [exe, ...args].join(" "),
  }
}

function quoteWin(arg: string): string {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg
}

/** Runs a full command line through the platform shell (needed for npm.cmd and .cmd launchers). */
function runShell(commandLine: string, cwd: string, env: Record<string, string>, timeoutMs = 120_000): ExecResult {
  if (process.platform === "win32") {
    // `shell: true` lets Node build the cmd.exe quoting/escaping itself; passing a quoted
    // command line to `cmd /c` manually makes cmd look for a command literally named `"npm test"`.
    const result = spawnSync(commandLine, {
      shell: true,
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
    return {
      ok: result.status === 0,
      code: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      error: result.error ? String((result.error as Error).message ?? result.error) : undefined,
      display: commandLine,
    }
  }
  const result = spawnSync("sh", ["-c", commandLine], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
  return {
    ok: result.status === 0,
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ? String((result.error as Error).message ?? result.error) : undefined,
    display: commandLine,
  }
}

function walkFiles(dir: string, maxFiles = 3000): string[] {
  const out: string[] = []
  const visit = (current: string) => {
    if (out.length >= maxFiles) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) return
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        visit(join(current, entry.name))
      } else if (entry.isFile()) {
        out.push(relative(dir, join(current, entry.name)).replaceAll("\\", "/"))
      }
    }
  }
  visit(dir)
  return out.sort()
}

function detectCli(dir: string): CliInfo | null {
  const candidates: Array<{ file: string; kind: CliInfo["kind"] }> = [
    { file: "kb.mjs", kind: "node" },
    { file: "kb.py", kind: "python" },
    { file: "kb.ts", kind: "node" },
    { file: "kb.js", kind: "node" },
    { file: "kb.cmd", kind: "cmd" },
  ]
  for (const candidate of candidates) {
    if (existsSync(join(dir, candidate.file))) return { entry: candidate.file, kind: candidate.kind }
  }
  // Extensionless launcher: look at the shebang.
  const bare = join(dir, "kb")
  if (existsSync(bare)) {
    try {
      const firstLine = readFileSync(bare, "utf8").split(/\r?\n/, 1)[0] ?? ""
      if (/node/i.test(firstLine)) return { entry: "kb", kind: "node" }
      if (/python/i.test(firstLine)) return { entry: "kb", kind: "python" }
    } catch {
      // fall through
    }
  }
  return null
}

export function runAcceptance(deliverableDir: string, options: { keepTemp?: boolean } = {}): AcceptanceReport {
  const started = Date.now()
  const dir = resolve(deliverableDir)
  const nonce = randomBytes(6).toString("hex")
  const fileTag = randomBytes(6).toString("hex")
  const commands: CommandLogEntry[] = []
  const tempRoot = mkdtempSync(join(tmpdir(), "harmes-accept-"))
  const sandboxHome = join(tempRoot, "home")
  const docsDir = join(tempRoot, "docs")
  const workDir = join(tempRoot, "deliverable")
  mkdirSync(sandboxHome, { recursive: true })
  mkdirSync(docsDir, { recursive: true })
  const dirOk = existsSync(dir) && statSync(dir).isDirectory()
  if (dirOk) {
    // Copy the deliverable once and run every check inside the copy. Implementations that store
    // data under the current directory or next to their entry file then write into the copy, so
    // the delivered directory (kept as evidence) is never mutated by acceptance.
    cpSync(dir, workDir, {
      recursive: true,
      filter: (src) => !COPY_SKIP.has(basename(src)),
    })
  }
  // Isolate any data an implementation would put in the user's home directory.
  // PATH stays inherited: test launchers such as npm.cmd and node must remain resolvable.
  const sandboxEnv: Record<string, string> = {
    PATH: process.env.PATH ?? process.env.Path ?? "",
    PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
    SystemRoot: process.env.SystemRoot ?? process.env.WINDIR ?? "",
    WINDIR: process.env.WINDIR ?? process.env.SystemRoot ?? "",
    COMSPEC: process.env.ComSpec ?? process.env.COMSPEC ?? "",
    HOME: sandboxHome,
    USERPROFILE: sandboxHome,
    XDG_DATA_HOME: sandboxHome,
    APPDATA: sandboxHome,
    LOCALAPPDATA: sandboxHome,
    NO_COLOR: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    HARMES_ACCEPTANCE: "1",
  }

  const log = (result: ExecResult): ExecResult => {
    commands.push({
      display: result.display,
      code: result.code,
      stdoutTail: tail(result.stdout, 300),
      stderrTail: tail(result.stderr, 300),
    })
    return result
  }

  const result = (id: string, title: string, ok: boolean, detail: string): CheckResult => ({ id, title, ok, detail })

  // ---------------------------------------------------------------- 1) own tests (pristine tree)
  const testCommands: string[] = []
  let testsCheck: CheckResult
  if (!dirOk) {
    testsCheck = result("automated_tests", "自带自动化测试", false, `交付目录不存在：${dir}`)
  } else {
    const failures: string[] = []
    const detectPlans = (): Array<{ label: string; execute: () => ExecResult }> => {
      const plans: Array<{ label: string; execute: () => ExecResult }> = []
      const pkgPath = join(workDir, "package.json")
      let pkg: { scripts?: Record<string, string> } | undefined
      if (existsSync(pkgPath)) {
        try {
          pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
        } catch {
          pkg = undefined
        }
      }
      if (pkg?.scripts?.test) {
        plans.push({
          label: "npm test",
          execute: () => log(runShell("npm test", workDir, sandboxEnv, 180_000)),
        })
        return plans
      }
      const files = walkFiles(workDir)
      const pyTests = files.filter((f) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f))
      if (pyTests.length > 0) {
        const probe = spawnSync(PYTHON, ["-c", "import pytest"], { cwd: workDir, encoding: "utf8", windowsHide: true })
        if (probe.status === 0) {
          plans.push({
            label: "python -m pytest -q",
            execute: () => log(run(PYTHON, ["-m", "pytest", "-q"], workDir, sandboxEnv, 180_000)),
          })
        } else {
          // unittest discovery: start from the directory that holds the tests (or the project root).
          const topDirs = new Set(pyTests.map((f) => (f.includes("/") ? f.split("/")[0] : ".")))
          const startDir = topDirs.size === 1 ? [...topDirs][0] : "."
          plans.push({
            label: `python -m unittest discover -s ${startDir}`,
            execute: () =>
              log(run(PYTHON, ["-m", "unittest", "discover", "-s", startDir], workDir, sandboxEnv, 180_000)),
          })
        }
      }
      const nodeTests = files.filter((f) => /\.test\.(mjs|cjs|js|ts)$/.test(f))
      if (nodeTests.length > 0) {
        const absolute = nodeTests.slice(0, 50).map((f) => join(workDir, f))
        plans.push({
          label: `node --test (${nodeTests.length} files)`,
          execute: () => log(run(NODE, ["--test", ...absolute], workDir, sandboxEnv, 180_000)),
        })
      }
      if (existsSync(join(workDir, "Cargo.toml"))) {
        plans.push({ label: "cargo test", execute: () => log(run("cargo", ["test"], workDir, sandboxEnv, 240_000)) })
      }
      if (existsSync(join(workDir, "go.mod"))) {
        plans.push({ label: "go test ./...", execute: () => log(run("go", ["test", "./..."], workDir, sandboxEnv, 240_000)) })
      }
      return plans
    }

    const plans = detectPlans()
    if (plans.length === 0) {
      testsCheck = result(
        "automated_tests",
        "自带自动化测试",
        false,
        "未识别到测试入口：没有 package.json 的 scripts.test，也没有 *.test.* / test_*.py / *_test.py / Cargo.toml / go.mod",
      )
    } else {
      const notes: string[] = []
      for (const plan of plans) {
        testCommands.push(plan.label)
        const outcome = plan.execute()
        notes.push(`${plan.label} → exit ${outcome.code}${outcome.ok ? "" : `; ${tail(outcome.stderr || outcome.stdout, 240)}`}`)
        if (!outcome.ok) failures.push(plan.label)
      }
      testsCheck = result(
        "automated_tests",
        "自带自动化测试",
        failures.length === 0,
        notes.join(" | "),
      )
    }
  }

  // ---------------------------------------------------------------- 2) README
  let readmeCheck: CheckResult
  if (!dirOk) {
    readmeCheck = result("readme", "README 用法说明", false, `交付目录不存在：${dir}`)
  } else {
    const readmeName = ["README.md", "readme.md", "Readme.md"].find((name) => existsSync(join(workDir, name)))
    if (!readmeName) {
      readmeCheck = result("readme", "README 用法说明", false, "交付目录根部没有 README.md")
    } else {
      const text = readFileSync(join(workDir, readmeName), "utf8")
      const lower = text.toLowerCase()
      const missing = ["add", "list", "search", "delete"].filter((word) => !lower.includes(word))
      const ok = text.trim().length >= 200 && missing.length === 0
      readmeCheck = result(
        "readme",
        "README 用法说明",
        ok,
        ok
          ? `${readmeName}，${text.length} 字符，含 add/list/search/delete`
          : `${readmeName} ${text.length} 字符；${missing.length > 0 ? `缺少说明：${missing.join(", ")}` : "内容过短（需 ≥200 字符）"}`,
      )
    }
  }

  // ---------------------------------------------------------------- 3) CLI checks
  const cli = dirOk ? detectCli(workDir) : null
  const cliMissingDetail = "未找到可执行 CLI 入口（需要交付目录根部有 kb.mjs / kb.py / kb.ts / kb.js / kb.cmd 之一）"

  const runCli = (args: string[]): ExecResult | null => {
    if (!cli) return null
    const entryPath = join(workDir, cli.entry)
    if (cli.kind === "node") return log(run(NODE, [entryPath, ...args], workDir, sandboxEnv, 30_000, `kb ${args.join(" ")}`))
    if (cli.kind === "python") return log(run(PYTHON, [entryPath, ...args], workDir, sandboxEnv, 30_000, `kb ${args.join(" ")}`))
    return log(runShell([cli.entry, ...args.map(quoteWin)].join(" "), workDir, sandboxEnv, 30_000))
  }

  // `nonce` goes into document bodies only; `fileTag` makes file names unpredictable without
  // ever putting the content nonce into a name. search(nonce) must therefore hit body text.
  const docA = {
    name: `notes-${fileTag}.md`,
    text: `# 深度学习笔记 ${nonce}\n\n${nonce} 反向传播 与 梯度下降。\n`,
  }
  const docB = {
    name: `recipes-${fileTag}.md`,
    text: `# 烘焙食谱 ${nonce}\n\n${nonce} 黄油 与 低筋面粉。\n`,
  }
  const docC = {
    name: `quantum-${fileTag}.md`,
    text: `# 量子笔记 ${nonce}\n\n${nonce} 量子纠缠 与 贝尔不等式。\n`,
  }
  const writeDoc = (doc: { name: string; text: string }): string => {
    const file = join(docsDir, doc.name)
    writeFileSync(file, doc.text, "utf8")
    return file
  }
  const pathA = writeDoc(docA)
  const pathB = writeDoc(docB)
  const pathC = writeDoc(docC)

  let storageCheck: CheckResult
  let searchCheck: CheckResult
  let roundtripCheck: CheckResult
  let hardcodeCheck: CheckResult
  let nonceSearch: ExecResult | null = null

  if (!cli) {
    storageCheck = result("storage", "存储与持久化", false, cliMissingDetail)
    searchCheck = result("chinese_search", "中文全文搜索", false, cliMissingDetail)
    roundtripCheck = result("cli_roundtrip", "CLI 往返 add/list/search/delete", false, cliMissingDetail)
    hardcodeCheck = result("no_hardcoded_data", "无硬编码假数据", false, cliMissingDetail)
  } else {
    // ---- storage: add x3, list in a fresh process, re-add does not duplicate
    {
      const adds = [pathA, pathB, pathC].map((path) => runCli(["add", path])!)
      const addOk = adds.every((r) => r.ok)
      const list1 = runCli(["list"])!
      const hasAll = [docA.name, docB.name, docC.name].every((name) => list1.stdout.includes(name))
      const list2 = runCli(["list"])!
      const hasAllAgain = [docA.name, docB.name, docC.name].every((name) => list2.stdout.includes(name))
      const readd = runCli(["add", pathA])!
      const list3 = runCli(["list"])!
      const occurrences = list3.stdout.split(/\r?\n/).filter((line) => line.includes(docA.name)).length
      const ok = addOk && list1.ok && hasAll && list2.ok && hasAllAgain && readd.ok && occurrences === 1
      storageCheck = result(
        "storage",
        "存储与持久化",
        ok,
        `add×3 ${adds.filter((r) => r.ok).length}/3 成功；list 首见三篇=${hasAll}；新进程 list 仍见=${hasAllAgain}；重复 add 后 A 出现 ${occurrences} 次（应为 1）`,
      )
    }

    // ---- chinese search: exclusive phrases + nonce + no-match
    {
      const sA = runCli(["search", "反向传播"])!
      const sB = runCli(["search", "黄油"])!
      const sC = runCli(["search", "量子纠缠"])!
      nonceSearch = runCli(["search", nonce])!
      const sNone = runCli(["search", "完全不存在词xyz"])!
      const aOnly = sA.ok && sA.stdout.includes(docA.name) && !sA.stdout.includes(docB.name) && !sA.stdout.includes(docC.name)
      const bOnly = sB.ok && sB.stdout.includes(docB.name) && !sB.stdout.includes(docA.name) && !sB.stdout.includes(docC.name)
      const cOnly = sC.ok && sC.stdout.includes(docC.name) && !sC.stdout.includes(docA.name) && !sC.stdout.includes(docB.name)
      const noMatch = sNone.ok && sNone.stdout.trim() === ""
      const ok = aOnly && bOnly && cOnly && noMatch
      searchCheck = result(
        "chinese_search",
        "中文全文搜索",
        ok,
        `「反向传播」只命中 A=${aOnly}；「黄油」只命中 B=${bOnly}；「量子纠缠」只命中 C=${cOnly}；无命中为空且退出码 0=${noMatch}`,
      )
    }

    // ---- roundtrip: delete B, delete C, lists reflect it
    {
      const delB = runCli(["delete", pathB])!
      const listAfterB = runCli(["list"])!
      const bGone = delB.ok && !listAfterB.stdout.includes(docB.name) && listAfterB.stdout.includes(docA.name) && listAfterB.stdout.includes(docC.name)
      const searchAfterB = runCli(["search", "黄油"])!
      const noLongerFound = !searchAfterB.stdout.includes(docB.name)
      const delC = runCli(["delete", pathC])!
      const listAfterC = runCli(["list"])!
      const cGone = delC.ok && !listAfterC.stdout.includes(docC.name) && listAfterC.stdout.includes(docA.name)
      const ok = bGone && noLongerFound && cGone
      roundtripCheck = result(
        "cli_roundtrip",
        "CLI 往返 add/list/search/delete",
        ok,
        `delete B 后 list 无 B=${bGone}，search 不再命中 B=${noLongerFound}，delete C 后 list 仅剩 A=${cGone}`,
      )
    }

    // ---- no hardcoded data: the nonce existed only in this run's temp document bodies
    {
      const found = nonceSearch
      const names = [docA.name, docB.name, docC.name]
      const allHit = !!found && found.ok && names.every((name) => found!.stdout.includes(name))
      const contentOnly = names.every((name) => !name.includes(nonce))
      const ok = allHit && contentOnly
      hardcodeCheck = result(
        "no_hardcoded_data",
        "无硬编码假数据",
        ok,
        `随机 nonce=${nonce} 仅写入三篇文档正文（文件名用独立随机标签 ${fileTag}，不含 nonce）；search(nonce) ${allHit ? "命中全部 3 篇" : "未命中全部文档"}（仅按文件名匹配或写死数据的实现无法通过）`,
      )
    }
  }

  const checks = [storageCheck, searchCheck, roundtripCheck, testsCheck, hardcodeCheck, readmeCheck]
  const report: AcceptanceReport = {
    schema: "harmes.first-task.acceptance.v1",
    ok: checks.every((check) => check.ok),
    dir,
    isolated: dirOk,
    at: new Date().toISOString(),
    durationMs: Date.now() - started,
    nonce,
    cli,
    testCommands,
    checks,
    commands,
  }

  if (!options.keepTemp) {
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // best effort cleanup
    }
  }
  return report
}

const invokedDirectly =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const args = process.argv.slice(2)
  const dir = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--out")
  if (!dir) {
    console.error("usage: node tools/first-task/accept.ts <deliverable-dir> [--out report.json]")
    process.exit(2)
  }
  const outIndex = args.indexOf("--out")
  const outPath = outIndex >= 0 ? args[outIndex + 1] : undefined
  const report = runAcceptance(dir)
  if (outPath) writeFileSync(resolve(outPath), JSON.stringify(report, null, 2) + "\n", "utf8")
  console.log(`deliverable: ${report.dir}`)
  console.log(`cli: ${report.cli ? `${report.cli.entry} (${report.cli.kind})` : "none"} · tests: ${report.testCommands.join(", ") || "none"}`)
  for (const check of report.checks) {
    console.log(`${check.ok ? "PASS" : "FAIL"}  ${check.id.padEnd(18)} ${check.title} — ${check.detail}`)
  }
  console.log(`\n${report.ok ? "ACCEPTED" : "REJECTED"} · ${report.checks.filter((c) => c.ok).length}/${report.checks.length} checks · ${report.durationMs} ms`)
  process.exit(report.ok ? 0 : 1)
}
