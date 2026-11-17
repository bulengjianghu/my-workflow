import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * 离线写操作队列（L5）：服务不可达时的写操作先落盘、恢复后按序补发。
 * 每条一个文件（write-queue.d/<id>.json）：入队=临时文件原子改名；补发=先原子改名到 .claim/ 认领，
 * 只有认领成功的进程处理这条——多进程并发补发不会重复发、也不会互相覆盖丢条
 * （审核 66486bf3【高】：旧版整文件读改写有并发重复 / 丢条）。
 * GIX 明确拒收（信封 ok:false）与「结果未知」（超时 / 非 JSON 响应）都视为已送达并如实呈现，不自动重试；
 * 只有「确定未到达服务端」的连接层失败才放回重试。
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

export function queueDirPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = (env.GIX3_HOME ?? "~/.gix3").replace(/^~(?=$|\/)/, homedir());
  return path.join(home, "write-queue.d");
}

export function readQueue(dir: string): QueuedCall[] {
  if (!existsSync(dir)) return [];
  const out: QueuedCall[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const o = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as QueuedCall;
      if (o && typeof o.tool === "string" && typeof o.id === "string") out.push(o);
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out.sort((a, b) => (a.queued_at ?? "").localeCompare(b.queued_at ?? "") || a.id.localeCompare(b.id));
}

/** 入队。返回 null = 成功；返回字符串 = 拒绝原因（队列满）。临时文件+改名，进程崩溃不会留下半条。 */
export function enqueue(dir: string, item: QueuedCall): string | null {
  mkdirSync(dir, { recursive: true });
  if (readQueue(dir).length >= QUEUE_LIMIT) return `队列已满（上限 ${QUEUE_LIMIT} 条）：先 gix3 queue flush 补发，或 drop / clear 清理后再试`;
  const tmp = path.join(dir, `.tmp-${process.pid}-${randomUUID().slice(0, 6)}`);
  writeFileSync(tmp, JSON.stringify(item), { mode: 0o600 });
  renameSync(tmp, path.join(dir, `${item.id}.json`));
  return null;
}

/** 原子认领一条：成功返回认领文件路径；这条已被别的进程认领（或不存在）返回 null。 */
export function claimQueued(dir: string, id: string): string | null {
  mkdirSync(path.join(dir, ".claim"), { recursive: true });
  const claimed = path.join(dir, ".claim", `${id}.${process.pid}.${randomUUID().slice(0, 6)}.json`);
  try {
    renameSync(path.join(dir, `${id}.json`), claimed);
    return claimed;
  } catch {
    return null;
  }
}

/** 处置认领过的条目：keep=false（已送达 / 拒收 / 结果未知）删除；keep=true（连接失败）放回原位等下次补发。 */
export function settleClaimed(dir: string, claimedPath: string, keep: boolean): void {
  if (keep) {
    const id = path.basename(claimedPath).split(".")[0] ?? "";
    if (id) {
      try {
        renameSync(claimedPath, path.join(dir, `${id}.json`));
        return;
      } catch {
        /* 源位置已出现同名（不应发生）：认领文件留在 .claim，不静默丢 */
      }
    }
    return;
  }
  try {
    unlinkSync(claimedPath);
  } catch {
    /* 已经不在 */
  }
}

export function dropQueued(dir: string, id: string): boolean {
  try {
    unlinkSync(path.join(dir, `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

export function clearQueue(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".json")) {
      try {
        unlinkSync(path.join(dir, name));
      } catch {
        /* 别的进程正在处理，留下 */
      }
    }
  }
}

export interface FlushOutcome {
  /** 已补发（送达 / GIX 拒收 / 结果未知都算发出去了，不再重试） */
  sent: number;
  /** 其中被 GIX 拒收的条数 */
  rejected: number;
  /** 其中「结果未知」（超时 / 非 JSON 响应）的条数：已从队列移除，提示人工核对 */
  unknown: number;
  /** 还留在队列里的条数 */
  left: number;
  /** 是否因连接层失败而停（认领过的条目已放回） */
  networkDown: boolean;
}

export type QueuePost = (item: QueuedCall) => Promise<{ networkFail: boolean; unknown?: boolean; text: string }>;

/** 按序补发：每条先原子认领，连接层失败即停（剩余与已认领条目都留在队列）；每次最多 FLUSH_MAX 条。 */
export async function flushQueue(dir: string, post: QueuePost, out: (line: string) => void, max = FLUSH_MAX): Promise<FlushOutcome> {
  const items = readQueue(dir);
  let sent = 0;
  let rejected = 0;
  let unknown = 0;
  let networkDown = false;
  for (const item of items) {
    if (networkDown || sent >= max) break;
    const claimed = claimQueued(dir, item.id);
    if (!claimed) continue; // 别的进程正在处理这条
    const r = await post(item);
    if (r.networkFail) {
      settleClaimed(dir, claimed, true);
      networkDown = true;
      break;
    }
    out(`${item.id} ${item.tool}：${r.text}`);
    settleClaimed(dir, claimed, false);
    sent++;
    if (r.unknown) unknown++;
    else if (!r.text.startsWith("已送达")) rejected++;
  }
  return { sent, rejected, unknown, left: readQueue(dir).length, networkDown };
}

/** 测试与运维兜底：整个队列目录连 .claim 一起删（只在测试里用） */
export function removeQueueDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
