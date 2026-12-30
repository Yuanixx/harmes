// Local OpenAI-compatible stub for real-host, NO-MODEL verification of Harmes.
// It never calls any real model or external service.
//
// Default answer: "OK" with deterministic usage (prompt 120 + completion 10 = 130 tokens), or
// STUB_DEFAULT_CHARGE tokens when a regression run sets it. A user message containing
// ZZL3LOAD<N> loads exactly N tokens into the session (used to preload observed usage).
// Scripted tool call: when the last user message contains a marker
//   [[call: team_observe {"teamID":"..."}]]
// the stub answers with an OpenAI tool_call for that tool (so the real OpenCode host executes
// the real registered tool and sends the tool result back on the next request).
import http from "node:http"
import fs from "node:fs"

const PORT = Number(process.env.STUB_PORT || 4199)
const LOG = process.env.STUB_LOG || "stub-requests.log"
let callSeq = 0

function log(entry) {
  fs.appendFileSync(LOG, JSON.stringify(entry) + "\n")
}

function textOf(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof part.text === "string" ? part.text : ""))
      .join("\n")
  }
  return ""
}

function scriptedCall(messages) {
  const last = messages[messages.length - 1]
  if (!last || last.role !== "user") return null
  const match = /\[\[call:\s*([a-zA-Z0-9_]+)\s+(\{[\s\S]*?\})\]\]/.exec(textOf(last.content))
  if (!match) return null
  let args = {}
  try {
    args = JSON.parse(match[2])
  } catch {
    args = {}
  }
  return { name: match[1], arguments: JSON.stringify(args) }
}

const server = http.createServer((req, res) => {
  let body = ""
  req.on("data", (chunk) => (body += chunk))
  req.on("end", () => {
    if (req.method === "GET" && req.url.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ object: "list", data: [{ id: "stub-model", object: "model", created: 0, owned_by: "stub" }] }))
      return
    }
    if (req.method === "POST" && req.url.startsWith("/v1/chat/completions")) {
      let parsed = {}
      try {
        parsed = JSON.parse(body)
      } catch {}
      const messages = Array.isArray(parsed.messages) ? parsed.messages : []
      const last = messages[messages.length - 1]
      let call = scriptedCall(messages)
      const lastText = textOf(last?.content)
      // Optional closing-budget regression behaviour: a teammate that receives the verification
      // reminder answers with team_verify immediately; other non-tool replies stop ("OK").
      if (process.env.STUB_VERIFY_ON_REMINDER === "1" && last?.role === "user" && lastText.includes(" · verify t1]")) {
        call = { name: "team_verify", arguments: JSON.stringify({ task: "t1", evidence: "checked 3+2=5" }) }
      }
      const toolNames = Array.isArray(parsed.tools)
        ? parsed.tools.map((tool) => tool?.function?.name ?? tool?.name ?? "").filter(Boolean)
        : []
      // Member briefs stay in the conversation history, so every request from a team member
      // carries its member marker across the whole message list. Used by verify.mjs to audit the
      // per-request tool table by role (member 19 vs manager/non-team 27).
      const allText = messages.map((message) => textOf(message?.content)).join("\n")
      const memberIDs = [
        ...new Set(
          [...allText.matchAll(/You are [^\n]+ \(([A-Za-z0-9_-]+)\), role: [^.\n]+\./g)].map((match) => match[1]),
        ),
      ]
      const nextToolCallId = call ? "call_stub_" + (callSeq + 1) : null
      log({
        at: Date.now(),
        url: req.url,
        model: parsed.model,
        stream: parsed.stream,
        messages: messages.length,
        lastRole: last?.role ?? null,
        members: memberIDs,
        lastText: textOf(last?.content).slice(0, 400),
        lastToolCallId: last?.role === "tool" && typeof last.tool_call_id === "string" ? last.tool_call_id : null,
        lastToolText: last?.role === "tool" ? textOf(last.content).slice(0, 160) : null,
        tools: toolNames.length,
        teamTools: toolNames.filter((name) => name.startsWith("team_")),
        others: toolNames.filter((name) => !name.startsWith("team_")),
        call: call?.name ?? null,
        toolCallId: nextToolCallId,
      })
      const loadMatch = /ZZL3LOAD(\d+)/.exec(lastText)
      const charge = loadMatch ? Number(loadMatch[1]) : Number(process.env.STUB_DEFAULT_CHARGE || 130)
      const usage = {
        prompt_tokens: Math.max(0, charge - 10),
        completion_tokens: 10,
        total_tokens: charge,
        prompt_tokens_details: { cached_tokens: 0 },
      }
      const id = "chatcmpl-stub-" + Date.now() + "-" + ++callSeq
      const created = Math.floor(Date.now() / 1000)
      const model = parsed.model || "stub-model"
      const toolCall = call
        ? [{ id: nextToolCallId, type: "function", function: { name: call.name, arguments: call.arguments } }]
        : null
      if (parsed.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" })
        const chunk = (delta, finish, usageField) => ({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(usageField ? { usage: usageField } : {}),
        })
        if (toolCall) {
          res.write(
            "data: " +
              JSON.stringify(
                chunk(
                  {
                    role: "assistant",
                    content: null,
                    tool_calls: toolCall.map((entry, index) => ({ index, ...entry })),
                  },
                  null,
                ),
              ) +
              "\n\n",
          )
          res.write("data: " + JSON.stringify(chunk({}, "tool_calls", usage)) + "\n\n")
        } else {
          res.write("data: " + JSON.stringify(chunk({ role: "assistant", content: "OK" }, null)) + "\n\n")
          res.write("data: " + JSON.stringify(chunk({}, "stop", usage)) + "\n\n")
        }
        res.write("data: [DONE]\n\n")
        res.end()
      } else {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id,
            object: "chat.completion",
            created,
            model,
            choices: [
              {
                index: 0,
                message: toolCall
                  ? { role: "assistant", content: null, tool_calls: toolCall }
                  : { role: "assistant", content: "OK" },
                finish_reason: toolCall ? "tool_calls" : "stop",
              },
            ],
            usage,
          }),
        )
      }
      return
    }
    log({ at: Date.now(), url: req.url, method: req.method, unmatched: true })
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "not found" }))
  })
})

server.listen(PORT, "127.0.0.1", () => console.log("stub listening on " + PORT))
