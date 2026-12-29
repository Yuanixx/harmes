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
      setTab: function (tab) {
        c.setTab(tab)
      },
      cycleTab: function (delta) {
        c.cycleTab(delta)
      },
      selectTeam: function (teamID) {
        guard(c.switchTeam(teamID))
      },
      selectTask: function (taskID) {
        c.selectTask(taskID)
      },
      setTaskOwnerFilter: function (value) {
        c.setTaskOwnerFilter(value)
      },
      toggleTaskHintsOnly: function () {
        c.toggleTaskHintsOnly()
      },
      toggleDependencyGraph: function () {
        c.toggleDependencyGraph()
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
      toggleUsageSamples: function () {
        c.toggleUsageSamples()
      },
      toggleBudget: function () {
        c.toggleBudget()
      },
      setBudgetOpen: function (open) {
        c.setBudgetOpen(open)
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
      showTaskActivity: function (taskID) {
        c.showTaskActivity(taskID)
      },
      clearActivityTask: function () {
        c.clearActivityTask()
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
    var keepScroll = scroller ? scroller.scrollTop : 0
    var dom = Dom.renderTree(tree, { maxRows: 120 })
    els.panelRoot.textContent = ""
    els.panelRoot.appendChild(dom)
    var nextScroller = els.panelRoot.querySelector(".scroll-y")
    if (nextScroller && keepScroll > 0) nextScroller.scrollTop = keepScroll
    els.panel.style.width = width + "px"
    els.panel.style.height = panelHeight() + "px"
    document.body.dataset.theme = app.theme
    syncToolbar(state)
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
        showToast(notice.label, "reward " + (notice.reward === undefined ? "—" : notice.reward) + " · 每个团队终态只提示一次；历史记录保留在「结果」与「动态」页。")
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
    var tab = params.get("tab")
    if (tab && ["overview", "tasks", "activity", "results"].indexOf(tab) >= 0) c.setTab(tab)
    if (params.get("budget") === "1") c.setBudgetOpen(true)
    if (params.get("usage") === "1") c.toggleUsageSamples()
    var member = params.get("member")
    if (member) c.setActivityMember(member)
    var kind = params.get("kind")
    if (kind) c.setActivityKind(kind)
    var task = params.get("task")
    if (task) c.selectTask(task)
    var atask = params.get("atask")
    if (atask) c.showTaskActivity(atask)
    var graph = params.get("graph")
    if (graph === "1") c.toggleDependencyGraph()
    var hints = params.get("hints")
    if (hints === "1") c.toggleTaskHintsOnly()
    var noticeDismissed = params.get("notice") === "0"
    if (noticeDismissed) c.dismissNotice()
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
      label: "发现预算异常",
      hint: "概览顶部摘要列出需要关注的事项；预算耗尽、疑似重复任务与未验证任务按严重度排序。点任意一条可跳到对应页签。",
      run: function (c, a) {
        a.setTab("overview")
        scrollMainTop()
      },
    },
    {
      label: "展开预算",
      hint: "「动态」页顶部的预算抽屉展示 200,308 / 200,000 tokens、超额 308，以及总处理量、生成量、缓存读取量与占比；没有金额来源时不显示估算。",
      run: function (c, a) {
        a.setTab("activity")
        a.setBudgetOpen(true)
        scrollMainTop()
      },
    },
    {
      label: "查看离线成员",
      hint: "回到「概览」：3 名成员均因预算耗尽离线，各自用量与占团队比例、未读消息与协作锁一一列出。",
      run: function (c, a) {
        a.setTab("overview")
        scrollMainTop()
      },
    },
    {
      label: "打开重叠任务",
      hint: "「任务」页：t1 与 t5 疑似重叠（相似度 0.86）只作启发式提醒，不会自动取消、合并或重分配；点任务卡查看详情、依赖、证据与协作锁。",
      run: function (c, a) {
        a.setTab("tasks")
        var state = c.state()
        var snap = state.snapshot
        if (snap && snap.tasks && snap.tasks.some(function (t) { return t.id === "t1" })) a.selectTask("t1")
        scrollMainTop()
      },
    },
    {
      label: "核查结果与证据",
      hint: "「结果」页把团队执行（服务端状态 / reward / 已验证任务数）与交付物独立验收分开显示：本场景尚无独立验收记录，结论以两行各自为准。",
      run: function (c, a) {
        a.setTab("results")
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

    // global keyboard shortcuts mirror the panel's root keys (ArrowLeft/Right, 1-4, Escape, r)
    window.addEventListener("keydown", function (ev) {
      var tag = ev.target && ev.target.tagName ? ev.target.tagName.toUpperCase() : ""
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return
      var c = app.controller
      if (!c) return
      if (ev.key === "ArrowLeft") {
        ev.preventDefault()
        c.cycleTab(-1)
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault()
        c.cycleTab(1)
      } else if (ev.key >= "1" && ev.key <= "4") {
        var order = ["overview", "tasks", "activity", "results"]
        c.setTab(order[Number(ev.key) - 1])
      } else if (ev.key === "Escape") {
        if (c.state().notice) c.dismissNotice()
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
