"""生成单文件、可离线打开的交互式回放报告（无外部依赖）。"""
from __future__ import annotations

import json
from typing import Any


def _trim_runs(runs: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, run in runs.items():
        res = dict(run["result"])
        acc = res.get("acceptance")
        if acc:
            acc = dict(acc)
            acc["results"] = [
                {**r, "detail": (r.get("detail") or "")[:400]} for r in acc["results"]
            ]
            res["acceptance"] = acc
        events = []
        for e in run["events"]:
            e2 = dict(e)
            if e2.get("type") == "acceptance.result":
                e2["results"] = [
                    {"cid": r["cid"], "ok": r["ok"]} for r in e2.get("results", [])
                ]
            events.append(e2)
        out[key] = {
            "key": key,
            "label": run["label"],
            "result": res,
            "retro": run["retro"],
            "events": events,
            "snapshots": run["snapshots"],
            "messages": run["messages"],
        }
    return out


def build_html(payload: dict[str, Any]) -> str:
    data = json.dumps(_trim_runs(payload["runs"]), ensure_ascii=False).replace("</", "<\\/")
    meta = json.dumps({
        "generatedAt": payload.get("generated_at", ""),
        "objective": payload["objective"],
        "criteria": payload["criteria"],
        "constraints": payload["constraints"],
        "order": payload["order"],
        "defaultRun": payload.get("default_run", "team"),
    }, ensure_ascii=False).replace("</", "<\\/")

    html = _TEMPLATE
    html = html.replace("__META__", meta).replace("__DATA__", data)
    return html


_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>HARMES · 团队协作回放与报告</title>
<style>
  :root{
    --bg:#0c1014; --panel:#131a21; --panel2:#0f151b; --line:#22303c; --text:#e6edf3;
    --muted:#8ba0b3; --accent:#4aa8ff; --ok:#3fb950; --bad:#f85149; --warn:#d29922;
    --chip:#1a2630;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);
       font:14px/1.65 "Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
  header{padding:22px 28px 10px;border-bottom:1px solid var(--line);
         background:linear-gradient(180deg,#101820,var(--bg))}
  h1{margin:0;font-size:20px;letter-spacing:.12em}
  h1 span{color:var(--accent)}
  .sub{color:var(--muted);margin-top:6px;font-size:13px}
  .wrap{max-width:1180px;margin:0 auto;padding:18px 22px 60px}
  .runs{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin:16px 0}
  .run{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;
       cursor:pointer;transition:.15s;text-align:left;color:var(--text)}
  .run:hover{border-color:#35506a}
  .run.active{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}
  .run .name{font-weight:600;font-size:13px}
  .run .stat{font-size:12px;color:var(--muted);margin-top:6px}
  .pill{display:inline-block;padding:1px 8px;border-radius:99px;font-size:11px;font-weight:700}
  .pill.ok{background:rgba(63,185,80,.15);color:var(--ok)}
  .pill.bad{background:rgba(248,81,73,.15);color:var(--bad)}
  .tabs{display:flex;gap:6px;border-bottom:1px solid var(--line);margin-top:4px}
  .tab{background:none;border:none;color:var(--muted);padding:10px 14px;cursor:pointer;font-size:13px;
       border-bottom:2px solid transparent}
  .tab.active{color:var(--text);border-bottom-color:var(--accent)}
  section{display:none;padding-top:16px}
  section.active{display:block}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
  .card .k{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}
  .card .v{font-size:20px;font-weight:700;margin-top:4px}
  table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
  th{color:var(--muted);font-weight:600;font-size:12px}
  pre.minimap{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:14px;
       overflow-x:auto;font:12.5px/1.5 Consolas,"Cascadia Mono",monospace;color:#c9d7e3}
  .row{display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start}
  .col{flex:1 1 320px;min-width:280px}
  .control{display:flex;align-items:center;gap:10px;margin:14px 0}
  .control input[type=range]{flex:1;accent-color:var(--accent)}
  button.btn{background:var(--chip);border:1px solid var(--line);color:var(--text);border-radius:8px;
             padding:7px 14px;cursor:pointer;font-size:13px}
  button.btn:hover{border-color:var(--accent)}
  .agent{display:flex;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;
         background:var(--panel2);border:1px solid var(--line);margin-bottom:6px;font-size:12.5px}
  .agent b{font-family:Consolas,monospace}
  .st{color:var(--muted)}
  .st.working{color:var(--accent)} .st.exploring{color:var(--warn)}
  .st.blocked{color:var(--bad)} .st.idle{color:var(--ok)}
  .task{margin-bottom:8px}
  .task .t{display:flex;justify-content:space-between;font-size:12px;color:var(--muted)}
  .bar{height:7px;background:#1c2730;border-radius:6px;overflow:hidden;margin-top:3px}
  .bar > i{display:block;height:100%;background:linear-gradient(90deg,#2f81f7,#4aa8ff)}
  .ev{font:12px/1.5 Consolas,monospace;border-left:2px solid var(--line);padding:3px 0 3px 10px;
      margin:3px 0;color:#c3d0dc;word-break:break-word}
  .ev b{color:var(--accent);font-weight:600}
  .ev.msg{border-left-color:var(--warn)} .ev.rework{border-left-color:var(--bad)}
  .msg{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--accent);
       border-radius:8px;padding:10px 12px;margin-bottom:8px}
  .msg.challenge{border-left-color:var(--bad)} .msg.finding{border-left-color:var(--warn)}
  .msg.offer_help{border-left-color:var(--ok)} .msg.accept{border-left-color:#a371f7}
  .msg.proposal{border-left-color:#d29922} .msg.handoff{border-left-color:var(--ok)}
  .msg.request_help{border-left-color:#58a6ff} .msg.share{border-left-color:#8b949e}
  .msg.emergency{border-left-color:var(--bad)} .msg.assembly{border-left-color:#a371f7}
  .msg.broadcast{border-left-color:#58a6ff}
  .msg .head{font-size:12px;color:var(--muted);display:flex;gap:8px;flex-wrap:wrap}
  .msg .perf{font-weight:700;color:var(--text)}
  .msg .body{margin-top:4px;font-size:13px}
  .msg .evi{margin-top:6px;font:11.5px/1.5 Consolas,monospace;color:var(--muted);
             white-space:pre-wrap;word-break:break-word}
  ul.retro{margin:6px 0 0;padding-left:18px}
  ul.retro li{margin-bottom:6px}
  .retro h3{font-size:14px;margin:14px 0 4px}
  .hint{color:var(--muted);font-size:12px;margin-top:6px}
  .reward{font-family:Consolas,monospace;color:var(--muted);font-size:12.5px;margin-top:10px}
  footer{color:var(--muted);font-size:12px;border-top:1px solid var(--line);margin-top:30px;padding-top:12px}
</style>
</head>
<body>
<header>
  <h1>HARMES <span>·</span> 团队协作回放与报告</h1>
  <div class="sub" id="objective"></div>
</header>
<div class="wrap">
  <div class="runs" id="runs"></div>
  <div class="tabs" id="tabs">
    <button class="tab active" data-tab="overview">总览 / 验收</button>
    <button class="tab" data-tab="replay">逐步回放</button>
    <button class="tab" data-tab="comms">团队通信</button>
    <button class="tab" data-tab="retro">赛后复盘</button>
  </div>

  <section id="tab-overview" class="active"></section>

  <section id="tab-replay">
    <div class="control">
      <button class="btn" id="playBtn">▶ 播放</button>
      <input type="range" id="slider" min="1" value="1" />
      <span class="st" id="tickLabel"></span>
    </div>
    <div class="row">
      <div class="col">
        <pre class="minimap" id="minimap"></pre>
        <div id="agents"></div>
        <div id="benchList"></div>
      </div>
      <div class="col">
        <div class="card"><div class="k">Tasks</div><div id="tasks"></div></div>
        <div class="card" style="margin-top:10px"><div class="k">Events @ tick</div><div id="events"></div></div>
      </div>
    </div>
  </section>

  <section id="tab-comms"></section>
  <section id="tab-retro"></section>

  <footer>
    本页面由 Harmes 运行时自动生成，单文件离线可用。验收结果由独立验收器真实执行得到；
    认知策略为脚本化模拟（见 docs/MVP-report.md 的诚实声明）。
  </footer>
</div>

<script>
const META = __META__;
const DATA = __DATA__;
const KEYS = META.order.filter(k => DATA[k]);
let cur = META.defaultRun in DATA ? META.defaultRun : KEYS[0];
let tickIdx = 0, timer = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));

function init() {
  $("objective").textContent = "目标：" + META.objective;
  renderRuns();
  bindTabs();
  selectRun(cur);
}

function renderRuns() {
  $("runs").innerHTML = KEYS.map(k => {
    const r = DATA[k].result;
    const pill = r.success ? '<span class="pill ok">通过</span>' : '<span class="pill bad">未通过</span>';
    return `<button class="run${k===cur?' active':''}" data-k="${k}">
      <div class="name">${esc(DATA[k].label)}</div>
      <div class="stat">${pill} ${r.passed}/${r.total} · ${r.ticks} tick · ${r.tokens} tok</div>
    </button>`;
  }).join("");
  document.querySelectorAll(".run").forEach(el => el.onclick = () => selectRun(el.dataset.k));
}

function bindTabs() {
  document.querySelectorAll(".tab").forEach(b => b.onclick = () => {
    document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x === b));
    document.querySelectorAll("section").forEach(s => s.classList.toggle("active", s.id === "tab-" + b.dataset.tab));
  });
}

function selectRun(k) {
  cur = k; tickIdx = 0; stopPlay();
  const snaps = DATA[k].snapshots;
  const sl = $("slider"); sl.max = snaps.length; sl.value = 1;
  sl.oninput = () => { stopPlay(); tickIdx = Number(sl.value) - 1; renderReplay(); };
  $("playBtn").onclick = togglePlay;
  renderRuns(); renderOverview(); renderReplay(); renderComms(); renderRetro();
}

function renderOverview() {
  const run = DATA[cur], r = run.result, acc = r.acceptance || {results: []};
  const cards = [
    ["结果", r.success ? "通过" : "未通过"],
    ["验收项", `${r.passed}/${r.total}`],
    ["Ticks", r.ticks],
    ["Token 当量", r.tokens],
    ["消息数", r.messages],
    ["发现(带证据)", r.findings],
    ["质疑", r.challenges],
    ["请求支援", r.request_help ?? 0],
    ["提案 / 协商", r.proposals ?? 0],
    ["交接(handoff)", r.handoffs ?? 0],
    ["返工任务", r.rework_units],
    ["主动支援", r.supports],
    ["交叉验证", r.verified_tasks],
    ["文件冲突", r.file_conflicts ?? 0],
    ["扩编 / 收缩", `${r.expansions ?? 0} / ${r.contractions ?? 0}`],
    ["停摆恢复", r.stalls ?? 0],
  ].map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${esc(v)}</div></div>`).join("");
  const rows = (acc.results || []).map(x => `<tr>
      <td><b>${esc(x.cid)}</b></td><td>${esc(x.text)}</td>
      <td><span class="pill ${x.ok ? "ok" : "bad"}">${x.ok ? "PASS" : "FAIL"}</span></td>
      <td style="color:var(--muted);font:12px Consolas,monospace">${esc(x.detail)}</td></tr>`).join("");
  const reward = Object.entries(r.reward_by_agent || {}).map(([a, v]) => `${a}=${v}`).join("  ");
  $("tab-overview").innerHTML = `
    <div class="grid">${cards}</div>
    <div class="reward">团队唯一收益：R_team = ${r.team_reward}   各成员获得相同值：${esc(reward)}</div>
    <div class="hint">策略状态：${esc(JSON.stringify(r.strategy))} · 结束原因：${esc(r.reason)}</div>
    <table><thead><tr><th>ID</th><th>验收标准</th><th>判定</th><th>证据 / 输出</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function renderReplay() {
  const run = DATA[cur], snaps = run.snapshots;
  if (!snaps.length) return;
  tickIdx = Math.max(0, Math.min(tickIdx, snaps.length - 1));
  const s = snaps[tickIdx], prev = tickIdx > 0 ? snaps[tickIdx - 1] : null;
  $("slider").value = tickIdx + 1;
  $("tickLabel").textContent = `tick ${s.tick} / ${snaps[snaps.length - 1].tick}`;
  $("minimap").textContent = s.minimap;
  $("agents").innerHTML = s.agents.map(a => `<div class="agent">
      <span><b>${esc(a.id)}</b> ${esc(a.name)}</span>
      <span class="st ${esc(a.status)}">${esc(a.status)} · ${esc(a.task || (a.explore_topic ? "explore:" + a.explore_topic : "-"))}</span>
    </div>`).join("");
  $("benchList").innerHTML = (s.benched && s.benched.length)
    ? `<div class="hint">待命（已下场）：${esc(s.benched.join(", "))}</div>` : "";
  $("tasks").innerHTML = Object.entries(s.tasks).map(([tid, t]) => {
    const pct = t.units ? Math.round(100 * t.progress / t.units) : 0;
    return `<div class="task">
      <div class="t"><span>${esc(tid)} · ${esc(t.title)}</span>
      <span>${esc(t.status)}${t.owner ? " @" + esc(t.owner) : ""}${t.reworks ? " · 返工" + t.reworks : ""}${t.verified_by ? " · 验证 " + esc(t.verified_by) : ""}</span></div>
      <div class="bar"><i style="width:${t.status === "done" ? 100 : pct}%"></i></div></div>`;
  }).join("");
  const evs = run.events.filter(e => e.t === s.tick);
  $("events").innerHTML = evs.length ? evs.map(e => evLine(e)).join("") : '<div class="ev">（无事件）</div>';
}

function evLine(e) {
  const {t, type, actor, ...rest} = e;
  const compact = {};
  Object.keys(rest).forEach(k => {
    if (["results"].includes(k)) return;
    let v = rest[k];
    if (typeof v === "string" && v.length > 150) v = v.slice(0, 150) + "…";
    compact[k] = v;
  });
  const cls = type === "agent.message" ? "ev msg" : (type.includes("rework") || type.includes("refut") ? "ev rework" : "ev");
  return `<div class="${cls}"><b>${esc(type)}</b> @${esc(actor)} ${esc(JSON.stringify(compact))}</div>`;
}

function renderComms() {
  const msgs = DATA[cur].messages;
  if (!msgs.length) { $("tab-comms").innerHTML = '<div class="hint">本模式没有产生任何团队通信。</div>'; return; }
  $("tab-comms").innerHTML = msgs.map(m => `<div class="msg ${esc(m.performative)}">
      <div class="head"><span class="perf">${esc(m.performative)}</span>
        <span>t${m.tick}</span><span>${esc(m.sender)} → ${esc(m.to)}</span>
        ${m.refs && m.refs.length ? `<span>refs: ${esc(m.refs.join(","))}</span>` : ""}</div>
      <div class="body">${esc(m.text)}</div>
      ${m.evidence ? `<div class="evi">证据：${esc(m.evidence)}</div>` : ""}
    </div>`).join("");
}

function renderRetro() {
  const ret = DATA[cur].retro;
  const block = (title, items) => `<div class="retro"><h3>${title}</h3>
      ${items.length ? `<ul class="retro">${items.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : '<div class="hint">无</div>'}</div>`;
  $("tab-retro").innerHTML = `<div class="row">
    <div class="col">${block("有效行为", ret.worked)}</div>
    <div class="col">${block("失败行为 / 成本", ret.failed)}</div>
    <div class="col">${block("下次改进", ret.next_time)}</div></div>`;
}

function togglePlay() {
  if (timer) { stopPlay(); return; }
  $("playBtn").textContent = "⏸ 暂停";
  timer = setInterval(() => {
    const snaps = DATA[cur].snapshots;
    if (tickIdx >= snaps.length - 1) { stopPlay(); return; }
    tickIdx += 1; renderReplay();
  }, 750);
}
function stopPlay() { if (timer) clearInterval(timer); timer = null; const b = $("playBtn"); if (b) b.textContent = "▶ 播放"; }

init();
</script>
</body>
</html>
"""
