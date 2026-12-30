/**
 * Offline DOM renderer for the Harmes panel prototype.
 *
 * The panel views are written against the OpenCode host's `ui` library and return a tree of
 * `{ kind, props, children }` descriptors. This file provides (1) a descriptor-producing `ui`
 * library with the same method names and prop conventions as the host contract 1.23, and (2) a
 * small renderer that turns those descriptors into DOM nodes styled with the host's semantic
 * colour tokens. It is only used by tools/panel-demo/index.html; the real plugin uses the host's
 * own `ui` library.
 */
(function () {
  "use strict"

  var ICONS = {
    "harmes:team":
      '<circle cx="12" cy="12" r="2.6"/><circle cx="5" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M6.4 6.6 10 10M17.6 6.6 14 10M6.4 17.4 10 14M17.6 17.4 14 14"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/>',
    "window-analytics": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15v-3M11 15V9M15 15v-5M19 15v-2"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    warning: '<path d="M12 4 2.8 20h18.4L12 4z"/><path d="M12 10v4M12 17h.01"/>',
    "warning-bold": '<path d="M12 4 2.8 20h18.4L12 4z"/><path d="M12 10v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    "circle-check": '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    "circle-x": '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    "chevron-right": '<path d="m9 6 6 6-6 6"/>',
    "arrow-left": '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    check: '<path d="m5 12 4 4 10-9"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    task: '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="m8 10 1.6 1.6L12 9M8 15h8"/>',
    server: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
    dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  }

  function iconSvg(name) {
    var body = ICONS[name] || ICONS.dot
    return (
      '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      body +
      "</svg>"
    )
  }

  function createUi() {
    function node(kind, props, children) {
      return { kind: kind, props: props || {}, children: children || [] }
    }
    function flatten(list) {
      var out = []
      for (var i = 0; i < list.length; i++) {
        var item = list[i]
        if (Array.isArray(item)) out = out.concat(flatten(item))
        else if (item !== null && item !== undefined && item !== false) out.push(item)
      }
      return out
    }
    function container(kind, props, children) {
      var rest = flatten(Array.prototype.slice.call(arguments, 2))
      return node(kind, props, rest)
    }
    return {
      row: function (props) {
        return container.apply(null, ["row", props].concat(flatten(Array.prototype.slice.call(arguments, 1))))
      },
      col: function (props) {
        return container.apply(null, ["col", props].concat(flatten(Array.prototype.slice.call(arguments, 1))))
      },
      frame: function (props) {
        return container.apply(null, ["frame", props].concat(flatten(Array.prototype.slice.call(arguments, 1))))
      },
      box: function (props) {
        return container.apply(null, ["box", props].concat(flatten(Array.prototype.slice.call(arguments, 1))))
      },
      text: function (content, props) {
        return node("text", Object.assign({}, props || {}, { content: content }), [])
      },
      rich: function (content, props) {
        return node("text", Object.assign({}, props || {}, { content: content }), [])
      },
      icon: function (name, props) {
        return node("icon", Object.assign({}, props || {}, { name: name }), [])
      },
      spacer: function (props) {
        return node("spacer", props || {}, [])
      },
      divider: function (props) {
        return node("divider", props || {}, [])
      },
      badge: function (props) {
        return node("badge", props || {}, [])
      },
      button: function (props) {
        return node("button", props || {}, [])
      },
      iconButton: function (props) {
        return node("iconButton", props || {}, [])
      },
      progressBar: function (props) {
        return node("progressBar", props || {}, [])
      },
      tabs: function (props) {
        return node("tabs", props || {}, [])
      },
      collapsible: function (props, children) {
        return node("collapsible", props || {}, flatten(children || []))
      },
      virtualList: function (props) {
        return node("virtualList", props || {}, [])
      },
      segmented: function (props) {
        return node("segmented", props || {}, [])
      },
      pill: function (props) {
        return node("pill", props || {}, [])
      },
      select: function (props) {
        return node("select", props || {}, [])
      },
      checkbox: function (props) {
        return node("checkbox", props || {}, [])
      },
      loader: function (props) {
        return node("loader", props || {}, [])
      },
      keybind: function (props) {
        return node("keybind", props || {}, [])
      },
      each: function (items, key, version, build) {
        return (items || []).map(function (item, index) {
          return build(item, index)
        })
      },
    }
  }

  function createView(options) {
    options = options || {}
    return {
      dark: options.dark === true,
      reducedMotion: options.reducedMotion === true,
      Memo: function (_key, _version, build) {
        return build()
      },
      Handler: function (cb) {
        return cb
      },
    }
  }

  // ------------------------------------------------------------------ renderer

  var ALIGN = { start: "flex-start", center: "center", end: "flex-end", baseline: "baseline", stretch: "stretch" }
  var JUSTIFY = { start: "flex-start", center: "center", end: "flex-end", between: "space-between", around: "space-around" }
  var WEIGHT = { regular: 400, medium: 500, semibold: 600, bold: 700 }

  function tok(name) {
    return "var(--c-" + name + ")"
  }

  function el(tag, style, attrs) {
    var node = document.createElement(tag)
    if (style) {
      for (var k in style) {
        if (style[k] !== undefined && style[k] !== null && style[k] !== "") node.style[k] = style[k]
      }
    }
    if (attrs) {
      for (var a in attrs) {
        if (attrs[a] !== undefined && attrs[a] !== null && attrs[a] !== false) node.setAttribute(a, attrs[a] === true ? "" : String(attrs[a]))
      }
    }
    return node
  }

  function px(value) {
    return typeof value === "number" ? value + "px" : value
  }

  function applyLayout(style, p, kind) {
    if (kind === "row" || kind === "col" || kind === "frame" || kind === "box") {
      var dir = p.direction || (kind === "row" ? "row" : kind === "col" ? "col" : "col")
      if (dir === "box") dir = "col"
      style.display = "flex"
      style.flexDirection = dir === "row" ? "row" : "column"
      if (p.cols) {
        style.display = "grid"
        style.gridTemplateColumns = "repeat(" + p.cols + ", minmax(0, 1fr))"
      }
      style.minWidth = "0"
      style.minHeight = "0"
      if (p.grow) {
        style.flexGrow = String(p.grow)
        style.flexShrink = p.shrink !== undefined ? String(p.shrink) : "1"
        style.flexBasis = "0%"
      } else {
        style.flexShrink = p.shrink !== undefined ? String(p.shrink) : "0"
      }
    }
    if (p.w === "full") style.width = "100%"
    else if (typeof p.w === "number") style.width = px(p.w)
    if (p.h === "full") style.height = "100%"
    else if (typeof p.h === "number") style.height = px(p.h)
    if (kind !== "row" && kind !== "col" && kind !== "frame" && kind !== "box") {
      if (p.grow) style.flexGrow = String(p.grow)
      if (p.shrink !== undefined) style.flexShrink = String(p.shrink)
    }
    if (p.gap !== undefined) style.gap = px(p.gap)
    if (p.pad !== undefined) style.padding = px(p.pad)
    if (p.px !== undefined) {
      style.paddingLeft = px(p.px)
      style.paddingRight = px(p.px)
    }
    if (p.py !== undefined) {
      style.paddingTop = px(p.py)
      style.paddingBottom = px(p.py)
    }
    if (p.pt !== undefined) style.paddingTop = px(p.pt)
    if (p.pr !== undefined) style.paddingRight = px(p.pr)
    if (p.pb !== undefined) style.paddingBottom = px(p.pb)
    if (p.pl !== undefined) style.paddingLeft = px(p.pl)
    if (p.m !== undefined) style.margin = px(p.m)
    if (p.mx !== undefined) {
      style.marginLeft = px(p.mx)
      style.marginRight = px(p.mx)
    }
    if (p.my !== undefined) {
      style.marginTop = px(p.my)
      style.marginBottom = px(p.my)
    }
    if (p.mt !== undefined) style.marginTop = px(p.mt)
    if (p.mr !== undefined) style.marginRight = px(p.mr)
    if (p.mb !== undefined) style.marginBottom = px(p.mb)
    if (p.ml !== undefined) style.marginLeft = px(p.ml)
    if (p.align && ALIGN[p.align]) style.alignItems = ALIGN[p.align]
    if (p.justify && JUSTIFY[p.justify]) style.justifyContent = JUSTIFY[p.justify]
    if (p.center) {
      style.alignItems = "center"
      style.justifyContent = "center"
    }
    if (p.wrap) style.flexWrap = "wrap"
    if (p.fill) style.background = tok(p.fill)
    if (p.gradient) style.background = tok(p.gradient)
    if (p.border) {
      style.border = (p.borderWidth === undefined ? 1 : p.borderWidth) + "px solid " + tok(p.border)
    }
    if (p.radius !== undefined) style.borderRadius = px(p.radius)
    if (p.opacity !== undefined) style.opacity = String(p.opacity)
    if (p.clip) style.overflow = "hidden"
    if (p.scrollY) {
      style.overflowY = "auto"
      style.overflowX = "hidden"
    }
    if (p.scrollX) style.overflowX = "auto"
    if (p.stickyTop !== undefined) {
      style.position = "sticky"
      style.top = px(p.stickyTop)
      style.zIndex = "2"
    }
    if (p.selected) style.background = tok("surface-selected")
    if (p.shadow) style.boxShadow = "0 6px 18px rgba(0,0,0,0.28)"
    if (p.minW !== undefined) style.minWidth = px(p.minW)
    if (p.maxW !== undefined) style.maxWidth = px(p.maxW)
    if (p.maxH !== undefined) style.maxHeight = px(p.maxH)
  }

  function applyText(style, p) {
    if (p.size !== undefined) style.fontSize = px(p.size)
    if (p.weight !== undefined) style.fontWeight = String(WEIGHT[p.weight] || p.weight)
    if (p.lineHeight !== undefined) style.lineHeight = String(p.lineHeight)
    if (p.color) style.color = tok(p.color)
    if (p.mono) style.fontFamily = 'ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, "Liberation Mono", monospace'
    if (p.tabular) style.fontVariantNumeric = "tabular-nums"
    if (p.textAlign) style.textAlign = p.textAlign
    if (p.selectable) style.userSelect = "text"
    if (p.grow) {
      style.flexGrow = String(p.grow)
      style.flexShrink = "1"
      style.flexBasis = "0%"
    } else {
      style.flexShrink = "0"
    }
    style.minWidth = "0"
    style.maxWidth = "100%"
    if (p.truncate) {
      style.overflow = "hidden"
      style.textOverflow = "ellipsis"
      style.whiteSpace = "nowrap"
      style.minWidth = "0"
    } else if (p.noWrap) {
      style.whiteSpace = "nowrap"
    } else if (p.wrap !== false) {
      style.whiteSpace = "normal"
      style.overflowWrap = "anywhere"
    }
    if (p.maxLines) {
      style.display = "-webkit-box"
      style.webkitLineClamp = String(p.maxLines)
      style.webkitBoxOrient = "vertical"
      style.overflow = "hidden"
    }
    if (p.opacity !== undefined) style.opacity = String(p.opacity)
  }

  function attachPress(node, props, interactive) {
    if (typeof props.onPress !== "function") return
    if (interactive) node.classList.add("is-interactive")
    node.addEventListener("click", function (ev) {
      ev.stopPropagation()
      if (props.disabled) return
      props.onPress({ kind: "press" })
    })
    if (props.focusable) {
      node.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault()
          ev.stopPropagation()
          if (!props.disabled) props.onPress({ kind: "press" })
        }
      })
    }
  }

  function renderChildren(parent, children, env) {
    for (var i = 0; i < children.length; i++) {
      var child = children[i]
      if (child === null || child === undefined || child === false) continue
      if (typeof child === "string" || typeof child === "number") {
        parent.appendChild(document.createTextNode(String(child)))
      } else {
        var dom = renderNode(child, env)
        if (dom) parent.appendChild(dom)
      }
    }
  }

  function renderNode(n, env) {
    if (!n) return null
    var p = n.props || {}
    var kind = n.kind
    var style = {}

    if (kind === "row" || kind === "col" || kind === "frame" || kind === "box") {
      applyLayout(style, p, kind)
      var box = el("div", style)
      if (p.scrollY) box.classList.add("scroll-y")
      if (p.hover) {
        box.classList.add("hv")
        box.style.setProperty("--hover-bg", tok(p.hover))
      }
      if (p.press) box.style.setProperty("--press-bg", tok(p.press))
      if (p.role) box.setAttribute("role", p.role)
      else if (p.onPress) box.setAttribute("role", "button")
      if (p.label) box.setAttribute("aria-label", p.label)
      if (p.focusable) {
        box.tabIndex = 0
        box.classList.add("is-focusable")
      }
      if (p.disabled) box.setAttribute("aria-disabled", "true")
      attachPress(box, p, !!p.onPress && !p.focusable)
      if (p.onKey) {
        box.addEventListener("keydown", function (ev) {
          if (ev.target !== box) return
          p.onKey({ kind: "key", key: ev.key, keyName: ev.key })
        })
      }
      renderChildren(box, n.children || [], env)
      return box
    }

    if (kind === "text") {
      applyText(style, p)
      var span = el("span", style)
      span.textContent = p.content === undefined || p.content === null ? "" : String(p.content)
      return span
    }

    if (kind === "icon") {
      var ic = el("span", style)
      ic.className = "icon"
      var size = p.size || 16
      ic.style.width = size + "px"
      ic.style.height = size + "px"
      ic.style.flex = "0 0 auto"
      ic.style.display = "inline-flex"
      if (p.color) ic.style.color = tok(p.color)
      if (p.tone) ic.style.color = tok("status-" + p.tone)
      if (p.spin) ic.classList.add("spin")
      ic.innerHTML = iconSvg(p.name)
      return ic
    }

    if (kind === "spacer") {
      var sp = el("div", style)
      sp.style.flex = (p.grow === undefined ? 1 : p.grow) + " 1 0%"
      if (p.w === "full") sp.style.width = "100%"
      if (p.h !== undefined) sp.style.height = px(p.h)
      return sp
    }

    if (kind === "divider") {
      if (p.vertical) {
        var vd = el("div", style)
        vd.style.width = "1px"
        vd.style.alignSelf = "stretch"
        vd.style.background = tok(p.color || "border-weak")
        return vd
      }
      var hd = el("div", style)
      hd.style.height = "1px"
      hd.style.width = p.w === "full" ? "100%" : px(p.w || "100%")
      hd.style.flex = "0 0 auto"
      hd.style.background = tok(p.color || "border-weak")
      return hd
    }

    if (kind === "badge") {
      var b = el("span", style)
      b.className = "badge badge-" + (p.variant || "neutral")
      if (p.mono) b.classList.add("mono")
      if (p.icon) {
        var bi = el("span", style)
        bi.className = "icon"
        bi.style.width = "12px"
        bi.style.height = "12px"
        bi.innerHTML = iconSvg(p.icon)
        b.appendChild(bi)
      }
      var bt = el("span", null)
      bt.textContent = p.text === undefined || p.text === null ? "" : String(p.text)
      b.appendChild(bt)
      return b
    }

    if (kind === "button") {
      var btn = el("button", style)
      btn.type = "button"
      if (p.label) btn.setAttribute("aria-label", p.label)
      btn.className = "btn btn-" + (p.variant || "neutral") + " btn-" + (p.size || "normal")
      if (p.disabled) {
        btn.disabled = true
        btn.setAttribute("aria-disabled", "true")
      }
      if (p.pressed) btn.setAttribute("aria-pressed", "true")
      if (p.icon) {
        var bti = el("span", style)
        bti.className = "icon"
        bti.style.width = "14px"
        bti.style.height = "14px"
        bti.innerHTML = iconSvg(p.icon)
        btn.appendChild(bti)
      }
      if (p.text) {
        var btt = el("span", null)
        btt.textContent = String(p.text)
        btn.appendChild(btt)
      }
      if (typeof p.onPress === "function") {
        btn.addEventListener("click", function (ev) {
          ev.stopPropagation()
          if (!p.disabled) p.onPress({ kind: "press" })
        })
      }
      return btn
    }

    if (kind === "iconButton") {
      var ib = el("button", style)
      ib.type = "button"
      ib.className = "btn icon-btn btn-" + (p.variant || "ghost") + " btn-" + (p.size || "normal")
      if (p.label) {
        ib.setAttribute("aria-label", p.label)
        ib.title = p.label
      }
      if (p.disabled) {
        ib.disabled = true
        ib.setAttribute("aria-disabled", "true")
      }
      if (p.pressed) ib.setAttribute("aria-pressed", "true")
      if (p.expanded !== undefined) ib.setAttribute("aria-expanded", String(!!p.expanded))
      var ibi = el("span", style)
      ibi.className = "icon"
      var isz = p.size === "small" ? 14 : 16
      ibi.style.width = isz + "px"
      ibi.style.height = isz + "px"
      ibi.innerHTML = iconSvg(p.icon)
      ib.appendChild(ibi)
      if (typeof p.onPress === "function") {
        ib.addEventListener("click", function (ev) {
          ev.stopPropagation()
          if (!p.disabled) p.onPress({ kind: "press" })
        })
      }
      return ib
    }

    if (kind === "progressBar") {
      var wrap = el("div", style)
      wrap.className = "pbar"
      if (p.grow) {
        wrap.style.flex = String(p.grow) + " 1 0%"
        wrap.style.minWidth = "0"
        wrap.style.width = "auto"
      } else {
        wrap.style.width = p.w === "full" || p.w === undefined ? "100%" : px(p.w)
      }
      wrap.style.height = (p.height || 6) + "px"
      wrap.setAttribute("role", "progressbar")
      if (p.label) wrap.setAttribute("aria-label", p.label)
      var inner = el("div", style)
      inner.className = "pbar-fill tone-" + (p.tone || "accent") + (p.indeterminate ? " indeterminate" : "")
      if (p.indeterminate) {
        wrap.setAttribute("aria-valuetext", p.label || "加载中")
      } else {
        var value = typeof p.value === "number" && isFinite(p.value) ? p.value : 0
        var max = typeof p.max === "number" && p.max > 0 ? p.max : 1
        var ratio = Math.max(0, Math.min(1, value / max))
        inner.style.width = (ratio * 100).toFixed(2) + "%"
        wrap.setAttribute("aria-valuemin", "0")
        wrap.setAttribute("aria-valuemax", String(max))
        wrap.setAttribute("aria-valuenow", String(value))
      }
      wrap.appendChild(inner)
      return wrap
    }

    if (kind === "tabs") {
      var tabs = el("div", style)
      tabs.className = "tabs tabs-" + (p.variant || "underline") + " tabs-" + (p.size || "normal")
      tabs.setAttribute("role", "tablist")
      ;(p.items || []).forEach(function (item) {
        var tab = el("button", style)
        tab.type = "button"
        tab.className = "tab" + (item.id === p.value ? " is-active" : "")
        tab.setAttribute("role", "tab")
        tab.setAttribute("aria-selected", item.id === p.value ? "true" : "false")
        if (item.disabled) tab.disabled = true
        var tl = el("span", null)
        tl.textContent = item.label
        tab.appendChild(tl)
        if (item.badge) {
          var tb = el("span", style)
          tb.className = "tab-badge"
          tb.textContent = String(item.badge)
          tab.appendChild(tb)
        }
        tab.addEventListener("click", function (ev) {
          ev.stopPropagation()
          if (item.disabled) return
          if (typeof p.onChange === "function") p.onChange({ kind: "press", value: item.id })
        })
        tabs.appendChild(tab)
      })
      return tabs
    }

    if (kind === "collapsible") {
      var colStyle = {}
      applyLayout(colStyle, Object.assign({}, p, { direction: "col" }), "col")
      var col = el("div", colStyle)
      col.className = "collapsible"
      var head = el("button", null)
      head.type = "button"
      head.className = "collapsible-head"
      head.setAttribute("aria-expanded", p.open ? "true" : "false")
      var chev = el("span", null)
      chev.className = "icon chev" + (p.open ? " is-open" : "")
      chev.style.width = "14px"
      chev.style.height = "14px"
      chev.innerHTML = iconSvg("chevron-right")
      head.appendChild(chev)
      if (p.icon) {
        var chi = el("span", null)
        chi.className = "icon"
        chi.style.width = "14px"
        chi.style.height = "14px"
        chi.innerHTML = iconSvg(p.icon)
        head.appendChild(chi)
      }
      var cht = el("span", null)
      cht.className = "collapsible-title"
      cht.textContent = p.title || ""
      head.appendChild(cht)
      if (p.badge) {
        var chb = el("span", null)
        chb.className = "tab-badge"
        chb.textContent = String(p.badge)
        head.appendChild(chb)
      }
      head.addEventListener("click", function (ev) {
        ev.stopPropagation()
        if (typeof p.onToggle === "function") p.onToggle({ kind: "press" })
      })
      col.appendChild(head)
      if (p.open) {
        var body = el("div", null)
        body.className = "collapsible-body"
        renderChildren(body, n.children || [], env)
        col.appendChild(body)
      }
      return col
    }

    if (kind === "segmented") {
      var seg = el("div", style)
      seg.className = "segmented"
      seg.setAttribute("role", "group")
      ;(p.items || []).forEach(function (item) {
        var sb = el("button", style)
        sb.type = "button"
        sb.className = "seg" + (item.id === p.value ? " is-active" : "")
        sb.setAttribute("aria-pressed", item.id === p.value ? "true" : "false")
        var sl = el("span", null)
        sl.textContent = item.label
        sb.appendChild(sl)
        sb.addEventListener("click", function (ev) {
          ev.stopPropagation()
          if (typeof p.onChange === "function") p.onChange({ kind: "press", value: item.id })
        })
        seg.appendChild(sb)
      })
      return seg
    }

    if (kind === "select") {
      var sel = el("select", style)
      sel.className = "select"
      if (p.w === "full") sel.style.width = "100%"
      if (p.disabled) sel.disabled = true
      if (p.placeholder) {
        var ph = el("option", null)
        ph.value = ""
        ph.textContent = p.placeholder
        sel.appendChild(ph)
      }
      ;(p.options || []).forEach(function (opt) {
        var o = el("option", null)
        o.value = opt.value
        o.textContent = opt.label
        if (String(opt.value) === String(p.value)) o.selected = true
        sel.appendChild(o)
      })
      if (p.value !== undefined && p.value !== null) sel.value = String(p.value)
      if (typeof p.onChange === "function") {
        sel.addEventListener("change", function (ev) {
          ev.stopPropagation()
          p.onChange({ kind: "change", value: sel.value })
        })
        sel.addEventListener("click", function (ev) {
          ev.stopPropagation()
        })
      }
      return sel
    }

    if (kind === "pill") {
      var pill = el("button", style)
      pill.type = "button"
      pill.className = "pill" + (p.pressed ? " is-active" : "")
      pill.textContent = p.text || ""
      if (typeof p.onPress === "function") {
        pill.addEventListener("click", function (ev) {
          ev.stopPropagation()
          p.onPress({ kind: "press" })
        })
      }
      return pill
    }

    if (kind === "checkbox") {
      var cbw = el("label", style)
      cbw.className = "checkbox"
      var cb = el("input", null)
      cb.type = "checkbox"
      cb.checked = !!p.checked
      if (p.disabled) cb.disabled = true
      cb.addEventListener("change", function (ev) {
        ev.stopPropagation()
        if (typeof p.onChange === "function") p.onChange({ kind: "change", checked: cb.checked })
      })
      cbw.appendChild(cb)
      var cbl = el("span", null)
      cbl.textContent = p.text || ""
      cbw.appendChild(cbl)
      return cbw
    }

    if (kind === "virtualList") {
      var vl = el("div", style)
      vl.className = "vlist"
      applyLayout(style, Object.assign({}, p, { direction: "col" }), "col")
      var count = Math.max(0, p.count || 0)
      var limit = Math.min(count, env && env.maxRows ? env.maxRows : 150)
      for (var i = 0; i < limit; i++) {
        var row = p.renderRow ? p.renderRow(i) : null
        var rowDom = renderNode(row, env)
        if (rowDom) {
          rowDom.classList.add("vrow")
          vl.appendChild(rowDom)
        }
      }
      if (count > limit) {
        var more = el("div", style)
        more.className = "vlist-more"
        more.textContent = "… 离线原型仅渲染前 " + limit + " 行（共 " + count + " 行）；原生宿主使用虚拟列表按需渲染。"
        vl.appendChild(more)
      }
      return vl
    }

    // Unknown primitive: render children if any, else a neutral placeholder.
    var fb = el("div", style)
    renderChildren(fb, n.children || [], env)
    return fb
  }

  function renderTree(root, options) {
    var env = { maxRows: options && options.maxRows ? options.maxRows : 150 }
    return renderNode(root, env)
  }

  window.HarmesDom = {
    createUi: createUi,
    createView: createView,
    renderTree: renderTree,
    iconSvg: iconSvg,
  }
})()
