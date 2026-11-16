import { z } from "zod";
import type { ToolCtx } from "../../context.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { claimCommand, computeNext } from "../task/next.ts";
import { resolveTask, taskById } from "../task/repo.ts";
import { fetchAfterReport } from "../evidence/service.ts";
import { advanceAfterMerge } from "../release/acceptance.ts";
import { checkConclusion, recordReportFindings } from "../review/service.ts";
import { claimRelease, releaseRefOf, releaseReleaseRound, renewRelease, reportRelease } from "../release/rounds.ts";
import { buildHandoff, claimRound, reassignMr, releaseRound, renewRound, reportRound, roundActor, roundKindLabel } from "./service.ts";

/** 领取轮次（G4）：task_claim / task_renew / task_release / round_report。 */

const Base = {
  project: z.string().optional().describe("项目 key；只登记一个项目时可省"),
  task: z.string().describe("任务编号 R-n / B-n；版本级检查填版本号（如 5.2.8）"),
  sessionId: z.string().optional().describe("智能体会话 id（MCP 拿不到会话头，智能体必须带；轮次记为 agent:<sessionId>）"),
};

async function prep(ctx: ToolCtx, i: { project?: string; task: string; sessionId?: string }) {
  const t = await resolveTask(ctx.deps.db, i.task, i.project);
  return { t, actor: roundActor(ctx.actor, i.sessionId) };
}

export const taskClaim = defineTool({
  name: "task_claim",
  description:
    "领取任务的一轮（立项草稿返工 / 方案 / 验证设计 / 实现 / 修复 / 返工），返回接手资料 handoff：任务目标、锁定的方案与验证设计、检查项（判据 + 测试草稿）、命中规则要求、缺项、上一轮汇报、未结论审核意见、依赖状态、上一轮是否异常结束、这一轮要做的事。" +
    "版本级检查：task 填版本号（如 5.2.8），领到发版的版本级检查轮次。等人确认卡时不能领（返回等哪张卡）；同一任务同时只一轮；默认 2 小时，每 30 分钟 task_renew。同一会话重复领取返回同一轮。",
  input: z.object(Base),
  async handler(ctx, i) {
    if (releaseRefOf(i.task)) return claimRelease(ctx, i);
    const { t, actor } = await prep(ctx, i);
    const out = await runWrite(ctx.deps.db, actor, { action: "round.claim", projectId: t.project_id, requestId: ctx.requestId }, (w) => claimRound(w, ctx.deps, t.id));
    const task = await taskById(ctx.deps.db, t.id);
    const handoff = await buildHandoff(ctx.deps.db, ctx.deps, task, out.round);
    return {
      data: { resumed: out.resumed, expired_previous: out.expired_previous, handoff },
      next: { text: `已领取 ${task.code} 第 ${out.round.n} 轮（${roundKindLabel(out.round.kind, task.stage)}），${out.round.expires_at} 前汇报或每 ${ctx.deps.config.renewMinutes} 分钟续期`, waiting_on: "agent" },
    };
  },
});

export const taskRenew = defineTool({
  name: "task_renew",
  description: "续期自己在途的轮次（从现在起再 2 小时）。已到期要重新领取。",
  input: z.object(Base),
  async handler(ctx, i) {
    if (releaseRefOf(i.task)) return renewRelease(ctx, i);
    const { t, actor } = await prep(ctx, i);
    const r = await runWrite(ctx.deps.db, actor, { action: "round.renew", projectId: t.project_id, requestId: ctx.requestId }, (w) => renewRound(w, ctx.deps, t.id));
    return { data: { task: t.code, n: r.n, expires_at: r.expires_at }, next: { text: `已续期到 ${r.expires_at}`, waiting_on: "agent" } };
  },
});

export const taskRelease = defineTool({
  name: "task_release",
  description: "释放自己在途的轮次（干不下去 / 交给别人；必填原因）。正常结束请用 round_report。",
  input: z.object({ ...Base, reason: z.string().min(1) }),
  async handler(ctx, i) {
    if (releaseRefOf(i.task)) return releaseReleaseRound(ctx, i);
    const { t, actor } = await prep(ctx, i);
    const r = await runWrite(ctx.deps.db, actor, { action: "round.release", projectId: t.project_id, requestId: ctx.requestId }, (w) => releaseRound(w, ctx.deps, t.id, i.reason));
    const task = await taskById(ctx.deps.db, t.id);
    return { data: { task: t.code, n: r.n, end_kind: r.end_kind }, next: { ...(await computeNext(ctx.deps.db, task)), command: claimCommand(task.code) } };
  },
});

/** 证据位置对象：字段名与 W2 取证实际读的一致（W3-D2，W4 走查缺陷 1）；不 passthrough */
const EvidenceRef = z
  .object({
    source: z.enum(["ci", "remote", "local_smoke"]),
    check: z.string().optional().describe("检查项编号 C1..（本机冒烟必填；版本级检查填 V1..）"),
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

const IMPLEMENT_KINDS: string[] = ["implement", "fix", "rework"];
const MISSING_LABEL: Record<string, string> = { mr_iid: "合入请求", evidence: "证据位置" };

export const roundReport = defineTool({
  name: "round_report",
  description:
    "阶段汇报（每轮结束必须做，结束本轮）：做了什么、新增决策、还剩什么、合入请求（mr_iid / 链接 / 分支 / 头提交）、改动路径、证据位置（CI pipeline / job、Remote runId、冒烟报告路径——汇报后 GIX 自己去取，结果在 auto_fetch，不要转述结果）、审核意见及结论（落审核意见表，未结论的挡合入门）、执行记录。实现轮带合入请求汇报后任务进审核与验证。",
  input: z.object({
    ...Base,
    done: z.string().min(1).describe("本轮做了什么"),
    decisions: z.array(z.string()).optional().describe("新增决策"),
    remaining: z.string().optional().describe("还剩什么"),
    mr_url: z.string().optional(),
    mr_iid: z.number().int().positive().optional(),
    source_branch: z.string().optional(),
    head_sha: z.string().optional(),
    changed_paths: z.array(z.string()).optional(),
    evidence: z.array(z.union([z.string().min(1), EvidenceRef])).optional().describe("证据位置：对象，或字符串 ci:mr/<iid>、ci:pipeline/<id>、ci:job/<id>、remote:<登记号>:<debugId 或 ->:<runId>[,…]、smoke:<检查项>:<报告路径>"),
    review_findings: z.array(FindingRef).optional().describe("审核意见及结论：写进审核意见表（同原文不重复），未结论的挡合入门"),
    log: z.string().optional().describe("执行记录（路径或摘要）"),
    cost: z.record(z.string(), z.unknown()).optional(),
  }),
  async handler(ctx, i) {
    if (releaseRefOf(i.task)) return reportRelease(ctx, i);
    const { t, actor } = await prep(ctx, i);
    const { project: _p, task: _t, sessionId: _s, ...report } = i;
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
    const task = await taskById(ctx.deps.db, t.id);
    const next = await computeNext(ctx.deps.db, task);
    // F3-D1：实现 / 修复 / 返工轮没带合入请求汇报 → 写清本轮还缺什么（不叫返工）
    const hasMr = !!report.mr_iid || !!(await ctx.deps.db.query("select 1 from task_mr where task_id = $1 limit 1", [t.id])).rows.length;
    const missing = IMPLEMENT_KINDS.includes(out.round.kind) && !hasMr ? ["mr_iid", ...((report.evidence ?? []).length ? [] : ["evidence"])] : null;
    if (missing) next.text = `本轮还缺：${missing.map((m) => MISSING_LABEL[m]).join("、")}（push 并建合入请求后，重新领取再汇报，带上 mr_iid、head_sha 与 evidence）。${next.text}`;
    return {
      data: { task: task.code, n: out.round.n, stage: task.stage, report: out.round.report, review_findings: out.findings, auto_fetch: autoFetch, ...(missing ? { missing } : {}) },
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
    task: z.string().describe("改挂到的任务编号 R-n / B-n"),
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

export const module = defineModule({ name: "round", owner: "W1", tools: [taskClaim, taskRenew, taskRelease, roundReport, mrReassign] });
