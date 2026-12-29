/**
 * Minimal Chrome DevTools Protocol driver for the offline panel prototype checks.
 * Uses only Node built-ins (child_process, fetch, global WebSocket in Node 22+).
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error("No Chrome/Edge binary found; set CHROME_PATH to run the prototype checks")
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function launchChrome() {
  const chrome = findChrome()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "harmes-panel-cdp-"))
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  )
  const portFile = path.join(userDataDir, "DevToolsActivePort")
  const deadline = Date.now() + 20000
  let port = 0
  while (Date.now() < deadline) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, "utf8").split(/\r?\n/)
      port = Number(lines[0])
      if (port > 0) break
    }
    await sleep(100)
  }
  if (!port) {
    child.kill()
    throw new Error("Chrome did not expose a DevTools port in time")
  }
  let target = null
  for (let i = 0; i < 50 && !target; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      target = list.find((t) => t.type === "page") || null
    } catch {
      /* retry */
    }
    if (!target) await sleep(100)
  }
  if (!target) {
    child.kill()
    throw new Error("Chrome did not expose a page target")
  }
  const client = await connect(target.webSocketDebuggerUrl)
  return {
    client,
    async close() {
      try {
        client.close()
      } catch {
        /* ignore */
      }
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      await sleep(150)
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    },
  }
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let nextId = 1
  const pending = new Map()
  const listeners = new Map()
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), 10000)
    ws.addEventListener("open", () => {
      clearTimeout(timer)
      resolve()
    })
    ws.addEventListener("error", (ev) => {
      clearTimeout(timer)
      reject(new Error("WebSocket error: " + (ev?.message || "unknown")))
    })
  })
  ws.addEventListener("message", (ev) => {
    let msg
    try {
      msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"))
    } catch {
      return
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`))
      else resolve(msg.result)
      return
    }
    if (msg.method) {
      const set = listeners.get(msg.method)
      if (set) for (const fn of set) fn(msg.params)
    }
  })
  function send(method, params = {}) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, new Set())
    listeners.get(method).add(fn)
    return () => listeners.get(method).delete(fn)
  }
  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      throw new Error("evaluate failed: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text))
    }
    return res.result.value
  }
  async function setViewport(width, height) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false })
  }
  async function navigate(url) {
    const loaded = new Promise((resolve) => {
      const off = on("Page.loadEventFired", () => {
        off()
        resolve()
      })
      setTimeout(() => {
        off()
        resolve()
      }, 8000)
    })
    await send("Page.navigate", { url })
    await loaded
  }
  async function screenshot(file) {
    const res = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from(res.data, "base64"))
    return file
  }
  async function waitFor(expression, timeoutMs = 6000, label = "") {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      try {
        last = await evaluate(expression)
        if (last) return last
      } catch (err) {
        last = String(err)
      }
      await sleep(80)
    }
    throw new Error(`waitFor timeout${label ? " (" + label + ")" : ""}: ${expression} -> ${JSON.stringify(last)}`)
  }
  return { send, on, evaluate, setViewport, navigate, screenshot, waitFor, close: () => ws.close(), sleep }
}
