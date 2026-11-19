import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { lockTask } from "../task/repo.ts";

/**
 * 对话里等人（第 17 版 M1；落地文档 P2；决策 P2-D*）：中途问人直接在智能体自己的对话里问，GIX 不出题、不放回答按钮，
 * 只记一个状态——在等人（wait）/ 已继续（resume）——和去哪里答（执行人、执行端、会话名）。
 * 问答原话：Claude Code 的钩子能采到就采（quoted=true，source=hook）；采不到由智能体记摘要并注明是转述（quoted=false）。
 * 表 chat_wait 只追加；当前状态按每个会话最后一条 wait / resume 推出。耗时切片里的「等人」从这里算。
 */

export interface ChatWaitInput {
  session_id: string;
  state?: "waiting" | "resumed";
  question?: string;
  answer?: string;
  quoted?: boolean;
  who?: string;
  executor?: string;
  session_name?: string;
  source?: "agent" | "hook";
}

type Row = { session_id: string; kind: "wait" | "resume" | "question" | "answer"; text: string | null; quoted: boolean; who: string | null; executor: string | null; session_name: string | null; by: string; source: string; at: string | Date };

const iso = (x: string | Date) => (x instanceof Date ? x.toISOString() : new Date(x).toISOString());

/** 一个会话现在是不是停在对话里等人 */
async function openWait(q: Queryable, taskId: string, sessionId: string): Promise<Row | null> {
  const r = await q.query<Row>("select * from chat_wait where task_id = $1 and session_id = $2 and kind in ('wait', 'resume') order by at desc, n desc limit 1", [taskId, sessionId]);
  return r.rows[0]?.kind === "wait" ? r.rows[0] : null;
}

/** 记一笔：waiting / resumed 改状态；question / answer 补原话或转述（挂到这个会话最近一次等待上） */
export async function recordChatWait(w: WriteScope, deps: ServiceDeps, taskId: string, i: ChatWaitInput) {
  const task = await lockTask(w.tx, taskId);
  const at = deps.now().toISOString();
  const by = actorText(w.actor);
  const source = i.source ?? "agent";
  const open = await openWait(w.tx, task.id, i.session_id);
  const ins = (kind: Row["kind"], o: Partial<Row> = {}) =>
    w.tx.query(
      `insert into chat_wait(task_id, session_id, kind, text, quoted, who, executor, session_name, by, source, at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [task.id, i.session_id, kind, o.text ?? null, o.quoted ?? false, o.who ?? null, o.executor ?? null, o.session_name ?? null, by, source, at],
    );
  const out: { state: "waiting" | "resumed" | null; changed: boolean; recorded: string[] } = { state: open ? "waiting" : null, changed: false, recorded: [] };
  if (i.state === "waiting") {
    if (["merged", "done", "dropped", "shelved"].includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不用记等人");
    if (!open) {
      // 去哪里答：智能体没给的，按最近一次执行记录的执行端补
      const ex = i.executor ?? (await w.tx.query<{ executor: string }>("select executor from exec_trail where task_id = $1 and session_id = $2 order by updated_at desc limit 1", [task.id, i.session_id])).rows[0]?.executor ?? null;
      await ins("wait", { who: i.who ?? null, executor: ex, session_name: i.session_name ?? null });
      out.changed = true;
      out.recorded.push("wait");
    }
    out.state = "waiting";
  }
  // 同一句问题重复报（每次 Stop 钩子都可能再报一次）只记一次
  const lastQ = i.question?.trim()
    ? (await w.tx.query<{ text: string | null }>("select text from chat_wait where task_id = $1 and session_id = $2 and kind = 'question' order by at desc, n desc limit 1", [task.id, i.session_id])).rows[0]?.text
    : null;
  if (i.question?.trim() && lastQ !== i.question.trim()) {
    await ins("question", { text: i.question.trim(), quoted: i.quoted ?? source === "hook" });
    out.recorded.push("question");
  }
  if (i.answer?.trim()) {
    await ins("answer", { text: i.answer.trim(), quoted: i.quoted ?? source === "hook" });
    out.recorded.push("answer");
  }
  if (i.state === "resumed") {
    if (open || out.state === "waiting") {
      await ins("resume");
      out.changed = true;
      out.recorded.push("resume");
    }
    out.state = "resumed";
  }
  if (out.recorded.length)
    w.emit({ action: "chat.wait", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, session_id: i.session_id, state: out.state, recorded: out.recorded, source, at, ...(out.recorded.includes("question") ? { question: i.question!.trim() } : {}), ...(out.recorded.includes("answer") ? { answer: i.answer!.trim() } : {}), ...(i.quoted != null || source === "hook" ? { quoted: i.quoted ?? source === "hook" } : {}) } });
  return out;
}

export interface ChatWaitView {
  /** 现在是否停在对话里等人（多个会话都在等时取等得最久的那个） */
  waiting: boolean;
  state: "waiting" | "resumed" | null;
  since: string | null;
  waited_minutes: number | null;
  where: { who: string | null; executor: string | null; session: string | null; session_id: string } | null;
  /** 「停在对话里等你回答 · 等了 N 分钟」/ 去哪里答（同一句话给任务页顶部、任务列表、等你只读组） */
  text: string | null;
  where_text: string | null;
  question: { text: string; quoted: boolean; at: string } | null;
  /** 每次等人（时间线、切片） */
  history: Array<{ session_id: string; from: string; to: string | null; question: { text: string; quoted: boolean } | null; answer: { text: string; quoted: boolean } | null; who: string | null; executor: string | null; session: string | null }>;
}

const EXEC_LABEL: Record<string, string> = { claude_code: "Claude Code", codex: "Codex", glm: "GLM" };
const mins = (from: string, to: number) => Math.max(0, Math.round((to - Date.parse(from)) / 60000));
export const waitedText = (m: number) => (m < 60 ? `${m} 分钟` : m < 60 * 24 ? `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分钟` : ""}` : `${Math.floor(m / 1440)} 天`);

export async function chatWaitOf(q: Queryable, taskId: string, now: Date): Promise<ChatWaitView> {
  const rows = (await q.query<Row>("select * from chat_wait where task_id = $1 order by at, n", [taskId])).rows;
  const history: ChatWaitView["history"] = [];
  const cur = new Map<string, ChatWaitView["history"][number]>();
  const last = new Map<string, ChatWaitView["history"][number]>();
  for (const r of rows) {
    const at = iso(r.at);
    if (r.kind === "wait") {
      const h = { session_id: r.session_id, from: at, to: null, question: null, answer: null, who: r.who, executor: r.executor, session: r.session_name };
      history.push(h);
      cur.set(r.session_id, h);
      last.set(r.session_id, h);
    } else if (r.kind === "resume") {
      const h = cur.get(r.session_id);
      if (h) h.to = at;
      cur.delete(r.session_id);
    } else {
      // 原话 / 转述挂到这个会话最近一次等待；原话优先（钩子采到的覆盖转述）
      const h = last.get(r.session_id);
      if (!h) continue;
      const key = r.kind === "question" ? "question" : "answer";
      if (!h[key] || r.quoted || !h[key]!.quoted) h[key] = { text: r.text ?? "", quoted: r.quoted };
    }
  }
  const open = history.filter((h) => !h.to).sort((a, b) => Date.parse(a.from) - Date.parse(b.from))[0] ?? null;
  const lastH = history[history.length - 1] ?? null;
  if (!open)
    return { waiting: false, state: lastH ? "resumed" : null, since: null, waited_minutes: null, where: null, text: null, where_text: null, question: null, history };
  const m = mins(open.from, now.getTime());
  const where = { who: open.who, executor: open.executor, session: open.session, session_id: open.session_id };
  const whereText = `去哪里答：${[open.who, open.executor ? (EXEC_LABEL[open.executor] ?? open.executor) : null, open.session ? `会话「${open.session}」` : `会话 ${open.session_id.slice(0, 8)}`].filter(Boolean).join(" · ")}`;
  return {
    waiting: true, state: "waiting", since: open.from, waited_minutes: m, where,
    text: `停在对话里等你回答 · 等了 ${waitedText(m)}`, where_text: whereText,
    question: open.question ? { ...open.question, at: open.from } : null, history,
  };
}

/** 耗时切片「等人」：每次对话里等人从 wait 到 resume（没继续的算到窗口末） */
export async function chatWaitSpans(q: Queryable, taskId: string): Promise<Array<{ f: string; t: string | null }>> {
  const v = await chatWaitOf(q, taskId, new Date());
  return v.history.map((h) => ({ f: h.from, t: h.to }));
}
