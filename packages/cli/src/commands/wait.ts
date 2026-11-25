import type { Envelope } from "../client.ts";
import type { Command } from "./types.ts";

/**
 * gix3 wait <项目> <任务> [--card K-n] [--timeout 4h] [--interval 10s]（gix#10015，L-48）
 * 智能体出了开始门卡 / 回开始门卡后等人：盯着这个任务，有「要智能体动手」的动静就结束并打印发生了什么，到点没动静也结束（说清没等到，不算出错）。
 * Claude Code 用后台方式跑它（后台命令一结束会话就被叫醒）；没有后台叫醒的执行端当场带超时跑。
 * 等着的时候每 25 分钟给这段任务续期（task_renew），不结束这一段。
 * 必须以智能体身份跑：GIX3_ACTOR=agent:<会话号>（GIX 按它认「我的」动静、给这一段续期）。
 * 第二轮 R4（L-93）：只带 --card（gix3 wait [项目] --card K-n）时只盯这张卡——立项卡还没有任务也能等；不续期、不要求智能体身份。
 */

/** 叫醒智能体的动静（只有要智能体动手的；证据取到、节点这类不叫醒）。以后想加只改这份清单。 */
export const WAKE_ACTIONS = ["card.decide", "card.void", "question.ask", "review.reject"] as const;
/** 只看某张卡时，按卡号过滤的动静 */
const CARD_ACTIONS = new Set(["card.decide", "card.void"]);

const DEFAULT_TIMEOUT_MS = 4 * 3600_000; // K-44 方向 B：最多等 4 小时，到点就收尾
const DEFAULT_INTERVAL_MS = 10_000;
const RENEW_EVERY_MS = 25 * 60_000; // 租约 2 小时、技能要求每 30 分钟续期；留余量

const USAGE = [
  "用法：GIX3_ACTOR=agent:<会话号> gix3 wait <项目> <任务> [--card K-n] [--timeout 4h] [--interval 10s]",
  "      gix3 wait [项目] --card K-n [--timeout 4h]    只等这张卡（立项卡没有任务时用）",
  "  等到有动静再返回：卡被确认 / 退回 / 先放着 / 不做 / 作废、人追问、人打回时结束并打印；到点没动静也结束（默认最多 4 小时）",
  "  等着的时候每 25 分钟给这段任务续期，不结束这一段",
].join("\n");

const STATUS_TEXT: Record<string, string> = { confirmed: "已确认", revise: "要改（退回重写）", parked: "先放着", rejected: "不做 / 驳回", void: "作废" };

export interface WaitClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
const realClock: WaitClock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** 「4h」「30m」「90s」「1500ms」或纯数字（秒）→ 毫秒；不认得返回 null */
export function parseDuration(s: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec((s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "s";
  return Math.round(n * (unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "m" ? 60_000 : 3600_000));
}

function durText(ms: number): string {
  if (ms >= 3600_000 && ms % 3600_000 === 0) return `${ms / 3600_000} 小时`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} 分钟`;
  return `${Math.round(ms / 1000)} 秒`;
}

/** 任务写法归一成 #iid（updates 的 task 字段就是 #iid） */
function taskCode(task: string): string | null {
  const m = /(?:^|#|\/issues\/)(\d+)\s*$/.exec(task.trim());
  return m ? `#${m[1]}` : null;
}

interface WakeEvent { id: string; action: string; task: string | null; text: string; kind?: string; payload?: Record<string, unknown> }

type Ret = { woke: true; events: WakeEvent[] } | { woke: false; reason: "timeout" };

const NEXT_HINT =
  "下一步：task_get 重读任务接着做——卡确认了照新约定做；退回重写按人的理由改了再交；作废看是不是被新卡替换；人追问用 question_reply 答；人打回看理由改";

export const wait: Command = {
  name: "wait",
  summary: "等到有动静再返回（出卡后等人）：GIX3_ACTOR=agent:<会话号> gix3 wait <项目> <任务> [--card K-n] [--timeout 4h]",
  async run(args, env) {
    const { client, out } = env;
    const err = env.err ?? ((l: string) => console.error(l));
    const clock: WaitClock = env.clock ?? realClock;
    let card: string | undefined;
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    let intervalMs = DEFAULT_INTERVAL_MS;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--card") card = args[++i];
      else if (a === "--timeout" || a === "--interval") {
        const v = parseDuration(args[++i]);
        if (v === null || v <= 0) return out(`${a} 要写成 4h / 30m / 90s 这样（收到「${args[i] ?? ""}」）\n${USAGE}`), 1;
        if (a === "--timeout") timeoutMs = v;
        else intervalMs = v;
      } else if (a === "-h" || a === "--help") return out(USAGE), 0;
      else pos.push(a);
    }
    if (card !== undefined && !/^K-\d+$/.test(card)) return out(`--card 要写卡号 K-n（收到「${card}」）\n${USAGE}`), 1;
    // 第二轮 R4（L-93）：只带卡号（立项卡还没有任务）→ 只盯这张卡
    if (card && pos.length <= 1) return waitCard({ client, out, err, clock }, pos[0], card, timeoutMs, intervalMs);
    const [project, task] = pos;
    const code = task ? taskCode(task) : null;
    if (!project || !task || !code || pos.length > 2) return out(USAGE), 1;
    const actor = env.config?.actor ?? process.env.GIX3_ACTOR ?? "";
    const sessionId = /^agent:(.+)$/.exec(actor)?.[1]?.trim();
    if (!sessionId) return out(`要以智能体身份跑：命令前加 GIX3_ACTOR=agent:<会话号>（和 task_claim 的 sessionId 一样）\n${USAGE}`), 1;

    /** 调一次工具；连不上（抛错）返回 null，由调用方重试 */
    const call = async (tool: string, input: Record<string, unknown>): Promise<Envelope | null> => {
      try {
        return await client.call(tool, input);
      } catch (e) {
        err(`暂时连不上 GIX（${tool}：${(e as Error).message}），${durText(intervalMs)}后重试`);
        return null;
      }
    };

    const started = clock.now();
    const deadline = started + timeoutMs;
    const waitingFor = card ?? `${project}${code}`;
    err(`等 ${waitingFor} 的动静，最多 ${durText(timeoutMs)}（${new Date(deadline).toISOString()} 前）`);

    // 1. 先记下现在的位置（cursor），再看卡是不是已经有结果——顺序反了会漏掉中间那一下
    let cursor: string | undefined;
    while (cursor === undefined) {
      const r = await call("updates", { project, sessionId, limit: 1 });
      if (r && !r.ok) return out(`失败：${r.code} ${r.message}\n怎么办：${r.hint}`), 1;
      if (r?.ok) cursor = (r.data as { cursor: string }).cursor;
      else if (clock.now() >= deadline) return finish({ woke: false, reason: "timeout" });
      else await clock.sleep(intervalMs);
    }
    if (card) {
      let r: Envelope | null = null;
      while (!r) {
        r = await call("card_get", { project, card });
        if (!r) {
          if (clock.now() >= deadline) return finish({ woke: false, reason: "timeout" });
          await clock.sleep(intervalMs);
        }
      }
      if (!r.ok) return out(`失败：${r.code} ${r.message}\n怎么办：${r.hint}`), 1;
      const c = r.data as { code: string; status: string; decided?: { by?: string | null } | null; payload?: { replaced_by?: string } };
      if (c.status !== "pending") {
        const by = c.decided?.by ? `（${c.decided.by}）` : "";
        const replaced = c.status === "void" && c.payload?.replaced_by ? `，被 ${c.payload.replaced_by} 替换` : "";
        return finish({ woke: true, events: [{ id: cursor, action: "card.status", task: code, text: `${c.code} ${STATUS_TEXT[c.status] ?? c.status}${by}${replaced}（开始等之前就有结果了）` }] });
      }
    }

    // 2. 轮询新动静；到点续期
    let lastRenew = started;
    for (;;) {
      if (clock.now() >= deadline) return finish({ woke: false, reason: "timeout" });
      await clock.sleep(Math.min(intervalMs, Math.max(0, deadline - clock.now())));
      if (clock.now() - lastRenew >= RENEW_EVERY_MS) {
        const r = await call("task_renew", { project, task, sessionId });
        if (r?.ok) lastRenew = clock.now();
        else if (r) {
          lastRenew = clock.now();
          err(`续期没成（${r.code}：${r.message}）；接着等，醒来后按技能重新领取`);
        }
      }
      const r = await call("updates", { project, sessionId, since: cursor, limit: 200 });
      if (!r) continue;
      if (!r.ok) {
        err(`查动静失败（${r.code}：${r.message}），接着等`);
        continue;
      }
      const d = r.data as { cursor: string; events: WakeEvent[] };
      cursor = d.cursor;
      const hits = d.events.filter(
        (e) => e.task === code && (WAKE_ACTIONS as readonly string[]).includes(e.action) && (!card || !CARD_ACTIONS.has(e.action) || e.payload?.card === card),
      );
      if (hits.length) return finish({ woke: true, events: hits });
    }

    function finish(res: Ret): number {
      if (res.woke) {
        for (const e of res.events) out(e.text);
        out(NEXT_HINT);
      } else {
        out(`没等到：等满 ${durText(timeoutMs)}，${waitingFor} 还没动静（不算出错）`);
        out(`下一步：按技能收尾——round_report 结束这一段，remaining 写「等 ${waitingFor}」；人确认后回对话说一声或另开会话说「继续做 ${project}${code}」`);
      }
      out(
        JSON.stringify({
          woke: res.woke,
          ...(res.woke ? { events: res.events.map((e) => ({ id: e.id, action: e.action, text: e.text, ...(e.payload?.card ? { card: e.payload.card } : {}) })) } : { reason: res.reason }),
          waited_seconds: Math.round((clock.now() - started) / 1000),
        }),
      );
      return 0;
    }
  },
};

/**
 * 第二轮 R4（L-93）：只盯一张卡。每 interval 看一次 card_get，状态不是「等人」就结束并打印结果（立项卡确认了带上建成的任务）；
 * 到点没动静也结束（不算出错）。立项卡没有任务，不续期。
 */
async function waitCard(
  e: { client: Parameters<Command["run"]>[1]["client"]; out: (l: string) => void; err: (l: string) => void; clock: WaitClock },
  project: string | undefined,
  card: string,
  timeoutMs: number,
  intervalMs: number,
): Promise<number> {
  const { client, out, err, clock } = e;
  const started = clock.now();
  const deadline = started + timeoutMs;
  err(`等 ${card} 的结果，最多 ${durText(timeoutMs)}（${new Date(deadline).toISOString()} 前）`);
  let first = true;
  for (;;) {
    let r: Envelope | null = null;
    try {
      r = await client.call("card_get", { card, ...(project ? { project } : {}) });
    } catch (x) {
      err(`暂时连不上 GIX（card_get：${(x as Error).message}），${durText(intervalMs)}后重试`);
    }
    if (r && !r.ok) return out(`失败：${r.code} ${r.message}\n怎么办：${r.hint}`), 1;
    if (r?.ok) {
      const c = r.data as { code: string; type: string; status: string; task?: { ref?: string } | null; decided?: { by?: string | null } | null; payload?: { replaced_by?: string } };
      if (c.status !== "pending") {
        const by = c.decided?.by ? `（${c.decided.by}）` : "";
        const replaced = c.status === "void" && c.payload?.replaced_by ? `，被 ${c.payload.replaced_by} 替换` : "";
        const made = c.type === "intake" && c.status === "confirmed" && c.task?.ref ? `，已建任务 ${c.task.ref}` : "";
        const text = `${c.code} ${STATUS_TEXT[c.status] ?? c.status}${by}${replaced}${made}${first ? "（开始等之前就有结果了）" : ""}`;
        out(text);
        out(made ? `下一步：人决定什么时候做 ${c.task!.ref}；要接着做就 task_claim 领它` : c.status === "revise" ? "下一步：按人的理由改了带 card 重写" : c.status === "void" && replaced ? "下一步：等替换它的新卡" : "下一步：card_get 看人的回答");
        out(JSON.stringify({ woke: true, events: [{ action: "card.status", card: c.code, status: c.status, text, ...(c.task?.ref ? { task: c.task.ref } : {}) }], waited_seconds: Math.round((clock.now() - started) / 1000) }));
        return 0;
      }
    }
    first = false;
    if (clock.now() >= deadline) {
      out(`没等到：等满 ${durText(timeoutMs)}，${card} 还没结果（不算出错）`);
      out(JSON.stringify({ woke: false, reason: "timeout", waited_seconds: Math.round((clock.now() - started) / 1000) }));
      return 0;
    }
    await clock.sleep(Math.min(intervalMs, Math.max(0, deadline - clock.now())));
  }
}
