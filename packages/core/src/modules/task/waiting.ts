import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { TaskRow } from "./repo.ts";
import { TODO_GROUPS, type Todo, type TodoGroup } from "./board.ts";
import { taskView } from "./view.ts";

/**
 * 「等你」（第 17 版 X2；落地文档 P4；决策 P4-D*）：服务端按两道门分组，界面只渲染。
 *   放行门（可以合 → 审查偏离 / 去合入；不能合但卡在人身上 → 去处理；绕过、审批卡 → 去处理）
 *   开始门（立项卡 → 看立项；issue 开始门卡 → 看验收；回开始门 → 去授权；旧发问卡 → 去处理）
 *   说明书（融合 W4 G10：架构台发来的决定请求 → 去决定）
 *   智能体自建（去处理：留着或叫停）
 *   停在对话里等你（只读，看对话位置）
 * 任务上的条目直接取每个任务看板记录的 todo（task/board.ts，任务列表和角标也读它）；不挂任务的卡（立项、绕过、审批）在这里补。
 * 标题计数 = 各组件数之和，单位「件」；角标同口径。
 */

export interface WaitingGroup {
  id: TodoGroup;
  label: string;
  note: string | null;
  count: number;
  items: Array<Todo & { project: string }>;
  /** 65 号 G-6：只有「说明书」组有——架构台记的、还在处理的线索与任务（不是卡，不在这组里列），按架构台项目分；没有为 null */
  more?: ArchMore | null;
}

/** 「说明书」组底部那一行：另有 N 条线索 / 任务在处理（口径同 arch_pending 的 leads / tasks） */
export interface ArchMore {
  leads: number;
  tasks: number;
  by_arch: Record<string, { leads: number; tasks: number }>;
}

export interface Waiting {
  groups: WaitingGroup[];
  total: number;
  unit: "件";
  /** 「等你 6 件：放行门 2 · 开始门 3 · 停在对话里等你 1」 */
  text: string;
}

const iso = (x: unknown) => (x instanceof Date ? x.toISOString() : new Date(String(x)).toISOString());

export async function waitingOf(q: Queryable, deps: ServiceDeps, projectIds: Array<{ id: string; key: string }>): Promise<Waiting> {
  const now = deps.now();
  const items: Array<Todo & { project: string }> = [];
  for (const p of projectIds) {
    const ts = (await q.query("select * from task where project_id = $1 and status = 'open' order by updated_at desc", [p.id])).rows;
    for (const raw of ts) {
      const v = await taskView(q, deps, TaskRow.parse(raw));
      for (const x of v.board.todo) items.push({ ...x, project: p.key });
    }
    // 不挂（在做的）任务的卡：立项卡、绕过、审批；旧发问卡（ask_human 旧会话、本机 runner 副作用同意）
    const cards = (
      await q.query<{ code: string; type: string; title: string; created_at: string | Date; payload: Record<string, unknown>; task_ref: string | null; task_status: string | null; reason: string | null }>(
        `select c.code, c.type, c.title, c.created_at, c.payload, c.reason, t.status as task_status,
                case when t.id is null then null when t.code like '#%' then $2 || t.code else t.code end as task_ref
           from card c left join task t on t.id = c.task_id
          where c.project_id = $1 and c.status = 'pending' and c.type in ('intake', 'bypass', 'approval', 'ask', 'arch')
          order by c.created_at, c.no`,
        [p.id, p.key],
      )
    ).rows;
    for (const c of cards) {
      if (c.task_status && c.task_status !== "open" && c.type === "ask") continue;
      const since = iso(c.created_at);
      const waited = Math.max(0, Math.round((now.getTime() - Date.parse(since)) / 60000));
      const base = { card: c.code, since, waited_minutes: waited, readonly: false, dev: false, project: p.key, task: c.task_ref };
      if (c.type === "intake") {
        const draft = (c.payload.draft as { lead_codes?: string[]; summary?: string } | undefined) ?? {};
        const leads = draft.lead_codes ?? [];
        items.push({
          ...base, id: `in-${c.code}`, group: "start", kind: "intake", pill: c.payload.rewrite ? "立项卡 · 重写回来" : "立项卡", act: "看立项",
          title: `${c.code} ${c.title}`, sub: `${leads.length ? `线索 ${leads.join("、")} · ` : ""}${(c.payload.line as string | undefined) ?? draft.summary ?? "要不要做、任务理解对不对"}`,
          target: { page: "waiting", card: c.code },
        });
      } else if (c.type === "arch") {
        const a = (c.payload.arch as { type_label?: string; situation?: string; project?: string; task?: string | null; files?: unknown[] } | undefined) ?? {};
        const files = (a.files ?? []).length;
        items.push({
          ...base, id: `ar-${c.code}`, group: "arch", kind: "arch", pill: `说明书 · ${a.type_label ?? "决定"}`, act: "去决定", title: `${c.code} ${c.title}`,
          sub: `${a.task ? `由 ${a.task} 引起 · ` : ""}${files ? `${files} 个人拥有的文件 · ` : ""}${(a.situation ?? "架构台请你决定").replace(/\s+/g, " ").slice(0, 120)}`,
          target: { page: "waiting", card: c.code }, arch: a.project ?? null,
        });
      } else if (c.type === "bypass") {
        items.push({ ...base, id: `by-${c.code}`, group: "release", kind: "bypass", pill: "绕过", act: "去处理", title: `${c.code} ${c.title}`, sub: "放行门的例外 · 没过门就合入了，核对一次", target: { page: "waiting", card: c.code } });
      } else if (c.type === "approval") {
        items.push({ ...base, id: `ap-${c.code}`, group: "release", kind: "approval", pill: c.reason === "waiver" ? "审批 · 豁免" : "审批", act: "去处理", title: `${c.code} ${c.title}`, sub: "要你批准或驳回", target: { page: "waiting", card: c.code } });
      } else {
        items.push({
          ...base, id: `ask-${c.code}`, group: "start", kind: "ask", pill: "旧发问卡", act: "去处理", title: `${c.task_ref ?? c.code} ${c.title}`,
          sub: "旧会话用 ask_human 发的问题（第 17 版起中途问答留在对话里）", target: { page: "waiting", card: c.code },
        });
      }
    }
  }
  for (const p of projectIds) items.push(...(await failedArchCards(q, now, p)));
  const more = await archMoreOf(q, deps, projectIds);
  const groups: WaitingGroup[] = TODO_GROUPS.map((g) => {
    const its = items.filter((x) => x.group === g.id).sort((a, b) => b.waited_minutes - a.waited_minutes);
    return { id: g.id, label: g.label, note: g.note, count: its.length, items: its, ...(g.id === "arch" ? { more } : {}) };
  });
  const total = groups.reduce((n, g) => n + g.count, 0);
  const text = total ? `等你 ${total} 件：${groups.filter((g) => g.count).map((g) => `${g.label} ${g.count}`).join(" · ")}` : "没有要你出手的事";
  return { groups, total, unit: "件", text };
}

/**
 * 65 号 C-3：人已经「同意」、执行机落盘失败的说明书卡回到「说明书」组（卡已决定，不算待答；人要点「再执行一次」或看原因）。
 * 卡上改动和描述分支对不上（diff）的只能等架构台另发请求，按钮写「看原因」。
 */
async function failedArchCards(q: Queryable, now: Date, p: { id: string; key: string }): Promise<Array<Todo & { project: string }>> {
  const rows = (
    await q.query<{ code: string; title: string; updated_at: string | Date; payload: Record<string, unknown> }>(
      `select c.code, c.title, r.updated_at, c.payload from card c join arch_request r on r.card_id = c.id
        where c.project_id = $1 and c.type = 'arch' and r.kind = 'decision' and r.exec_status = 'failed' order by r.updated_at`,
      [p.id],
    )
  ).rows;
  return rows.map((c) => {
    const since = iso(c.updated_at);
    const a = (c.payload.arch as { project?: string; task?: string | null } | undefined) ?? {};
    const ex = (c.payload.exec as { failed?: string; retryable?: boolean } | undefined) ?? {};
    const again = ex.retryable !== false;
    return {
      id: `ar-${c.code}`, group: "arch", kind: "arch", pill: "说明书 · 落盘失败", act: again ? "再执行一次" : "看原因", title: `${c.code} ${c.title}`,
      sub: `你已同意，执行机没落成：${(ex.failed ?? "落盘失败").replace(/^落盘失败：/, "").replace(/\s+/g, " ").slice(0, 160)}${again ? "" : "（要架构台按现在的改动重发请求）"}`,
      readonly: false, dev: false, task: a.task ?? null, card: c.code, since, waited_minutes: Math.max(0, Math.round((now.getTime() - Date.parse(since)) / 60000)),
      target: { page: "waiting", card: c.code }, arch: a.project ?? null, project: p.key,
    } as Todo & { project: string };
  });
}

/**
 * 65 号 G-6：架构台记的、还在处理的线索（待立项）和任务（由这些线索立成的、合入后自建的说明书任务，还开着），按架构台项目分。
 * 口径同 arch 模块 pendingOf 的 leads / tasks（画布角标 = 说明书卡 + 这两样）；这里直接查表，不引 arch 模块。
 */
async function archMoreOf(q: Queryable, deps: ServiceDeps, projectIds: Array<{ id: string; key: string }>): Promise<ArchMore | null> {
  const ids = projectIds.map((p) => p.id);
  if (!ids.length) return null;
  const by: ArchMore["by_arch"] = {};
  const slot = (k: string) => (by[k] ??= { leads: 0, tasks: 0 });
  const leads = (
    await q.query<{ arch: string; n: number }>(
      `select r.arch_project as arch, count(*)::int as n from arch_request r join lead l on l.id = r.lead_id
        where r.kind = 'lead' and r.project_id = any($1) and l.status = 'pending' and r.arch_project is not null group by r.arch_project`,
      [ids],
    )
  ).rows;
  for (const r of leads) slot(r.arch).leads += r.n;
  const map = deps.config.archDesk?.projects ?? {};
  const tasks = (
    await q.query<{ id: string; key: string; post_merge: boolean; arch: string | null }>(
      `select t.id, p.key, t.created_via = 'post_merge' as post_merge,
              (select r.arch_project from arch_request r join lead l on l.id = r.lead_id where r.kind = 'lead' and l.merged_into = t.id limit 1) as arch
         from task t join project p on p.id = t.project_id
        where t.project_id = any($1) and t.status = 'open'
          and (t.created_via = 'post_merge' or exists (select 1 from arch_request r join lead l on l.id = r.lead_id where r.kind = 'lead' and l.merged_into = t.id))`,
      [ids],
    )
  ).rows;
  for (const t of tasks) {
    const k = t.arch ?? map[t.key] ?? t.key;
    slot(k).tasks += 1;
  }
  const n = Object.values(by).reduce((a, x) => ({ leads: a.leads + x.leads, tasks: a.tasks + x.tasks }), { leads: 0, tasks: 0 });
  return n.leads + n.tasks ? { ...n, by_arch: by } : null;
}
