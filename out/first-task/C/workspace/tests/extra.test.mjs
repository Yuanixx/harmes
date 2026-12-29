// tests/extra.test.mjs — Cy 的边界测试（独立文件；每个用例使用独立临时 KB_DATA_DIR，不污染交付目录）
// 运行：node --test tests/extra.test.mjs  或  npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KB = path.join(ROOT, 'kb.mjs');

const nonce = () => crypto.randomBytes(6).toString('hex');

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-extra-'));
  return { dir, env: { ...process.env, KB_DATA_DIR: path.join(dir, '.kb') } };
}

function run(args, { cwd = ROOT, env } = {}) {
  const r = spawnSync(process.execPath, [KB, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const lines = (s) => s.split(/\r?\n/).filter((l) => l.length > 0);

test('extra: 跨进程持久化，重复 add 同一路径为更新且不重复', () => {
  const { dir, env } = makeEnv();
  const f = path.join(dir, `文档-${nonce()}.txt`);
  const base = path.basename(f);
  const w1 = `初版${nonce()}`;
  const w2 = `新版${nonce()}`;
  fs.writeFileSync(f, `内容 ${w1}\n`, 'utf8');

  let r = run(['add', f], { env });
  assert.equal(r.status, 0, r.stderr);
  r = run(['list'], { env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lines(r.stdout).filter((l) => l.includes(base)).length, 1);

  fs.writeFileSync(f, `内容 ${w2}\n`, 'utf8');
  r = run(['add', f], { env });
  assert.equal(r.status, 0, r.stderr);
  r = run(['list'], { env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lines(r.stdout).filter((l) => l.includes(base)).length, 1, '重复 add 不应产生重复项');

  // 新内容可搜到，旧内容不再命中
  r = run(['search', w2], { env });
  assert.equal(r.status, 0);
  assert.ok(lines(r.stdout).some((l) => l.includes(base)));
  r = run(['search', w1], { env });
  assert.equal(r.status, 0);
  assert.ok(!lines(r.stdout).some((l) => l.includes(base)), '更新后旧内容不应再命中');
});

test('extra: 中文子串命中/不命中；无命中 stdout 为空且退出码 0', () => {
  const { dir, env } = makeEnv();
  const word = `知识库${nonce()}测试`;
  const miss = `完全无关${nonce()}`;
  const a = path.join(dir, `甲-${nonce()}.txt`);
  const b = path.join(dir, `乙-${nonce()}.txt`);
  fs.writeFileSync(a, `这是一段包含 ${word} 的文本\n`, 'utf8');
  fs.writeFileSync(b, `这是另一段没有任何目标词的文本 ${nonce()}\n`, 'utf8');
  assert.equal(run(['add', a], { env }).status, 0);
  assert.equal(run(['add', b], { env }).status, 0);

  let r = run(['search', word], { env });
  assert.equal(r.status, 0);
  let ls = lines(r.stdout);
  assert.ok(ls.some((l) => l.includes(path.basename(a))));
  assert.ok(!ls.some((l) => l.includes(path.basename(b))));
  assert.equal(ls.length, 1, '每行一个文档，命中应只有一行');

  r = run(['search', miss], { env });
  assert.equal(r.status, 0, '无命中退出码必须为 0');
  assert.equal(r.stdout.trim(), '', '无命中 stdout 必须为空');
});

test('extra: add → list → search → delete → list 往返，每步退出码 0', () => {
  const { dir, env } = makeEnv();
  const word = `往返${nonce()}`;
  const f = path.join(dir, `往返-${nonce()}.txt`);
  const base = path.basename(f);
  fs.writeFileSync(f, `往返测试 ${word}\n`, 'utf8');

  const steps = [
    ['add', f],
    ['list'],
    ['search', word],
    ['delete', f],
    ['list'],
  ];
  for (const args of steps) {
    const r = run(args, { env });
    assert.equal(r.status, 0, `${args[0]} 退出码应为 0: ${r.stderr}`);
  }
  // 删除后 list 不再包含
  const r = run(['list'], { env });
  assert.ok(!lines(r.stdout).some((l) => l.includes(base)));
  // 删除后 search 不再命中
  const s = run(['search', word], { env });
  assert.equal(s.status, 0);
  assert.equal(s.stdout.trim(), '');
});

test('extra: 相对路径 add/delete 使用同一路径', () => {
  const { dir, env } = makeEnv();
  const name = `相对-${nonce()}.txt`;
  fs.writeFileSync(path.join(dir, name), `相对路径内容 ${nonce()}\n`, 'utf8');

  let r = run(['add', name], { cwd: dir, env });
  assert.equal(r.status, 0, r.stderr);
  r = run(['list'], { env });
  assert.ok(lines(r.stdout).some((l) => l.includes(name)));

  r = run(['delete', name], { cwd: dir, env });
  assert.equal(r.status, 0, r.stderr);
  r = run(['list'], { env });
  assert.ok(!lines(r.stdout).some((l) => l.includes(name)));
});

test('extra: 含空格与中文的文件名、空文件、多行内容', () => {
  const { dir, env } = makeEnv();
  const sp = path.join(dir, `含 空格 与中文-${nonce()}.txt`);
  const spBase = path.basename(sp);
  fs.writeFileSync(sp, `第一行\n第二行 ${nonce()} 目标\n第三行\n`, 'utf8');
  assert.equal(run(['add', sp], { env }).status, 0);

  const empty = path.join(dir, `空文件-${nonce()}.txt`);
  const emptyBase = path.basename(empty);
  fs.writeFileSync(empty, '', 'utf8');
  assert.equal(run(['add', empty], { env }).status, 0);

  const r = run(['list'], { env });
  assert.equal(r.status, 0);
  const ls = lines(r.stdout);
  assert.ok(ls.some((l) => l.includes(spBase)), `list 应包含完整 basename: ${JSON.stringify(ls)}`);
  assert.ok(ls.some((l) => l.includes(emptyBase)));
  assert.equal(ls.filter((l) => l.includes(spBase)).length, 1);
});

test('extra: 不同目录同名文件互不覆盖，按路径区分', () => {
  const { dir, env } = makeEnv();
  const d1 = path.join(dir, 'a');
  const d2 = path.join(dir, 'b');
  fs.mkdirSync(d1);
  fs.mkdirSync(d2);
  const f1 = path.join(d1, '同名.txt');
  const f2 = path.join(d2, '同名.txt');
  const w1 = `甲${nonce()}`;
  const w2 = `乙${nonce()}`;
  fs.writeFileSync(f1, w1, 'utf8');
  fs.writeFileSync(f2, w2, 'utf8');
  assert.equal(run(['add', f1], { env }).status, 0);
  assert.equal(run(['add', f2], { env }).status, 0);

  let r = run(['list'], { env });
  assert.equal(lines(r.stdout).filter((l) => l.includes('同名.txt')).length, 2);

  // 删除其中一个，另一个应仍可被搜索
  assert.equal(run(['delete', f1], { env }).status, 0);
  r = run(['search', w1], { env });
  assert.equal(r.stdout.trim(), '');
  r = run(['search', w2], { env });
  assert.ok(lines(r.stdout).some((l) => l.includes('同名.txt')));
  r = run(['list'], { env });
  assert.equal(lines(r.stdout).filter((l) => l.includes('同名.txt')).length, 1);
});

test('extra: 连续多次重复 add 同一文件仍只有一条', () => {
  const { dir, env } = makeEnv();
  const f = path.join(dir, `多次-${nonce()}.txt`);
  const base = path.basename(f);
  for (let i = 0; i < 5; i++) {
    fs.writeFileSync(f, `第 ${i} 次 ${nonce()}\n`, 'utf8');
    assert.equal(run(['add', f], { env }).status, 0);
  }
  const r = run(['list'], { env });
  assert.equal(lines(r.stdout).filter((l) => l.includes(base)).length, 1);
});
