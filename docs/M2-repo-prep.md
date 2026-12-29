# M2 · 工作仓库准备方案（未执行，等待授权）

> 状态声明（2026-12-29）：本轮**没有** Fork、没有创建/克隆任何 Git 仓库、没有改任何 workflow、没有推送。
> `E:\hermes` 不是 Git 仓库（`git rev-parse` 返回 `fatal: not a git repository`），`E:\hermes\opencode` 与 `C:\Users\faker\Documents\harmes` 均不存在。
> 本文件是**可执行工单**：你确认下列四项后，我按顺序执行并在每步给出结果记录。

---

## 1. 需要你确认的四项（缺一不可，按你的仓库规则没有默认值）

| # | 待确认 | 我建议的值 | 备选 |
|---|---|---|---|
| 1 | GitHub 目标仓库 | Fork `anomalyco/opencode` 为 **`Yuanixx/harmes`**（本机 `gh` 已登录 `Yuanixx`） | 你已有仓库地址（请贴 URL） |
| 2 | 本地工作副本路径 | **`E:\harmes\src`**（与原型 `E:\hermes` 并列、互不嵌套，避免一个 Git 仓库套另一个目录） | `C:\Users\faker\Documents\harmes` |
| 3 | 集成分支名 | **`harmes/stable`**（从 v2.7.0 固定起点；fork 的默认分支仍是上游的 `dev`，按规则不直接动它） | 用 fork 默认分支 `dev` 作为集成基线（会跟着上游漂移） |
| 4 | 首个功能分支名 | **`feature/team-runtime`** | 你指定 |
| 5 | 同步授权 | 允许：本地通过敏感信息扫描后，**只推送到独立功能分支**、对 `harmes/stable` 开 PR、跑 Actions。**不允许**：自动合并、推默认分支/dev/main、启用发布/部署/机器人 workflow | 仅允许推分支、连 PR 也先人工确认 |

> 第 5 项正是你仓库规则里「跨环境迁移必须明确授权」的那一条；未明确前我只做只读研究，不做任何远端写操作。

---

## 2. 目录布局（确认后创建）

```text
E:\hermes\                          # 现状：原型 + 设计文档（保留，不动）
├── harmes\                         # Python 机制原型（零依赖、可回归）
├── docs\                           # M0 / M1 / M2 / EVIDENCE / 报告
└── out\                            # 回放与 benchmark 产物

E:\harmes\src\                      # 新建：OpenCode 源码工作副本（fork of anomalyco/opencode）
├── .git\                           # origin = Yuanixx/harmes, upstream = anomalyco/opencode
├── packages\core\src\plugin\harmes.ts        # 首个 PR 落点（见 M2-access-points §9）
├── packages\schema\src\harmes.ts
└── .github\workflows\              # 保持上游文件原样；发布/部署/机器人类在 fork 设置里禁用
```

**为什么把源码副本放在 `E:\hermes` 之外**：`E:\hermes` 要保留为「零依赖原型 + 证据」，一旦在里面 `git init`，原型文件会和上游追踪树混在一起，`git status` 噪声大、敏感扫描边界也变模糊；并列目录还能让「本地原型回归」和「源码集成」两条流水线互不干扰。

---

## 3. 执行序列（确认后照做，每步有校验）

### 步骤 A：Fork 与克隆（写远端）

```bash
# A1. Fork（网页 Fork 也行：Fork 后在 Settings → Rename 为 harmes）
gh repo fork anomalyco/opencode --clone=false
gh repo rename harmes --repo Yuanixx/opencode   # 若上一步生成了 Yuanixx/opencode
# 校验：仓库存在、isFork=true、defaultBranchRef 名
gh api repos/Yuanixx/harmes --jq '{fork:.fork, default:.default_branch, parent:.parent.full_name}'
```

> 注意：fork 的默认分支是上游的默认分支 `dev`（上游 `check.yml` 触发器写的是 `branches: [dev]`）。**不要**往它推任何东西；如需改默认分支，单独提出、单独确认。

```bash
# A2. 克隆并接上 upstream
git clone https://github.com/Yuanixx/harmes.git E:/harmes/src
cd E:/harmes/src
git remote add upstream https://github.com/anomalyco/opencode.git
git fetch upstream --tags
git rev-parse v2.7.0^{commit}      # 必须 = 0bca64a044e2313bc4120aabb9b7eef995dcee1c
```

校验点：`git rev-parse` 输出必须等于 `0bca64a044e2313bc4120aabb9b7eef995dcee1c`；不等就停下来问，不要将就。

### 步骤 B：**先**禁用危险 workflow，再谈开 Actions

Fork 后 Actions 默认未启用。**在点「Enable Actions」之前**（或之后立刻），用 API 逐个禁用下列工作流。禁用是仓库设置操作、不改分支内容，所以不会和上游产生 diff 冲突。

```bash
# 列出 fork 上所有 workflow 的 id / path / state
gh api --paginate repos/Yuanixx/harmes/actions/workflows \
  --jq '.workflows[] | [.id, .path, .state] | @tsv'
```

分级处置（对应 v2.7.0 的 28 个文件）：

| 级别 | 文件 | 触发方式（已核实） | 处置 |
|---|---|---|---|
| 禁用 | `release.yml` | `schedule` 每 6 小时 + `dispatch` | `PUT .../actions/workflows/{id}/disable` |
| 禁用 | `release-ai-rs.yml`、`release-cli-rs.yml`、`release-process-daemon.yml` | `dispatch` / tag `process-daemon-v*` / PR | 同上 |
| 禁用 | `deploy.yml`、`deploy-files.yml`、`deploy-site.yml`、`deploy-update.yml` | `push: dev\|production`（job 有 `github.repository=='anomalyco/opencode'` 守卫，但工作流仍会排队） | 同上 |
| 禁用 | `bot-catalog-refresh.yml`、`bot-nix-hashes.yml`、`compute-nix-hashes.yml` | `schedule` / `push: dev` | 同上 |
| 禁用 | `triage-close-issues.yml`、`triage-close-linked.yml`、`triage-close-prs.yml`、`triage-contributor.yml`、`triage-pr-standards.yml`、`triage-slop.yml` | `schedule` / `dispatch` / 事件 | 同上 |
| 保留但用不上 | `_build-desktop.yml`、`_build-engines.yml`、`check-ai-rs.yml`、`check-cli-rs.yml`、`check-desktop.yml`、`check-nix.yml`、`check-process-daemon.yml` | 可复用构建（`workflow_call`）或被上游发布/重型 CI 调用 | 不主动跑；`check*` 可按需启用 |
| 可评估保留 | `check.yml`、`check-test.yml`、`check-docs.yml`、`check-bot-scope.yml` | `push: dev` + `pull_request: dev` | **注意：它们只对 `dev` 生效，对 `harmes/stable` 的分支/PR 不会触发**（见步骤 D） |

禁用命令模板（每个危险 workflow 一次）：

```bash
gh api -X PUT repos/Yuanixx/harmes/actions/workflows/<WORKFLOW_ID>/disable
```

校验点：`gh api --paginate .../actions/workflows --jq '.workflows[] | select(.state!="disabled_manually") | .path'` 应只剩“保留/可评估”两类。

### 步骤 C：建基线分支与集成分支（固定到 commit）

```bash
cd E:/harmes/src
git checkout -b harmes/stable v2.7.0
git push -u origin harmes/stable          # 仅此分支；不推 dev/main
git checkout -b feature/team-runtime harmes/stable
```

校验点：`git merge-base harmes/stable feature/team-runtime` = `0bca64a…`；`git log upstream/dev..harmes/stable --oneline` 能列出上游在 v2.7.0 之后的新提交（用于后续 upstream-sync PR）。

### 步骤 D：CI 缺口与补法

- 上游 `check.yml` / `check-test.yml` 等只在 `push: dev` 或 `PR → dev` 时触发，**我们的 `harmes/stable` 分支不会自动获得 CI**。
- 因此首个 PR 需新增一个轻量工作流（例如 `.github/workflows/harmes-ci.yml`），只在 `pull_request: [harmes/stable]` 与 `push: [feature/**]` 上跑：`bun install --frozen-lockfile` → 对改动包 `bun run typecheck` → 目标测试文件。上游重型 Rust/desktop 检查不纳入首个 PR。
- 另一个选择是让 PR 以 `dev` 为 base：**不推荐**——那等于把我们的改动提交进上游镜像分支，后续同步容易冲突，也违背「不直接动 dev」的规则。

### 步骤 E：敏感信息闸门（每次推送前）

按你的规则，`.gitignore` 只是辅助，必须在**每次提交/推送前扫变更集**。闸门脚本（本地执行、不联网、不打印命中值）：

```bash
cd E:/harmes/src
python - <<'PY'
import re, subprocess
diff = subprocess.run(["git", "diff", "--cached", "-U0"], capture_output=True, text=True).stdout
names = subprocess.run(["git", "diff", "--cached", "--name-only"], capture_output=True, text=True).stdout.split()
patterns = [
    r'(?i)(api[_-]?key|secret|token|password|passwd|private[_-]?key)\s*[:=]\s*["\']?[A-Za-z0-9_\-\.]{16,}',
    r'(?i)authorization\s*:\s*bearer\s+[A-Za-z0-9._\-]{20,}',
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----',
    r'(?i)sk-[A-Za-z0-9]{20,}', r'(?i)gh[pousr]_[A-Za-z0-9]{30,}',
]
bad = [f for f in names if re.search(r'(^|/)\.env(\.|$)|credentials?\.(json|ya?ml|ini)$|\.pem$|\.key$', f)]
hits = [p for p in patterns if re.search(p, diff)]
print("files:", names)
print("suspicious names:", bad)
print("pattern hits:", len(hits))
print("BLOCK" if bad or hits else "CLEAR")
PY
```

规则：输出 `BLOCK` 就停止提交/推送并报告，**不**用 `git add -f`、**不**把 `.env` 或任何凭据写进仓库；凭据只走 GitHub Secrets / 环境变量 / 未被跟踪的本地文件（本项目当前完全不需要任何凭据即可跑单测）。

### 步骤 F：首个 PR 内容（范围已由 M2-access-points §9 钉死）

- 新增：`packages/schema/src/harmes.ts`、`packages/core/src/plugin/harmes.ts`（+ `harmes/` 子目录）、`packages/core/src/plugin/internal.ts` 注册 1 行、`packages/core/test/plugin/harmes*.test.ts`、`.github/workflows/harmes-ci.yml`。
- 不改：`Session`、`runner`、`EventFeed`、数据库迁移、现有工具。
- PR 描述必须含：目的、做法、影响范围、本地无 API 单测结果、CI 结果（本地与 CI 各自记录，不互相替代）。

### 步骤 G：上游同步节奏（后续）

- 当上游发新版：`git fetch upstream --tags` → 从新 tag 建 `upstream-sync/vX.Y.Z` → 单独 PR 合入 `harmes/stable` → 跑 CI → 由你确认是否合并。
- 不 force push、不改分支保护、不自动合并。

---

## 4. 本轮已核实的仓库侧事实（供你决策参考）

| 事实 | 值 / 证据 |
|---|---|
| 本机 gh 登录账号 | `Yuanixx`（M0 记录；`gh auth status` 可用） |
| 上游默认分支 | `dev`（由 `check.yml` 的 `branches: [dev]` 与 workflow 触发面推断；fork 后以 API 的 `default_branch` 为准） |
| 上游 workflow 数 | 28（修正 M0 的 30） |
| 危险 workflow（发布/部署/机器人/巡检） | 18 个，均可在 fork 设置里 `disable`，无需改文件 |
| 本地 `E:\harmes` | 不存在，可新建，不会覆盖任何用户文件 |
| `E:\hermes` Git 状态 | 非 Git 仓库，无未提交改动风险 |

---

## 5. 不做清单（本轮明确不做）

- 不 Fork、不建仓库、不克隆、不 `git init`、不提交、不推送、不开 PR。
- 不启用任何 Actions、不写任何 Secrets、不调用任何模型 API。
- 不修改上游 workflow 文件（禁用在仓库设置层完成，保持上游文件原样以便同步）。
