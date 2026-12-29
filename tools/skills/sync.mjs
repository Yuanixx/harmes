// Sync Harmes Skill sources (skills/<name>/SKILL.md) into OpenCode discovery directories.
//
// Verified against real OpenCode v2.7.0 (GET /api/skill):
//   - project skills: <workdir>/.opencode/skills/<name>/SKILL.md   (also <workdir>/.claude/skills/...)
//   - global skills:  <configDir>/skills/<name>/SKILL.md           (default configDir: ~/.config/opencode)
// configDir/.opencode/skills is NOT scanned by the host.
//
// Usage:
//   node tools/skills/sync.mjs                 # repo .opencode/skills (project-local)
//   node tools/skills/sync.mjs --global        # also ~/.config/opencode/skills (or $OPENCODE_CONFIG_DIR/skills)
//   node tools/skills/sync.mjs --project <dir> # also <dir>/.opencode/skills
//   node tools/skills/sync.mjs --check         # verify destinations match the sources, write nothing
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "../..")
const SOURCE = path.join(REPO, "skills")

const args = process.argv.slice(2)
const check = args.includes("--check")
const global = args.includes("--global")
const projectIndex = args.indexOf("--project")
const projectDir = projectIndex >= 0 ? path.resolve(args[projectIndex + 1] ?? "") : ""

const configDir = process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), ".config", "opencode")
const targets = [{ label: "repo project", dir: path.join(REPO, ".opencode", "skills") }]
if (projectDir) targets.push({ label: `project ${projectDir}`, dir: path.join(projectDir, ".opencode", "skills") })
if (global) targets.push({ label: "global config", dir: path.join(configDir, "skills") })

const skills = fs
  .readdirSync(SOURCE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(SOURCE, entry.name, "SKILL.md")))
  .map((entry) => entry.name)
  .sort()

if (skills.length === 0) {
  console.error(`no skills found under ${SOURCE}`)
  process.exit(1)
}

let ok = true
for (const target of targets) {
  for (const name of skills) {
    const from = path.join(SOURCE, name, "SKILL.md")
    const to = path.join(target.dir, name, "SKILL.md")
    const content = fs.readFileSync(from, "utf8")
    if (check) {
      const current = fs.existsSync(to) ? fs.readFileSync(to, "utf8") : ""
      const same = current === content
      console.log(`${same ? "OK  " : "DIFF"} ${target.label}: ${to}`)
      if (!same) ok = false
      continue
    }
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.writeFileSync(to, content, "utf8")
    console.log(`SYNC ${target.label}: ${to}`)
  }
}

if (check && !ok) process.exit(1)
