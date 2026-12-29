/**
 * First real task contract (ADR-0003 + ADR-0005).
 *
 * Frozen before any real model call: the objective, the six acceptance criteria the team is
 * measured against, the constraints that make the deliverable machine-checkable, and the
 * create-team payload used for mode C (Harmes team). Mode A (single agent) and mode B
 * (lead + subagents) use the same objective + acceptance as the prompt, without a team.
 */

export const OBJECTIVE =
  "从零实现一个本地个人知识库 CLI（在当前工作目录内交付）：支持添加、列出、搜索、删除文档，" +
  "其中搜索必须对中文可用；自带自动化测试与一份 README。"

export const ACCEPTANCE = [
  "存储与持久化：add 之后新起一个进程 list 仍能看到该文档；重复 add 同一文件按更新处理，不产生重复项。",
  "中文搜索：search <中文词> 命中包含该词的文档、不命中不包含该词的文档；无命中时输出为空且退出码 0。",
  "CLI 往返：add → list → search → delete → list 全部通过命令行完成（每一步退出码 0）。",
  "自动化测试：交付目录自带的测试可运行且全部通过（npm test / node --test / python -m pytest 或 unittest 任一可被验收器识别）。",
  "无硬编码假数据：验收器每次随机生成文档内容与查询词（nonce），写死答案的实现无法通过。",
  "README：交付目录根部有 README.md，说明 add / list / search / delete 四个子命令的用法。",
] as const

export const CONSTRAINTS = [
  "交付目录根部提供可执行入口之一：kb.mjs（node kb.mjs 运行）、kb.py（python kb.py 运行）、kb.ts（node kb.ts 运行）或 kb.cmd。",
  "子命令：add <file>；list；search <query>；delete <file>（delete 使用 add 时的同一路径）。",
  "list 与 search 每行输出一个文档，行内包含该文档的原始文件名（basename）；search 按子串匹配，中文必须可用。",
  "数据只存本地文件（交付目录内或用户目录均可），不访问网络；每次调用都是独立进程，不得依赖常驻进程或内存状态。",
  "不要修改验收标准；不要依赖验收器不存在的环境变量或外部服务。",
] as const

export const MEMBER_SPECS = [
  { id: "A", name: "Ada" },
  { id: "B", name: "Bo" },
  { id: "C", name: "Cy" },
] as const

export const BUDGET = { tokenBudget: 200_000, maxMessages: 60 } as const

export function buildCreatePayload(
  overrides: Partial<{
    objective: string
    acceptance: string[]
    constraints: string[]
    members: Array<{ id?: string; name: string; agent?: string; model?: unknown; role?: string }>
    tokenBudget: number
    maxMessages: number
  }> = {},
) {
  return {
    objective: OBJECTIVE,
    acceptance: [...ACCEPTANCE],
    constraints: [...CONSTRAINTS],
    members: MEMBER_SPECS.map((m) => ({ id: m.id, name: m.name })),
    tokenBudget: BUDGET.tokenBudget,
    maxMessages: BUDGET.maxMessages,
    ...overrides,
  }
}
