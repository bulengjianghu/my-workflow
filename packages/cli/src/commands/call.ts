import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ClientConfig, Envelope } from "../client.ts";
import { loadClientConfig } from "../client.ts";
import { enqueue, flushQueue, isLegalToolName, NO_REPLAY_TOOLS, queueDirPath, readQueue, type QueuedCall } from "../queue.ts";
import type { Command, CommandEnv } from "./types.ts";

/** 工具清单缓存有效期；断线时过期缓存也照用（聊胜于无），服务可达时自动刷新 */
const CACHE_TTL_MS = 10 * 60 * 1000;

interface ToolsCacheFile {
  fetched_at: string;
  tools: Array<{ name: string; readOnly: boolean; noOfflineQueue?: boolean }>;
}

const usage = [
  "用法：gix3 call [--queue] <工具名> ['<JSON 入参>' | -]",
  "  入参 - 从 stdin 读；服务不可达时只读工具与判门 / 取证 / 本机跑检查直接报错，写工具进离线队列（write-queue.jsonl）",
  "  --queue：清单里查不到的工具也强制入队（没拿到工具清单时的手动兜底）",
  "示例：gix3 call task_claim '{\"project\":\"gix\",\"task\":\"gix#10003\"}'",
].join("\n");

function cachePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = (env.GIX3_HOME ?? "~/.gix3").replace(/^~(?=$|\/)/, homedir());
  return path.join(home, "cache", "tools.json");
}

/** 工具清单：服务可达时拉 GET /api/tools 刷新缓存；不可达时用过期缓存。返回 null = 从来没有清单。 */
async function loadToolKinds(cfg: ClientConfig, env: NodeJS.ProcessEnv, force = false): Promise<ToolsCacheFile | null> {
  const file = cachePath(env);
  let cached: ToolsCacheFile | null = null;
  try {
    cached = JSON.parse(readFileSync(file, "utf8")) as ToolsCacheFile;
  } catch {
    /* 没有缓存 */
  }
  if (!force && cached?.fetched_at && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) return cached;
  try {
    const r = await fetch(`${cfg.baseUrl}/api/tools`, {
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      const j = (await r.json()) as { ok: boolean; data?: { tools?: ToolsCacheFile["tools"] } };
      const tools = j.data?.tools;
      if (Array.isArray(tools)) {
        cached = { fetched_at: new Date().toISOString(), tools };
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(cached), { mode: 0o600 });
        return cached;
      }
    }
  } catch {
    /* 断线：用旧缓存 */
  }
  return cached;
}

const kindsOf = (cache: ToolsCacheFile) => {
  const known = new Set<string>();
  const readOnly = new Set<string>();
  const noOffline = new Set<string>();
  for (const t of cache.tools) {
    known.add(t.name);
    if (t.readOnly) readOnly.add(t.name);
    if (t.noOfflineQueue) noOffline.add(t.name);
  }
  return { known, readOnly, noOffline };
};

/** 连接层被中止（15 秒兜底超时）：服务端可能已执行完，结果未知，不自动重试 */
export const isTimeoutError = (e: unknown): boolean => {
  const err = e as { name?: string; code?: string; cause?: { code?: string } };
  return err?.name === "TimeoutError" || err?.code === "ABORT_ERR" || err?.cause?.code === "ABORT_ERR";
};

/** 补发一条：身份用入队时记录的 actor（离线期间的操作补发时仍是原身份）。
 * 只有「确定未到达服务端」的连接层失败才 networkFail（放回重试）；超时 / 非 JSON 响应按「结果未知」呈现后移除。 */
export async function postQueued(cfg: ClientConfig, item: QueuedCall): Promise<{ networkFail: boolean; unknown?: boolean; text: string }> {
  try {
    const res = await fetch(`${cfg.baseUrl}/api/tools/${item.tool}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}`, "x-gix3-actor": item.actor || cfg.actor },
      body: JSON.stringify(item.input),
      signal: AbortSignal.timeout(15000),
    });
    let e: Envelope;
    try {
      e = (await res.json()) as Envelope;
    } catch {
      return { networkFail: false, unknown: true, text: "响应不是 JSON，结果未知（不自动重试，请人工核对）" };
    }
    return { networkFail: false, text: e.ok ? "已送达" : `GIX 拒收（${e.code}）：${e.message}` };
  } catch (err) {
    if (isTimeoutError(err)) return { networkFail: false, unknown: true, text: "请求超时，结果未知（不自动重试，请人工核对是否已执行）" };
    return { networkFail: true, text: "" };
  }
}

/** 先补发离线队列（通了才发得动；不通自动跳过），过程走 err 不污染 stdout 的结果 JSON */
async function flushQuietly(env: CommandEnv, cfg: ClientConfig): Promise<void> {
  const dir = queueDirPath(process.env);
  if (!readQueue(dir).length) return;
  try {
    const r = await flushQueue(dir, (item) => postQueued(cfg, item), (line) => (env.err ?? ((l: string) => console.error(l)))(`离线队列补发 ${line}`));
    const dropped = r.dropped ? `、丢弃 ${r.dropped}` : "";
    (env.err ?? ((l: string) => console.error(l)))(`离线队列补发完成：发出 ${r.sent}（拒收 ${r.rejected}）${dropped}、剩 ${r.left} 条${r.networkDown ? "（服务仍不可达，剩余下次再试）" : ""}`);
  } catch {
    /* 补发失败不挡本次调用 */
  }
}

export const call: Command = {
  name: "call",
  summary: "直接调一个工具（没有 MCP 时的兜底）；服务不可达时写操作进离线队列",
  async run(args, env) {
    const cfg = env.config ?? loadClientConfig(process.env);
    let forceQueue = false;
    const rest = [...args];
    while (rest[0] === "--queue") {
      forceQueue = true;
      rest.shift();
    }
    const [tool, jsonArg] = rest;
    if (!tool) {
      (env.out)(usage);
      return 2;
    }
    // 工具名只能是 snake_case 标识符：带 URL 分隔符的名字会打到别的路由、绕过不补发名单（审核 RV-34f8d78e）
    if (!isLegalToolName(tool)) {
      env.out(JSON.stringify({ ok: false, code: "bad_input", message: `工具名不合法：${tool}`, hint: "gix3 call 只认 snake_case 工具名（如 task_claim）" }));
      return 2;
    }
    let input: Record<string, unknown> = {};
    if (jsonArg === "-") {
      try {
        input = JSON.parse(readFileSync(0, "utf8") || "{}");
      } catch (e) {
        env.out(JSON.stringify({ ok: false, code: "bad_input", message: `stdin 不是合法 JSON：${(e as Error).message}`, hint: "传一段完整的 JSON" }));
        return 2;
      }
    } else if (jsonArg !== undefined) {
      try {
        input = JSON.parse(jsonArg);
      } catch (e) {
        env.out(JSON.stringify({ ok: false, code: "bad_input", message: `入参不是合法 JSON：${(e as Error).message}`, hint: usage.split("\n")[0] ?? usage }));
        return 2;
      }
    }

    await flushQuietly(env, cfg);

    let envelope: Envelope | null = null;
    let netErr: unknown = null;
    try {
      envelope = await env.client.call(tool, input);
    } catch (e) {
      netErr = e;
    }

    if (envelope) {
      env.out(JSON.stringify(envelope, null, 2));
      // 服务可达：按 TTL 刷新工具清单缓存（缺失 / 过期才拉，TTL 内不多跑往返；审核 66486bf3【低】）
      try {
        await loadToolKinds(cfg, process.env);
      } catch {
        /* 刷新失败不挡本次 */
      }
      return envelope.ok ? 0 : 1;
    }

    // 服务不可达：判定写操作后入队
    const offline = (code: string, message: string, hint: string) => {
      env.out(JSON.stringify({ ok: false, code, message, hint }));
    };
    // 超时：请求可能已被服务端处理完，结果未知——不自动入队（重放有重复执行风险；审核 66486bf3【中】）
    if (isTimeoutError(netErr)) {
      offline("offline_timeout", `请求超时，${tool} 的结果未知：服务可能已在处理`, `先核对服务端是否已执行（task_get / list 类工具）；确信未执行再强制入队：gix3 call --queue ${tool} '<json>'（自担重复风险）`);
      return 1;
    }
    // ping 与判门 / 取证 / 本机跑检查重放有害：CLI 内置兜底，不依赖清单缓存（升级前的旧缓存没有标记也拦）、--queue 也不放行（审核 RV-438384f2 高×2）
    if (NO_REPLAY_TOOLS.has(tool)) {
      offline("offline_no_queue", `服务不可达，GIX 不通，稍后重试。${tool} 不入队（重放没有意义或会拿旧提交判出新结果）`, "等服务恢复后再调一次");
      return 1;
    }

    const cache = await loadToolKinds(cfg, process.env);
    if (!cache) {
      if (!forceQueue) {
        offline("offline_unknown_tool", `服务不可达，且本机没有工具清单缓存，判断不了 ${tool} 是不是写操作`, `确认是写操作就加 --queue 强制入队：gix3 call --queue ${tool} '<JSON>'；只读操作等服务恢复再调`);
        return 1;
      }
    } else {
      const { known, readOnly, noOffline } = kindsOf(cache);
      if (!known.has(tool)) {
        offline("not_found", `工具清单里没有 ${tool}`, "核对工具名（gix3 call 只能调已登记的工具）；确信没写错就加 --queue 强制入队");
        return 1;
      }
      if (readOnly.has(tool)) {
        offline("offline_read_only", `服务不可达。${tool} 是只读操作，不入队（重放没有意义）`, "等服务恢复再调；需要写操作排队见 gix3 queue");
        return 1;
      }
      if (noOffline.has(tool)) {
        // 判门 / 取证 / 本机跑检查按调用那一刻的合入请求和提交来判、来取，断线补发会拿旧提交判出新结果（L-27）
        offline("offline_no_queue", `服务不可达，GIX 不通，稍后重试。${tool} 不入队：按调用那一刻的提交判 / 取，断线补发会拿旧提交判出新结果`, "等服务恢复后再调一次");
        return 1;
      }
    }
    const item: QueuedCall = {
      id: randomUUID().slice(0, 8),
      tool,
      input,
      actor: cfg.actor,
      queued_at: new Date().toISOString(),
    };
    const qerr = enqueue(queueDirPath(process.env), item);
    if (qerr) {
      offline("offline_queue_full", `服务不可达，且${qerr}`, "gix3 queue list 看队列、gix3 queue flush 补发后重试");
      return 1;
    }
    const total = readQueue(queueDirPath(process.env)).length;
    offline("offline_queued", `服务不可达，写操作 ${tool} 已入离线队列（id=${item.id}，待发 ${total} 条）`, `服务恢复后任意一次 gix3 call 会自动补发；也可手动 gix3 queue flush、gix3 queue list 看队列`);
    return 0;
  },
};
