import { z } from "zod";
import type { ToolCtx } from "../../context.ts";
import { cutText, omitKeys, pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { claimCommand, computeNext } from "../task/next.ts";
import { projectById, resolveTask, runAfterReport, taskById, taskRef } from "../task/repo.ts";
import { ensureTaskForIssue, selfMadeOf } from "../task/create.ts";
import { fetchAfterReport } from "../evidence/service.ts";
import { advanceAfterMerge } from "../release/acceptance.ts";
import { checkConclusion, recordReportFindings } from "../review/service.ts";
import { releaseRefOf } from "../release/rounds.ts";
import { GixError } from "../../tools/result.ts";
import { assertProjectActive } from "../../repo/project.ts";
import { buildTaskPackage } from "./package.ts";
import { registerSession } from "../trail/service.ts";
import { addMilestone, claimRound, reassignMr, releaseRound, renewRound, reportRound, roundActor } from "./service.ts";

/** 执行段（K1，X5）：task_claim（任务包 + 租约）/ task_renew / task_release / milestone / round_report。 */

/**
 * 精简改造 C1：发版冻结。task 填版本号（版本级检查）一律拒 frozen；release/ 模块代码保留不删，
 * 以后解冻把这里换回 claimRelease / renewRelease / releaseReleaseRound / reportRelease 即可。
 */
function rejectRelease(task: string): void {
  const ref = releaseRefOf(task);
  if (ref)
    throw new GixError(
      "frozen",
      `发版功能已冻结：不再领取 / 汇报版本级检查（${task}）`,
      "task 填 项目#issue号（如 media-platform#104）做普通任务；版本级检查要恢复须由人决定解冻",
      { release: ref },
    );
}

const Base = {
  project: z.string().optional().describe("项目 key；task 写成 项目#号 时可省"),
  task: z.string().describe("任务：项目#issue号（如 media-platform#104）、#号 + project、issue 链接"),
  sessionId: z.string().optional().describe("智能体会话 id（MCP 拿不到会话头，智能体必须带；记为 agent:<sessionId>）"),
};

async function prep(ctx: ToolCtx, i: { project?: string; task: string; sessionId?: string }) {
  const t = await resolveTask(ctx.deps.db, i.task, i.project);
  // PA-D1：归档项目只读——续期、释放、报节点、汇报都是写，动手之前就说清楚
  assertProjectActive(await projectById(ctx.deps.db, t.project_id));
  return { t, actor: roundActor(ctx.actor, i.sessionId) };
}

/**
 * 瘦身 S3：MCP 上的任务包去掉重复——没有开工约定时任务包带 issue 原文，立项生成的 issue 原文里就有整合结论、范围和线索原话：
 * 线索原话已在 issue 原文里的只留编号；整合结论已在原文里的不再写；issue 标题同任务标题不再写。HTTP 不变。
 */
function packageForAgent(d: Record<string, unknown>): Record<string, unknown> {
  const pkg = d.package as Record<string, unknown> | undefined;
  if (!pkg) return d;
  const issue = (pkg.issue ?? {}) as Record<string, unknown>;
  const task = (pkg.task ?? {}) as Record<string, unknown>;
  const desc = typeof issue.description === "string" ? issue.description : "";
  const inDesc = (x: unknown) => typeof x === "string" && x.length >= 8 && desc.includes(x.replace(/…$/, ""));
  const leads = Array.isArray(pkg.leads) ? (pkg.leads as Array<Record<string, unknown>>) : [];
  const out = {
    ...pkg,
    task: inDesc(task.summary) ? { ...task, summary: undefined } : task,
    issue: issue.title && issue.title === task.title ? { ...issue, title: undefined } : issue,
    leads: leads.map((l) => (inDesc(l.line) ? { code: l.code, kind: l.kind, line: "（原话见 issue 原文）" } : l)),
  };
  return { ...d, package: JSON.parse(JSON.stringify(out)) };
}

export const taskClaim = defineTool({
  name: "task_claim",
  description:
    "领取任务（做 / 继续做）：返回任务包（issue 原文、来源线索、最新方案档案、检查项及缺什么、规则要求、未结论审核意见、发问与回答、依赖、上一段汇报、必须上报什么）+ 2 小时租约（同一任务同时只一个人做，每 30 分钟 task_renew）。" +
    "任务还没建但 GitLab 上有这个 issue → 直接建任务（不出立项卡），这样建的任务标「智能体自建」、进人的「等你」。任务只由人发起：只领人让你做的；执行中发现的范围外问题录线索，不要自己建任务再自己领。不分阶段、不规定做法；同一会话重复领取返回同一段。",
  input: z.object({ ...Base, session_id: z.string().min(1).optional().describe("执行端真实会话 id（Claude Code 的 session_id），GIX 据此把 hook 上报的 token / 耗时记到这个任务；不给用 sessionId") }),
  // 瘦身 S3：MCP 上的任务包去重（HTTP 不变）
  mcpResult: (d) => packageForAgent(d as unknown as Record<string, unknown>),
  async handler(ctx, i) {
    rejectRelease(i.task);
    const actor = roundActor(ctx.actor, i.sessionId);
    const out = await runWrite(ctx.deps.db, actor, { action: "round.claim", requestId: ctx.requestId }, async (w) => {
      const ensured = await ensureTaskForIssue(w, ctx.deps, i.task, i.project, { via: "claim" });
      const t = ensured?.task ?? (await resolveTask(w.tx, i.task, i.project));
      const r = await claimRound(w, ctx.deps, t.id, ctx.client ?? null);
      // K2：会话 id → 任务（hook 上报执行记录时按它找任务）
      const sid = i.session_id ?? (actor.kind === "agent" && actor.id !== "anonymous" ? actor.id : null);
      if (sid) await registerSession(w, sid, t.id, r.round.id, ctx.deps.now().toISOString());
      return { ...r, taskId: t.id, created: ensured?.created ?? false };
    });
    const task = await taskById(ctx.deps.db, out.taskId);
    const p = await projectById(ctx.deps.db, task.project_id);
    const ref = taskRef(p.key, task);
    const pkg = await buildTaskPackage(ctx.deps.db, ctx.deps, task, out.round);
    return {
      data: { resumed: out.resumed, created: out.created, expired_previous: out.expired_previous, package: pkg },
      next: { text: `已领取 ${ref}（第 ${out.round.n} 段${out.created ? `，按 issue 新建了任务${selfMadeOf(task) ? "（标「智能体自建」，人会在「等你」里看到；只领人让你做的，范围外的问题录线索）" : ""}` : ""}），${new Date(out.round.expires_at).toISOString()} 前汇报或每 ${ctx.deps.config.renewMinutes} 分钟续期`, waiting_on: "agent" },
    };
  },
});

export const taskRenew = defineTool({
  name: "task_renew",
  description: "续期自己在做的执行段（从现在起再 2 小时）。已到期要重新领取。",
  input: z.object(Base),
  async handler(ctx, i) {
    rejectRelease(i.task);
    const { t, actor } = await prep(ctx, i);
    const r = await runWrite(ctx.deps.db, actor, { action: "round.renew", projectId: t.project_id, requestId: ctx.requestId }, (w) => renewRound(w, ctx.deps, t.id));
    return { data: { task: t.code, n: r.n, expires_at: r.expires_at }, next: { text: `已续期到 ${new Date(r.expires_at).toISOString()}`, waiting_on: "agent" } };
  },
});

export const taskRelease = defineTool({
  name: "task_release",
  description: "释放自己在做的执行段（干不下去 / 交给别人；必填原因）。正常结束请用 round_report。",
  input: z.object({ ...Base, reason: z.string().min(1) }),
  async handler(ctx, i) {
    rejectRelease(i.task);
    const { t, actor } = await prep(ctx, i);
    const r = await runWrite(ctx.deps.db, actor, { action: "round.release", projectId: t.project_id, requestId: ctx.requestId }, (w) => releaseRound(w, ctx.deps, t.id, i.reason));
    const task = await taskById(ctx.deps.db, t.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    return { data: { task: taskRef(p.key, task), n: r.n, end_kind: r.end_kind }, next: { ...(await computeNext(ctx.deps.db, task)), command: claimCommand(taskRef(p.key, task), true) } };
  },
});

export const milestoneTool = defineTool({
  name: "milestone",
  description: "报一个执行节点：名字自己起（如「复现完成」「根因找到」「方案 v2」「换模型复审」），附一两句说明。进合入审阅页的过程时间线，任务列表的「现在」也取它。不需要先领取。",
  input: z.object({ ...Base, name: z.string().min(1).max(40), note: z.string().max(2000).optional() }),
  async handler(ctx, i) {
    const { t, actor } = await prep(ctx, i);
    const m = await runWrite(ctx.deps.db, actor, { action: "milestone.add", projectId: t.project_id, requestId: ctx.requestId }, (w) => addMilestone(w, ctx.deps, t.id, i.name, i.note ?? null));
    const p = await projectById(ctx.deps.db, t.project_id);
    return { data: { task: taskRef(p.key, t), name: m.name, note: m.note, at: m.created_at }, next: { text: `已记节点「${m.name}」`, waiting_on: "agent" } };
  },
});

/** 证据位置对象：字段名与 W2 取证实际读的一致（W3-D2，W4 走查缺陷 1）；不 passthrough */
const EvidenceRef = z
  .object({
    source: z.enum(["ci", "remote", "local_smoke"]),
    check: z.string().optional().describe("检查项编号 C1..（本机冒烟必填）"),
    mr_iid: z.number().int().positive().optional().describe("ci：按合入请求头提交取流水线"),
    pipeline_id: z.number().int().positive().optional().describe("ci：流水线号"),
    job_id: z.number().int().positive().optional().describe("ci：job 号"),
    registration: z.string().optional().describe("remote：verify_register 返回的登记号 V-…"),
    run_ids: z.array(z.string().min(1)).optional().describe("remote：Remote 运行号 run-…"),
    debug_id: z.string().optional().describe("remote：调试报告号（mediactl 导出要它）"),
    export_dir: z.string().optional().describe("remote：已导出的报告目录"),
    path: z.string().optional().describe("local_smoke：L3 冒烟报告绝对路径"),
  })
  .strict();
const FindingRef = z
  .object({
    text: z.string().min(1).describe("意见原文"),
    by_kind: z.enum(["model", "human"]),
    by: z.string().min(1).describe("谁提的（模型名 / 人名）"),
    conclusion: z.enum(["open", "fixed", "wont_fix", "out_of_scope"]),
    detail: z.string().optional().describe("不改的理由 / 范围外的说明"),
    fix_commit: z.string().optional().describe("已改：改它的提交"),
    lead: z.string().optional().describe("范围外：已录的线索号 L-n（不给 GIX 自动录一条）"),
  })
  .strict();


export const roundReport = defineTool({
  name: "round_report",
  description:
    "执行段收尾汇报（结束这一段）：做了什么、新增决策、还剩什么、合入请求（mr_iid / 链接 / 分支 / 头提交，登记合入请求 ↔ 任务）、改动路径、证据位置（CI pipeline / job、Remote runId、冒烟报告路径——汇报后 GIX 自己去取，结果在 auto_fetch，不要转述结果）、审核意见及结论（同一次汇报的意见算一轮审核；未结论的挡合入门）、执行记录。",
  input: z.object({
    ...Base,
    done: z.string().min(1).describe("这一段做了什么"),
    decisions: z.array(z.string()).optional().describe("新增决策"),
    remaining: z.string().optional().describe("还剩什么"),
    mr_url: z.string().optional(),
    mr_iid: z.number().int().positive().optional(),
    source_branch: z.string().optional(),
    head_sha: z.string().optional(),
    changed_paths: z.array(z.string()).optional(),
    evidence: z.array(z.union([z.string().min(1), EvidenceRef])).optional().describe("证据位置：对象，或字符串 ci:mr/<iid>、ci:pipeline/<id>、ci:job/<id>、remote:<登记号>:<debugId 或 ->:<runId>[,…]、smoke:<检查项>:<报告路径>"),
    review_findings: z.array(FindingRef).optional().describe("审核意见及结论：写进审核意见表（同原文不重复），未结论的挡合入门"),
    review_risk: z.string().max(300).optional().describe("审核修过的、有分量的问题一句人话（如「修过一类并发问题：两个人同时立项可能建出两个任务」）；进审阅页可信度条，没有就不给"),
    log: z.string().optional().describe("执行记录（路径或摘要）"),
    cost: z.record(z.string(), z.unknown()).optional(),
    desk_commits: z
      .array(z.string().min(4).max(64))
      .max(20)
      .optional()
      .describe("说明书类任务（合入后自建「更新说明书」、或架构台立项且改动落在描述仓库）的完成证据：架构台描述分支上、提交说明带一行「GIX-Task: <任务号>」的提交号；GIX 让执行机核过后任务转完成"),
  }),
  // 瘦身 S3：MCP 不回显汇报正文（report），审核意见只回编号（HTTP 不变）
  mcpResult: (d) => {
    const o = d as Obj;
    const f = Array.isArray(o.review_findings) ? (o.review_findings as Obj[]) : [];
    return { ...omitKeys(o, ["report", "review_findings"]), ...(f.length ? { review_findings: f.map((x) => pickKeys(x, ["id", "conclusion"])) } : {}) };
  },
  async handler(ctx, i) {
    rejectRelease(i.task);
    const { t, actor } = await prep(ctx, i);
    const { project: _p, task: _t, sessionId: _s, desk_commits: deskCommits, ...report } = i;
    for (const f of report.review_findings ?? []) checkConclusion(f);
    const out = await runWrite(ctx.deps.db, actor, { action: "round.report", projectId: t.project_id, requestId: ctx.requestId }, async (w) => {
      const r = await reportRound(w, ctx.deps, t.id, report);
      const findings = report.review_findings?.length ? await recordReportFindings(w, { id: t.id, project_id: t.project_id, code: t.code }, r.round.id, report.review_findings, ctx.deps.now()) : [];
      return { ...r, findings };
    });
    // 汇报后 GIX 按证据位置去取（W3 接线；取证失败不影响汇报结果，记事件 round.report_fetch_failed）
    let autoFetch: Record<string, unknown> | null = null;
    if ((report.evidence ?? []).length) {
      const p = await ctx.deps.db.query<{ key: string }>("select key from project where id = $1", [t.project_id]);
      try {
        const got = await fetchAfterReport({ ...ctx, actor }, p.rows[0]!.key, t.code);
        autoFetch = { fetched: got.fetched, locked: got.locked, test_changed: got.test_changed, unrecognized: got.unrecognized ?? [], errors: got.errors ?? [] };
        if (got.errors?.length) await recordFetchFailure(ctx, t, out.round.n, got.errors);
      } catch (e) {
        autoFetch = { fetched: [], errors: [{ code: (e as { code?: string }).code ?? "error", message: (e as Error).message }] };
        await recordFetchFailure(ctx, t, out.round.n, autoFetch.errors as unknown[]);
      }
    }
    await advanceAfterMerge(ctx.deps, t.id); // F1-8
    // 65 号 C-1：说明书类任务没有合入请求，凭描述分支上带 GIX-Task 的提交收尾（arch 模块登记的钩子）
    const after = await runAfterReport(ctx.deps, t.id, { ...(deskCommits?.length ? { desk_commits: deskCommits } : {}), by: `${actor.kind}:${actor.id}` });
    const desk = (after.desk_close ?? null) as { desk: boolean; done: boolean; text: string } | null;
    const task = await taskById(ctx.deps.db, t.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    const next = await computeNext(ctx.deps.db, task);
    const hasMr = !!(await ctx.deps.db.query("select 1 from task_mr where task_id = $1 limit 1", [t.id])).rows.length;
    if (desk?.desk) next.text = desk.done ? `${desk.text}。${next.text}` : `说明书类任务不开合入请求：在架构台描述分支上提交、提交说明带一行「GIX-Task: ${taskRef(p.key, task)}」，汇报时把提交号写进 desk_commits（${desk.text}）。${next.text}`;
    else if (!hasMr) next.text = `还没登记合入请求（push 并建合入请求后，汇报带上 mr_iid、head_sha 与 evidence）。${next.text}`;
    return {
      data: { task: taskRef(p.key, task), n: out.round.n, report: out.round.report, review_findings: out.findings, auto_fetch: autoFetch, has_mr: hasMr, ...(desk ? { desk_close: desk } : {}) },
      next,
    };
  },
});

async function recordFetchFailure(ctx: ToolCtx, t: { id: string; code: string; project_id: string }, n: number, errors: unknown[]): Promise<void> {
  try {
    await runWrite(ctx.deps.db, { kind: "system", id: "after-report" }, { action: "round.report_fetch_failed", projectId: t.project_id, requestId: ctx.requestId }, async (w) =>
      w.emit({ action: "round.report_fetch_failed", projectId: t.project_id, subjectType: "task", subjectId: t.id, payload: { task: t.code, n, errors } }),
    );
  } catch {
    /* 记事件失败也不影响汇报 */
  }
}

export const mrReassign = defineTool({
  name: "mr_reassign",
  description: "人把合入请求改挂到另一个任务（F2-1）：round_report 不许把已登记在别的未关闭任务上的 MR 改挂过来，挂错了由人用这个改。只许人调，不暴露给 MCP。",
  input: z.object({
    project: z.string().optional().describe("项目 key；只登记一个项目时可省"),
    mr_iid: z.number().int().positive(),
    task: z.string().describe("改挂到的任务：项目#号 / #号"),
    reason: z.string().min(1).describe("为什么改挂"),
  }),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/mr/reassign" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const r = await runWrite(ctx.deps.db, ctx.actor, { action: "task_mr.reassign", projectId: t.project_id, requestId: ctx.requestId }, (w) => reassignMr(w, t, i.mr_iid, i.reason));
    return { data: r, next: { text: `MR !${r.mr_iid} 已从 ${r.from ?? "（未登记）"} 改挂到 ${r.to}；合入门按 ${r.to} 判`, waiting_on: "none" } };
  },
});

export const module = defineModule({ name: "round", owner: "W1", tools: [taskClaim, taskRenew, taskRelease, milestoneTool, roundReport, mrReassign] });
