import { Card, Lead, Project, Task } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import type { ServiceDeps } from "../../context.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { z } from "zod";

/**
 * W1 各模块共用的查找：项目可省略（编号在全部项目里唯一时直接用），任务按 issue 号、线索 / 卡按编号查。
 * 只放读；写在各模块 service。
 *
 * K1（X9）：任务 = 托管端上的 issue（GitLab issue / GitHub issue / 本地托管的 issue，GH-D1）。对外写 `项目#iid`（同项目内可只写 `#iid`），task.code 存 `#iid`。
 * 任务参数接受：`archdeck#104`、`#104`（+ project）、`104`（+ project）、issue 链接（GitLab 的 `…/-/issues/104`，GitHub 的 `https://github.com/<owner>/<repo>/issues/104`）；
 * 迁移前没有 issue 的旧任务按原编号找。
 */

/** 任务行（0001 + 0101 + 0401 的列） */
export const TaskRow = Task.extend({
  summary: z.string().nullable(),
  scope: z.object({ do: z.array(z.string()).optional(), not: z.array(z.string()).optional() }).passthrough(),
  priority: z.enum(["high", "medium", "low"]).nullable(),
  priority_reason: z.string().nullable(),
  /** 任务从哪来：open（task_open）/ claim（task_claim 顺手建）/ intake（立项不出卡直接建）/ card（人确认立项卡后建）/ post_merge（融合 W4 G11：合入后检查发现说明书过期自建）；迁移前的旧任务按事件回填，查不到为 null */
  created_via: z.enum(["open", "claim", "intake", "card", "post_merge"]).nullable().default(null),
  /** 智能体自建的任务人看过（「留着」）的时间与人；迁移时存量一律记为看过 */
  self_made_ack_at: z.string().nullable().default(null),
  self_made_ack_by: z.string().nullable().default(null),
});
export type TaskRow = z.infer<typeof TaskRow>;

export const CardRow = Card.extend({ payload: z.record(z.string(), z.unknown()) });
export type CardRow = z.infer<typeof CardRow>;

export async function projectById(q: Queryable, id: string): Promise<Project> {
  const r = await q.query("select * from project where id = $1", [id]);
  return Project.parse(r.rows[0]);
}

const PROJECT_HINT = "用 gix3 project list 看已登记的项目 key";

/**
 * 按 key 找项目；不给 key 且只登记了一个（没归档的）项目时用它（PA-D1：归档项目不参与「只有一个项目」的推断）。
 * 显式给了 key 时归档项目照样返回——读不限，写工具自己用 repo/project.ts 的 assertProjectActive 拦。
 */
export async function resolveProject(q: Queryable, key?: string | null): Promise<Project> {
  if (key) {
    const r = await q.query("select * from project where key = $1", [key]);
    if (!r.rows[0]) throw notFound(`项目 ${key}`, PROJECT_HINT);
    return Project.parse(r.rows[0]);
  }
  const r = await q.query("select * from project where archived_at is null order by created_at limit 2");
  if (r.rows.length === 1) return Project.parse(r.rows[0]);
  if (r.rows.length === 0) throw new GixError("no_project", "还没有登记项目", "先登记项目：gix3 project add <key> <owner/repo 或 GitLab 路径> [--forge github] [--repo <本机仓库路径>]（或 deploy/gix3.sh project …）");
  throw new GixError("bad_input", "没给项目，且登记了不止一个项目", "入参加 project（如 archdeck），或写成 项目#号（如 archdeck#12）");
}

/** 对外的任务引用：`项目#iid`；没有 issue 的旧任务用原编号 */
export const taskRef = (projectKey: string, t: Pick<Task, "code">): string => (t.code.startsWith("#") ? `${projectKey}${t.code}` : t.code);

/** 解析出的 issue 引用：项目（key 或托管端路径）+ iid；认不出返回 null */
export interface IssueRefParsed {
  projectKey?: string;
  /** 项目在托管端的路径（列名沿用 gitlab_path：GitLab 路径或 GitHub 的 owner/repo） */
  gitlabPath?: string;
  iid: number;
}

export function parseIssueRef(ref: string): IssueRefParsed | null {
  const s = ref.trim();
  // GitLab（含 GIX 本地托管页，它照搬 GitLab 的地址形状）：<host>/<路径>/-/issues/<n>
  let m = /^https?:\/\/[^/]+\/(.+?)\/-\/(?:issues|work_items)\/(\d+)(?:[/?#].*)?$/i.exec(s);
  // GitHub（GH-D1）：<host>/<owner>/<repo>/issues/<n>，没有 /-/；只认 issues，PR 链接不是任务
  if (!m) m = /^https?:\/\/[^/]+\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i.exec(s);
  if (m) return { gitlabPath: m[1]!, iid: Number(m[2]) };
  m = /^([a-z0-9][a-z0-9_-]*)#(\d+)$/i.exec(s);
  if (m) return { projectKey: m[1]!.toLowerCase(), iid: Number(m[2]) };
  m = /^#?(\d+)$/.exec(s);
  if (m) return { iid: Number(m[1]) };
  return null;
}

/** 任务参数 → 项目 + iid（不要求任务已存在）；认不出返回 null */
export async function resolveIssueRef(q: Queryable, ref: string, projectKey?: string | null): Promise<{ project: Project; iid: number } | null> {
  const p = parseIssueRef(ref);
  if (!p) return null;
  let project: Project;
  if (p.gitlabPath) {
    const r = await q.query("select * from project where gitlab_path = $1", [p.gitlabPath]);
    if (!r.rows[0]) throw notFound(`托管端路径 ${p.gitlabPath} 对应的 GIX 项目`, "先登记项目：gix3 project add <key> <路径>（GitHub 项目加 --forge github）");
    project = Project.parse(r.rows[0]);
  } else project = await resolveProject(q, p.projectKey ?? projectKey);
  if (projectKey && p.projectKey && projectKey !== p.projectKey)
    throw new GixError("bad_input", `任务 ${ref} 和 project=${projectKey} 对不上`, "只给一处项目：写 项目#号，或 #号 + project");
  return { project, iid: p.iid };
}

/** 按编号在项目内（或全部项目里唯一地）找一行；table 只取本文件内的常量。 */
async function byCode<T>(q: Queryable, table: "task" | "lead" | "card", code: string, projectKey: string | null | undefined, what: string, hint: string, parse: (row: unknown) => T): Promise<T> {
  const c = code.trim().toUpperCase();
  const r = projectKey
    ? await q.query(`select t.* from ${table} t join project p on p.id = t.project_id where p.key = $1 and t.code = $2`, [projectKey, c])
    : await q.query(`select t.* from ${table} t where t.code = $1 limit 2`, [c]);
  if (r.rows.length === 0) throw notFound(`${what} ${c}`, hint);
  if (r.rows.length > 1) throw new GixError("bad_input", `${what} ${c} 在多个项目里都有`, "入参加 project（如 h5player）");
  return parse(r.rows[0]);
}

const TASK_HINT = "任务号就是托管端上的 issue 号（GitLab / GitHub issue）：写 项目#号（如 archdeck#12）、#号 + project、或 issue 链接；已有 issue 还没成任务时用 task_open 或直接 task_claim";

/** 找已有任务（不存在就 not_found；要按 issue 自动建任务用 task/create.ts 的 ensureTaskForIssue） */
export async function resolveTask(q: Queryable, ref: string, projectKey?: string | null): Promise<TaskRow> {
  const parsed = parseIssueRef(ref);
  if (parsed) {
    if (!parsed.projectKey && !parsed.gitlabPath && !projectKey) {
      // 只给 #号：项目只登记一个时用它，否则在全部项目里找唯一
      const all = await q.query("select t.* from task t where t.issue_iid = $1 limit 2", [parsed.iid]);
      if (all.rows.length === 1) return TaskRow.parse(all.rows[0]);
      if (all.rows.length > 1) throw new GixError("bad_input", `任务 #${parsed.iid} 在多个项目里都有`, "写成 项目#号，如 media-platform#104");
      throw notFound(`任务 #${parsed.iid}`, TASK_HINT);
    }
    const ir = (await resolveIssueRef(q, ref, projectKey))!;
    const r = await q.query("select * from task where project_id = $1 and issue_iid = $2", [ir.project.id, ir.iid]);
    if (!r.rows[0]) throw notFound(`任务 ${ir.project.key}#${ir.iid}`, TASK_HINT);
    return TaskRow.parse(r.rows[0]);
  }
  return byCode(q, "task", ref, projectKey, "任务", TASK_HINT, (x) => TaskRow.parse(x));
}

export const resolveLead = (q: Queryable, code: string, projectKey?: string | null) =>
  byCode(q, "lead", code, projectKey, "线索", "用 lead_list 查线索编号（L-n）", (x) => Lead.parse(x));
export const resolveCard = (q: Queryable, code: string, projectKey?: string | null) =>
  byCode(q, "card", code, projectKey, "卡", "用 card_list 查待确认卡（K-n）", (x) => CardRow.parse(x));

export async function taskById(q: Queryable, id: string): Promise<TaskRow> {
  const r = await q.query("select * from task where id = $1", [id]);
  if (!r.rows[0]) throw notFound(`任务 ${id}`);
  return TaskRow.parse(r.rows[0]);
}

/** 加行锁读任务（写事务里改任务前用） */
export async function lockTask(q: Queryable, id: string): Promise<TaskRow> {
  const r = await q.query("select * from task where id = $1 for update", [id]);
  if (!r.rows[0]) throw notFound(`任务 ${id}`);
  return TaskRow.parse(r.rows[0]);
}

export async function pendingCards(q: Queryable, taskId: string): Promise<CardRow[]> {
  const r = await q.query("select * from card where task_id = $1 and status = 'pending' order by no", [taskId]);
  return r.rows.map((x) => CardRow.parse(x));
}

/** 依赖状态：被依赖任务的编号、事实、是否已合入（只认 task_mr.state = 'merged'，F1-D10） */
export async function dependencies(q: Queryable, taskId: string) {
  const r = await q.query<{ code: string; title: string; status: string; project: string; merged: boolean }>(
    `select t.code, t.title, t.status, p.key as project, exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') as merged
       from task_dependency d join task t on t.id = d.depends_on join project p on p.id = t.project_id where d.task_id = $1 order by t.code`,
    [taskId],
  );
  return r.rows.map((d) => ({ ...d, ref: taskRef(d.project, d) }));
}

export async function issuesOf(q: Queryable, taskId: string) {
  const r = await q.query<{ role: string; issue_iid: number; issue_url: string | null }>(
    "select role, issue_iid, issue_url from task_issue where task_id = $1 order by role, issue_iid",
    [taskId],
  );
  return r.rows;
}

/**
 * 65 号 C-1：round_report 之后的钩子。说明书类任务（改动落在架构台描述仓库、没有合入请求）的收尾由 arch 模块登记在这里，
 * 汇报工具只调 runAfterReport，不直接依赖 arch（同 card/decide 的 registerCardHandler 做法）。
 * 钩子返回给智能体看的结果（并进 round_report 的 data），没有可说的返回 null；钩子出错只记日志，不影响汇报。
 */
export interface AfterReportInput {
  /** 汇报里给的描述分支提交号（说明书类任务的完成证据） */
  desk_commits?: string[];
  /** 汇报人（actorText 写法） */
  by: string;
}
export type AfterReportHook = (deps: ServiceDeps, taskId: string, input: AfterReportInput) => Promise<Record<string, unknown> | null>;
const AFTER_REPORT: AfterReportHook[] = [];
export function registerAfterReport(fn: AfterReportHook): void {
  if (!AFTER_REPORT.includes(fn)) AFTER_REPORT.push(fn);
}
export async function runAfterReport(deps: ServiceDeps, taskId: string, input: AfterReportInput): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const fn of AFTER_REPORT) {
    try {
      Object.assign(out, (await fn(deps, taskId, input)) ?? {});
    } catch (e) {
      console.error(`[after-report] ${taskId}: ${(e as Error).message}`);
    }
  }
  return out;
}
