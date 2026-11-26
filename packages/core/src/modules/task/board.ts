import type { ReleaseState } from "./release-state.ts";

/**
 * 任务看板记录（第 17 版 X1 / X2；落地文档 P4；决策 P4-D*）：任务列表一行、「等你」的条目、侧栏角标都只读这一份。
 * 三件事分开存：
 *   stage —— 任务阶段（开始门 / 开始门重写中 / 进行中 / 审阅中 / 已合入 / 关了）；
 *   gate  —— 门结论（直接取放行状态 release_state 的 k / main / sub，不另算）；
 *   todo  —— 当前待办：现在要人做的事，按两道门分组（放行门 / 开始门 / 智能体自建 / 停在对话里等你·只读）。
 * row 是任务列表那一行（状态词 + 为什么），由上面三样推出；flags 把「回开始门待答」「停在对话里等你」这类并存的事摆出来。
 * 纯函数，view.ts 取数后调；界面只渲染。
 */

export type TodoGroup = "release" | "start" | "arch" | "self" | "chat";
export const TODO_GROUPS: Array<{ id: TodoGroup; label: string; note: string | null }> = [
  { id: "release", label: "放行门", note: "检查没过、冲突、在跑的不在这里，你不用做什么" },
  { id: "start", label: "开始门", note: null },
  // 融合 W4 G10：架构台发来的说明书决定（确认归属 / 规矩改动 / 架构议题），不挂任务
  { id: "arch", label: "说明书", note: "架构台发来的：人拥有的文件改动、规矩改动、架构议题" },
  { id: "self", label: "智能体自建", note: null },
  { id: "chat", label: "停在对话里等你", note: "只读：回答在智能体自己的对话里，GIX 只记一笔" },
];

export interface Todo {
  /** 全局唯一：rel-<任务> / st-<K-n> / bk-<K-n> / sm-<任务> / cw-<任务> / in-<K-n> / by-<K-n> / ap-<K-n> / ask-<K-n> / ar-<K-n>（说明书） */
  id: string;
  group: TodoGroup;
  /** release 放行门 / start 开始门卡 / back 回开始门 / self 自建 / chat 对话里等你 / intake 立项卡 / bypass 绕过 / approval 审批 / ask 旧发问卡 */
  kind: "release" | "start" | "back" | "self" | "chat" | "intake" | "bypass" | "approval" | "ask" | "arch";
  /** 行首小标签 */
  pill: string;
  /** 按钮：动作词（审查偏离 / 去合入 / 看验收 / 去授权 / 看对话位置 / 去处理 / 看立项） */
  act: string;
  /** 主行：任务号 + 标题（或卡号 + 标题） */
  title: string;
  /** 次行：为什么在这里 */
  sub: string;
  /** 只读（停在对话里等你：不放题目、不放回答按钮） */
  readonly: boolean;
  /** 偏离提示（放行门有和约定不一样的地方：次行用琥珀色） */
  dev: boolean;
  task: string | null;
  card: string | null;
  since: string | null;
  waited_minutes: number;
  /** 界面跳到哪（task 任务页 / start 开始门卡 / back 回开始门页 / waiting 等你里的卡） */
  target: { page: "task" | "start" | "back" | "waiting"; task?: string | null; card?: string | null };
  /** 说明书卡：架构台项目 ID（「等你」按 ?arch= 过滤、角标按它数） */
  arch?: string | null;
}

export type StageK = "start" | "rewrite" | "doing" | "review" | "merged" | "closed";
export type RowG = "hum" | "bad" | "doing" | "merged" | "closed";

export interface TaskBoard {
  stage: { k: StageK; label: string };
  gate: { k: ReleaseState["k"]; main: string; sub: string; can_merge: boolean; dev: boolean; line: string } | null;
  todo: Todo[];
  /** 任务列表一行：g 分组（hum 要你出手 / bad 不能合 / doing 进行中 / merged 已合入 / closed 关了）、状态词、为什么 */
  row: { g: RowG; label: string; line: string; flags: Array<{ k: "back" | "chat" | "self" | "reject"; text: string }> };
  /** 这个任务在「等你」里占几件（角标按「等你」逐行算，和这里一致） */
  count: number;
}

export interface BoardInput {
  ref: string;
  title: string;
  status: string;
  /** 最近一次状态改动的理由（叫停 / 不做 / 先放着） */
  status_reason: string | null;
  updated_at: string | null;
  /** 最近一次门判通过的时间（放行门那一行等了多久从这里算） */
  release_since: string | null;
  has_open_mr: boolean;
  release: ReleaseState | null;
  /** 开始门卡：待确认的那张（撤销后重新确认 / 重写回来 也是它）；最近一张被退回重写、还没有新卡 */
  start: { pending: { code: string; title: string; line: string | null; since: string; waited_minutes: number; revoked: boolean; rewrite: boolean } | null; rewriting: { code: string; at: string | null } | null };
  /** 开工约定状态（P1）：confirmed / unreviewed / revoked / pending；没有为 null */
  /** authorized：回开始门授权过（gix#10018：确认过或授权过都算人「留着」了） */
  contract: { status: string; status_label: string; authorized?: boolean } | null;
  backs: Array<{ code: string; title: string; case_label: string; status: string; asked_at: string; waited_minutes: number }>;
  chat: { waiting: boolean; text: string | null; where_text: string | null; since: string | null; waited_minutes: number | null };
  self: { by: string; at: string | null; ack: unknown; via_label?: string | null } | null;
  now: string | null;
  /** gix#10020：最近一次合入的合入请求（已合入行的「为什么」写何时合入、哪个合入请求）；没有为 null */
  merged_mr?: { iid: number; at: string | null } | null;
}

const minsOf = (since: string | null, now: Date) => (since ? Math.max(0, Math.round((now.getTime() - Date.parse(since)) / 60000)) : 0);

/** gix#10018（L-45）：人在开始门确认过，或回开始门授权过（约定仍是「开工时智能体的理解」也算），就是人看过、留着了；撤销确认、开始门卡在等人时不算 */
const keptByHuman = (c: BoardInput["contract"]) => !!c && (c.status === "confirmed" || (c.status !== "revoked" && c.status !== "pending" && !!c.authorized));

export function boardOf(o: BoardInput, now: Date): TaskBoard {
  const todo: Todo[] = [];
  const rs = o.release;
  const head = `${o.ref} ${o.title}`;
  const open = o.status === "open";
  const pendingBacks = o.backs.filter((b) => b.status === "pending");
  const chat = o.chat.waiting ? o.chat : null;

  // 放行门：可以合（有偏离 → 审查偏离，否则去合入）；不能合但卡在人身上（要你处理）
  if (open && rs && rs.k === "ok") {
    const since = o.release_since ?? o.updated_at;
    todo.push({
      id: `rel-${o.ref}`, group: "release", kind: "release", pill: "放行门", act: rs.dev ? "审查偏离" : "去合入", title: head,
      sub: `${rs.main} · ${rs.sub}${rs.notes.filter((n) => !rs.sub.includes(n)).map((n) => ` · ${n}`).join("")}`,
      readonly: false, dev: rs.dev, task: o.ref, card: null, since, waited_minutes: minsOf(since, now), target: { page: "task", task: o.ref },
    });
  } else if (open && rs && rs.k === "blocked" && rs.human.needed) {
    todo.push({
      id: `rel-${o.ref}`, group: "release", kind: "release", pill: "放行门", act: "去处理", title: head, sub: `${rs.main} · ${rs.human.text}`,
      readonly: false, dev: false, task: o.ref, card: null, since: o.updated_at, waited_minutes: minsOf(o.updated_at, now), target: { page: "task", task: o.ref },
    });
  }
  // 开始门：issue 开始门卡（看验收）、回开始门（去授权）
  const sp = o.start.pending;
  if (open && sp)
    todo.push({
      id: `st-${sp.code}`, group: "start", kind: "start", pill: sp.revoked ? "开始门 · 撤销后重新确认" : sp.rewrite ? "开始门 · 重写回来" : "issue 开始门", act: "看验收", title: head,
      sub: sp.line ?? sp.title, readonly: false, dev: false, task: o.ref, card: sp.code, since: sp.since, waited_minutes: sp.waited_minutes, target: { page: "start", task: o.ref, card: sp.code },
    });
  if (open)
    for (const b of pendingBacks)
      todo.push({
        // gix#10031（L-102）：标题以卡号开头，和立项卡那几行一样——智能体在对话里说「去授权 K-n」，人在等你里对得上
        id: `bk-${b.code}`, group: "start", kind: "back", pill: "回开始门", act: "去授权", title: `${b.code} ${head}`,
        sub: `${b.case_label}：${b.title} · 等你重新授权（不挡合入；按原约定合入时自动作废）${chat ? " · 这个任务另有 1 件停在对话里等你" : ""}`,
        readonly: false, dev: false, task: o.ref, card: b.code, since: b.asked_at, waited_minutes: b.waited_minutes, target: { page: "back", task: o.ref, card: b.code },
      });
  // 智能体自建：人还没看过、仍在进行中。
  // gix#10018（L-45）：人在开始门确认过（或回开始门授权过）开工约定的任务就算「留着」——读的时候判断（不只在确认那一刻记一笔），
  // 已经挂着的「智能体自建，留着还是叫停」也跟着一起消掉
  if (open && o.self && !o.self.ack && !keptByHuman(o.contract))
    todo.push({
      id: `sm-${o.ref}`, group: "self", kind: "self", pill: "智能体自建", act: "去处理", title: head,
      sub: `智能体${o.self.via_label ? `（${o.self.via_label}）` : ""}建的任务，已经开工：留着让它做，还是叫停（叫停后改动不合入）`,
      readonly: false, dev: false, task: o.ref, card: null, since: o.self.at, waited_minutes: minsOf(o.self.at, now), target: { page: "waiting", task: o.ref },
    });
  // 停在对话里等你（只读）
  if (open && chat)
    todo.push({
      id: `cw-${o.ref}`, group: "chat", kind: "chat", pill: "对话里", act: "看对话位置", title: head,
      sub: `${chat.text ?? "停在对话里等你回答"}${chat.where_text ? ` · ${chat.where_text}` : ""}${pendingBacks.length ? ` · 这个任务另有 ${pendingBacks.length} 件在开始门等你重新授权` : ""}`,
      readonly: true, dev: false, task: o.ref, card: null, since: chat.since, waited_minutes: chat.waited_minutes ?? 0, target: { page: "task", task: o.ref },
    });

  // 任务阶段
  const closed = ["dropped", "shelved"].includes(o.status);
  const merged = o.status === "merged" || o.status === "done" || rs?.k === "merged";
  const stage: TaskBoard["stage"] = closed
    ? { k: "closed", label: o.status === "shelved" ? "先放着" : stopped(o) ? "已叫停" : "不做" }
    : merged
      ? { k: "merged", label: o.status === "done" ? "完成" : "已合入" }
      : sp
        ? { k: "start", label: "开始门" }
        : o.start.rewriting
          ? { k: "rewrite", label: "开始门 · 智能体在重写" }
          : o.has_open_mr
            ? { k: "review", label: "审阅中" }
            : { k: "doing", label: "进行中" };

  // 列表一行：状态词 + 为什么；并存的事放 flags（已经是状态词本身的不重复列）
  const row = rowOf(o, stage, rs, chat, pendingBacks.length > 0);
  const flags: TaskBoard["row"]["flags"] = [];
  if (open && pendingBacks.length && !row.label.startsWith("进行中 · 回开始门")) flags.push({ k: "back", text: `回开始门待你授权：${pendingBacks.map((b) => b.title).join("；")}` });
  if (open && chat && row.label !== "停在对话里等你回答") flags.push({ k: "chat", text: `${chat.text ?? "停在对话里等你回答"}${chat.where_text ? ` · ${chat.where_text}` : ""}` });
  if (open && o.self && !o.self.ack && !keptByHuman(o.contract)) flags.push({ k: "self", text: "智能体自建，等你留着或叫停" });
  if (rs && (rs.rejects.whole || rs.rejects.parts.length) && !merged && !["已整单打回", "等撤出打回的那处"].includes(row.label)) flags.push({ k: "reject", text: rs.rejects.whole ? "你整单打回了" : `你打回了 ${rs.rejects.parts.length} 处` });
  return {
    stage,
    gate: rs ? { k: rs.k, main: rs.main, sub: rs.sub, can_merge: rs.can_merge, dev: rs.dev, line: rs.line } : null,
    todo,
    row: { ...row, flags },
    count: todo.length,
  };
}

function stopped(o: BoardInput) {
  return o.status === "dropped" && /叫停/.test(o.status_reason ?? "");
}

function rowOf(o: BoardInput, stage: TaskBoard["stage"], rs: ReleaseState | null, chat: BoardInput["chat"] | null, backPending: boolean): { g: RowG; label: string; line: string } {
  if (stage.k === "closed") return { g: "closed", label: stage.label, line: o.status_reason ?? "" };
  // 联调 64 收尾复走 G-10：说明书类任务没有合入请求，凭描述分支上带 GIX-Task 的提交收尾（65 号 C-1）——不说「已合入」「合入请求没记下」，写收尾的那句
  if (stage.k === "merged" && o.status === "done" && !o.merged_mr && !o.has_open_mr) return { g: "merged", label: "完成", line: o.status_reason || "完成（没有合入请求）" };
  if (stage.k === "merged") return { g: "merged", label: o.status === "done" ? "已合入 · 完成" : "已合入", line: mergedLine(o.merged_mr ?? null) };
  if (stage.k === "start") {
    const sp = o.start.pending!;
    return { g: "hum", label: sp.revoked ? "开始门 · 撤销后等你重新确认" : "开始门 · 等你确认", line: sp.line ?? sp.title };
  }
  if (stage.k === "rewrite") return { g: "doing", label: "开始门 · 智能体在重写", line: `你退回了 ${o.start.rewriting!.code} 的任务理解，等重写回来再确认` };
  if (rs?.k === "ok") return { g: "hum", label: backPending ? "等你合入 · 回开始门待答" : "等你合入", line: rs.sub };
  if (rs?.k === "rejected") return { g: "doing", label: "已整单打回", line: rs.sub };
  if (rs?.k === "back") return { g: "doing", label: "等撤出打回的那处", line: rs.sub };
  if (rs?.k === "blocked") {
    const b = rs.blocker;
    if (rs.human.needed) return { g: "hum", label: "不能合 · 有项等你", line: rs.human.text };
    const label = b?.kind === "dependency" ? "不能合 · 等依赖" : b?.kind === "conflict" ? "不能合 · 和主干冲突" : b?.kind === "running" ? "不能合 · 检查在跑" : "不能合 · 智能体在处理";
    return { g: "bad", label, line: rs.sub };
  }
  if (chat) return { g: "hum", label: "停在对话里等你回答", line: `${chat.text ?? ""}${chat.where_text ? ` · ${chat.where_text}` : ""}` };
  if (backPending) return { g: "hum", label: "进行中 · 回开始门待答", line: o.backs.filter((b) => b.status === "pending").map((b) => `${b.code} ${b.title}`).join("；") };
  return { g: "doing", label: "进行中", line: rs?.sub ?? (o.now ? `现在：${o.now}` : "") };
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** gix#10020：已合入行的「为什么」只写何时合入、哪个合入请求（「11-18 合入 · !10008」）；日期按服务所在机器的本地时间 */
export function mergedLine(m: { iid: number; at: string | null } | null): string {
  if (!m) return "合入请求没记下";
  const d = m.at ? new Date(m.at) : null;
  return d && !Number.isNaN(d.getTime()) ? `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} 合入 · !${m.iid}` : `已合入 · !${m.iid}（合入时间没记下）`;
}
