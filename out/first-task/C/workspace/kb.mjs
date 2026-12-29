#!/usr/bin/env node
// kb.mjs — 本地个人知识库 CLI（纯 Node，无外部依赖）
// 用法：
//   node kb.mjs add <file>
//   node kb.mjs list
//   node kb.mjs search <query>
//   node kb.mjs delete <file>
//
// 数据持久化到脚本所在目录下的 .kb/store.json（可用可选环境变量 KB_DATA_DIR 覆盖）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.KB_DATA_DIR
  ? path.resolve(process.env.KB_DATA_DIR)
  : path.join(__dirname, '.kb');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

function die(msg, code = 1) {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(code);
}

function normalizeKey(filePath) {
  let key = path.resolve(filePath);
  // Windows 文件系统不区分大小写：用统一小写作为去重 key
  if (process.platform === 'win32') key = key.toLowerCase();
  return key;
}

function nfc(s) {
  return typeof s === 'string' ? s.normalize('NFC') : '';
}

function loadStore() {
  if (!fs.existsSync(STORE_FILE)) return { version: 1, docs: {} };
  let raw;
  try {
    raw = fs.readFileSync(STORE_FILE, 'utf8');
  } catch (e) {
    die(`cannot read store: ${e.message}`);
  }
  if (!raw.trim()) return { version: 1, docs: {} };
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    die(`store is corrupted (${STORE_FILE}): ${e.message}`);
  }
  if (!data || typeof data !== 'object' || typeof data.docs !== 'object' || data.docs === null) {
    return { version: 1, docs: {} };
  }
  return { version: 1, docs: data.docs };
}

function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_FILE);
}

function sortedDocs(store) {
  return Object.values(store.docs).sort((a, b) =>
    (a.name < b.name ? -1 : a.name > b.name ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

function cmdAdd(args) {
  if (args.length < 1) die('usage: kb add <file>');
  const file = args[0];
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (e) {
    die(`file not found: ${file}`);
  }
  if (!stat.isFile()) die(`not a regular file: ${file}`);

  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (e) {
    die(`cannot read file: ${e.message}`);
  }

  const key = normalizeKey(file);
  const store = loadStore();
  const now = new Date().toISOString();
  const existing = store.docs[key];
  const doc = {
    key,
    path: path.resolve(file),
    name: path.basename(file),
    content: nfc(content),
    addedAt: existing ? existing.addedAt : now,
    updatedAt: now,
  };
  store.docs[key] = doc;
  saveStore(store);
  process.stdout.write(`${existing ? 'updated' : 'added'}: ${doc.name}\n`);
  return 0;
}

function cmdList() {
  const store = loadStore();
  const docs = sortedDocs(store);
  for (const d of docs) process.stdout.write(`${d.name}\n`);
  return 0;
}

function cmdSearch(args) {
  if (args.length < 1) die('usage: kb search <query>');
  const query = nfc(args.join(' ')).toLowerCase();
  if (!query) return 0;
  const store = loadStore();
  for (const d of sortedDocs(store)) {
    const hayContent = (d.content || '').toLowerCase();
    const hayName = (d.name || '').toLowerCase();
    if (hayContent.includes(query) || hayName.includes(query)) {
      process.stdout.write(`${d.name}\n`);
    }
  }
  return 0;
}

function cmdDelete(args) {
  if (args.length < 1) die('usage: kb delete <file>');
  const file = args[0];
  const key = normalizeKey(file);
  const store = loadStore();
  const existing = store.docs[key];
  if (!existing) die(`not in knowledge base: ${file}`);
  delete store.docs[key];
  saveStore(store);
  process.stdout.write(`deleted: ${existing.name}\n`);
  return 0;
}

function usage() {
  return [
    'Usage:',
    '  kb add <file>      Add or update a document',
    '  kb list            List stored documents',
    '  kb search <query>  Substring search (Unicode/Chinese supported)',
    '  kb delete <file>   Remove a document (same path as used in add)',
    '',
  ].join('\n');
}

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'add':
      return cmdAdd(rest);
    case 'list':
      return cmdList();
    case 'search':
      return cmdSearch(rest);
    case 'delete':
      return cmdDelete(rest);
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      process.stdout.write(usage());
      return cmd === undefined ? 1 : 0;
    default:
      die(`unknown command: ${cmd}\n${usage()}`, 2);
  }
}

process.exitCode = main(process.argv.slice(2));
