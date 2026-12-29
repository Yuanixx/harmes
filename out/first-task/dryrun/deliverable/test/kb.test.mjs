import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Rehearsal fixture tests: exercise add / list / search (Chinese) / delete against an isolated store.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const KB = join(ROOT, "kb.mjs")

function run(args, home) {
  return spawnSync(process.execPath, [KB, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, HARMES_KB_HOME: home },
  })
}

test("中文子串搜索命中包含它的文档，不命中不含它的文档", () => {
  const work = mkdtempSync(join(tmpdir(), "kb-test-"))
  try {
    const doc = join(work, "量子笔记.md")
    writeFileSync(doc, "量子纠缠是量子力学中的现象；本行还提到贝尔不等式。", "utf8")
    const other = join(work, "烘焙.md")
    writeFileSync(other, "黄油与低筋面粉。", "utf8")

    assert.equal(run(["add", doc], join(work, "store")).status, 0)
    assert.equal(run(["add", other], join(work, "store")).status, 0)

    const listed = run(["list"], join(work, "store"))
    assert.equal(listed.status, 0)
    assert.match(listed.stdout, /量子笔记\.md/)

    const hit = run(["search", "量子纠缠"], join(work, "store"))
    assert.equal(hit.status, 0)
    assert.match(hit.stdout, /量子笔记\.md/)
    assert.doesNotMatch(hit.stdout, /烘焙\.md/)

    const miss = run(["search", "不存在的词"], join(work, "store"))
    assert.equal(miss.status, 0)
    assert.equal(miss.stdout.trim(), "")
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test("重复 add 不产生重复项，delete 后不再出现在 list 和 search 中", () => {
  const work = mkdtempSync(join(tmpdir(), "kb-test-"))
  try {
    const doc = join(work, "notes.md")
    writeFileSync(doc, "反向传播与梯度下降", "utf8")
    const home = join(work, "store")
    assert.equal(run(["add", doc], home).status, 0)
    assert.equal(run(["add", doc], home).status, 0)
    const listed = run(["list"], home).stdout.trim().split(/\r?\n/).filter((line) => line.includes("notes.md"))
    assert.equal(listed.length, 1)

    assert.equal(run(["delete", doc], home).status, 0)
    assert.equal(run(["list"], home).stdout.trim(), "")
    assert.equal(run(["search", "反向传播"], home).stdout.trim(), "")
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
