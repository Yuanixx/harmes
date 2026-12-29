#!/usr/bin/env node
/**
 * Drives the offline panel prototype in headless Chrome (via CDP) and checks the interactions
 * that the static fixtures cannot prove on their own: the vertical flow, tab switching, keyboard
 * shortcuts, terminal notice dedupe, out-of-order replay, cross-session scope, responsive widths
 * and light/dark themes. Also captures the key screenshots under docs/assets/panel/.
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
    await c.waitFor("!!document.querySelector('#panel-root') && document.querySelector('#panel-root').innerText.length > 0", 6000, "panel root")
  }
  const panelText = () => c.evaluate("document.querySelector('#panel-root').innerText")
  const hasText = (text) => c.evaluate(`document.querySelector('#panel-root').innerText.includes(${q(text)})`)
  const waitText = (text, timeout = 7000) =>
    c.waitFor(`document.querySelector('#panel-root').innerText.includes(${q(text)})`, timeout, text)
  const clickText = (text, scope = "#panel-root") =>
    c.evaluate(`(() => {
      const root = document.querySelector(${q(scope)}) || document;
      const els = [...root.querySelectorAll('button, [role="button"], [role="tab"]')];
      const el = els.find(e => (e.innerText || '').includes(${q(text)}));
      if (!el) return false;
      el.click();
      return true;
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
  const activeTab = () => c.evaluate("(document.querySelector('.tab.is-active') || {}).innerText || ''")

  try {
    await c.send("Page.enable")
    await c.send("Runtime.enable")

    // ---------------------------------------------------------------- 1. vertical flow (freetier)
    await page("scenario=freetier&theme=dark&width=420", 1440, 1000)
    await waitText("200,308 / 200,000 tokens")
    {
      const text = await panelText()
      assert(text.includes("疑似重复任务（启发式提醒）"), "overview should show the overlap advisory")
      assert(text.includes("t1 ↔ t5"), "overview should list the t1 ↔ t5 pair")
      assert(text.includes("仅作启发式提醒"), "overlap must be labelled as advisory")
      assert(text.includes("只读"), "panel should be marked read-only")
      record("flow: overview shows budget exhaustion, overlap advisory and read-only badge", true)
    }

    // step 1: discover budget anomaly
    assert(await step(0), "step 1 button")
    await c.sleep(150)
    assert((await activeTab()).includes("概览"), "step 1 should land on overview")
    record("flow 1: discover budget anomaly lands on overview", true)

    // step 2: expand budget
    assert(await step(1), "step 2 button")
    await waitText("用量拆分（观测增长）")
    {
      const text = await panelText()
      assert(text.includes("进度条在 100% 处填满"), "over-budget bar note")
      assert(text.includes("总处理量"), "processed total label")
      assert(text.includes("缓存读取量"), "cache read label")
      assert(text.includes("未提供金额来源，不显示估算"), "no cost source must not fabricate an amount")
      assert(text.includes("样本不足，不预估耗尽时间"), "no depletion forecast")
      assert(text.includes("超额 308"), "overage amount")
      assert((await activeTab()).includes("动态"), "step 2 should land on activity")
      record("flow 2: budget drawer expands with split, overage and no fabricated cost", true)
    }

    // step 3: offline members
    assert(await step(2), "step 3 button")
    await waitText("0/3 在线")
    {
      const text = await panelText()
      assert(text.includes("0/3 在线"), "all three members should be offline")
      assert(text.includes("62,593") && text.includes("70,754") && text.includes("66,961"), "member usage numbers")
      record("flow 3: offline members show per-member usage and share", true)
    }

    // step 4: open overlapping task
    assert(await step(3), "step 4 button")
    await waitText("疑似与 t5 重叠")
    {
      const text = await panelText()
      assert(text.includes("面板只读：验证任务需由其他成员在会话中调用 team_verify"), "task detail read-only note")
      assert(text.includes("不提供替成员验证的按钮"), "no verify button")
      assert(text.includes("协作锁"), "file locks section")
      assert(text.includes("协作提示，不假定会拦截写入"), "locks are advisory")
      record("flow 4: overlapping task detail shows advisory, evidence gaps and locks", true)
    }

    // step 5: results and evidence
    assert(await step(4), "step 5 button")
    await waitText("团队执行（服务端状态）")
    {
      const text = await panelText()
      assert(text.includes("团队执行（服务端状态）"), "team execution row")
      assert(text.includes("交付物验收（独立验收）"), "deliverable acceptance row")
      assert(text.includes("尚无独立验收记录"), "no acceptance record")
      assert(text.includes("已验证任务只表示任务计数"), "no fake progress percentage")
      assert(text.includes("只读 · 不启动模型 · 不改变团队状态"), "footer stays visible")
      assert((await activeTab()).includes("结果"), "step 5 should land on results")
      record("flow 5: results separate team execution from independent acceptance", true)
    }

    // ---------------------------------------------------------------- 2. keyboard + notice dedupe
    await clickText("概览", "#panel-root")
    await c.sleep(120)
    await key("ArrowRight")
    await c.sleep(120)
    assert((await activeTab()).includes("任务"), "ArrowRight should move to tasks")
    await key("ArrowLeft")
    await c.sleep(120)
    assert((await activeTab()).includes("概览"), "ArrowLeft should move back to overview")
    await key("3")
    await c.sleep(120)
    assert((await activeTab()).includes("动态"), "3 should jump to activity")
    await key("4")
    await c.sleep(120)
    assert((await activeTab()).includes("结果"), "4 should jump to results")
    record("keyboard: ArrowLeft/ArrowRight and 1–4 switch tabs", true)

    {
      const before = await hasText("该提示每个团队终态只出现一次")
      assert(before, "terminal notice banner should be visible on first load")
      await key("Escape")
      await c.sleep(150)
      assert(!(await hasText("该提示每个团队终态只出现一次")), "Escape should dismiss the notice")
      await clickText("动态", "#panel-root")
      await c.sleep(150)
      await clickText("概览", "#panel-root")
      await c.sleep(150)
      assert(!(await hasText("该提示每个团队终态只出现一次")), "switching tabs must not re-show the notice")
      await clickText("刷新快照", "#toolbar")
      await c.sleep(500)
      assert(!(await hasText("该提示每个团队终态只出现一次")), "refresh must not re-show the notice")
      record("notice: dismissed terminal notice never re-appears on tab switch or refresh", true)
    }

    // copy summary
    await clickText("结果", "#panel-root")
    await c.sleep(150)
    assert(await clickText("复制脱敏摘要", "#panel-root"), "copy summary button")
    await c.waitFor("document.getElementById('toast').innerText.includes('已复制脱敏摘要')", 3000, "copy toast")
    record("copy: redacted summary copies and confirms via toast", true)

    // ---------------------------------------------------------------- 3. duplicate terminal delivery
    assert(await selectScenario("duplicate-terminal"), "scenario select")
    await waitText("团队 team_demo_duplicate")
    await c.waitFor("document.getElementById('toast').classList.contains('is-visible')", 4000, "terminal toast")
    {
      const t = await toastText()
      assert(t.includes("团队 team_demo_duplicate") && t.includes("已完成"), "toast should announce the terminal state once")
      assert(await hasText("该提示每个团队终态只出现一次"), "banner shown")
      assert(await clickText("关闭", "#panel-root"), "close banner")
      await c.sleep(150)
      assert(!(await hasText("该提示每个团队终态只出现一次")), "banner dismissed")
      // wait for the toast to fade, then refresh: it must not pop again
      await c.sleep(4500)
      assert(!(await toastVisible()), "toast should fade out")
      await clickText("刷新快照", "#toolbar")
      await c.sleep(700)
      assert(!(await toastVisible()), "refresh must not re-toast the same terminal state")
      await clickText("结果", "#panel-root")
      await waitText("历史中 team.result_delivered 事件 3 条")
      record("duplicate terminal: notice once, history keeps all 3 deliveries", true)
    }

    // ---------------------------------------------------------------- 4. out-of-order replay
    assert(await selectScenario("out-of-order"), "scenario select")
    await c.waitFor("(document.getElementById('flow-status').innerText || '').includes('已回放事件流：#40、#42、#41、#42')", 9000, "replay log")
    assert(await clickText("动态", "#panel-root"), "activity tab")
    await waitText("动态 2 / 2")
    {
      const text = await panelText()
      const count41 = (text.match(/#41\b/g) || []).length
      assert(count41 === 1, `#41 should appear exactly once in the timeline (got ${count41})`)
      assert(text.includes("#42"), "42 present")
      record("out-of-order: replay 40,42,41,42 dedupes to #41 and #42 only", true)
    }

    // ---------------------------------------------------------------- 5. scope, auth failure, acceptance
    assert(await selectScenario("first-run"), "scenario select")
    await waitText("当前会话没有可见的 Harmes 团队")
    {
      const text = await panelText()
      assert(text.includes("权限不足示例（另一个会话的团队）"), "forbidden probe shown")
      assert(text.includes("panel_forbidden"), "server error code shown")
      assert(text.includes("不会创建团队，也不会启动模型"), "empty state explains no model start")
      record("scope: empty session shows no foreign teams and explains panel_forbidden", true)
    }

    assert(await selectScenario("auth-failure"), "scenario select")
    await waitText("疑似全员鉴权失败")
    {
      const text = await panelText()
      assert(text.includes("服务端团队状态保持为「运行中」"), "diagnostic does not mutate status")
      assert(text.includes("恢复建议"), "recovery advice")
      record("auth failure: diagnostics shown while server status stays running", true)
    }

    assert(await selectScenario("accepted-over-budget"), "scenario select")
    await waitText("交付待办 CLI 并通过外部验收")
    assert(await clickText("结果", "#panel-root"), "results tab")
    await waitText("独立验收通过 6/6")
    {
      const text = await panelText()
      assert(text.includes("两行结论不同，分别成立"), "both conclusions stand")
      assert(text.includes("external-verifier"), "acceptance source")
      record("accepted-over-budget: acceptance passed and team budget_exhausted shown separately", true)
    }

    assert(await selectScenario("completed-unaccepted"), "scenario select")
    await waitText("尚无独立验收记录", 7000)
    assert(await clickText("结果", "#panel-root"), "results tab")
    await waitText("团队执行（服务端状态）")
    {
      const text = await panelText()
      assert(text.includes("团队状态、reward 与成员互验都不能替代独立交付验收"), "completed is not acceptance")
      assert(text.includes("两行结论不同，分别成立"), "conclusions differ")
      record("completed-unaccepted: reward 1 without acceptance record is called out", true)
    }

    assert(await selectScenario("long-list"), "scenario select")
    await waitText("长任务与大列表压力场景（100 个任务、上千条事件）", 7000)
    {
      assert(await clickText("任务", "#panel-root"), "tasks tab")
      await waitText("任务 100", 7000)
      assert(await clickText("动态", "#panel-root"), "activity tab")
      await waitText("已折叠 1000 条高频 usage.sampled 采样", 7000)
      assert(await clickText("显示用量采样 (1000)", "#panel-root"), "expand usage samples")
      await waitText("隐藏用量采样")
      assert((await panelText()).includes("用量采样"), "usage sample rows appear when expanded")
      // narrow switcher is a select: switch to the legacy minimal team
      const switched = await c.evaluate(`(() => {
        const sel = [...document.querySelectorAll('#panel-root select')].find(s => [...s.options].some(o => o.textContent.includes('旧版状态')));
        if (!sel) return false;
        const opt = [...sel.options].find(o => o.textContent.includes('旧版状态'));
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`)
      assert(switched, "team switcher select should list the legacy team")
      await c.sleep(350)
      assert(await clickText("概览", "#panel-root"), "overview tab")
      await waitText("无管理器会话（旧版 / RPC 团队）", 7000)
      record("long list: 100-task team renders, 1,000 usage samples collapse/expand, switcher opens legacy team", true)
    }

    // ---------------------------------------------------------------- 6. responsive + themes
    for (const [width, height] of [
      [360, 780],
      [420, 860],
      [720, 900],
      [1100, 900],
    ]) {
      for (const tab of ["overview", "tasks", "activity", "results"]) {
        await page(`scenario=freetier&tab=${tab}&budget=1&task=t1&theme=dark&width=${width}&shot=1`, width, height)
        await waitText("200,308 / 200,000 tokens")
        const metrics = await c.evaluate(`(() => {
          const panel = document.getElementById('panel');
          const root = document.getElementById('panel-root');
          const rect = panel.getBoundingClientRect();
          const main = root.querySelector('.scroll-y');
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            panelW: Math.round(rect.width),
            rootScrollW: root.scrollWidth,
            rootClientW: root.clientWidth,
            hasScroller: !!main,
            scrollerOverflow: main ? main.scrollHeight >= main.clientHeight : false,
          };
        })()`)
        assert(metrics.innerW === width, `viewport should be ${width} (got ${metrics.innerW})`)
        assert(metrics.panelW === width, `panel width should be ${width} at tab ${tab} (got ${metrics.panelW})`)
        assert(metrics.scrollW <= width, `no horizontal page overflow at ${width} (got ${metrics.scrollW})`)
        assert(metrics.rootScrollW <= metrics.rootClientW + 1, `no horizontal panel overflow at ${width}/${tab} (${metrics.rootScrollW} > ${metrics.rootClientW})`)
        assert(metrics.hasScroller, `middle zone must scroll at ${width}/${tab}`)
      }
    }
    record("responsive: 360/420/720/1100 × 4 tabs without horizontal overflow, middle zone scrolls", true)

    // theme switch changes computed background
    await page("scenario=freetier&tab=overview&theme=dark&width=420", 900, 900)
    await waitText("200,308 / 200,000 tokens")
    const darkBg = await c.evaluate("getComputedStyle(document.getElementById('panel')).backgroundColor")
    await clickText("浅色", "#toolbar")
    await c.sleep(200)
    const lightBg = await c.evaluate("getComputedStyle(document.getElementById('panel')).backgroundColor")
    assert(darkBg !== lightBg, `dark and light backgrounds should differ (${darkBg} vs ${lightBg})`)
    assert((await panelText()).includes("演示数据 · 离线夹具"), "demo data is always labelled")
    record("theme: light/dark switch changes tokens and keeps the demo-data label", true)

    // ---------------------------------------------------------------- 7. screenshots
    if (!noShots) {
      const shot = async (file, query, width, height, scrollMain = 0) => {
        await page(query, width, height)
        await c.sleep(350)
        if (scrollMain > 0) {
          await c.evaluate(`(() => { const s = document.querySelector('#panel-root .scroll-y'); if (s) s.scrollTop = ${scrollMain}; })()`)
          await c.sleep(120)
        }
        const out = path.join(shotsDir, file)
        await c.screenshot(out)
        return out
      }
      const files = []
      files.push(await shot("running.png", "scenario=normal&tab=overview&theme=dark&width=420&shot=1", 420, 840))
      files.push(await shot("budget-exhausted.png", "scenario=freetier&tab=activity&budget=1&theme=dark&width=1100&shot=1", 1100, 1220))
      files.push(await shot("results-acceptance.png", "scenario=accepted-over-budget&tab=results&theme=light&width=1100&shot=1", 1100, 1400))
      files.push(await shot("tasks-overlap.png", "scenario=freetier&tab=tasks&task=t1&theme=dark&width=1100&shot=1", 1100, 1180, 150))
      files.push(await shot("narrow-light.png", "scenario=normal&tab=overview&theme=light&width=360&shot=1", 360, 850))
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
