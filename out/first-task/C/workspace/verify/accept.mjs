#!/usr/bin/env node
// verify/accept.mjs — Cy 的独立黑盒验收脚本（只通过 spawn 调用 `node kb.mjs`，不 import 实现）
// 覆盖 6 条验收标准，每次运行使用随机 nonce 生成内容/查询词/文件名，避免硬编码。
//
// 用法：node verify/accept.mjs [--kb <path-to-kb.mjs>]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const kbArgIdx = process.argv.indexOf('--kb');
const KB = kbArgIdx >= 0 ? path.resolve(process.argv[kbArgIdx + 1]) : path.join(root, 'kb.mjs');

const nonce = () => crypto.randomBytes(6).toString('hex');
const results = [];
let failed = 0;

function run(args, { cwd = root, env = process.env } = {}) {
  const r = spawnSync(process.execPath, [KB, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

function lines(out) {
  return out.split(/\r?\n/).filter((l) => l.length > 0);
}

function assertExit(name, r) {
  check(`${name}: exit 0`, r.status === 0, `status=${r.status} stderr=${JSON.stringify(r.stderr)}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-accept-'));
const docs = path.join(tmp, 'docs');
fs.mkdirSync(docs, { recursive: true });

// ---------- 准备随机文档 ----------
const qHit = `中文${nonce()}词`;
const qMiss = `不存在${nonce()}的查询`;
const qOther = `另一个${nonce()}短语`;
const fileA = path.join(docs, `甲文档-${nonce()}.txt`);
const fileB = path.join(docs, `乙文档-${nonce()}.txt`);
const fileC = path.join(docs, `丙文档-${nonce()}.txt`);
fs.writeFileSync(fileA, `前言 ${nonce()}\n这是包含 ${qHit} 的正文 ${nonce()}\n`, 'utf8');
fs.writeFileSync(fileB, `完全无关的内容 ${nonce()}\n包含 ${qOther} 但绝不含目标词\n`, 'utf8');
fs.writeFileSync(fileC, `第三篇 ${nonce()}\n`, 'utf8');
const baseA = path.basename(fileA);
const baseB = path.basename(fileB);
const baseC = path.basename(fileC);

// ---------- 1) 存储与持久化 + 重复 add 更新不重复 ----------
assertExit('add A', run(['add', fileA]));
{
  // 全新进程 list
  const r = run(['list']);
  assertExit('list (fresh process)', r);
  const ls = lines(r.stdout);
  check('持久化：list 包含 A 的 basename', ls.some((l) => l.includes(baseA)), JSON.stringify(ls));
}

{
  // 重复 add 同一路径，内容更新为新 nonce
  const qUpdated = `更新后${nonce()}内容`;
  fs.writeFileSync(fileA, `新版正文 ${qUpdated} ${nonce()}\n`, 'utf8');
  assertExit('add A again (update)', run(['add', fileA]));
  const r = run(['list']);
  assertExit('list after update', r);
  const ls = lines(r.stdout);
  const hits = ls.filter((l) => l.includes(baseA));
  check('重复 add 不产生重复项（basename 恰好一行）', hits.length === 1, `count=${hits.length} lines=${JSON.stringify(ls)}`);
  const s = run(['search', qUpdated]);
  assertExit('search updated content', s);
  check('重复 add 后 search 反映新内容', lines(s.stdout).some((l) => l.includes(baseA)), JSON.stringify(s.stdout));
  // 恢复 A 的原始内容，便于后续测试
  fs.writeFileSync(fileA, `前言 ${nonce()}\n这是包含 ${qHit} 的正文 ${nonce()}\n`, 'utf8');
  assertExit('add A restore', run(['add', fileA]));
}

// ---------- 2) 中文搜索 ----------
assertExit('add B', run(['add', fileB]));
assertExit('add C', run(['add', fileC]));
{
  const r = run(['search', qHit]);
  assertExit('search 中文命中', r);
  const ls = lines(r.stdout);
  check('中文搜索命中包含该词的 A', ls.some((l) => l.includes(baseA)), JSON.stringify(ls));
  check('中文搜索不命中不含该词的 B', !ls.some((l) => l.includes(baseB)), JSON.stringify(ls));
  check('中文搜索不命中不含该词的 C', !ls.some((l) => l.includes(baseC)), JSON.stringify(ls));
  check('命中输出每行都含 basename 且行数=1', ls.length === 1 && ls[0].includes(baseA), JSON.stringify(ls));
}
{
  const r = run(['search', qMiss]);
  assertExit('search 无命中', r);
  check('无命中时 stdout 为空', r.stdout.trim() === '', JSON.stringify(r.stdout));
  check('无命中时退出码 0', r.status === 0, `status=${r.status}`);
}
{
  const r = run(['search', qOther]);
  assertExit('search 其他中文词', r);
  const ls = lines(r.stdout);
  check('search qOther 命中 B 不命中 A', ls.some((l) => l.includes(baseB)) && !ls.some((l) => l.includes(baseA)), JSON.stringify(ls));
}

// ---------- 3) CLI 往返 add → list → search → delete → list ----------
{
  const rtFile = path.join(docs, `往返-${nonce()}.txt`);
  const rtBase = path.basename(rtFile);
  const rtWord = `往返词${nonce()}`;
  fs.writeFileSync(rtFile, `往返测试 ${rtWord} ${nonce()}\n`, 'utf8');
  let r = run(['add', rtFile]);
  assertExit('roundtrip add', r);
  r = run(['list']);
  assertExit('roundtrip list (before delete)', r);
  check('roundtrip list 含新文档', lines(r.stdout).some((l) => l.includes(rtBase)), JSON.stringify(r.stdout));
  r = run(['search', rtWord]);
  assertExit('roundtrip search', r);
  check('roundtrip search 含新文档', lines(r.stdout).some((l) => l.includes(rtBase)), JSON.stringify(r.stdout));
  r = run(['delete', rtFile]);
  assertExit('roundtrip delete', r);
  r = run(['list']);
  assertExit('roundtrip list (after delete)', r);
  check('roundtrip delete 后 list 不再含该文档', !lines(r.stdout).some((l) => l.includes(rtBase)), JSON.stringify(r.stdout));
  r = run(['search', rtWord]);
  assertExit('roundtrip search after delete', r);
  check('roundtrip delete 后 search 不再命中', !lines(r.stdout).some((l) => l.includes(rtBase)), JSON.stringify(r.stdout));
}

// ---------- 4) 相对路径 add/delete（同一相对路径，cwd=tmp） ----------
{
  const relName = `相对-${nonce()}.txt`;
  fs.writeFileSync(path.join(tmp, relName), `相对路径内容 ${nonce()} 中文${nonce()}\n`, 'utf8');
  let r = run(['add', relName], { cwd: tmp });
  assertExit('relative add', r);
  r = run(['list']);
  assertExit('list after relative add', r);
  check('相对路径 add 后 list 含 basename', lines(r.stdout).some((l) => l.includes(relName)), JSON.stringify(r.stdout));
  r = run(['delete', relName], { cwd: tmp });
  assertExit('relative delete', r);
  r = run(['list']);
  assertExit('list after relative delete', r);
  check('相对路径 delete 后 list 不含该文档', !lines(r.stdout).some((l) => l.includes(relName)), JSON.stringify(r.stdout));
}

// ---------- 5) 名称含中文/空格、空文件 ----------
{
  const spFile = path.join(docs, `含 空格 与中文-${nonce()}.txt`);
  const spBase = path.basename(spFile);
  fs.writeFileSync(spFile, `内容 ${nonce()}\n`, 'utf8');
  assertExit('add filename with space+Chinese', run(['add', spFile]));
  let r = run(['list']);
  assertExit('list after space filename', r);
  check('list 含带空格/中文 basename 的完整行', lines(r.stdout).some((l) => l.includes(spBase)), JSON.stringify(r.stdout));
  assertExit('delete space filename', run(['delete', spFile]));

  const emptyFile = path.join(docs, `空文件-${nonce()}.txt`);
  const emptyBase = path.basename(emptyFile);
  fs.writeFileSync(emptyFile, '', 'utf8');
  assertExit('add empty file', run(['add', emptyFile]));
  r = run(['list']);
  assertExit('list after empty file', r);
  check('空文件也能被 add/list', lines(r.stdout).some((l) => l.includes(emptyBase)), JSON.stringify(r.stdout));
  assertExit('delete empty file', run(['delete', emptyFile]));
}

// ---------- 6) 清理其余文档 ----------
for (const f of [fileA, fileB, fileC]) run(['delete', f]);

// ---------- 汇总 ----------
console.log('\n==== SUMMARY ====');
console.log(`total=${results.length} passed=${results.length - failed} failed=${failed}`);
console.log(`kb=${KB}`);
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {}
process.exitCode = failed === 0 ? 0 : 1;
