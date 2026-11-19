#!/usr/bin/env node
// gix3：Claude Code Stop / SessionEnd 钩子——把本会话的 token、耗时、模型汇总后报给 GIX（K2，X6）。
//
// 输入：stdin 是 Claude Code 的 hook JSON（session_id、transcript_path、hook_event_name…）。
// 做什么：读 transcript_path 那份会话 jsonl，按 message.id 去重汇总 usage（输入 / 输出 / 缓存读 / 缓存写，按模型分开），
//   取首末时间戳、首条指令与末条回复各一句做摘要，POST 到 GIX `/api/trail`（GIX 按会话 id 找领取时登记的任务；
//   和 GIX 任务无关的会话 GIX 不存）。只传摘要和本机路径，不传会话全文（拍板 2）。
// P2（第 17 版 M1，对话里等人）：智能体中途在对话里问人时调 GIX 的 chat_wait(state=waiting)。钩子顺带采问答原话：
//   Stop：会话里最近一次 chat_wait 是 waiting、之后还没有人的新消息 → 把这之后智能体最后一段回复（就是它问人的话）作为问题原话报给 GIX；
//   UserPromptSubmit：最近一次 chat_wait 是 waiting、之后没报过 resumed → 人这条消息就是回答，报「已继续」+ 回答原话。
//   只在「停在对话里等人」时才传这两句原话，别的对话一概不传；送不到不排队（状态由智能体自己也会报，原话丢了就只剩它的转述）。
// GIX 不通：静默写本地队列 $GIX3_HOME/trail-queue.jsonl（同一会话只留最新一条），下次任意会话触发时先补发。
// 任何失败都不挡会话：永远 exit 0、不往 stdout 写东西，单次请求 2 秒超时、整体 8 秒兜底退出。只依赖 Node（≥18）。
//
// 装法：deploy/gix3.sh install 会写进 ~/.claude/settings.json 的 hooks.Stop / hooks.SessionEnd（先备份，可 uninstall 撤）。
// 配置（环境变量）：GIX3_HOME（默认 ~/.gix3，读 token 与 config.yaml 的 port）、GIX3_URL（覆盖服务地址）、
//   GIX3_TRAIL_DRY_RUN=1 只把要发的内容打到 stderr。

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_TRANSCRIPT = 200 * 1024 * 1024;
const REQ_TIMEOUT_MS = 2000;
const QUEUE_MAX = 200;
const REPLAY_MAX = 20;

const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const textOf = (content) => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join(" ");
  return "";
};

/**
 * 对话里等人（P2）：找最近一次 chat_wait 调用（mcp__…__chat_wait）。
 * 返回 { waiting, question, after_prompt }：waiting = 最近一次是 state=waiting 且之后没有 resumed；
 * question = 那次调用之后、人下一条消息之前智能体最后一段回复（问人的原话）；after_prompt = 那之后人已经发过消息。
 */
export function chatWaitOf(text) {
  let waiting = false;
  let question = null;
  let afterPrompt = false;
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const m = o?.message;
    if (!m || o.isSidechain) continue;
    if (o.type === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b?.type === "tool_use" && typeof b.name === "string" && /(^|__)chat_wait$/.test(b.name)) {
          const st = b.input?.state;
          if (st === "waiting") {
            waiting = true;
            question = null;
            afterPrompt = false;
          } else if (st === "resumed") waiting = false;
        }
      }
      const t = textOf(m.content);
      if (waiting && !afterPrompt && t.trim()) question = t;
    }
    if (o.type === "user" && !o.isMeta && waiting) {
      const t = textOf(m.content);
      if (t && !t.startsWith("<")) afterPrompt = true;
    }
  }
  return { waiting, question, after_prompt: afterPrompt };
}

/** 发一条对话里等人的记录（/api/chat-wait）；失败不排队 */
export async function postChat(conf, body, fetchImpl = fetch) {
  if (!conf.token) return false;
  try {
    const res = await fetchImpl(`${conf.url}/api/chat-wait`, {
      method: "POST",
      headers: { authorization: `Bearer ${conf.token}`, "content-type": "application/json", "x-gix3-actor": `agent:${body.session_id}` },
      body: JSON.stringify({ ...body, source: "hook" }),
      signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** hook 输入 + 会话全文 → 要报的对话里等人记录（没有返回 null） */
export function chatBodyOf(input, text) {
  const c = chatWaitOf(text);
  if (!c.waiting) return null;
  if (input.hook_event_name === "UserPromptSubmit") {
    const p = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!p || p.startsWith("/") || p.startsWith("<")) return null;
    return { session_id: input.session_id, state: "resumed", answer: p.slice(0, 8000), quoted: true };
  }
  if (input.hook_event_name === "Stop" && c.question && !c.after_prompt) return { session_id: input.session_id, question: c.question.trim().slice(0, 8000), quoted: true };
  return null;
}

/** 汇总一份会话 jsonl（字符串）。坏行跳过；同一条 assistant 消息流式写多行时按 message.id 只算最后一次 */
export function summarizeTranscript(text) {
  const byMsg = new Map();
  let first = null;
  let last = null;
  let firstPrompt = null;
  let lastReply = null;
  let turns = 0;
  let toolCalls = 0;
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o || typeof o !== "object") continue;
    if (typeof o.timestamp === "string" && !Number.isNaN(Date.parse(o.timestamp))) {
      if (!first || o.timestamp < first) first = o.timestamp;
      if (!last || o.timestamp > last) last = o.timestamp;
    }
    const m = o.message;
    if (o.type === "user" && m && !o.isMeta && !o.isSidechain) {
      const t = textOf(m.content);
      if (t && !t.startsWith("<")) {
        turns++;
        if (firstPrompt === null) firstPrompt = t;
      }
    }
    if (o.type === "assistant" && m) {
      if (Array.isArray(m.content)) toolCalls += m.content.filter((b) => b && b.type === "tool_use").length;
      const model = typeof m.model === "string" ? m.model : null;
      const t = textOf(m.content);
      if (t && !o.isSidechain && model !== "<synthetic>") lastReply = t;
      if (m.usage && model && model !== "<synthetic>") byMsg.set(m.id ?? `${o.uuid ?? byMsg.size}`, { model, usage: m.usage });
    }
  }
  const models = {};
  for (const { model, usage: u } of byMsg.values()) {
    const x = (models[model] ??= { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
    x.input_tokens += Number(u.input_tokens) || 0;
    x.output_tokens += Number(u.output_tokens) || 0;
    x.cache_read_tokens += Number(u.cache_read_input_tokens) || 0;
    x.cache_write_tokens += Number(u.cache_creation_input_tokens) || 0;
  }
  const summary = [firstPrompt && `首条指令：${clip(firstPrompt, 120)}`, lastReply && `末条回复：${clip(lastReply, 200)}`].filter(Boolean).join("；") || null;
  return { models, started_at: first, ended_at: last, summary, messages: byMsg.size, turns, tool_calls: toolCalls };
}

/** hook 输入 + 会话汇总 → /api/trail 的 body */
export function buildPayload(input, s) {
  return {
    session_id: input.session_id,
    executor: "claude_code",
    source: "hook",
    models: s.models,
    ...(s.started_at ? { started_at: s.started_at } : {}),
    ...(s.ended_at ? { ended_at: s.ended_at } : {}),
    ...(input.transcript_path ? { transcript_path: input.transcript_path } : {}),
    ...(s.summary ? { summary: s.summary } : {}),
    detail: { messages: s.messages, turns: s.turns, tool_calls: s.tool_calls, hook_event: input.hook_event_name ?? null, cwd: input.cwd ?? null },
  };
}

export function resolveConf(env = process.env) {
  const home = env.GIX3_HOME ? env.GIX3_HOME.replace(/^~(?=$|\/)/, homedir()) : path.join(homedir(), ".gix3");
  let token = "";
  try {
    token = readFileSync(path.join(home, "token"), "utf8").trim();
  } catch {
    /* 没令牌：只排队 */
  }
  let port = 7331;
  try {
    const m = /^port:\s*(\d+)/m.exec(readFileSync(path.join(home, "config.yaml"), "utf8"));
    if (m) port = Number(m[1]);
  } catch {
    /* 默认端口 */
  }
  return { home, token, url: (env.GIX3_URL || `http://127.0.0.1:${port}`).replace(/\/$/, ""), queue: path.join(home, "trail-queue.jsonl"), log: path.join(home, "logs", "trail-hook.log") };
}

function log(conf, msg) {
  try {
    mkdirSync(path.dirname(conf.log), { recursive: true });
    appendFileSync(conf.log, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* 不挡会话 */
  }
}

/** 发一条：送达（含 GIX 明确拒收）返回 true；网络不通 / 超时 / 5xx / 没令牌返回 false（该排队） */
export async function post(conf, body, fetchImpl = fetch) {
  if (!conf.token) return false;
  try {
    const res = await fetchImpl(`${conf.url}/api/trail`, {
      method: "POST",
      headers: { authorization: `Bearer ${conf.token}`, "content-type": "application/json", "x-gix3-actor": `agent:${body.session_id}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
    });
    if (res.status >= 500 || res.status === 401) return false;
    if (!res.ok) log(conf, `GIX 拒收 session=${body.session_id} HTTP ${res.status}：${clip(await res.text().catch(() => ""), 200)}`);
    return true;
  } catch (e) {
    log(conf, `发送失败 session=${body.session_id}：${e?.message ?? e}`);
    return false;
  }
}

export function readQueue(conf) {
  if (!existsSync(conf.queue)) return [];
  const out = [];
  for (const line of readFileSync(conf.queue, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o.session_id === "string") out.push(o);
    } catch {
      /* 坏行丢掉 */
    }
  }
  return out;
}

/** 写队列：同一会话只留最后一条（上报是累计值），最多 QUEUE_MAX 条；先写临时文件再改名 */
export function writeQueue(conf, items) {
  const latest = new Map();
  for (const it of items) latest.set(`${it.executor ?? "claude_code"}:${it.session_id}`, it);
  const keep = [...latest.values()].slice(-QUEUE_MAX);
  mkdirSync(path.dirname(conf.queue), { recursive: true });
  if (!keep.length) {
    if (existsSync(conf.queue)) writeFileSync(conf.queue, "");
    return;
  }
  const tmp = `${conf.queue}.${process.pid}.tmp`;
  writeFileSync(tmp, keep.map((x) => JSON.stringify(x)).join("\n") + "\n", { mode: 0o600 });
  renameSync(tmp, conf.queue);
}

/** 先补发队列（最多 REPLAY_MAX 条，遇到不通就停），再发这次的；没送达的写回队列 */
export async function deliver(conf, body, fetchImpl = fetch) {
  const queued = readQueue(conf).filter((x) => !body || `${x.executor}:${x.session_id}` !== `${body.executor}:${body.session_id}`);
  const pending = [];
  let up = true;
  let sent = 0;
  for (const [i, item] of queued.entries()) {
    if (!up || i >= REPLAY_MAX) {
      pending.push(item);
      continue;
    }
    if (await post(conf, item, fetchImpl)) sent++;
    else {
      up = false;
      pending.push(item);
    }
  }
  let delivered = false;
  if (body) {
    delivered = up && (await post(conf, body, fetchImpl));
    if (!delivered) pending.push(body);
  }
  writeQueue(conf, pending);
  return { delivered, replayed: sent, queued: pending.length };
}

async function main() {
  const conf = resolveConf();
  const killer = setTimeout(() => process.exit(0), 8000);
  killer.unref();
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try {
    input = JSON.parse(raw || "{}");
  } catch {
    return log(conf, "跳过：hook 输入不是 JSON");
  }
  if (!input.session_id) return log(conf, "跳过：没有 session_id");
  let body = null;
  let chat = null;
  if (input.transcript_path && existsSync(input.transcript_path) && statSync(input.transcript_path).size <= MAX_TRANSCRIPT) {
    const text = readFileSync(input.transcript_path, "utf8");
    chat = chatBodyOf(input, text);
    // UserPromptSubmit 只为采回答原话，不报执行记录（Stop / SessionEnd 会报）
    if (input.hook_event_name !== "UserPromptSubmit") {
      const s = summarizeTranscript(text);
      if (Object.keys(s.models).length) body = buildPayload(input, s);
    }
  }
  if (chat) {
    if (process.env.GIX3_TRAIL_DRY_RUN === "1") process.stderr.write(`${JSON.stringify({ chat })}\n`);
    else log(conf, `session=${input.session_id} chat_wait ${chat.state ?? "question"} delivered=${await postChat(conf, chat)}`);
  }
  if (input.hook_event_name === "UserPromptSubmit") return;
  if (process.env.GIX3_TRAIL_DRY_RUN === "1") {
    process.stderr.write(`${JSON.stringify(body)}\n`);
    return;
  }
  const r = await deliver(conf, body);
  log(conf, `session=${input.session_id} event=${input.hook_event_name ?? "-"} delivered=${r.delivered} replayed=${r.replayed} queued=${r.queued}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .catch(() => {})
    .finally(() => process.exit(0));
}
