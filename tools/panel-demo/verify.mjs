#!/usr/bin/env node
/**
 * Drives the offline panel prototype in headless Chrome (via CDP) and verifies the redesigned
 * single-home + drilldown experience: flat natural-language home, member detail, task detail
 * with overlap diagnostics, activity expand/raw records, independent acceptance, resources,
 * team info, issues/auth diagnostics, terminal notice, back stack, responsive widths, themes
 * and flow steps. Also captures the screenshots under docs/assets/panel/.
 *
 * This verifies the offline prototype only. It does not load the native OpenCode GUI plugin and
 * never contacts a model or a real team.
 *
 * Usage: node tools/panel-demo/verify.mjs [--no-shots | --shots-dir <directory>]
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { launchChrome } from "./cdp.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../..")
const indexUrl = "file:///" + path.join(repo, "tools", "panel-demo", "index.html").replace(/\\/g, "/")
const { values } = parseArgs({ options: { "no-shots": { type: "boolean" }, "shots-dir": { type: "string" } } })
const shotsDir = path.resolve(values["shots-dir"] ?? path.join(repo, "docs", "assets", "panel"))
const noShots = values["no-shots"]

const results = []
function record(name, ok, detail = "") {
  results.push({ name, ok, detail })
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`)
}
function assert(cond, message) {
  if (!cond) throw new Error(message)
}
function q(text) {
  return JSON.stringify(text)
}

async function main() {
  const browser = await launchChrome()
  const c = browser.client
  const page = async (query, width, height) => {
    await c.setViewport(width, height)
    await c.navigate(`${indexUrl}?${query}`)
    await c.waitFor(
      "!!document.querySelector('#panel-root') && document.querySelector('#panel-root').innerText.length > 0 && (!!document.querySelector('#panel-root .scroll-y') || /加载团队失败|无权查看|还没有可见/.test(document.querySelector('#panel-root').innerText))",
      6000,
      "panel root",
    )
  }
  const panelText = () => c.evaluate("document.querySelector('#panel-root').innerText")
  const hasText = (text) => c.evaluate(`document.querySelector('#panel-root').innerText.includes(${q(text)})`)
  const waitText = (text, timeout = 7000) =>
    c.waitFor(`document.querySelector('#panel-root').innerText.includes(${q(text)})`, timeout, text)
  const waitGone = (text, timeout = 4000) =>
    c.waitFor(`!document.querySelector('#panel-root').innerText.includes(${q(text)})`, timeout, "gone: " + text)
  const clickText = (text, scope = "#panel-root") =>
    c.evaluate(`(() => {
      const root = document.querySelector(${q(scope)});
      if (!root) return false;
      const els = [...root.querySelectorAll('button, [role="button"]')];
      const el = els.find(e => e.getAttribute('aria-label') === ${q(text)}) || els.find(e => (e.innerText || '').includes(${q(text)}));
      if (!el) return false;
      el.click();
      return true;
    })()`)
  const clickBack = () =>
    c.evaluate(`(() => {
      const el = document.querySelector('#panel-root [aria-label="返回"]');
      if (!el) return false;
      el.click();
      return true;
    })()`)
  const headerTitle = () =>
    c.evaluate("(document.querySelector('#panel-root [aria-label=\"返回\"]') || {}).innerText || ''")
  const setSelect = (value) =>
    c.evaluate(`(() => {
      const selects = [...document.querySelectorAll('#panel-root select')];
      for (const sel of selects) {
        if ([...sel.options].some(o => o.value === ${q(value)})) {
          sel.value = ${q(value)};
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
      return false;
    })()`)
  const selectScenario = (id) =>
    c.evaluate(`(() => {
      const sel = document.getElementById('scenario-select');
      if (!sel) return false;
      sel.value = ${q(id)};
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`)
  const step = (index) => c.evaluate(`(() => { const b = document.querySelector('[data-step="${index}"]'); if (!b) return false; b.click(); return true; })()`)
  const key = (k) => c.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${q(k)}, bubbles: true }))`)
  const toastVisible = () => c.evaluate("document.getElementById('toast').classList.contains('is-visible')")
  const alertCount = () => c.evaluate(`document.querySelectorAll('#panel-root [role="alert"]').length`)
  const alertHasClose = () =>
    c.evaluate(`(() => {
      const a = document.querySelector('#panel-root [role="alert"]');
      return a?.querySelector('button[aria-label="关闭结束提示"]')?.innerText.trim() === '关闭';
    })()`)
  const tabCount = () => c.evaluate(`document.querySelectorAll('#panel-root [role="tab"], #panel-root .tabs').length`)
  const bodyMetrics = () =>
    c.evaluate(`(() => {
      const panel = document.getElementById('panel');
      const scroller = document.querySelector('#panel-root .scroll-y');
      const pr = panel.getBoundingClientRect();
      const sr = scroller ? scroller.getBoundingClientRect() : null;
      return {
        panelH: Math.round(pr.height),
        panelW: Math.round(pr.width),
        bodyH: sr ? Math.round(scroller.clientHeight) : 0,
        ratio: sr ? scroller.clientHeight / pr.height : 0,
        scrollH: scroller ? scroller.scrollHeight : 0,
        clientH: sr ? scroller.clientHeight : 0,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      };
    })()`)
  const overflowMetrics = () =>
    c.evaluate(`(() => {
      const root = document.getElementById('panel-root');
      const panel = document.getElementById('panel');
      const rect = panel.getBoundingClientRect();
      const main = root.querySelector('.scroll-y');
      return {
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        panelW: Math.round(rect.width),
        rootScrollW: root.scrollWidth,
        rootClientW: root.clientWidth,
        hasScroller: !!main,
      };
    })()`)

  try {
    await c.send("Page.enable")
    await c.send("Runtime.enable")

    // ------------------------------------------------- 0. layout budgets
    for (const scenario of ["normal", "freetier"]) {
      for (const [width, height] of [
        [360, 760],
        [420, 760],
        [1100, 760],
      ]) {
        await page(`scenario=${scenario}&screen=home&theme=dark&width=${width}&shot=1`, width, height)
        await waitText(scenario === "normal" ? "正在运行 · 只读" : "开发 Python 待办事项管理工具")
        const m = await bodyMetrics()
        assert(m.ratio >= 0.65, `${scenario} home ${width}×${height}: body is ${(m.ratio * 100).toFixed(1)}% of panel, need >= 65% (${m.bodyH}/${m.panelH})`)
        assert(m.scrollW <= width, `${scenario} home ${width}: horizontal page overflow (${m.scrollW})`)
      }
    }
    record("layout: home body height >= 65% of panel at 360/420/1100 × 760 (normal & freetier)", true)

    for (const width of [360, 420, 720, 1100]) {
      for (const query of [
        "scenario=normal&screen=home&theme=dark&width=" + width + "&shot=1",
        "scenario=merged-progress&screen=home&theme=dark&width=" + width + "&shot=1",
        "scenario=merged-progress&screen=home&theme=light&width=" + width + "&shot=1",
        "scenario=normal&screen=member&selmember=A&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=tasks&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=activity&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=resources&theme=dark&width=" + width + "&shot=1",
        "scenario=freetier&screen=analysis&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=goal&theme=dark&width=" + width + "&shot=1",
        "scenario=accepted-over-budget&screen=acceptance&theme=dark&width=" + width + "&shot=1",
        "scenario=auth-failure&screen=issues&theme=dark&width=" + width + "&shot=1",
      ]) {
        await page(query, width, 760)
        const m = await overflowMetrics()
        const label = `${width}px ${query.split("&").slice(0, 2).join("&")}`
        assert(m.innerW === width, `${label}: viewport should be ${width} (got ${m.innerW})`)
        assert(m.panelW === width, `${label}: panel width should be ${width} (got ${m.panelW})`)
        assert(m.scrollW <= width, `${label}: horizontal page overflow (${m.scrollW})`)
        assert(m.rootScrollW <= m.rootClientW + 1, `${label}: horizontal panel overflow (${m.rootScrollW} > ${m.rootClientW})`)
        assert(m.hasScroller, `${label}: body must scroll`)
      }
    }
    record("responsive: 360/420/720/1100 × home + 8 detail screens without horizontal overflow; body scrolls", true)

    // ------------------------------------------------- 1. running home + member detail
    await page("scenario=normal&screen=home&theme=dark&width=360&shot=1", 360, 760)
    await waitText("正在运行 · 只读")
    {
      const text = await panelText()
      assert(text.includes("构建可复用的 Markdown") && text.includes("展开"), "long objective collapses to a short title with an expand affordance")
      assert(await clickText("展开完整目标"), "expand full objective")
      await waitText("构建可复用的 Markdown 解析库")
      assert((await panelText()).includes("收起"), "expanded objective offers collapse")
      assert(await clickText("收起完整目标"), "collapse objective")
      await waitGone("收起")
      assert((await panelText()) === text, "objective collapses back to the short title")
      assert(text.includes("3 名成员 · 正在运行 · 只读"), "natural meta line with read-only")
      assert(text.includes("已提交 2/5") && text.includes("已互验 1/5"), "t0 verified and t4 done both count as submitted")
      assert(text.includes("正在实现解析器 src/parser.py") && text.includes("正在编写解析器测试 tests/test_parser.py") && text.includes("等待任务"), "member task lines in natural language")
      assert(text.includes("最近活动") && text.includes("Agent B 交接给 Agent C"), "natural recent activity")
      assert(text.includes("查看全部活动") && text.includes("团队信息"), "drilldown rows")
      assert(text.includes("任务 1/5") && text.includes("84k tokens · 42%"), "sticky footer")
      assert(!/handoff|broadcast|reward\s*\d|已读回执|启发式|幂等|\bt\d+\b/.test(text), "home must hide internal jargon and task ids")
      assert((await tabCount()) === 0, "top tabs are removed")
      record("home: goal, progress, flat members, natural recent activity, footer and no jargon", true)
    }
    assert(await clickText("Agent A"), "member row clickable")
    await waitText("正在工作")
    {
      const text = await panelText()
      assert((await headerTitle()).includes("Agent A"), "detail header shows the member name")
      assert(text.includes("当前任务") && text.includes("实现解析器 src/parser.py"), "current task")
      assert(text.includes("工作文件") && text.includes("src/parser.py"), "work files")
      assert(text.includes("协作记录") && text.includes("→"), "collaboration records")
      assert(text.includes("总处理量") && text.includes("29,500"), "processed tokens")
      assert(text.includes("缓存读取") && text.includes("20,000"), "cache read")
      assert(!text.includes("打开 Agent 会话"), "unverified session jump is not shown")
      assert(await clickText("查看相关任务"), "related tasks action")
      await waitText("显示 1 / 全部 5")
      assert((await clickBack()), "back from filtered tasks")
      await waitText("正在工作")
      assert(await clickBack(), "back from member")
      await waitText("正在运行 · 只读")
      record("member: status, current task, files, natural collaboration, usage and back stack", true)
    }

    // ------------------------------------------------- 2. tasks flow (normal) + overlap (freetier)
    assert(await clickText("任务 1/5"), "footer opens tasks")
    await waitText("全部 5")
    {
      const text = await panelText()
      assert(text.includes("独立验收：CLI 往返与错误输入"), "natural task list title missing")
      assert(text.includes("等待前置任务"), "natural task hint missing")
      assert(!text.includes("任务编号") && !/\bt\d\b/.test(text), "task ids stay out of the list")
      assert(text.includes("前置依赖 5") && text.includes("工作文件占用") && text.includes("src/parser.py"), "dependency and file summaries")
    }
    assert(await clickText("前置依赖 5"), "expand dependencies")
    await c.waitFor(`document.querySelector('#panel-root .collapsible-body')?.innerText.includes('→')`, 3000, "dependency edges")
    const edges = await c.evaluate(`document.querySelector('#panel-root .collapsible-body').innerText`)
    assert((edges.match(/→/g) ?? []).length === 5 && edges.includes("尚未满足") && edges.includes("已满足"), "expanded graph contains all five edges and their states")
    assert(await clickText("前置依赖 5"), "collapse dependencies")
    await c.waitFor(`!document.querySelector('#panel-root .collapsible-body')`, 3000, "collapsed graph")
    assert(await clickText("确定输入格式与边界"), "open task detail")
    await waitText("任务编号 t0")
    {
      const text = await panelText()
      assert(text.includes("完成与验证") && text.includes("验证人"), "task detail sections")
      assert(text.includes("team_verify"), "read-only note in task detail")
      assert(await clickBack(), "back closes narrow task detail first")
      await waitText("全部 5")
      assert(await clickBack(), "back returns home")
      await waitText("正在运行 · 只读")
      record("tasks: flat natural list, detail keeps raw ids, narrow back closes detail then returns home", true)
    }

    await page("scenario=freetier&screen=tasks&task=t1&owner=A&status=open&theme=dark&width=420&shot=1", 420, 760)
    await waitText("当前筛选未显示该任务")
    {
      const text = await panelText()
      assert(text.includes("任务编号 t1") && text.includes("实现 harmes-todo CLI"), "selected task detail stays visible under excluding filter")
      assert(await clickText("清除筛选"), "clear filters button")
      await waitGone("当前筛选未显示该任务")
      const after = await panelText()
      assert(!after.includes("当前筛选未显示该任务"), "banner gone after clearing filters")
      assert(after.includes("相似度 0.86（启发式评分，不是概率）"), "overlap score labelled heuristic")
      assert(after.includes("不会自动取消、合并或重新分配任务"), "overlap stays advisory")
      assert(await clickText("查看对方"), "switch to overlapping task")
      await waitText("任务编号 t5")
      const t5 = await panelText()
      assert(t5.includes("实现 harmes-todo CLI（todo.py、测试"), "t5 detail title")
      record("tasks overlap: filter-excluded target keeps restore path; raw overlap diagnostics in detail; switch to t5", true)
    }

    // ------------------------------------------------- 3. terminal home + resources + member
    await page("scenario=freetier&screen=home&theme=dark&width=420&shot=1", 420, 760)
    await waitText("团队执行")
    {
      const text = await panelText()
      assert((await alertCount()) === 1 && (await alertHasClose()), "one slim terminal notice with close")
      assert(text.includes("已结束") && text.includes("只读"), "notice includes status and read-only mode")
      assert(text.includes("交付验收") && text.includes("尚无记录"), "acceptance verdict line")
      assert(text.indexOf("交付验收") < text.indexOf("团队执行"), "acceptance verdict comes before team execution")
      assert(text.includes("已提交 0/5") && text.includes("已互验 0/5"), "progress uses active task count")
      assert(text.includes("Token 预算") && text.includes("200,308") && text.includes("/ 200,000") && text.includes("超出 0.2%") && text.includes("超出 308"), "exact token count with denominator and overage")
      assert(/Token 预算\s*含缓存读取/.test(text) && /用量明细\s*缓存读取占 80%/.test(text), "budget identifies cache inclusion and usage link shows its share")
      assert(text.includes("预算耗尽时，仍有 5 项任务未完成互验。"), "plain-language terminal conclusion")
      assert(!text.includes("两行结论不同"), "old two-verdict wording is replaced by the conclusion")
      assert(text.includes("协作记录") && text.includes("团队信息") && text.includes("运行分析") && text.includes("复制摘要"), "drilldown rows and copy summary")
      assert(!text.includes("查看验收证据") && !text.includes("查看资源明细"), "no duplicate acceptance/resources drill rows")
      assert(!/handoff|broadcast|reward\s*\d|已读回执|启发式|幂等|\bt\d+\b/.test(text), "terminal home hides internal jargon")
      assert(await clickText("关闭结束提示", '#panel-root [role="alert"]'), "dismiss notice")
      await c.sleep(80)
      assert((await alertCount()) === 0, "notice dismissed")
      const dismissed = await panelText()
      assert(dismissed.includes("团队执行") && dismissed.includes("已结束") && dismissed.includes("200,308"), "terminal summary remains after dismissing notice")
      record("terminal home: verdicts, conclusion, progress, budget, drilldowns and single dismissible notice", true)
    }
    assert(await clickText("用量明细"), "open resources from the budget section")
    await waitText("用量拆分（观测增长）")
    {
      const text = await panelText()
      assert(text.includes("200,308 / 200,000 tokens") && text.includes("100.2%") && text.includes("超额 308"), "budget real numbers")
      assert(text.includes("进度条在 100% 处填满") && text.includes("未提供金额来源，不显示估算"), "overage and missing cost notes")
      assert(text.includes("总处理量") && text.includes("缓存读取量") && text.includes("成员用量"), "split totals and member usage")
      assert(await clickText("Agent A"), "member usage row opens member detail")
      await waitText("查看相关任务")
      const memberText = await panelText()
      assert(memberText.includes("离线"), "offline member status shown")
      assert(memberText.includes("62,593") && memberText.includes("50,000"), "member detail numbers")
      assert(memberText.includes("harmes-todo") && memberText.includes("查看相关任务"), "member detail files and link")
      assert(await clickBack(), "back to resources")
      await waitText("用量拆分（观测增长）")
      assert(await clickBack(), "back to terminal home")
      await waitText("团队执行")
      record("resources: overage, split, missing cost, per-member links; back stack returns through resources", true)
    }

    // ------------------------------------------------- 3b. run analysis screen (terminal + running)
    assert(await clickText("运行分析"), "open run analysis from terminal home")
    await waitText("执行阶段")
    {
      const text = await panelText()
      assert(text.includes("总量") && text.includes("200,308 / 200,000 tokens") && text.includes("100.2%"), "analysis totals share the ledger's exact numbers")
      assert(text.includes("缓存读取") && text.includes("160,256（占分项 80%）"), "cache read shown with its share")
      assert(text.includes("模型输出") && text.includes("3,821") && text.includes("输出 2,312") && text.includes("推理 1,509"), "model output split")
      assert(text.includes("输入（未缓存）") && text.includes("缓存写入"), "all five breakdown parts listed")
      assert(text.includes("按成员汇总") && text.includes("Agent B") && text.includes("70,754"), "per-member summary")
      for (const label of ["理解目标与环境检查", "文件阅读与代码探索", "代码实现", "测试与修复", "交叉验证"]) {
        assert(text.includes(label), `phase ${label} present`)
      }
      assert(text.includes("创建团队 → 首次代码修改") && text.includes("全队首次提交 → 随后首次验证（可能跨任务）"), "key timing/consumption metrics")
      assert(!text.includes("按任务查看互验等待"), "no task waits without submission or verification events")
      assert(text.includes("预算耗尽前最后几步") && text.includes("这 5 步共消耗 197,600 tokens"), "last steps before budget exhaustion")
      assert(text.includes("重复操作记录") && text.includes("重复读取同一文件") && text.includes("重复获取团队状态") && text.includes("重复执行相同测试"), "repeated operation rows present")
      assert(text.includes("不可获得") && text.includes("采集建议："), "unavailable data is visibly labelled with collection advice")
      assert(text.includes("协作事件覆盖") && /采样合计\s*197,600 tokens/.test(text), "coverage is based on sampled usage")
      assert(/有协作事件\s*63,100 tokens（占采样 31\.9%）/.test(text), "activity share excludes unsampled usage")
      assert(/未见协作事件\s*134,500 tokens（2 个窗口）/.test(text) && /账本未覆盖\s*2,708 tokens/.test(text), "quiet windows and unsampled ledger usage are separate")
      assert(!/有效工作|无有效产出|无效重复|潜在浪费|上限估计/.test(text), "coverage does not rate productivity")
      assert(text.includes("口径与不可获得清单") && text.includes("不可获得 "), "basis and unavailable list shown")
      assert((await headerTitle()).includes("运行分析"), "screen title is 运行分析")
      assert(await clickBack(), "back to terminal home from analysis")
      await waitText("团队执行")
      record("run analysis: totals/members/phases/metrics/operations/event coverage + visible unavailable labels; back returns home", true)
    }
    await page("scenario=normal&screen=analysis&theme=dark&width=360&shot=0", 360, 760)
    await waitText("执行阶段")
    {
      const text = await panelText()
      assert(text.includes("运行中") && text.includes("按成员汇总") && text.includes("执行阶段"), "running team also opens analysis")
      assert(text.includes("团队尚未触发预算耗尽，不适用。"), "no exhaustion event => explicitly not applicable")
      assert(text.includes("用量采样 2 次"), "coverage reports how many usage samples were available")
      assert(/t0 · 确定输入格式与边界\s*Agent C → Agent A · 100ms/.test(text), "same-task verification names and elapsed time")
      assert(/t4 · 补充 README 使用说明\s*Agent B 提交 · 未见验证/.test(text), "unverified submission has no invented duration")
      record("run analysis: running team entry works with explicit not-applicable exhaustion note", true)
    }

    // ------------------------------------------------- 4. vertical flow steps still demo the new IA
    await page("scenario=freetier&theme=dark&width=420&shot=0", 420, 760)
    await waitText("团队执行")
    for (const [index, text] of [
      [0, "团队执行"],
      [1, "用量拆分（观测增长）"],
      [2, "执行阶段"],
      [3, "查看相关任务"],
      [4, "任务编号 t1"],
      [5, "全部活动"],
    ]) {
      assert(await step(index), `flow step ${index + 1} exists`)
      await waitText(text)
      if (index === 4) {
        const overlapText = await panelText()
        assert(overlapText.includes("相似度 0.86（启发式评分，不是概率）"), "flow step 5 lands on overlap detail")
      }
    }
    record("flow guide: 6 steps navigate the new home → resources → analysis → member → overlap → activity drills", true)

    // ------------------------------------------------- 5. independent acceptance scenarios
    await page("scenario=accepted-over-budget&screen=home&theme=light&width=420&shot=1", 420, 760)
    await waitText("交付验收")
    {
      const text = await panelText()
      assert(text.includes("通过") && text.includes("6 条") && text.includes("180,500") && text.includes("/ 180,000") && text.includes("超出 500"), "accepted home evidence count and exact budget")
      assert(text.includes("预算耗尽") && (text.match(/团队执行/g) ?? []).length === 1, "single execution verdict")
      assert(text.indexOf("交付验收") < text.indexOf("团队执行"), "acceptance verdict comes first")
      assert(await clickText("验收证据"), "open the acceptance evidence row")
      await waitText("验收记录")
      const acc = await panelText()
      assert(acc.includes("记录数量") && acc.includes("6 条") && acc.includes("external-verifier"), "acceptance counts and source")
      assert((acc.match(/证据：verifier\.log/g) ?? []).length === 6, "all six records shown with evidence")
      assert(acc.includes("独立验收记录来自外部验收器"), "acceptance note")
      record("acceptance: passed 6/6 shown with all records and independent verdict note", true)
    }
    await page("scenario=completed-unaccepted&screen=home&theme=dark&width=420&shot=1", 420, 760)
    await waitText("团队执行")
    {
      const text = await panelText()
      assert(text.includes("已完成") && text.includes("交付验收") && text.includes("尚无记录"), "completed but unaccepted home")
      assert(text.includes("已互验 3/3") && text.includes("团队互验不能替代独立验收。"), "conclusion keeps acceptance distinct from team execution")
      assert(!text.includes("独立验收通过"), "never infer acceptance from completed")
      assert(await clickText("验收证据"), "open the empty acceptance evidence row")
      await waitText("暂无验收记录")
      const acc = await panelText()
      assert(acc.includes("尚无独立验收记录") && acc.includes("0 条"), "empty acceptance honest")
      record("acceptance: completed without records stays 尚无记录 and never inferred", true)
    }

    await page("scenario=merged-progress&screen=home&theme=dark&width=360&shot=1", 360, 760)
    await waitText("已提交 2/2")
    {
      const text = await panelText()
      assert(/交付验收\s*通过\s*团队执行\s*预算耗尽/.test(text) && text.includes("预算耗尽时，仍有 2 项任务未完成互验。"), "acceptance passed independently of unfinished verification")
      assert(text.includes("已互验 0/2") && !text.includes("0/4") && text.includes("已合并 2 项") && text.includes("不计入进度"), "merged tasks excluded from progress")
      assert(text.includes("已结束 · 用时 27.6 秒") && text.includes("214,130") && text.includes("/ 200,000") && text.includes("超出 14,130") && text.includes("超出 7.1%") && text.includes("缓存读取占 78.5%"), "duration, budget and cache share")
      assert(text.includes("双人协作解一道封闭排程题") && !text.includes("交付写在"), "short title hides the rest of the goal")
      assert(await clickText("展开完整目标"), "expand merged objective")
      await waitText("五场报告各一次")
      assert(await clickText("收起完整目标"), "collapse merged objective")
      await waitGone("五场报告各一次")
      for (const [owner, title, id, evidence] of [["A", "确定排程约束与交付物清单", "t1", "schedule/constraints.md"], ["B", "编排五场报告的顺序与相互依赖", "t2", "schedule/reports.md"]]) {
        assert(await clickText(`${owner}，${title}，未互验`), `open ${id} from home by its accessible name`)
        await waitText(`任务编号 ${id}`)
        assert(await hasText(evidence), `${id} shows its own evidence`)
        assert(await clickBack(), `close ${id} to the narrow task list`)
        await waitText("全部 2 · 已提交 2/2 · 已验证 0/2")
        assert(await clickBack(), `back home from the task list after ${id}`)
        await waitText("已互验 0/2")
      }
      assert(await clickText("任务进度，已提交 2/2　已互验 0/2，查看全部任务"), "open active task list")
      await waitText("全部 2 · 已提交 2/2")
      assert(await clickBack(), "back from active task list")
      await waitText("已互验 0/2")
      assert(await clickText("已合并 2 项"), "open merged task history")
      await waitText("已合并/已撤销 2")
      assert(await clickText("重复：编排五场报告"), "open merged task")
      await waitText("合并/撤销记录")
      assert(await hasText("任务编号 t4") && await hasText("重复任务合并记录"), "merge evidence visible")
      assert(await clickText("合并目标：重复：确定排程约束与交付物清单"), "follow t4 to t3")
      await waitText("任务编号 t3")
      assert(await clickText("合并目标：确定排程约束与交付物清单"), "follow t3 to its active target")
      await waitText("任务编号 t1")
      record("merged progress: two active tasks, two merged tasks and navigable history", true)
    }

    // ------------------------------------------------- 6. activity: natural/raw expand, usage fold, filters, out-of-order, long list
    await page("scenario=normal&screen=activity&theme=dark&width=420&shot=1", 420, 760)
    await waitText("全部活动")
    {
      const text = await panelText()
      assert(text.includes("显示用量采样 (2)") && text.includes("Agent B 交接给 Agent C"), "natural activity + collapsed usage")
      assert(!text.includes("消息类型") && !text.includes("handoff"), "raw records stay collapsed")
      assert(await clickText("Agent B 交接给 Agent C"), "expand activity row")
      await waitText("消息类型：")
      const expanded = await panelText()
      assert(expanded.includes("#19") && expanded.includes("README 已补完，测试写好后请 C 一起复核 t3。") && !expanded.includes("handoff"), "expanded Chinese source and full text")
      assert(await clickText("Agent B 交接给 Agent C"), "collapse activity row")
      await waitGone("消息类型：")
      assert(await clickText("显示用量采样 (2)"), "show usage samples")
      await waitText("隐藏用量采样")
      assert((await panelText()).includes("记录了一次用量变化"), "usage sample row visible")
      assert(await setSelect("B"), "member filter select")
      await waitText("清除筛选")
      const filtered = await panelText()
      assert(/显示 \d+ \/ 全部 \d+ 条/.test(filtered), "filtered count visible")
      assert(await clickText("清除筛选"), "clear activity filters")
      await waitGone("清除筛选")
      record("activity: natural summary, expanded details, usage toggle, member filter and restore", true)
    }

    for (const theme of ["dark", "light"]) {
      await page(`scenario=receipts&screen=member&selmember=C&theme=${theme}&width=320&shot=1`, 320, 760)
      await waitText("请复核中文文件名")
      assert((await panelText()).includes("正在核对中文文件名"), "shows current work despite five newer outgoing broadcasts")
      assert(await clickText("请复核中文文件名"), "open incoming broadcast")
      await waitText("最后附上导入结果截图。")
      const text = await panelText()
      assert(/Agent C（[^）]*已读/.test(text) && /Agent D（[^）]*失败/.test(text), "individual read and failure states")
      assert(!/已读消息|标记已读 m|message\.(observed|read)|notice\.coalesced|member\.intent/.test(text), "no bare receipt or event codes")
      assert((await bodyMetrics()).scrollW <= 320, "expanded broadcast fits narrow viewport")
      assert(await clickText("查看任务 t3"), "linked task opens")
      await waitText("任务编号 t3")
      assert(await clickBack(), "return to original broadcast")
      await waitText("最后附上导入结果截图。")
      assert(await clickBack(), "return to inbox")
      await waitText("正在核对中文文件名")
      record(`receipts: inbox → full message → task and back (${theme}, 320px)`, true)
    }

    await page("scenario=out-of-order&screen=activity&theme=dark&width=420&shot=1", 420, 760)
    await waitText("共 2 条活动")
    {
      await c.waitFor("(document.getElementById('flow-status').innerText || '').includes('已回放事件流')", 7000, "stream replay status")
      const text = await panelText()
      assert(!text.includes("#40"), "duplicate seq 40 never rendered")
      assert(await clickText("编写同步器测试"), "expand #41 row")
      await waitText("#41")
      assert(await clickText("同步器实现中，测试可以并行写。"), "expand #42 row")
      await waitText("#42")
      const expanded = await panelText()
      assert(!expanded.includes("#40 ·"), "duplicate snapshot event still absent")
      record("out-of-order: snapshot 40 + stream 40/42/41/42 renders only 41 and 42 once", true)
    }

    await page("scenario=long-list&screen=activity&theme=dark&width=420&shot=1", 420, 760)
    await waitText("显示用量采样 (1000)")
    {
      assert(await clickText("显示用量采样 (1000)"), "show 1000 usage samples")
      await waitText("隐藏用量采样")
      assert((await panelText()).includes("共 "), "long list still renders")
      record("long list: 1,000 usage samples stay folded by default and expand on demand", true)
    }

    // ------------------------------------------------- 7. auth diagnostics, duplicate terminal, empty, themes
    await page("scenario=auth-failure&screen=home&theme=dark&width=420&shot=1", 420, 760)
    await waitText("疑似全员鉴权失败")
    {
      const text = await panelText()
      assert(text.includes("需要注意") && text.includes("3 名成员的用量读取出现鉴权错误"), "natural issue row")
      assert(text.includes("查看全部问题"), "issues link")
      assert(await clickText("疑似全员鉴权失败"), "open issues")
      await waitText("服务端：运行中；诊断：疑似全员鉴权失败")
      const issues = await panelText()
      assert(issues.includes("服务端团队状态保持为「运行中」；诊断不修改团队状态，也不自动重试。"), "diagnostic does not mutate state")
      assert(issues.includes("恢复建议") && issues.includes("证据事件"), "recovery advice and evidence")
      assert((issues.match(/服务端：运行中；诊断：/g) ?? []).length === 1, "diagnostic not duplicated")
      record("auth failure: home issue row opens full diagnostic; running state never changes", true)
    }

    await page("scenario=duplicate-terminal&screen=home&theme=dark&width=420&shot=0", 420, 760)
    await waitText("团队执行")
    {
      assert((await alertCount()) === 1, "one terminal notice for duplicate terminal deliveries")
      assert(!(await toastVisible()), "terminal deliveries must not show a global toast")
      await c.waitFor(`!document.querySelector('#panel-root [role="alert"]')`, 3500, "inline notice expires automatically")
      assert((await panelText()).includes("团队执行"), "terminal status remains")
      record("duplicate terminal: one temporary inline notice; persistent status and no global toast", true)
    }

    await page("scenario=first-run&screen=home&theme=dark&width=420&shot=1", 420, 760)
    await waitText("还没有可见的团队")
    {
      const text = await panelText()
      assert(text.includes("受控演示探针") && text.includes("neither the manager nor a member"), "empty scope and forbidden probe separated")
      assert(text.includes("未连接真实团队"), "demo scope note")
      record("empty/first-run: empty scope shows probe rejection separately without leaking data", true)
    }

    // theme switch changes computed background and keeps the demo label
    await page("scenario=freetier&screen=home&theme=dark&width=420&shot=0", 420, 900)
    await waitText("团队执行")
    const darkBg = await c.evaluate("getComputedStyle(document.getElementById('panel')).backgroundColor")
    assert(await clickText("浅色", "#toolbar"), "theme switcher")
    await c.sleep(200)
    const lightBg = await c.evaluate("getComputedStyle(document.getElementById('panel')).backgroundColor")
    assert(darkBg !== lightBg, `dark and light backgrounds should differ (${darkBg} vs ${lightBg})`)
    assert((await panelText()).includes("演示数据 · 离线夹具"), "demo label persists in both themes")
    record("theme: light/dark switch changes tokens and keeps the demo-data label", true)

    // Esc priority in the prototype (narrow task detail → detail, non-home → back, home → notice)
    await page("scenario=freetier&screen=tasks&task=t1&theme=dark&width=420&shot=0", 420, 760)
    await waitText("任务编号 t1")
    await key("Escape")
    await waitText("全部 5")
    assert((await headerTitle()).includes("任务"), "Esc closed the task detail to the list")
    await key("Escape")
    await waitText("团队执行")
    await key("Escape")
    await c.sleep(80)
    assert((await alertCount()) === 0, "Esc on home dismissed the notice")
    record("keyboard: Esc closes narrow task detail, then goes back home, then dismisses notice", true)

    // ------------------------------------------------- 8. screenshots
    if (!noShots) {
      const shot = async (file, query, width, height) => {
        await page(query, width, height)
        await c.sleep(300)
        const out = path.join(shotsDir, file)
        await c.screenshot(out)
        return out
      }
      const files = []
      for (const width of [360, 420]) {
        files.push(await shot(`home-merged-progress-${width}x760.png`, `scenario=merged-progress&screen=home&theme=dark&width=${width}&shot=1`, width, 760))
      }
      files.push(await shot("home-merged-progress-light-360x760.png", "scenario=merged-progress&screen=home&theme=light&width=360&shot=1", 360, 760))
      files.push(await shot("home-unaccepted-360x760.png", "scenario=completed-unaccepted&screen=home&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("home-running-360x760.png", "scenario=normal&screen=home&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("home-running-light-360x760.png", "scenario=normal&screen=home&theme=light&width=360&shot=1", 360, 760))
      files.push(await shot("home-terminal-360x760.png", "scenario=freetier&screen=home&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("home-terminal-accepted-360x760.png", "scenario=accepted-over-budget&screen=home&theme=light&width=360&shot=1&notice=0", 360, 760))
      files.push(await shot("member-360x760.png", "scenario=normal&screen=member&selmember=A&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("tasks-overlap-360x760.png", "scenario=freetier&screen=tasks&task=t1&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("tasks-overlap-1100x760.png", "scenario=freetier&screen=tasks&task=t1&theme=dark&width=1100&shot=1", 1100, 760))
      files.push(await shot("activity-360x760.png", "scenario=normal&screen=activity&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("acceptance-360x760.png", "scenario=accepted-over-budget&screen=acceptance&theme=light&width=360&shot=1", 360, 760))
      files.push(await shot("resources-360x760.png", "scenario=freetier&screen=resources&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("analysis-360x760.png", "scenario=freetier&screen=analysis&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("goal-360x760.png", "scenario=normal&screen=goal&theme=dark&width=360&shot=1", 360, 760))
      files.push(await shot("issues-auth-360x760.png", "scenario=auth-failure&screen=issues&theme=dark&width=360&shot=1", 360, 760))
      record("screenshots captured", true, files.map((f) => path.relative(repo, f)).join(", "))
    }
  } catch (err) {
    record("unexpected failure", false, err && err.stack ? err.stack.split("\n").slice(0, 4).join(" | ") : String(err))
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    for (const f of failed) console.log("FAILED: " + f.name + " — " + f.detail)
    process.exit(1)
  }
}

main()
