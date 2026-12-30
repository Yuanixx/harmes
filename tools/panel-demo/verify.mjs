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
 * Usage: node tools/panel-demo/verify.mjs [--no-shots]
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import { launchChrome } from "./cdp.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../..")
const indexUrl = "file:///" + path.join(repo, "tools", "panel-demo", "index.html").replace(/\\/g, "/")
const shotsDir = path.join(repo, "docs", "assets", "panel")
const noShots = process.argv.includes("--no-shots")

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
      const root = document.querySelector(${q(scope)}) || document;
      const els = [...root.querySelectorAll('button, [role="button"]')];
      const el = els.find(e => (e.innerText || '').includes(${q(text)}));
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
  const toastText = () => c.evaluate("document.getElementById('toast').innerText")
  const alertCount = () => c.evaluate(`document.querySelectorAll('#panel-root [role="alert"]').length`)
  const alertHasClose = () =>
    c.evaluate(`(() => {
      const a = document.querySelector('#panel-root [role="alert"]');
      return !!a && [...a.querySelectorAll('button')].some(b => (b.innerText || '').trim() === '关闭');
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
        "scenario=normal&screen=member&selmember=A&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=tasks&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=activity&theme=dark&width=" + width + "&shot=1",
        "scenario=normal&screen=resources&theme=dark&width=" + width + "&shot=1",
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
    record("responsive: 360/420/720/1100 × home + 7 detail screens without horizontal overflow; body scrolls", true)

    // ------------------------------------------------- 1. running home + member detail
    await page("scenario=normal&screen=home&theme=dark&width=360&shot=1", 360, 760)
    await waitText("正在运行 · 只读")
    {
      const text = await panelText()
      assert(text.includes("构建可复用的 Markdown 解…") && text.includes("展开完整目标"), "long objective collapses to a short title with an expand affordance")
      assert(await clickText("展开完整目标"), "expand full objective")
      await waitText("构建可复用的 Markdown 解析库")
      assert((await panelText()).includes("收起完整目标"), "expanded objective offers collapse")
      assert(await clickText("收起完整目标"), "collapse objective")
      await waitGone("收起完整目标")
      assert((await panelText()).includes("构建可复用的 Markdown 解…"), "objective collapses back to the short title")
      assert(text.includes("3 个成员 · 正在运行 · 只读"), "natural meta line with read-only")
      assert(text.includes("1 / 5"), "verified progress 1 / 5")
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
      assert(text.includes("团队已结束 · 预算耗尽"), "notice text")
      assert(text.includes("交付验收") && text.includes("尚无记录"), "acceptance verdict line")
      assert(text.indexOf("交付验收") < text.indexOf("团队执行"), "acceptance verdict comes before team execution")
      assert(text.includes("0 / 5") && text.includes("已提交 0 / 5") && text.includes("独立验收") && text.includes("—"), "verified/acceptance metrics with basis subtitle")
      assert(text.includes("200.3k") && text.includes("预算 200,000 tokens") && text.includes("100.2%") && text.includes("超额 308"), "compact token metric with budget denominator and overage")
      assert(!text.includes("缓存读取"), "no standalone cache-read metric row")
      assert(text.includes("尚无独立验收记录；预算耗尽时，团队还有 5 项任务未完成互验。"), "plain-language terminal conclusion")
      assert(!text.includes("两行结论不同"), "old two-verdict wording is replaced by the conclusion")
      assert(text.includes("查看协作记录") && text.includes("团队信息") && text.includes("复制摘要"), "drilldown rows and copy summary")
      assert(!text.includes("查看验收证据") && !text.includes("查看资源明细"), "no duplicate acceptance/resources drill rows")
      assert(!/handoff|broadcast|reward\s*\d|已读回执|启发式|幂等|\bt\d+\b/.test(text), "terminal home hides internal jargon")
      assert(await clickText("关闭"), "dismiss notice")
      await c.sleep(80)
      assert((await alertCount()) === 0, "notice dismissed")
      assert((await panelText()).includes("团队执行"), "terminal summary remains after dismissing notice")
      record("terminal home: verdicts, conclusion, metrics with basis, drilldowns and single dismissible notice", true)
    }
    assert(await clickText("Token 消耗"), "open resources from the token metric row")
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

    // ------------------------------------------------- 4. vertical flow steps still demo the new IA
    await page("scenario=freetier&theme=dark&width=420&shot=0", 420, 760)
    await waitText("团队执行")
    for (const [index, text] of [
      [0, "团队执行"],
      [1, "用量拆分（观测增长）"],
      [2, "查看相关任务"],
      [3, "任务编号 t1"],
      [4, "全部活动"],
    ]) {
      assert(await step(index), `flow step ${index + 1} exists`)
      await waitText(text)
      if (index === 3) {
        const overlapText = await panelText()
        assert(overlapText.includes("相似度 0.86（启发式评分，不是概率）"), "flow step 4 lands on overlap detail")
      }
    }
    record("flow guide: 5 steps navigate the new home → resources → member → overlap → activity drills", true)

    // ------------------------------------------------- 5. independent acceptance scenarios
    await page("scenario=accepted-over-budget&screen=home&theme=light&width=420&shot=1", 420, 760)
    await waitText("通过 ✓")
    {
      const text = await panelText()
      assert(text.includes("6 / 6") && text.includes("180.5k") && text.includes("预算 180,000 tokens") && text.includes("超额 500"), "accepted home metrics with denominator and overage")
      assert(text.includes("交付物已通过独立验收；团队因预算耗尽结束。"), "single plain-language conclusion")
      assert(text.indexOf("交付验收") < text.indexOf("团队执行"), "acceptance verdict comes first")
      assert(await clickText("独立验收"), "open acceptance from the acceptance metric row")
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
      assert(text.includes("尚无独立验收记录；团队已完成全部互验。"), "conclusion keeps acceptance distinct from team execution")
      assert(!text.includes("独立验收通过"), "never infer acceptance from completed")
      assert(await clickText("独立验收"), "open acceptance from the acceptance metric row")
      await waitText("暂无验收记录")
      const acc = await panelText()
      assert(acc.includes("尚无独立验收记录") && acc.includes("0 条"), "empty acceptance honest")
      record("acceptance: completed without records stays 尚无记录 and never inferred", true)
    }

    // ------------------------------------------------- 6. activity: natural/raw expand, usage fold, filters, out-of-order, long list
    await page("scenario=normal&screen=activity&theme=dark&width=420&shot=1", 420, 760)
    await waitText("共 19 条活动")
    {
      const text = await panelText()
      assert(text.includes("显示用量采样 (2)") && text.includes("Agent B 交接给 Agent C"), "natural activity + collapsed usage")
      assert(!text.includes("消息类型") && !text.includes("handoff"), "raw records stay collapsed")
      assert(await clickText("Agent B 交接给 Agent C"), "expand activity row")
      await waitText("消息类型 handoff")
      const expanded = await panelText()
      assert(expanded.includes("#19 · message ·") && expanded.includes("正文：README 已补完，测试写好后请 C 一起复核 t3。"), "expanded raw event and full text")
      assert(await clickText("Agent B 交接给 Agent C"), "collapse activity row")
      await waitGone("消息类型 handoff")
      assert(await clickText("显示用量采样 (2)"), "show usage samples")
      await waitText("隐藏用量采样")
      assert((await panelText()).includes("记录了一次用量变化"), "usage sample row visible")
      assert(await setSelect("B"), "member filter select")
      await waitText("清除筛选")
      const filtered = await panelText()
      assert(filtered.includes("显示 9 / 全部 19 条") || filtered.includes("显示 9 / 全部 21 条"), "filtered count visible")
      assert(await clickText("清除筛选"), "clear activity filters")
      await waitText("共 21 条活动")
      record("activity: natural summary, raw details only when expanded, usage toggle, member filter and restore", true)
    }

    await page("scenario=out-of-order&screen=activity&theme=dark&width=420&shot=1", 420, 760)
    await waitText("共 2 条活动")
    {
      await c.waitFor("(document.getElementById('flow-status').innerText || '').includes('已回放事件流')", 7000, "stream replay status")
      const text = await panelText()
      assert(!text.includes("#40"), "duplicate seq 40 never rendered")
      assert(await clickText("编写同步器测试"), "expand #41 row")
      await waitText("#41 · task.created ·")
      assert(await clickText("同步器实现中，测试可以并行写。"), "expand #42 row")
      await waitText("#42 · message ·")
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
      assert((await toastVisible()) && !(await toastText()).includes("reward"), "toast shown without reward wording")
      assert(await clickText("关闭"), "dismiss notice")
      await c.sleep(80)
      assert((await alertCount()) === 0, "notice dismissed")
      assert((await panelText()).includes("团队执行"), "terminal status remains")
      record("duplicate terminal: one toast/notice per terminal state; status stays visible after dismiss", true)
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
