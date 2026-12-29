# 本地个人知识库 CLI（kb）

一个零依赖的本地个人知识库命令行工具：把文本文件加入知识库，按原始文件名列出、按子串（完整支持中文）搜索、按添加时的同一路径删除。所有数据只保存在本地 JSON 文件中，不访问网络；每次调用都是独立进程。

## 环境要求

- Node.js 18+（仅使用内置模块，无需 `npm install`）

## 快速开始

入口文件为交付目录根部的 `kb.mjs`，用 `node kb.mjs` 运行：

```bash
# 添加（或更新）一个文档
node kb.mjs add ./notes/会议纪要.md

# 列出知识库中的所有文档（每行一个文档，含原始文件名 basename）
node kb.mjs list

# 搜索：按子串匹配正文或文件名，中文可用；无命中时输出为空、退出码 0
node kb.mjs search 会议纪要

# 删除：使用 add 时的同一路径
node kb.mjs delete ./notes/会议纪要.md
```

## 子命令

| 子命令 | 用法 | 说明 |
| --- | --- | --- |
| `add <file>` | `node kb.mjs add <file>` | 读取 `<file>` 的 UTF-8 文本并加入知识库。同一文件（按规范化后的绝对路径判断，Windows 下不区分大小写）再次 `add` 视为**更新**，不会产生重复项。文件不存在或不是普通文件时退出码非 0。 |
| `list` | `node kb.mjs list` | 每行输出一个文档，内容为该文档的原始文件名（basename），按文件名排序。 |
| `search <query>` | `node kb.mjs search <query>` | 在已存文档的正文与文件名中做不区分大小写的**子串匹配**，每行输出一个命中文档的 basename。对中文、Unicode 文本同样有效。**无命中时标准输出为空且退出码为 0。** 查询包含空格时可用引号包裹，如 `node kb.mjs search "知识 库"`。 |
| `delete <file>` | `node kb.mjs delete <file>` | 按 `add` 时的同一路径删除文档。路径未在知识库中时输出错误到标准错误并返回非 0。 |

`node kb.mjs`（无参数）或 `node kb.mjs --help` 会打印用法。

## 行为细节

- **存储位置**：默认保存到 `kb.mjs` 同目录下的 `.kb/store.json`（与当前工作目录无关，因此任何目录下运行都能看到同一份知识库）。写入采用「临时文件 + 原子重命名」，避免半写入损坏。
- **跨进程持久化**：每次调用都是独立进程，状态完全来自 `store.json`，不依赖常驻服务或内存。
- **去重 key**：`add` / `delete` 传入的路径会被规范化为绝对路径作为唯一键；同一文件用不同相对写法（如 `./a.md` 与 `a.md`）也会被识别为同一文档。
- **退出码**：成功（包括 `search` 无命中、`list` 为空）均为 `0`；用法错误/文件读取失败/删除不存在的条目为非 `0`。
- **编码**：文件按 UTF-8 读取；存储与查询词都做 Unicode NFC 规范化，因此组合字符差异不会影响中文匹配。
- **可选环境变量**：`KB_DATA_DIR` 可覆盖存储目录（默认 `.kb`），仅用于测试隔离；不设置时一切按默认路径工作。

## 运行测试

交付目录自带自动化测试（`tests/*.test.mjs`，基于 Node 内置 `node:test`，无需安装依赖）：

```bash
npm test
# 或
node --test
```

测试会用随机 nonce 生成文档内容与查询词，并在临时存储目录中通过独立子进程覆盖：跨进程持久化、重复 add 更新去重、中文命中/不命中、无命中空输出且退出码 0、`add → list → search → delete → list` 完整往返。

## 示例会话

```bash
$ printf '今天讨论了知识库检索方案，支持中文。\n' > 方案.md
$ node kb.mjs add 方案.md
added: 方案.md
$ node kb.mjs list
方案.md
$ node kb.mjs search 中文
方案.md
$ node kb.mjs search 不存在
$ echo $?
0
$ node kb.mjs delete 方案.md
deleted: 方案.md
$ node kb.mjs list
$
```
