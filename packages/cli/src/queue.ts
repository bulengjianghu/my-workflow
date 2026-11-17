import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * 离线写操作队列（L5）：服务不可达时的写操作先落盘、恢复后按序补发。
 * 模式来自 trail 钩子的 trail-queue.jsonl，但写操作不幂等，条目不去重不覆盖、按序各补一次；
 * GIX 明确拒收（信封 ok:false）视为送达并如实呈现，只有连接层失败才保留重试。
 */
export const QUEUE_LIMIT = 100;
/** 单次补发上限：防服务刚恢复时一次压进一串写操作 */
export const FLUSH_MAX = 20;

export interface QueuedCall {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  actor: string;
  queued_at: string;
}

export function queueFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = (env.GIX3_HOME ?? "~/.gix3").replace(/^~(?=$|\/)/, homedir());
  return path.join(home, "write-queue.jsonl");
}

export function readQueue(file: string): QueuedCall[] {
  if (!existsSync(file)) return [];
  const out: QueuedCall[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object" && typeof o.tool === "string" && typeof o.id === "string") out.push(o as QueuedCall);
    } catch {
      /* 坏行跳过 */
    }
  }
  return out;
}

/** 入队。返回 null = 成功；返回字符串 = 拒绝原因（队列满）。 */
export function enqueue(file: string, item: QueuedCall): string | null {
  const items = readQueue(file);
  if (items.length >= QUEUE_LIMIT) return `队列已满（上限 ${QUEUE_LIMIT} 条）：先 gix3 queue flush 补发，或 drop / clear 清理后再试`;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(item)}\n`, { mode: 0o600 });
  return null;
}

/** 整文件原子重写（补发 / 清理后落盘） */
export function rewriteQueue(file: string, items: QueuedCall[]): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, items.map((x) => JSON.stringify(x)).join("\n") + (items.length ? "\n" : ""), { mode: 0o600 });
  renameSync(tmp, file);
}

export function dropQueued(file: string, id: string): boolean {
  const items = readQueue(file);
  const rest = items.filter((x) => x.id !== id);
  if (rest.length === items.length) return false;
  rewriteQueue(file, rest);
  return true;
}

export interface FlushOutcome {
  /** 已补发（送达或 GIX 明确拒收都算发出去了） */
  sent: number;
  /** 其中被 GIX 拒收的条数（已从队列删除，结果在 out 里如实呈现） */
  rejected: number;
  /** 还留在队列里的条数 */
  left: number;
  /** 是否因服务不可达而停 */
  networkDown: boolean;
}

export type QueuePost = (item: QueuedCall) => Promise<{ networkFail: boolean; text: string }>;

/** 按序补发：网络失败即停（剩余全留）；每次最多 FLUSH_MAX 条。 */
export async function flushQueue(file: string, post: QueuePost, out: (line: string) => void, max = FLUSH_MAX): Promise<FlushOutcome> {
  const items = readQueue(file);
  const remaining: QueuedCall[] = [];
  let sent = 0;
  let rejected = 0;
  let networkDown = false;
  for (const [i, item] of items.entries()) {
    if (networkDown || i >= max) {
      remaining.push(item);
      continue;
    }
    const r = await post(item);
    if (r.networkFail) {
      networkDown = true;
      remaining.push(item);
      continue;
    }
    out(`${item.id} ${item.tool}：${r.text}`);
    sent++;
    if (!r.text.startsWith("已送达")) rejected++;
  }
  rewriteQueue(file, remaining);
  return { sent, rejected, left: remaining.length, networkDown };
}
