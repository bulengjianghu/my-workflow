import type { ServiceDeps } from "../../context.ts";
import type { Actor } from "../../domain/actor.ts";
import type { ArchStaleRecord } from "../../ports/arch.ts";
import { runWrite } from "../../write/run-write.ts";
import { insertLead } from "../lead/index.ts";
import { intakeDraft } from "../intake/service.ts";
import { setTaskStatus } from "../../repo/task.ts";
import { projectById, registerAfterReport, taskRef } from "../task/repo.ts";
import { designNameOf } from "../../ports/desk-contract.ts";
import { plannedNewBrief, type ArchGateFacts, type PlannedNewBrief } from "../evidence/arch-gate.ts";
import type { SketchFacts } from "../evidence/sketch.ts";

/**
 * G11 合入后自建任务（55 号 §3 / X10，C6）：合入事件后让执行机在目标分支的新头上跑 `arch stale`，
 * 有过期的描述 / 讲解（count > 0）就以 `agent:` 身份录线索（lead_record 同一份 insertLead）→ 立项（intake_draft 同一份 intakeDraft），
 * 线索标「已决定做」，立项不出卡直接建 issue 和任务，任务 created_via = post_merge（智能体自建，进「等你」的「智能体自建」组，人留着或叫停）。
 * 同一个合入（项目 + 合入请求号）只判一次、只建一次：post_merge_check 唯一约束兜底。
 * 只对 archDesk.projects 里对应了架构台项目的 GIX 项目做；没对应的项目什么也不记。
 * C-8（59 号裁决，X10「合入后尝试归档」）：同一次合入之后，再对由 R3 拆出（线索 source.design）、任务都已合入的设计跑
 * `arch sketch archive <设计>`；三关不过只记录（arch_design_archive），等下一次合入再试；归档成功的不再跑。
 * C-1（65 号裁决）：说明书类任务没有合入请求，以描述分支上带 `GIX-Task: <任务号>` 的提交为完成证据——
 * 智能体在 round_report 里给提交号，或执行机（对账时）在描述分支上查到，任务转 done；同一刻按 C-8 的入口再试一次归档。
 */

/** 合入后检查自建任务的身份：agent:（system: 不会被标成自建，10 号 T4.1） */
export const POST_MERGE_ACTOR: Actor = { kind: "agent", id: "gix-post-merge" };

export interface StaleModule {
  id: string;
  name: string;
  reasons: string[];
  explainers: string[];
  paths: string[];
}
export interface StaleFacts {
  count: number;
  modules: StaleModule[];
  base: string | null;
  head: string | null;
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string").slice(0, 200);

/** 读 `arch stale --json` 的输出（X10）；版本不对或读不懂返回错误说明 */
export function parseStale(j: unknown): StaleFacts | { error: string } {
  if (!j || typeof j !== "object" || Array.isArray(j)) return { error: "arch stale 没有输出 JSON" };
  const o = j as Record<string, unknown>;
  if (o.error) return { error: `arch stale 没判成：${JSON.stringify(o.error).slice(0, 500)}` };
  if (o.schemaVersion !== 1) return { error: `arch stale 的 schemaVersion 是 ${JSON.stringify(o.schemaVersion)}，GIX 只认 1` };
  if (o.kind !== undefined && o.kind !== "arch.stale") return { error: `arch stale 的 kind 是 ${JSON.stringify(o.kind)}` };
  const modules: StaleModule[] = arr(o.modules)
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
    .map((m) => ({ id: String(m.id ?? ""), name: String(m.name ?? m.id ?? ""), reasons: strs(m.reasons), explainers: strs(m.explainers), paths: strs(m.paths) }))
    .filter((m) => m.id);
  const count = typeof o.count === "number" && Number.isFinite(o.count) ? o.count : modules.length;
  return { count, modules, base: typeof o.base === "string" ? o.base : null, head: typeof o.head === "string" ? o.head : null };
}

const REASON_LABEL: Record<string, string> = { explainer: "讲解", description: "描述" };
const reasonText = (m: StaleModule) => m.reasons.map((r) => REASON_LABEL[r] ?? r).join("和") || "说明书";

/** 线索原话（给人看：模块只用 name，ID 放括号里当出处）；第二轮 R3：约定新建的模块单列「必须补上」 */
export function staleLeadText(projectKey: string, mrIid: number, head: string, f: StaleFacts, pn: PlannedNewBrief | null = null): string {
  const lines = f.modules.slice(0, 30).map((m) => `- 「${m.name}」的${reasonText(m)}落后于代码${m.paths.length ? `（改到：${m.paths.slice(0, 5).join("、")}${m.paths.length > 5 ? " 等" : ""}）` : ""}`);
  const must = (pn?.items ?? []).map((m) => `- 「${m.name}」（${m.id}）：约定新建、代码已落在「${m.parent_name}」下${m.files.length ? `（${m.files.slice(0, 5).join("、")}${m.files.length > 5 ? " 等" : ""}）` : ""}，描述里还没有`);
  return [
    f.count > 0 ? `${projectKey} 合入 !${mrIid}（${head.slice(0, 8)}）后，架构台判出 ${f.count} 个模块的说明书过期：` : `${projectKey} 合入 !${mrIid}（${head.slice(0, 8)}）后，说明书要补约定新建的模块：`,
    ...lines,
    f.modules.length > 30 ? `……共 ${f.modules.length} 个` : "",
    ...(must.length ? ["必须补上的新模块（约定里新建的）：", ...must] : []),
  ].filter(Boolean).join("\n");
}

/** 第二轮 R3：合入的任务在架构检查证据里留下的「约定新建、代码已落」的模块（取最近一份带 gate / 草图核对结果的证据）；没有为 null */
export async function plannedNewOfTask(q: ServiceDeps["db"], taskId: string | null): Promise<PlannedNewBrief | null> {
  if (!taskId) return null;
  const r = await q.query<{ id: string; code: string; ag: ArchGateFacts | null; sc: SketchFacts | null }>(
    `select e.id, c.code, e.facts->'arch_gate' as ag, e.facts->'sketch_check' as sc
       from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and c.category = 'architecture' and c.status = 'active' and (e.facts ? 'arch_gate' or e.facts ? 'sketch_check')
      order by e.fetched_at desc limit 1`,
    [taskId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return plannedNewBrief(row.ag ? { ...row.ag, evidence_id: row.id, check: row.code } : null, row.sc ? { ...row.sc, evidence_id: row.id, check: row.code } : null);
}

const inflight = new Map<string, Promise<void>>();

/** 测试等合入后检查跑完 */
export async function awaitPostMerge(ms = 30_000): Promise<void> {
  const ps = [...inflight.values()];
  if (!ps.length) return;
  let t: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(ps), new Promise<void>((r) => (t = setTimeout(r, ms)))]);
  if (t) clearTimeout(t);
}

export interface MergedEvent {
  projectId: string;
  mrIid: number;
  taskId: string | null;
  /** 合入前目标分支的提交；GitLab 对账发现的合入给 `<合入提交>^1` */
  base: string | null;
  /** 合入后目标分支的新头（合入提交） */
  head: string | null;
}

/** 合入事件发生后调（写事务提交之后）：起检查，不等 */
export function schedulePostMerge(deps: ServiceDeps, ev: MergedEvent): void {
  const key = `${ev.projectId}:${ev.mrIid}`;
  if (inflight.has(key)) return;
  const p = postMergeCheck(deps, ev)
    .catch((e) => console.error(`[post-merge] ${key}: ${(e as Error).message}`))
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
}

async function finish(deps: ServiceDeps, id: string, status: "clean" | "failed" | "skipped", note: string | null, result: unknown): Promise<void> {
  await deps.db.query("update post_merge_check set status = $2, note = $3, result = $4, finished_at = $5 where id = $1", [id, status, note, result == null ? null : JSON.stringify(result), deps.now().toISOString()]);
}

export async function postMergeCheck(deps: ServiceDeps, ev: MergedEvent): Promise<void> {
  const project = await projectById(deps.db, ev.projectId);
  const archProject = deps.config.archDesk?.projects?.[project.key];
  if (!archProject) return;
  // 同一个合入只判一次：先占行（唯一约束），占不到就是判过 / 在判
  const ins = await deps.db.query<{ id: string }>(
    `insert into post_merge_check(project_id, mr_iid, task_id, base, head, arch_project, status, created_at) values ($1,$2,$3,$4,$5,$6,'running',$7)
     on conflict (project_id, mr_iid) do nothing returning id`,
    [project.id, ev.mrIid, ev.taskId, ev.base, ev.head, archProject, deps.now().toISOString()],
  );
  const id = ins.rows[0]?.id;
  if (!id) return;
  try {
    await staleCheck(deps, ev, project, archProject, id);
  } finally {
    // C-8：同一合入只试一次（跟着占行走）；不管过期检查判没判成都试，失败只记录
    await archiveDesigns(deps, project, archProject, ev).catch((e) => console.error(`[post-merge] 归档 ${project.key}!${ev.mrIid}: ${(e as Error).message}`));
  }
}

async function staleCheck(deps: ServiceDeps, ev: MergedEvent, project: Awaited<ReturnType<typeof projectById>>, archProject: string, id: string): Promise<void> {
  if (!project.local_repo_path) return finish(deps, id, "skipped", `项目 ${project.key} 没登记本机仓库，执行机没法跑 arch stale`, null);
  if (!ev.head || !ev.base) return finish(deps, id, "skipped", "取不到合入前后的提交", null);

  let rec: ArchStaleRecord;
  try {
    rec = await deps.ports.arch.stale({ archProject, repoPath: project.local_repo_path, base: ev.base, head: ev.head });
  } catch (e) {
    return finish(deps, id, "failed", `执行机出错：${(e as Error).message}`, null);
  }
  const raw = { exit: rec.step?.exit_code ?? null, stderr: rec.step?.stderr.slice(-2000) ?? null, arch_desk_commit: rec.arch_desk_commit };
  if (rec.env_error) return finish(deps, id, "failed", `环境异常：${rec.env_error}`, raw);
  if (rec.step?.exit_code !== 0) return finish(deps, id, "failed", `arch stale 没判成（退出码 ${rec.step?.exit_code ?? "无"}）`, raw);
  const f = parseStale(rec.json);
  if ("error" in f) return finish(deps, id, "failed", f.error, raw);
  // 第二轮 R3（Q5）：约定新建的模块合入后必须补进说明书——arch stale 没判出过期也照样建任务
  const pn = await plannedNewOfTask(deps.db, ev.taskId).catch(() => null);
  if ((f.count <= 0 || !f.modules.length) && !pn) return finish(deps, id, "clean", null, { ...raw, count: f.count, modules: [] });

  const head = ev.head;
  try {
    await createStaleTask(deps, id, project, ev, head, f, raw, pn);
  } catch (e) {
    // 建 issue / 任务失败（托管端不通等）：整笔回滚，这次合入记「没判成」，不留半截线索
    await finish(deps, id, "failed", `判出 ${f.count} 个模块过期，但没建成任务：${(e as Error).message}`, { ...raw, count: f.count, modules: f.modules });
  }
}

async function createStaleTask(deps: ServiceDeps, id: string, project: Awaited<ReturnType<typeof projectById>>, ev: MergedEvent, head: string, f: StaleFacts, raw: Record<string, unknown>, pn: PlannedNewBrief | null = null): Promise<void> {
  const must = pn?.items ?? [];
  const names = [...must.map((m) => m.name), ...f.modules.map((m) => m.name).filter((n) => !must.some((m) => m.name === n))];
  await runWrite(deps.db, POST_MERGE_ACTOR, { action: "arch.post_merge" }, async (w) => {
    // 复核：没被并发的另一条占走（行还在 running）
    const cur = (await w.tx.query<{ status: string }>("select status from post_merge_check where id = $1 for update", [id])).rows[0];
    if (cur?.status !== "running") return;
    const lead = await insertLead(w, project.id, {
      kind: "requirement",
      text: staleLeadText(project.key, ev.mrIid, head, f, pn),
      conclusion: `更新 ${names.slice(0, 5).map((n) => `「${n}」`).join("")}${names.length > 5 ? ` 等 ${names.length} 个模块` : ""}的说明书，跟上 !${ev.mrIid} 的代码`,
      source_type: "post_merge",
      source_ref: `${project.key}!${ev.mrIid}@${head}`,
      decided: true,
    });
    const out = await intakeDraft(
      w,
      deps,
      {
        project: project.key,
        kind: "requirement",
        title: `说明书过期：${names.slice(0, 3).join("、")}${names.length > 3 ? ` 等 ${names.length} 个模块` : ""}（!${ev.mrIid} 合入后）`.slice(0, 200),
        leads: [lead.code],
        summary: `合入 !${ev.mrIid} 后架构台判出 ${f.count} 个模块的描述或讲解落后于代码${must.length ? `，另有 ${must.length} 个约定新建的模块描述里还没有` : ""}，要更新说明书跟上代码`,
        scope: {
          do: [
            // 第二轮 R3：约定新建的模块列在最前，标「必须补上」
            ...must.slice(0, 20).map((m) => `必须补上：新模块「${m.name}」（${m.id}，挂在「${m.parent_name}」下${m.files.length ? `；文件 ${m.files.slice(0, 5).join("、")}` : ""}）的描述——约定里新建的`),
            ...f.modules.slice(0, 20).map((m) => `更新「${m.name}」的${reasonText(m)}${m.explainers.length ? `（${m.explainers.slice(0, 3).join("、")}）` : ""}`),
          ],
          not: ["不改代码：只让说明书跟上这次合入"],
        },
        priority: { level: "medium", reason: "说明书落后于代码，写前判定和放行门会按旧描述判；不急但要在下一次相关改动前补上" },
        paths: [],
        issue: { mode: "create" },
      },
      null,
      null,
      { via: "post_merge" },
    );
    const task = out.task;
    await w.tx.query("update post_merge_check set status = 'created', lead_id = $2, new_task_id = $3, result = $4, finished_at = $5 where id = $1", [
      id, lead.id, task?.id ?? null, JSON.stringify({ ...raw, count: f.count, modules: f.modules, ...(pn ? { planned_new_modules: pn.items } : {}) }), deps.now().toISOString(),
    ]);
    w.emit({
      action: "arch.post_merge",
      projectId: project.id,
      subjectType: "task",
      subjectId: task?.id ?? null,
      payload: { mr_iid: ev.mrIid, head, count: f.count, modules: f.modules.map((m) => m.id), ...(pn ? { planned_new_modules: pn.items.map((m) => m.id) } : {}), lead: lead.code, task: task ? taskRef(project.key, task) : null },
    });
  });
}

/* ───────── C-8 合入后尝试归档 ───────── */

interface DesignLeadRow {
  design: string;
  lead_status: string;
  task_id: string | null;
  task_code: string | null;
  merged: boolean;
}

/**
 * 这个架构台项目里，可以试着归档的设计：由架构台记的线索带 source.design（R3），去掉撤回 / 不做的线索后，
 * 每条都已并入任务（立项了）且那个任务有已合入的合入请求、或已经 done（C-1：改动落在描述仓库、凭 GIX-Task 提交收尾的）；至少一条。
 * `intent:` 开头的不是设计，不归档。
 */
export async function designsReadyToArchive(q: ServiceDeps["db"], projectId: string, archProject: string): Promise<Array<{ design: string; tasks: string[] }>> {
  const rows = (
    await q.query<DesignLeadRow>(
      `select r.body->'source'->>'design' as design, l.status as lead_status, t.id as task_id,
              case when t.id is null then null else p.key || '#' || t.issue_iid end as task_code,
              (t.status = 'done' or exists (select 1 from task_mr m where m.task_id = t.id and m.state = 'merged')) as merged
         from arch_request r
         join lead l on l.id = r.lead_id
         left join task t on t.id = l.merged_into
         left join project p on p.id = t.project_id
        where r.kind = 'lead' and r.project_id = $1 and r.arch_project = $2 and coalesce(r.body->'source'->>'design', '') <> ''`,
      [projectId, archProject],
    )
  ).rows;
  const by = new Map<string, DesignLeadRow[]>();
  for (const r of rows) {
    const d = designNameOf(r.design);
    if (!d) continue;
    by.set(d, [...(by.get(d) ?? []), r]);
  }
  const out: Array<{ design: string; tasks: string[] }> = [];
  for (const [design, rs] of by) {
    const live = rs.filter((r) => r.lead_status !== "withdrawn" && r.lead_status !== "rejected");
    if (!live.length || !live.every((r) => r.task_id && r.merged)) continue;
    out.push({ design, tasks: [...new Set(live.map((r) => r.task_code!).filter(Boolean))].sort() });
  }
  return out.sort((a, b) => a.design.localeCompare(b.design));
}

/** 是哪件事触发的这次归档：一次合入（G11）或一个说明书类任务收尾（C-1） */
export interface ArchiveTrigger {
  mrIid: number | null;
  /** C-1：收尾的任务号（项目#iid） */
  task?: string | null;
}

export function archiveMessage(projectKey: string, by: number | ArchiveTrigger, design: string, tasks: string[]): string {
  const t: ArchiveTrigger = typeof by === "number" ? { mrIid: by } : by;
  const when = t.mrIid != null ? `${projectKey} 合入 !${t.mrIid} 后` : `说明书任务 ${t.task ?? ""} 收尾后`;
  return [
    `说明书：设计「${design}」归档（拆出的任务都已合入）`.slice(0, 200),
    "",
    `${when}，设计「${design}」拆出的任务都已合入或收尾，执行机执行 arch sketch archive 后提交。`,
    "",
    `GIX-Design: ${design}`,
    ...tasks.map((x) => `GIX-Task: ${x}`),
    ...(t.mrIid != null ? [`GIX-MR: ${projectKey}!${t.mrIid}`] : []),
  ].join("\n");
}

export async function archiveDesigns(deps: ServiceDeps, project: Awaited<ReturnType<typeof projectById>>, archProject: string, ev: ArchiveTrigger): Promise<void> {
  const ready = await designsReadyToArchive(deps.db, project.id, archProject);
  if (!ready.length) return;
  const done = new Set(
    (await deps.db.query<{ design: string }>("select design from arch_design_archive where arch_project = $1 and status = 'archived'", [archProject])).rows.map((r) => r.design),
  );
  for (const d of ready) {
    if (done.has(d.design)) continue;
    let rec: Awaited<ReturnType<ServiceDeps["ports"]["arch"]["archive"]>>;
    try {
      rec = await deps.ports.arch.archive({ archProject, design: d.design, message: archiveMessage(project.key, ev, d.design, d.tasks), sourceRoot: project.local_repo_path ?? null });
    } catch (e) {
      rec = { commands: [], steps: [], repo: null, branch: null, commit: null, exit: null, files: [], error: { code: "env", message: `执行机出错：${(e as Error).message}` } };
    }
    const ok = !rec.error;
    const result = { commands: rec.commands, exit: rec.exit, branch: rec.branch, files: rec.files, error: rec.error, stderr: rec.steps.at(-1)?.stderr.slice(-2000) ?? null, tasks: d.tasks };
    await runWrite(deps.db, POST_MERGE_ACTOR, { action: "arch.design_archive", projectId: project.id }, async (w) => {
      await w.tx.query(
        `insert into arch_design_archive(project_id, arch_project, design, status, attempts, last_mr_iid, note, result, commit_sha, created_at, updated_at)
         values ($1,$2,$3,$4,1,$5,$6,$7,$8,$9,$9)
         on conflict (arch_project, design) do update set status = excluded.status, attempts = arch_design_archive.attempts + 1, last_mr_iid = excluded.last_mr_iid,
           note = excluded.note, result = excluded.result, commit_sha = excluded.commit_sha, updated_at = excluded.updated_at`,
        [project.id, archProject, d.design, ok ? "archived" : "failed", ev.mrIid, ok ? null : `没归档成（等下次合入再试）：${rec.error!.message}`, JSON.stringify(result), rec.commit, deps.now().toISOString()],
      );
      w.emit({ action: "arch.design_archive", projectId: project.id, subjectType: null, subjectId: null, payload: { design: d.design, mr_iid: ev.mrIid, task: ev.task ?? null, ok, commit: rec.commit, error: rec.error, tasks: d.tasks } });
    });
  }
}

/* ───────── C-1 说明书类任务的收尾（65 号裁决） ───────── */

interface DeskTaskRow {
  id: string;
  code: string;
  project_id: string;
  project_key: string;
  status: string;
  created_via: string | null;
  from_arch: boolean;
  has_mr: boolean;
}

async function deskTaskRow(q: ServiceDeps["db"], taskId: string): Promise<DeskTaskRow | null> {
  const r = await q.query<DeskTaskRow>(
    `select t.id, t.code, t.project_id, p.key as project_key, t.status, t.created_via,
            exists (select 1 from lead l where l.merged_into = t.id and l.source_type = 'arch') as from_arch,
            exists (select 1 from task_mr m where m.task_id = t.id) as has_mr
       from task t join project p on p.id = t.project_id where t.id = $1`,
    [taskId],
  );
  return r.rows[0] ?? null;
}

export interface DeskClose {
  task: string;
  /** 是不是说明书类任务（合入后自建，或架构台立项；都没有合入请求） */
  desk: boolean;
  done: boolean;
  /** 认作完成证据的提交 */
  commit: string | null;
  branch: string | null;
  /** 汇报的提交号里没认的 */
  rejected: Array<{ commit: string; why: string }>;
  /** 给智能体 / 日志看的一句话 */
  text: string;
}

/**
 * 说明书类任务的收尾：按描述分支上带 `GIX-Task: <任务号>` 的提交判完成。
 * - 是哪类：`created_via = post_merge`，或由架构台记的线索（source_type = arch，R3 / R4）立成的；且这个任务没有合入请求（有合入请求的走合入后推进）。
 * - via report：智能体在 round_report 里给了 desk_commits → 逐个核（在描述分支上、有这一行）；合入后自建的任务没给也找一次。
 *   via runner：对账时执行机自己找，只对合入后自建的任务（架构台立项的任务可能同时改代码，只认智能体明说的提交号）；
 *   找的时候不算执行机自己做的提交（GIX-Card 落盘、GIX-Design 归档）——那是人确认的一部分改动，不代表智能体做完了。
 * - 认到了：任务 open → done（task.status 事件写明提交号），再按 C-8 的入口试一次归档。
 */
export async function closeDeskTask(deps: ServiceDeps, taskId: string, o: { commits?: string[]; via: "report" | "runner"; by?: string }): Promise<DeskClose> {
  const d = await deskTaskRow(deps.db, taskId);
  const ref = d ? taskRef(d.project_key, d) : taskId;
  const base: DeskClose = { task: ref, desk: false, done: false, commit: null, branch: null, rejected: [], text: "" };
  if (!d) return { ...base, text: "任务不存在" };
  const postMerge = d.created_via === "post_merge";
  if (d.has_mr || (!postMerge && !d.from_arch)) return { ...base, text: "不是说明书类任务（有合入请求，或不是合入后自建 / 架构台立项的），按合入请求收尾" };
  const desk = { ...base, desk: true };
  if (d.status !== "open") return { ...desk, done: d.status === "done", text: `任务已是 ${d.status}` };
  const commits = (o.commits ?? []).map((c) => c.trim()).filter(Boolean);
  if (!postMerge && !commits.length)
    return { ...desk, text: o.via === "report" ? "架构台立项的任务改在描述仓库时，汇报要带 desk_commits（描述分支上带 GIX-Task 的提交号）才算收尾" : "架构台立项的任务只认汇报里给的提交号" };
  const archProject = deps.config.archDesk?.projects?.[d.project_key];
  if (!archProject) return { ...desk, text: `项目 ${d.project_key} 没对应架构台项目（archDesk.projects），查不了描述分支` };
  let rec: Awaited<ReturnType<ServiceDeps["ports"]["arch"]["taskCommits"]>>;
  try {
    rec = await deps.ports.arch.taskCommits({ archProject, task: ref, ...(commits.length ? { commits } : {}) });
  } catch (e) {
    return { ...desk, text: `执行机没查成：${(e as Error).message}` };
  }
  const got = desk;
  got.branch = rec.branch;
  got.rejected = rec.rejected;
  if (rec.error) return { ...got, text: `执行机没查成：${rec.error}` };
  // 明说的提交号：执行机的提交也认（智能体明确说这就是它的收尾）；自己找的：只认非执行机的
  const hit = commits.length ? rec.commits[0] : rec.commits.find((c) => !c.runner);
  if (!hit) {
    const why = rec.rejected.length ? `：${rec.rejected.map((r) => `${r.commit} ${r.why}`).join("；")}` : "";
    return { ...got, text: commits.length ? `汇报的提交号都没认${why}` : `描述分支 ${rec.branch ?? ""} 上还没有带「GIX-Task: ${ref}」的提交` };
  }
  const who = o.via === "report" ? "智能体汇报" : "执行机在描述分支上查到";
  const reason = `说明书改完：描述分支 ${rec.branch ?? ""} 上的提交 ${hit.sha.slice(0, 8)} 带 GIX-Task: ${ref}（${who}）`;
  const actor: Actor = o.via === "report" && o.by?.startsWith("agent:") ? { kind: "agent", id: o.by.slice(6) } : { kind: "system", id: "runner" };
  const moved = await runWrite(deps.db, actor, { action: "arch.desk_task_done", projectId: d.project_id }, async (w) => {
    const cur = (await w.tx.query<{ id: string; project_id: string; status: "open" | "merged" | "done" | "dropped" | "shelved" }>("select id, project_id, status from task where id = $1 for update", [d.id])).rows[0];
    if (cur?.status !== "open") return false;
    await setTaskStatus(w, cur, "done", reason);
    w.emit({
      action: "arch.desk_task_done",
      projectId: d.project_id,
      subjectType: "task",
      subjectId: d.id,
      payload: { task: ref, commit: hit.sha, subject: hit.subject, branch: rec.branch, repo: rec.repo, via: o.via, commits: rec.commits.map((c) => c.sha) },
    });
    return true;
  });
  if (!moved) return { ...got, done: true, commit: hit.sha, text: "任务已被别处收尾" };
  // 同一刻按 C-8 的入口再试一次归档（失败只记录，等下一次合入或下一个说明书任务收尾）
  const project = await projectById(deps.db, d.project_id);
  await archiveDesigns(deps, project, archProject, { mrIid: null, task: ref }).catch((e) => console.error(`[desk-task] 归档 ${ref}: ${(e as Error).message}`));
  return { ...got, done: true, commit: hit.sha, text: `${ref} 已完成：${reason}` };
}

/** 对账时调：这个项目里还开着、没有合入请求的合入后自建任务，让执行机在描述分支上找一次收尾提交 */
export async function closeDeskTasks(deps: ServiceDeps, projectId: string): Promise<DeskClose[]> {
  const project = await projectById(deps.db, projectId);
  if (!deps.config.archDesk?.projects?.[project.key]) return [];
  const ids = (
    await deps.db.query<{ id: string }>(
      `select t.id from task t where t.project_id = $1 and t.status = 'open' and t.created_via = 'post_merge'
          and not exists (select 1 from task_mr m where m.task_id = t.id) order by t.created_at`,
      [projectId],
    )
  ).rows;
  const out: DeskClose[] = [];
  for (const r of ids) out.push(await closeDeskTask(deps, r.id, { via: "runner" }));
  return out;
}

registerAfterReport(async (deps, taskId, input) => {
  const r = await closeDeskTask(deps, taskId, { commits: input.desk_commits, via: "report", by: input.by });
  if (!r.desk) return input.desk_commits?.length ? { desk_close: r } : null;
  return { desk_close: r };
});
