# M0 · 开发基线记录

> 记录时间：2026-12-29（GMT+8）。本轮只做只读核查与本地原型，**未创建 Fork、未建 Git 仓库、未推送任何内容**。

## 1. 上游定位

| 项 | 值 | 来源 |
|---|---|---|
| 上游仓库 | `anomalyco/opencode` | GitHub 仓库搜索 / API |
| 最新稳定 Release | **v2.7.0**（非 prerelease） | `GET /repos/anomalyco/opencode/releases/latest` |
| Release 时间 | 2026-12-29T08:51:22Z | 同上 |
| Tag → Commit | `0bca64a044e2313bc4120aabb9b7eef995dcee1c` | `GET /repos/anomalyco/opencode/git/refs/tags/v2.7.0` |
| 许可证 | **MIT**（LICENSE 首行 `MIT License / Copyright (c) 2025 opencode`） | `gh api repos/anomalyco/opencode/license` + raw LICENSE |

> 规划中的目录（如 `team/ runtime.ts`、`communication/bus.ts`）只是参考形态。真实仓库是 TypeScript + Bun 的 monorepo，
> 新模块应落在 `packages/` 下并以 `packages/core` 的 Service/Layer 模式实现，见 M1 报告。

## 2. 源码形态（基于 v2.7.0 全量 git tree，共 20790 个路径）

顶层：`packages/`、`specs/`、`sdks/`、`services/`、`script/`、`patches/`、`.github/`、`bunfig.toml`、`bun.lock`、`turbo.json`。

规模前列的包（路径数）：`ui 1863`、`desktop 1786 + apps 1569 + plugins 1285 + features 1050`、`cli-rs 1002+`、`core/src 783`、`ai 380+741`、`tui/src 386`、`server/src 77`、`plugin 74`、`data`、`code-mode`…

Harmes 最相关的包：

| 包 | 作用（由源码结构判断） | 对 Harmes 的意义 |
|---|---|---|
| `packages/core` | 会话执行、收件箱、工具注册、权限策略、事件与持久化、subagent job、worktree、mcp、skill 等 | **主要复用与扩展对象** |
| `packages/server` | HTTP handlers：`session.ts`、`agent.ts`、`event.ts`、`permission.ts`、`job.ts`、`worktree.ts`、`debug.ts`… | 团队 API / SSE 的挂载点 |
| `packages/cli` / `packages/tui` | 命令行与终端界面 | 新增 `harmes` 入口与团队面板 |
| `packages/plugin` / `plugins` | 插件与工具契约 | 团队工具注册与外部扩展 |
| `packages/schema` / `protocol` / `sdk` | 公共结构与 HTTP 契约、生成客户端 | 新增 Team 事件/协议 schema |
| `packages/simulation` | 录制/回放/控制面 | 可借鉴其回放数据模型 |
| `specs/v2/*.md` | 现行语义总览：`session.md`、`tools.md`、`event-stream-architecture.md` 等 | **最强的一手依据** |

## 3. 需要在 Fork 时立即处理的 GitHub Actions（重要）

v2.7.0 共 **28** 个 workflow 文件（`.github/workflows/*.yml`，M2 核实修正了此前的 30）。其中带发布/部署/机器人能力、必须在 Fork 中先禁用或删除的：

- 发布类：`release.yml`（`schedule` 每 6 小时 + `dispatch`）、`release-ai-rs.yml`、`release-cli-rs.yml`、`release-process-daemon.yml`（tag `process-daemon-v*`）、`_build-desktop.yml`、`_build-engines.yml`（可复用构建）
- 部署类：`deploy.yml`、`deploy-files.yml`、`deploy-site.yml`（`push: dev|production`）、`deploy-update.yml`（`push: production`）—— job 带 `if: github.repository == 'anomalyco/opencode'` 守卫，Fork 中会跳过，但工作流本身仍会被排程/排队
- 机器人/外部写入：`bot-catalog-refresh.yml`（schedule）、`bot-nix-hashes.yml`（push dev + 路径）、`compute-nix-hashes.yml`、`triage-*.yml` 系列（多为 schedule）
- 其余 `check*.yml` 为校验类（`push: dev` + `pull_request: dev`），可按需保留

> 本轮**未修改**这些文件；Fork 后第一个 PR 就应包含禁用/删除，防止一 push 就误触发发布或消耗密钥。

## 4. 本地开发环境核查

| 项 | 结果 |
|---|---|
| 操作系统 | Windows（bash / Git Bash） |
| Python | 3.13.14；SQLite 3.53.1，**FTS5 与 trigram 分词器均可用** |
| Node | v22.23.4 |
| Git | 2.55.0.windows.3 |
| gh CLI | 2.108.0，已登录账号 `Yuanixx`（可作只读 API 访问） |
| Bun（上游 monorepo 构建用） | 本轮**未检测/未安装**；按约定本地不做完整构建，留给 GitHub Actions |

## 5. 本轮边界

- 未 Fork、未创建仓库、未初始化 Git、未推送、未提交任何 PR。
- 本地交付物是 Harmes 运行时原型与文档（见 `README.md`），用于验证协作机制；与 OpenCode 的对接设计见 M1，代码对接是 M2。
- 待用户指定仓库地址/分支后再进入 M0 的 Fork 与 Actions 审查步骤。
