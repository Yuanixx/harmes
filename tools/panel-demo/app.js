/**
 * Offline interactive prototype for the Harmes panel.
 *
 * Wires the real panel modules from plugin/gui (bundled into panel-demo.bundle.js) to the DOM
 * renderer in ui-dom.js. All data comes from the sanitized fixtures in plugin/gui/fixtures.ts;
 * nothing here contacts a server, a model or the OpenCode host.
 */
(function () {
  "use strict"

  var D = window.HarmesPanelDemo
  var Dom = window.HarmesDom
  if (!D || !Dom) {
    document.body.textContent = "panel-demo.bundle.js / ui-dom.js 未加载：请先运行 node tools/panel-demo/build.mjs"
    return
  }

  var ui = Dom.createUi()
  var params = new URLSearchParams(location.search)

  var WIDTHS = [
    { id: "narrow", label: "窄屏 360", width: 360 },
    { id: "side", label: "侧栏 420", width: 420 },
    { id: "medium", label: "中屏 720", width: 720 },
    { id: "wide", label: "宽屏 1100", width: 1100 },
  ]

  var app = {
    scenarioId: params.get("scenario") || "freetier",
    theme: params.get("theme") === "light" ? "light" : "dark",
    width: Number(params.get("width")) || 420,
    shot: params.get("shot") === "1",
    controller: null,
    scenario: null,
    source: null,
    flowStep: 0,
    renderQueued: false,
    replayTimers: [],
    toastTimer: 0,
    lastNoticeKey: "",
    lastScrollKey: "",
    scrollPositions: {},
  }

  var els = {
    toolbar: document.getElementById("toolbar"),
    flow: document.getElementById("flow"),
    panel: document.getElementById("panel"),
    panelRoot: document.getElementById("panel-root"),
    stage: document.getElementById("stage"),
    toast: document.getElementById("toast"),
    demoBanner: document.getElementById("demo-banner"),
    flowStatus: document.getElementById("flow-status"),
  }

  function panelHeight() {
    if (app.shot) return Math.max(520, window.innerHeight - 36)
    var top = els.stage ? els.stage.getBoundingClientRect().top : 90
    return Math.max(520, window.innerHeight - top - 16)
  }

  function showToast(title, desc) {
    if (app.shot || !els.toast) return
    els.toast.textContent = ""
    var t = document.createElement("div")
    t.className = "toast-title"
    t.textContent = title
    els.toast.appendChild(t)
    if (desc) {
      var d = document.createElement("div")
      d.className = "toast-desc"
      d.textContent = desc
      els.toast.appendChild(d)
    }
    els.toast.classList.add("is-visible")
    clearTimeout(app.toastTimer)
    app.toastTimer = setTimeout(function () {
      els.toast.classList.remove("is-visible")
    }, 4200)
  }

  function scheduleRender() {
    if (app.renderQueued) return
    app.renderQueued = true
    requestAnimationFrame(function () {
      app.renderQueued = false
      render()
    })
  }

  function actions() {
    var c = app.controller
    function guard(promise) {
      if (promise && typeof promise.catch === "function") {
        promise.catch(function (err) {
          console.error("[panel-demo]", err)
        })
      }
    }
    return {
      back: function () {
        c.back()
      },
      goHome: function () {
        c.goHome()
      },
      selectTeam: function (teamID) {
        guard(c.switchTeam(teamID))
      },
      selectTask: function (taskID) {
        c.selectTask(taskID)
      },
      closeTaskDetail: function () {
        c.closeTaskDetail()
      },
      openTask: function (taskID) {
        c.openTask(taskID)
      },
      openTasks: function () {
        c.openTasks()
      },
      openMemberTasks: function (memberID) {
        c.openMemberTasks(memberID)
      },
      openMember: function (memberID) {
        c.openMember(memberID)
      },
      openMemberActivity: function (memberID) {
        c.openMemberActivity(memberID)
      },
      openActivity: function () {
        c.openActivity()
      },
      showTaskActivity: function (taskID) {
        c.showTaskActivity(taskID)
      },
      openAcceptance: function () {
        c.openAcceptance()
      },
      openResources: function () {
        c.openResources()
      },
      openAnalysis: function () {
        c.openAnalysis()
      },
      openGoal: function () {
        c.openGoal()
      },
      openIssues: function () {
        c.openIssues()
      },
      toggleActivityItem: function (key) {
        c.toggleActivityItem(key)
      },
      setTaskOwnerFilter: function (value) {
        c.setTaskOwnerFilter(value)
      },
      setTaskStatusFilter: function (status) {
        c.setTaskStatusFilter(status)
      },
      toggleTaskHintsOnly: function () {
        c.toggleTaskHintsOnly()
      },
      clearTaskFilters: function () {
        c.clearTaskFilters()
      },
      toggleDependencyGraph: function () {
        c.toggleDependencyGraph()
      },
      toggleObjective: function () {
        c.toggleObjective()
      },
      setActivityMember: function (memberID) {
        c.setActivityMember(memberID)
      },
      setActivityKind: function (kind) {
        c.setActivityKind(kind)
      },
      setActivityTask: function (taskID) {
        c.setActivityTask(taskID)
      },
      clearActivityFilters: function () {
        c.clearActivityFilters()
      },
      toggleUsageSamples: function () {
        c.toggleUsageSamples()
      },
      dismissNotice: function () {
        c.dismissNotice()
      },
      refresh: function () {
        guard(c.refresh())
      },
      retry: function () {
        guard(c.refresh())
      },
      goToAttention: function (target) {
        c.goToAttention(target)
      },
      copySummary: function () {
        var text = c.copySummaryText()
        if (!text) return
        var done = function () {
          showToast("已复制脱敏摘要", "内容不含 API Key、鉴权头、系统提示词或隐藏推理。")
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {
            fallbackCopy(text)
            done()
          })
        } else {
          fallbackCopy(text)
          done()
        }
      },
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement("textarea")
    ta.value = text
    ta.style.position = "fixed"
    ta.style.left = "-9999px"
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand("copy")
    } catch (e) {
      /* ignore */
    }
    document.body.removeChild(ta)
  }

  function render() {
    var c = app.controller
    if (!c) return
    var state = c.state()
    var width = app.width
    var view = Dom.createView({ dark: app.theme === "dark", reducedMotion: false })
    var ctx = {
      ui: ui,
      view: view,
      width: width,
      height: panelHeight(),
      placement: width < 480 ? "mobile" : "side",
      requestedSessionID: state.sessionID,
      state: state,
      actions: actions(),
    }
    var tree = D.renderPanel(ctx)
    var scroller = els.panelRoot.querySelector(".scroll-y")
    var currentScroll = scroller ? scroller.scrollTop : 0
    var prevKey = app.lastScrollKey
    if (prevKey) app.scrollPositions[prevKey] = currentScroll
    var nextKey = scrollKey(state)
    var keepScroll = nextKey === prevKey ? currentScroll : app.scrollPositions[nextKey] || 0
    var dom = Dom.renderTree(tree, { maxRows: 120 })
    els.panelRoot.textContent = ""
    els.panelRoot.appendChild(dom)
    var nextScroller = els.panelRoot.querySelector(".scroll-y")
    if (nextScroller) nextScroller.scrollTop = keepScroll
    app.lastScrollKey = nextKey
    els.panel.style.width = width + "px"
    els.panel.style.height = panelHeight() + "px"
    document.body.dataset.theme = app.theme
    syncToolbar(state)
  }

  function scrollKey(state) {
    var detail = state.screen === "tasks" && state.taskDetailOpen && state.selectedTaskID ? "detail:" + state.selectedTaskID : ""
    return [
      state.screen,
      state.selectedMemberID || "",
      detail,
      state.taskOwnerFilter,
      state.taskStatusFilter,
      state.taskHintsOnly ? "hints" : "-",
      state.objectiveExpanded ? "expanded" : "-",
      state.activityMember,
      state.activityKind,
      state.activityTaskID || "",
      state.expandedActivityKey || "",
    ].join("|")
  }

  function syncToolbar(state) {
    if (app.shot) return
    var tabs = els.toolbar.querySelectorAll("[data-width]")
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle("is-active", Number(tabs[i].getAttribute("data-width")) === app.width)
    }
    var themes = els.toolbar.querySelectorAll("[data-theme-btn]")
    for (var j = 0; j < themes.length; j++) {
      themes[j].classList.toggle("is-active", themes[j].getAttribute("data-theme-btn") === app.theme)
    }
    var steps = els.flow.querySelectorAll("[data-step]")
    for (var k = 0; k < steps.length; k++) {
      steps[k].classList.toggle("is-active", Number(steps[k].getAttribute("data-step")) === app.flowStep)
    }
    if (state && state.demo && els.demoBanner) {
      els.demoBanner.classList.add("is-on")
    }
  }

  // ------------------------------------------------------------------ scenarios

  function clearReplay() {
    app.replayTimers.forEach(function (id) {
      clearTimeout(id)
    })
    app.replayTimers = []
  }

  function startScenario(id) {
    var scenario = D.getScenario(id) || D.getScenario("freetier")
    clearReplay()
    if (app.controller) {
      try {
        app.controller.release()
      } catch (e) {
        /* ignore */
      }
    }
    app.scenarioId = scenario.id
    app.scenario = scenario
    app.flowStep = 0
    app.lastScrollKey = ""
    app.scrollPositions = {}
    var fixtures = scenario.fixtureIds.map(function (fid) {
      return D.getFixture(fid)
    }).filter(Boolean)
    var source = D.createFixtureDataSource(fixtures)
    app.source = source
    var controller = new D.PanelController({
      source: source,
      demo: true,
      probeTeamID: scenario.forbiddenTeamID,
      initialNoticeKeys: [],
      onChange: scheduleRender,
      notify: function (notice) {
        showToast(notice.label, "详情见 Harmes 团队面板。每个团队终态只提示一次。")
      },
    })
    app.controller = controller
    app.replayTimers.push(
      setTimeout(function () {
        controller.openSession(scenario.viewerSessionID).then(function () {
          applyInitialParams(controller)
          if (scenario.replayStream) replayStream()
          scheduleRender()
        })
      }, 0),
    )
    scheduleRender()
    if (els.flowStatus) els.flowStatus.textContent = ""
  }

  function applyInitialParams(c) {
    var screenParam = params.get("screen")
    // Legacy `tab=` links from earlier prototypes.
    var tab = params.get("tab")
    if (!screenParam && tab) {
      screenParam = tab === "overview" ? "home" : tab === "results" ? "home" : tab
    }
    var screen = ["home", "member", "tasks", "activity", "acceptance", "resources", "analysis", "goal", "issues"].indexOf(screenParam) >= 0 ? screenParam : "home"
    var task = params.get("task")
    var selMember = params.get("selmember")
    if (screen === "member") {
      var firstMember = c.state().snapshot && c.state().snapshot.members[0] ? c.state().snapshot.members[0].id : "A"
      c.openMember(selMember || firstMember)
    } else if (screen === "tasks") {
      c.openTasks()
      if (task) c.openTask(task)
    } else if (screen === "activity") {
      c.openActivity()
    } else if (screen === "acceptance") {
      c.openAcceptance()
    } else if (screen === "resources") {
      c.openResources()
    } else if (screen === "analysis") {
      c.openAnalysis()
    } else if (screen === "goal") {
      c.openGoal()
    } else if (screen === "issues") {
      c.openIssues()
    } else {
      c.goHome()
      if (selMember) c.openMember(selMember)
    }
    if (params.get("usage") === "1") c.toggleUsageSamples()
    var amember = params.get("amember") || params.get("member")
    if (amember) c.setActivityMember(amember)
    var kind = params.get("kind")
    if (kind) c.setActivityKind(kind)
    var atask = params.get("atask")
    if (atask) {
      if (screen !== "activity") c.showTaskActivity(atask)
      else c.setActivityTask(atask)
    }
    var graph = params.get("graph")
    if (graph === "1") c.toggleDependencyGraph()
    var hints = params.get("hints")
    if (hints === "1") c.toggleTaskHintsOnly()
    var noticeDismissed = params.get("notice") === "0"
    if (noticeDismissed) c.dismissNotice()
    var status = params.get("status")
    if (status && ["open", "claimed", "done", "verified"].indexOf(status) >= 0) c.setTaskStatusFilter(status)
    var owner = params.get("owner")
    if (owner) c.setTaskOwnerFilter(owner)
  }

  function replayStream() {
    var scenario = app.scenario
    var fixture = scenario && scenario.fixtureIds.length ? D.getFixture(scenario.fixtureIds[0]) : null
    if (!fixture || !Array.isArray(fixture.stream)) return
    clearReplay()
    var stream = fixture.stream.slice()
    var i = 0
    var log = []
    function step() {
      if (i >= stream.length) {
        if (els.flowStatus) {
          els.flowStatus.textContent = "已回放事件流：" + log.join("、") + "（按团队序号去重后，动态只显示一次 #41、#42）"
        }
        return
      }
      var raw = stream[i]
      var seq = raw && typeof raw === "object" ? raw.seq : "?"
      log.push("#" + seq)
      i += 1
      try {
        app.controller.receiveEvent(raw)
      } catch (e) {
        console.error("[panel-demo] replay", e)
      }
      app.replayTimers.push(setTimeout(step, 900))
    }
    app.replayTimers.push(setTimeout(step, 700))
  }

  // ------------------------------------------------------------------ flow guide

  var FLOW_STEPS = [
    {
      label: "终态首页",
      hint: "先看交付验收和团队执行，再看已提交、已互验的任务数。点标题展开目标，点任务看详情；底部可复制摘要。",
      run: function (c, a) {
        a.goHome()
        scrollMainTop()
      },
    },
    {
      label: "查看资源明细",
      hint: "点 Token 预算下的「用量明细」，查看超出预算的 308 个 Token、用量拆分和金额来源说明。选择成员可查看个人用量。",
      run: function (c, a) {
        a.openResources()
        scrollMainTop()
      },
    },
    {
      label: "查看运行分析",
      hint: "运行分析只用现有快照与事件：总消耗、缓存读取、模型输出与五项分项，按成员汇总，五个执行阶段按真实事件时间点划界（消耗为采样估算）。看「关键耗时与耗量」「预算耗尽前最后几步」「潜在浪费」与有效工作占比；数据没有的能力（如重复读取文件、重复获取团队状态、重复执行测试）显眼标注「不可获得」并给出采集建议。",
      run: function (c, a) {
        a.openAnalysis()
        scrollMainTop()
      },
    },
    {
      label: "查看成员详情",
      hint: "成员详情只保留状态、当前任务、工作文件、自然语言协作记录与总处理量/缓存读取；「查看相关任务」会带着成员筛选进入任务列表。",
      run: function (c, a) {
        a.openResources()
        var state = c.state()
        var snap = state.snapshot
        if (snap && snap.members && snap.members.some(function (m) { return m.id === "A" })) a.openMember("A")
        scrollMainTop()
      },
    },
    {
      label: "确认疑似重复",
      hint: "任务详情保留原始编号与重叠诊断：t1 与 t5 可能重复（相似度 0.86，启发式评分，不是概率），仅作提醒，不会自动取消、合并或重分配。",
      run: function (c, a) {
        a.openTasks()
        var state = c.state()
        var snap = state.snapshot
        if (snap && snap.tasks && snap.tasks.some(function (t) { return t.id === "t1" })) a.openTask("t1")
        scrollMainTop()
      },
    },
    {
      label: "回到协作记录",
      hint: "「协作记录」默认使用自然语言；展开某行可查看原始事件、完整消息与投递/已读状态。切到「6 · 交付通过但超预算」场景可查看 6 条通过的验收记录。",
      run: function (c, a) {
        a.openActivity()
        scrollMainTop()
      },
    },
  ]

  function scrollMainTop() {
    setTimeout(function () {
      var s = els.panelRoot.querySelector(".scroll-y")
      if (s) s.scrollTop = 0
    }, 0)
  }

  function runFlowStep(index) {
    if (!app.controller) return
    app.flowStep = index
    var step = FLOW_STEPS[index]
    if (!step) return
    step.run(app.controller, actions())
    if (els.flowStatus) els.flowStatus.textContent = step.hint
    scheduleRender()
  }

  var autoplayTimer = 0
  function autoplay() {
    clearTimeout(autoplayTimer)
    var i = 0
    function next() {
      if (i >= FLOW_STEPS.length) return
      runFlowStep(i)
      i += 1
      autoplayTimer = setTimeout(next, 1400)
    }
    next()
  }

  // ------------------------------------------------------------------ chrome

  function buildChrome() {
    document.body.dataset.theme = app.theme

    if (app.shot) {
      document.body.classList.add("shot")
      var cap = document.getElementById("shot-caption")
      if (cap) {
        var scenario = D.getScenario(app.scenarioId)
        cap.textContent = "Harmes 团队面板 · 离线交互原型（演示数据，来自脱敏夹具）· " + (scenario ? scenario.name.replace(/^\d+\s*·\s*/, "") : app.scenarioId)
      }
      return
    }

    // scenario selector
    var select = document.getElementById("scenario-select")
    D.DEMO_SCENARIOS.forEach(function (s) {
      var opt = document.createElement("option")
      opt.value = s.id
      opt.textContent = s.name
      if (s.id === app.scenarioId) opt.selected = true
      select.appendChild(opt)
    })
    select.addEventListener("change", function () {
      startScenario(select.value)
      var desc = document.getElementById("scenario-desc")
      if (desc) {
        var s = D.getScenario(select.value)
        desc.textContent = s ? s.description : ""
      }
    })
    var desc = document.getElementById("scenario-desc")
    if (desc) {
      var s0 = D.getScenario(app.scenarioId)
      desc.textContent = s0 ? s0.description : ""
    }

    // width buttons
    var widthWrap = document.getElementById("width-buttons")
    WIDTHS.forEach(function (w) {
      var b = document.createElement("button")
      b.type = "button"
      b.className = "chip"
      b.setAttribute("data-width", String(w.width))
      b.textContent = w.label
      b.addEventListener("click", function () {
        app.width = w.width
        render()
      })
      widthWrap.appendChild(b)
    })

    // theme buttons
    var themeWrap = document.getElementById("theme-buttons")
    ;[
      { id: "dark", label: "深色" },
      { id: "light", label: "浅色" },
    ].forEach(function (t) {
      var b = document.createElement("button")
      b.type = "button"
      b.className = "chip"
      b.setAttribute("data-theme-btn", t.id)
      b.textContent = t.label
      b.addEventListener("click", function () {
        app.theme = t.id
        render()
      })
      themeWrap.appendChild(b)
    })

    // flow steps
    var flowList = document.getElementById("flow-steps")
    FLOW_STEPS.forEach(function (step, index) {
      var b = document.createElement("button")
      b.type = "button"
      b.className = "flow-step"
      b.setAttribute("data-step", String(index))
      var num = document.createElement("span")
      num.className = "flow-num"
      num.textContent = String(index + 1)
      var label = document.createElement("span")
      label.className = "flow-label"
      label.textContent = step.label
      b.appendChild(num)
      b.appendChild(label)
      b.addEventListener("click", function () {
        runFlowStep(index)
      })
      flowList.appendChild(b)
    })
    var playBtn = document.getElementById("flow-play")
    if (playBtn) {
      playBtn.addEventListener("click", function () {
        autoplay()
      })
    }
    var resetBtn = document.getElementById("flow-reset")
    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        startScenario(app.scenarioId)
      })
    }
    var replayBtn = document.getElementById("replay-btn")
    if (replayBtn) {
      replayBtn.addEventListener("click", function () {
        if (app.scenario && app.scenario.replayStream) {
          replayStream()
        } else {
          showToast("当前场景没有乱序事件流", "切换到「8 · 乱序与重连」场景后可按序回放 40、42、41、42。")
        }
      })
    }
    var refreshBtn = document.getElementById("refresh-btn")
    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        if (app.controller) app.controller.refresh()
      })
    }

    // global keyboard shortcuts mirror the panel's root keys (Escape 返回/关闭提示, r 刷新)
    window.addEventListener("keydown", function (ev) {
      var tag = ev.target && ev.target.tagName ? ev.target.tagName.toUpperCase() : ""
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return
      var c = app.controller
      if (!c) return
      if (ev.key === "Escape") {
        var st = c.state()
        if (st.screen === "tasks" && st.taskDetailOpen && st.selectedTaskID && app.width < 720) {
          c.closeTaskDetail()
        } else if (st.screen !== "home") {
          c.back()
        } else if (st.notice) {
          c.dismissNotice()
        }
      } else if (ev.key === "r" || ev.key === "R") {
        c.refresh()
      }
    })
  }

  function init() {
    buildChrome()
    startScenario(app.scenarioId)
    window.addEventListener("resize", scheduleRender)
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init)
  else init()
})()
