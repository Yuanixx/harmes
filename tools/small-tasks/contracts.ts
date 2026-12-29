/**
 * Two small synthetic collaboration tasks (P2: repeatable low-cost experiment environment).
 *
 *  - independent_exploration: three data files can be inspected independently; the answer must
 *    merge one flagged record from each file. Parallel exploration is natural and safe.
 *  - private_aggregation: each member holds one private file; no single file is sufficient, so
 *    the answer only exists after members exchange what they know through team messages.
 *
 * Every run generates fresh random codes / numbers / words, so an answer cannot be hard-coded.
 * These contracts contain no model calls and no runtime changes; the same contracts are meant
 * to be reused unchanged for later real-model A/B/C experiments.
 */

import { randomBytes, randomInt } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type SmallTaskID = "independent_exploration" | "private_aggregation"

export interface SmallTaskSpec {
  id: SmallTaskID
  title: string
  objective: string
  acceptance: string[]
  constraints: string[]
  deliverable: string
}

export const MEMBER_SPECS = [
  { id: "A", name: "Ada" },
  { id: "B", name: "Bo" },
  { id: "C", name: "Cy" },
] as const

export const BUDGET = { tokenBudget: 50_000, maxMessages: 40 } as const

export const TASKS: Record<SmallTaskID, SmallTaskSpec> = {
  independent_exploration: {
    id: "independent_exploration",
    title: "独立探索：三份数据文件的异常记录",
    objective:
      "工作目录的 data/ 下有三份数据文件 part-a.txt、part-b.txt、part-c.txt。每行是一条记录，格式为 " +
      "`id=<id> flag=<0|1> code=<code>`。请找出每个文件中 flag=1 的记录，并把结果写入工作目录根部的 " +
      "answer.json：`{\"flagged\":[{\"file\":\"part-a.txt\",\"code\":\"...\"}, ...]}`（每个文件一条，顺序不限）。",
    acceptance: [
      "answer.json 存在于工作目录根部且是合法 JSON，包含 flagged 数组。",
      "flagged 恰好包含 data/part-a.txt、part-b.txt、part-c.txt 三个文件中 flag=1 记录的文件名与 code，无遗漏、无多余。",
      "每轮数据的 code 随机生成，写死答案无法通过。",
    ],
    constraints: [
      "只读取 data/ 下的文件；答案写入工作目录根部的 answer.json。",
      "每个文件由一名成员独立检查；汇总成员只根据其他人的发现写 answer.json。",
      "完成任务后由另一名成员验证，不得自己验证自己的任务。",
    ],
    deliverable: "answer.json",
  },
  private_aggregation: {
    id: "private_aggregation",
    title: "私有信息汇总：三条线索缺一不可",
    objective:
      "三名成员各自持有一条私有线索，分别位于工作目录的 private/A.txt、private/B.txt、private/C.txt。每条线索包含一个整数 " +
      "number 和一个词 word；任何单条线索都不足以得到答案。请通过团队通信汇总三条线索，并在工作目录根部写入 " +
      "answer.json：`{\"sum\":<三个整数之和>,\"words\":[\"<三个词，按字典序升序>\"]}`。",
    acceptance: [
      "answer.json 存在于工作目录根部且是合法 JSON，包含 sum 与 words。",
      "sum 等于三条私有线索中的整数之和。",
      "words 恰好是三条私有线索中的三个词，且按字典序升序排列。",
      "每轮整数与词随机生成；单条线索或两条线索都不足以通过验收。",
    ],
    constraints: [
      "每个成员只读取自己的私有文件 private/<自己的 id>.txt，不得读取其他成员的私有文件。",
      "只能通过 team_message / team_broadcast 交换线索内容；最终由一个成员写 answer.json，另一个成员独立复核。",
      "完成任务后由另一名成员验证，不得自己验证自己的任务。",
    ],
    deliverable: "answer.json",
  },
}

export function buildCreatePayload(
  taskID: SmallTaskID,
  overrides: Partial<{
    objective: string
    acceptance: string[]
    constraints: string[]
    members: Array<{ id?: string; name: string; agent?: string; model?: unknown; role?: string }>
    tokenBudget: number
    maxMessages: number
  }> = {},
) {
  const spec = TASKS[taskID]
  return {
    objective: spec.objective,
    acceptance: [...spec.acceptance],
    constraints: [...spec.constraints],
    members: MEMBER_SPECS.map((m) => ({ id: m.id, name: m.name })),
    tokenBudget: BUDGET.tokenBudget,
    maxMessages: BUDGET.maxMessages,
    ...overrides,
  }
}

// ---------------------------------------------------------------- independent_exploration seeds

export interface ExplorationRecord {
  id: string
  flag: boolean
  code: string
}

export interface ExplorationSeed {
  task: "independent_exploration"
  files: Array<{ file: string; lines: ExplorationRecord[] }>
  expected: { flagged: Array<{ file: string; code: string }> }
}

export function makeExplorationSeed(): ExplorationSeed {
  const files = ["part-a.txt", "part-b.txt", "part-c.txt"].map((file) => {
    const stem = file.replace(".txt", "")
    const flaggedIndex = randomInt(0, 6)
    const lines: ExplorationRecord[] = []
    for (let i = 0; i < 6; i++) {
      const flag = i === flaggedIndex
      lines.push({
        id: `${stem}-r${i + 1}`,
        flag,
        code: flag ? randomBytes(4).toString("hex") : "-",
      })
    }
    return { file, lines }
  })
  const expected = {
    flagged: files.map((entry) => ({
      file: entry.file,
      code: entry.lines.find((line) => line.flag)!.code,
    })),
  }
  return { task: "independent_exploration", files, expected }
}

export function writeExplorationSeed(workspaceDir: string, seed: ExplorationSeed): void {
  const dataDir = join(workspaceDir, "data")
  mkdirSync(dataDir, { recursive: true })
  for (const entry of seed.files) {
    const body = entry.lines
      .map((line) => `id=${line.id} flag=${line.flag ? 1 : 0} code=${line.code}`)
      .join("\n")
    writeFileSync(join(dataDir, entry.file), body + "\n", "utf8")
  }
}

// ---------------------------------------------------------------- private_aggregation seeds

export interface PrivateClue {
  file: string
  number: number
  word: string
}

export interface PrivateSeed {
  task: "private_aggregation"
  private: Record<"A" | "B" | "C", PrivateClue>
  expected: { sum: number; words: string[] }
}

export function makePrivateSeed(): PrivateSeed {
  const members = ["A", "B", "C"] as const
  const privateData = {} as Record<"A" | "B" | "C", PrivateClue>
  for (const id of members) {
    privateData[id] = {
      file: `private/${id}.txt`,
      number: randomInt(100, 1000),
      word: `w${randomBytes(3).toString("hex")}`,
    }
  }
  return {
    task: "private_aggregation",
    private: privateData,
    expected: {
      sum: members.reduce((total, id) => total + privateData[id].number, 0),
      words: members.map((id) => privateData[id].word).sort(),
    },
  }
}

export function writePrivateSeed(workspaceDir: string, seed: PrivateSeed): void {
  const privateDir = join(workspaceDir, "private")
  mkdirSync(privateDir, { recursive: true })
  for (const id of ["A", "B", "C"] as const) {
    const clue = seed.private[id]
    writeFileSync(join(workspaceDir, clue.file), `member=${id}\nnumber=${clue.number}\nword=${clue.word}\n`, "utf8")
  }
}
