// tests/kb.test.mjs — 自动化测试（node:test，无外部依赖）
// 运行：npm test  或  node --test
// 每个用例都 spawn 独立子进程，使用随机 nonce 内容与查询词，并用临时 KB_DATA_DIR 隔离存储。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KB = path.resolve(__dirname, '..', 'kb.mjs');

function nonce(n = 8) {
  return crypto.randomBytes(n).toString('hex');
}

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-test-'));
  const dataDir = path.join(dir, 'data');
  const docsDir = path.join(dir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  return { dir, dataDir, docsDir };
}

function run(kb, args, dataDir) {
  const res = spawnSync(process.execPath, [kb, ...args], {
    encoding: 'utf8',
    env: { ...process.env, KB_DATA_DIR: dataDir },
    cwd: path.dirname(kb),
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function lines(s) {
  return s.split(/\r?\n/).filter((l) => l.length > 0);
}

test('add 之后新进程 list 仍能看到文档（跨进程持久化）', () => {
  const { dataDir, docsDir } = makeSandbox();
  const n = nonce();
  const file = path.join(docsDir, `笔记-${n}.md`);
  fs.writeFileSync(file, `随机内容 ${n}\n`, 'utf8');

  const add = run(KB, ['add', file], dataDir);
  assert.equal(add.status, 0, add.stderr);

  const list = run(KB, ['list'], dataDir);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(lines(list.stdout).some((l) => l.includes(path.basename(file))), list.stdout);
});

test('重复 add 同一文件按更新处理，不产生重复项', () => {
  const { dataDir, docsDir } = makeSandbox();
  const n1 = nonce();
  const n2 = nonce();
  const file = path.join(docsDir, `doc-${nonce()}.txt`);
  fs.writeFileSync(file, `第一版 ${n1}`, 'utf8');
  assert.equal(run(KB, ['add', file], dataDir).status, 0);

  fs.writeFileSync(file, `第二版 ${n2}`, 'utf8');
  assert.equal(run(KB, ['add', file], dataDir).status, 0);

  const list = run(KB, ['list'], dataDir);
  assert.equal(list.status, 0);
  const hits = lines(list.stdout).filter((l) => l.includes(path.basename(file)));
  assert.equal(hits.length, 1, `expected 1 entry, got: ${JSON.stringify(list.stdout)}`);

  const newHit = run(KB, ['search', n2], dataDir);
  assert.equal(newHit.status, 0);
  assert.ok(lines(newHit.stdout).some((l) => l.includes(path.basename(file))));

  const oldHit = run(KB, ['search', n1], dataDir);
  assert.equal(oldHit.status, 0);
  assert.equal(oldHit.stdout, '', '旧内容应已被更新覆盖');
});

test('中文子串搜索：命中包含该词的文档，不命中不包含该词的文档', () => {
  const { dataDir, docsDir } = makeSandbox();
  const n = nonce();
  const keyword = `知识库${nonce(4)}`;
  const a = path.join(docsDir, `包含-${n}.md`);
  const b = path.join(docsDir, `不包含-${n}.md`);
  fs.writeFileSync(a, `这是一份关于${keyword}的中文文档 ${n}`, 'utf8');
  fs.writeFileSync(b, `这里只有无关内容 ${nonce()}`, 'utf8');

  assert.equal(run(KB, ['add', a], dataDir).status, 0);
  assert.equal(run(KB, ['add', b], dataDir).status, 0);

  const hit = run(KB, ['search', keyword], dataDir);
  assert.equal(hit.status, 0, hit.stderr);
  const out = lines(hit.stdout);
  assert.ok(out.some((l) => l.includes(path.basename(a))), hit.stdout);
  assert.ok(!out.some((l) => l.includes(path.basename(b))), hit.stdout);

  // 单个中文子串（部分词）也能命中
  const partial = run(KB, ['search', keyword.slice(0, 2)], dataDir);
  assert.equal(partial.status, 0);
  assert.ok(lines(partial.stdout).some((l) => l.includes(path.basename(a))));
});

test('无命中时输出为空且退出码 0', () => {
  const { dataDir, docsDir } = makeSandbox();
  const file = path.join(docsDir, 'a.txt');
  fs.writeFileSync(file, `内容 ${nonce()}`, 'utf8');
  assert.equal(run(KB, ['add', file], dataDir).status, 0);

  const miss = run(KB, ['search', `不存在的查询词${nonce()}`], dataDir);
  assert.equal(miss.status, 0, miss.stderr);
  assert.equal(miss.stdout, '');
});

test('CLI 往返：add → list → search → delete → list，每步退出码 0', () => {
  const { dataDir, docsDir } = makeSandbox();
  const n = nonce();
  const keyword = `非农${nonce(3)}`;
  const file = path.join(docsDir, `往返-${n}.md`);
  fs.writeFileSync(file, `往返测试文档 ${keyword} ${n}`, 'utf8');
  const name = path.basename(file);

  const add = run(KB, ['add', file], dataDir);
  assert.equal(add.status, 0, add.stderr);

  const list1 = run(KB, ['list'], dataDir);
  assert.equal(list1.status, 0, list1.stderr);
  assert.ok(lines(list1.stdout).some((l) => l.includes(name)));

  const search = run(KB, ['search', keyword], dataDir);
  assert.equal(search.status, 0, search.stderr);
  assert.ok(lines(search.stdout).some((l) => l.includes(name)));

  const del = run(KB, ['delete', file], dataDir);
  assert.equal(del.status, 0, del.stderr);

  const list2 = run(KB, ['list'], dataDir);
  assert.equal(list2.status, 0, list2.stderr);
  assert.ok(!lines(list2.stdout).some((l) => l.includes(name)), list2.stdout);

  const searchAfter = run(KB, ['search', keyword], dataDir);
  assert.equal(searchAfter.status, 0);
  assert.equal(searchAfter.stdout, '');
});
