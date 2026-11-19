import { actorText } from "../../domain/actor.ts";
import { recordRunScope } from "../task/run-scope.ts";
import { runLabel } from "../task/runs.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Project, Task, VerifyRegistration } from "../../domain/entities.ts";
import type { EvidenceLevel, EvidenceOutcome } from "../../domain/enums.ts";
import type { ToolCtx } from "../../context.ts";
import type { GlJob, GlPipeline } from "../../ports/gitlab.ts";
import type { SealedReport } from "../../ports/remote.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { judgeCheck, persistVerdict, criteriaHashOf, regCriteria, latestTaskMr, type CheckVerdict } from "../verdict/service.ts";
import { archiveRaw } from "./archive.ts";
import { stableHash, stableJson } from "./hash.ts";
import { judgeJunitForCheck, judgePipeline, type CiCheckJudge } from "./judge-ci.ts";
import { judgeL3, L3_SCHEMA } from "./judge-l3.ts";
import { judgeRemote } from "./judge-remote.ts";
import { CI_JOB_TERMINAL, evidenceExists, getCheck, getCheckById, getRegistration, insertEvidence, latestRegistration, listChecks, loadTask, regCode, toCheck, type CheckRow, type EvidenceInsert } from "./repo.ts";
import { getProject } from "../../repo/project.ts";
import { forgeOf, isLocalForge, mergeResultMismatch, resolveMrPipeline, type MrPipelinePick } from "../../forge/index.ts";

/** LF-D6：本地托管项目的「CI」类检查项怎么取证 */
export const LOCAL_CI_HINT = "本地托管项目没有 CI：给这条检查项登记执行命令（checks_upsert 带 run，命令同 CI 里跑的），再 check_run 让 GIX 在本机 runner 里按合入请求头提交跑，runner 证据算数";

/** 一条取到的证据（工具返回给智能体的摘要） */
export interface FetchedItem {
  evidence_id: string;
  check: string;
  source: string;
  level: EvidenceLevel;
  outcome: EvidenceOutcome;
  conflict: string | null;
  reason: string;
  job_ref: string | null;
  verdict: { state: string; subject_ref: string | null; reason: string };
}

export interface FetchResult {
  fetched: FetchedItem[];
  /** G5 本次锁定的测试指纹 */
  locked: Array<{ check: string; fingerprint: string; commit: string }>;
  /** G5 本次发现测试有改动 */
  test_changed: Array<{ check: string; old: string; new: string; commit: string }>;
  /** 轮次汇报里认不出的证据位置（原样返回，当数据） */
  unrecognized?: unknown[];
  errors?: Array<{ ref: unknown; code: string; message: string }>;
  skipped?: unknown[];
}

const emptyResult = (): FetchResult => ({ fetched: [], locked: [], test_changed: [] });

/** 写一条证据 + 记该检查项在该对象上的判定 */
export async function writeEvidence(ctx: ToolCtx, w: WriteScope, project: Project, task: Task, check: CheckRow, e: EvidenceInsert): Promise<FetchedItem> {
  const ev = await insertEvidence(w, project.id, e, ctx.deps.now(), actorText(ctx.actor));
  // 验收项 b：GIX 第一次看到这次运行时记下当时的验收集合（同一运行只记一次）
  await recordRunScope(w.tx, task.id, e.commit_sha, runLabel({ source: ev.source, job_ref: ev.job_ref, facts: ev.facts }), e.source === "runner" ? "runner" : "evidence", ctx.deps.now().toISOString());
  const v: CheckVerdict = await judgeCheck(w.tx, check, {
    headSha: e.commit_sha ?? (await latestTaskMr(w.tx, task.id))?.head_sha ?? null,
    packageFp: e.subject_fingerprint ?? null,
  });
  await persistVerdict(w, v, ctx.deps.now());
  return {
    evidence_id: ev.id,
    check: check.code,
    source: ev.source,
    level: ev.level,
    outcome: ev.outcome,
    conflict: (ev.facts.conflict as string | undefined) ?? null,
    reason: String(ev.facts.reason ?? ""),
    job_ref: ev.job_ref,
    verdict: { state: v.state, subject_ref: v.subject_ref, reason: v.reason },
  };
}

/* ───────── CI（GitLab） ───────── */

export interface CiInput {
  check?: string;
  mr_iid?: number;
  pipeline_id?: number;
  job_id?: number;
}

const JUNIT_PATH = "reports/junit.xml";

/**
 * CI 取证用的流水线 + 源头 / 受测 SHA（Codex 审核 r3 H2）：
 * - 给 mr_iid（或任务登记的 MR）时与合入门共用 resolveMrPipeline：head_pipeline 是普通 MR 流水线或由头提交合出来的合并结果流水线才用，
 *   否则按头提交 sha 列；证据按源头 SHA（门绑定的头提交）落账，受测 SHA 另存（合并结果 = 临时合并提交）。
 * - 显式给 pipeline_id / job_id 时：流水线 sha 是 MR 头提交 → 源头即它；是由 MR 头提交合出来的合并结果（父提交里有头提交）→ 源头记 MR 头提交；
 *   否则源头记流水线自己的 sha（门不会认它，除非它就是头提交）。
 * bound.head：调用方（合入门）已核定的头提交——源头按它，MR 详情实时返回的 sha 只用来判 head_pipeline 能不能用（两者分开比）。
 * bound.pick：合入门这次已选好的流水线（r4 H2）——不给 pipeline_id / job_id 时直接用它，不再自己选，保证取证与门判是同一条。
 */
export interface ResolvedCiPipeline {
  pipeline: GlPipeline;
  source_sha: string;
  tested_sha: string;
  merged_result: boolean;
  via: "head_pipeline" | "sha" | "explicit";
}

async function resolvePipeline(ctx: ToolCtx, project: Project, task: Task, i: CiInput, bound: { head?: string; pick?: MrPipelinePick } = {}): Promise<ResolvedCiPipeline> {
  const gl = forgeOf(ctx.deps, project);
  const path = project.gitlab_path;
  if (i.job_id || i.pipeline_id) {
    let pl: GlPipeline;
    if (i.job_id) {
      const job = await gl.getJob(path, i.job_id);
      if (!job) throw notFound(`CI job ${i.job_id}`, "核对 job 号（GitLab 流水线页里的 job id）");
      pl = (await gl.listPipelines(path, { sha: job.sha })).find((p) => p.id === job.pipeline_id) ?? { id: job.pipeline_id, sha: job.sha, ref: "", status: job.status, web_url: "", created_at: "" };
    } else {
      const found = (await gl.listPipelines(path, {})).find((p) => p.id === i.pipeline_id);
      if (!found) throw notFound(`流水线 ${i.pipeline_id}`, "核对流水线号");
      pl = found;
    }
    const plSha = pl.sha.toLowerCase();
    const mrIid = i.mr_iid ?? (await latestTaskMr(ctx.deps.db, task.id))?.mr_iid ?? null;
    let head = bound.head?.toLowerCase() ?? null;
    if (!head) head = mrIid ? ((await gl.getMr(path, mrIid))?.sha.toLowerCase() ?? null) : null;
    // r4 G2：只有确认是该 MR 的合并结果流水线（ref 是该 MR 的合并引用 / 在 MR 流水线列表里，且父提交含头提交）才把源头记成 MR 头提交
    if (head && plSha !== head && !(await mergeResultMismatch(gl, path, pl, mrIid, head))) return { pipeline: pl, source_sha: head, tested_sha: plSha, merged_result: true, via: "explicit" };
    return { pipeline: pl, source_sha: plSha, tested_sha: plSha, merged_result: false, via: "explicit" };
  }
  // r4 H2：合入门已选好流水线 → 直接用这次的选择（门判与自动取证共用同一条）
  if (bound.pick) {
    const pick = bound.pick;
    if (!pick.pipeline) throw new GixError("evidence_not_ready", `MR 头提交 ${pick.source_sha.slice(0, 8)} 还没有流水线`, "等 CI 跑起来后再取；GIX 不触发流水线");
    return { pipeline: pick.pipeline, source_sha: pick.source_sha, tested_sha: pick.tested_sha ?? pick.pipeline.sha.toLowerCase(), merged_result: pick.merged_result, via: pick.via };
  }
  const mrIid = i.mr_iid ?? (await latestTaskMr(ctx.deps.db, task.id))?.mr_iid;
  if (!mrIid) throw new GixError("bad_input", "不知道取哪条流水线", "给 mr_iid / pipeline_id / job_id 之一（或先 round_report 汇报 MR）");
  const mr = await gl.getMr(path, mrIid);
  if (!mr) throw notFound(`MR !${mrIid}`, "核对 MR 编号");
  const head = (bound.head ?? mr.sha).toLowerCase();
  const pick = await resolveMrPipeline(gl, path, { head, mrSha: mr.sha, headPipeline: mr.head_pipeline ?? null, mrIid });
  if (!pick.pipeline) throw new GixError("evidence_not_ready", `MR !${mrIid} 头提交 ${head.slice(0, 8)} 还没有流水线`, "等 CI 跑起来后再取；GIX 不触发流水线");
  return { pipeline: pick.pipeline, source_sha: pick.source_sha, tested_sha: pick.tested_sha ?? pick.pipeline.sha.toLowerCase(), merged_result: pick.merged_result, via: pick.via };
}

/** 测试指纹：判据涉及的测试文件在某提交上的 content_sha256 列表的哈希；一个都取不到返回 null */
export async function testFingerprintAt(ctx: ToolCtx, project: Project, files: string[], sha: string) {
  const metas = await Promise.all(
    [...files].sort().map(async (f) => ({ path: f, content_sha256: (await forgeOf(ctx.deps, project).getFileMeta(project.gitlab_path, f, sha))?.content_sha256 ?? null })),
  );
  if (metas.every((m) => m.content_sha256 === null)) return null;
  return { fingerprint: stableHash(metas.map((m) => `${m.path}:${m.content_sha256 ?? "-"}`)), files: metas };
}

export const testFilesOf = (check: CheckRow): string[] => {
  const extra = Array.isArray(check.criteria.expect?.test_files) ? (check.criteria.expect.test_files as string[]) : [];
  const fromTests = (check.criteria.tests ?? []).map((t) => /^(.*?)\s+(?:›|>)\s+.+$/.exec(t.trim())?.[1]?.trim() ?? t.trim());
  return [...new Set([...extra, ...fromTests])];
};

/** 测试指纹有变化 → 事件 evidence.test_changed（同一新指纹只记一次）。K1（X11）：不出卡、不阻断，审阅页标「这条测试在第一次失败后被改过」。 */
export async function noteTestChanged(w: WriteScope, project: Project, task: Task, check: CheckRow, fp: { fingerprint: string; files: Array<{ path: string; content_sha256: string | null }> }, commit: string): Promise<boolean> {
  const dup = await w.tx.query(`select 1 from event where action = 'evidence.test_changed' and subject_type = 'check' and subject_id = $1 and payload->>'new' = $2 limit 1`, [
    check.id,
    fp.fingerprint,
  ]);
  if (dup.rows.length) return false;
  w.emit({
    action: "evidence.test_changed",
    projectId: project.id,
    subjectType: "check",
    subjectId: check.id,
    payload: { task_id: task.id, check: check.code, old: check.test_fingerprint, new: fp.fingerprint, commit, files: fp.files },
  });
  return true;
}

export async function fetchCi(ctx: ToolCtx, project: Project, task: Task, i: CiInput, opts: { skipIfExists?: boolean; head?: string; pick?: MrPipelinePick } = {}): Promise<FetchResult> {
  // LF-D6：本地托管没有 CI 流水线，不静默当成「还没跑」，直接说清楚改用本机 runner
  if (isLocalForge(project)) throw new GixError("no_ci", `项目 ${project.key} 是本地托管，没有 CI 流水线`, LOCAL_CI_HINT);
  const gl = forgeOf(ctx.deps, project);
  const path = project.gitlab_path;
  const checks = i.check ? [await getCheck(ctx.deps.db, task.id, i.check)] : (await listChecks(ctx.deps.db, task.id)).filter((c) => c.category === "unit");
  if (checks.length === 0) throw new GixError("bad_input", "本任务没有单测类检查项", "CI 证据只用于单测类检查项；先用 checks_upsert 加单测检查项（判据写测试名），或指定 check");
  const resolved = await resolvePipeline(ctx, project, task, i, { head: opts.head, pick: opts.pick });
  const pipeline = resolved.pipeline;
  // 证据按源头 SHA 落账（门按它匹配），受测 SHA（合并结果流水线 = 临时合并提交）另存；测试指纹按源头算，与门在头提交上重算的同口径
  const sourceSha = resolved.source_sha;
  const jobs = await gl.listPipelineJobs(path, pipeline.id);

  // 先把外部数据取齐（junit 按 job 取一次并归档），再进写事务
  const junitByJob = new Map<number, { xml: string; rawRef: string; sha256: string } | null>();
  const skipped: string[] = [];
  const plan: Array<{ check: CheckRow; job: GlJob | null; pre: ReturnType<typeof judgePipeline>; judge: CiCheckJudge | null; junit: { rawRef: string; sha256: string } | null; fp: Awaited<ReturnType<typeof testFingerprintAt>> }> = [];
  for (const check of checks) {
    const jobName = typeof check.criteria.expect?.ci_job === "string" ? (check.criteria.expect.ci_job as string) : "test";
    const pre = i.job_id ? judgePipeline(pipeline, jobs.filter((j) => j.id === i.job_id), jobs.find((j) => j.id === i.job_id)?.name ?? jobName) : judgePipeline(pipeline, jobs, jobName);
    // 自动取证时：同一流水线同一 job 已有完成的取证（不是 incomplete、写入时 job 已是终态）且 job 已跑完 → 跳过（避免每次门判重复记证据）；
    // r4 I6：作业运行中写下的 incomplete 记录不算，作业跑完后照常重取
    const ref = `ci:pipeline/${pipeline.id}${pre.job ? `/job/${pre.job.id}` : ""}`;
    if (opts.skipIfExists && pre.job && (CI_JOB_TERMINAL as readonly string[]).includes(pre.job.status) && (await evidenceExists(ctx.deps.db, check.id, ref, criteriaHashOf(check)))) {
      skipped.push(`${check.code}@${ref}`);
      continue;
    }
    let judge: CiCheckJudge | null = null;
    let junit: { rawRef: string; sha256: string } | null = null;
    if (pre.outcome === null && pre.job) {
      if (!junitByJob.has(pre.job.id)) {
        const bytes = await gl.getJobArtifactFile(path, pre.job.id, typeof check.criteria.expect?.junit_path === "string" ? (check.criteria.expect.junit_path as string) : JUNIT_PATH);
        if (bytes) {
          const a = archiveRaw(ctx.deps.config.dataDir, bytes);
          junitByJob.set(pre.job.id, { xml: new TextDecoder().decode(bytes), ...a });
        } else junitByJob.set(pre.job.id, null);
      }
      const j = junitByJob.get(pre.job.id) ?? null;
      junit = j ? { rawRef: j.rawRef, sha256: j.sha256 } : null;
      judge = judgeJunitForCheck(j?.xml ?? null, pre.job, check.criteria.tests ?? []);
    }
    const files = judge?.files ?? testFilesOf(check);
    const fp = check.category === "unit" && files.length ? await testFingerprintAt(ctx, project, files, sourceSha) : null;
    plan.push({ check, job: pre.job, pre, judge, junit, fp });
  }

  const res: FetchResult = { ...emptyResult(), skipped };
  if (plan.length === 0) return res;
  await runWrite(ctx.deps.db, ctx.actor, { action: "evidence.fetch", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    for (const p of plan) {
      const outcome: EvidenceOutcome = p.pre.outcome ?? p.judge!.outcome;
      const reason = p.pre.outcome ? p.pre.reason : p.judge!.reason;
      const facts: Record<string, unknown> = {
        reason,
        pipeline_id: pipeline.id,
        pipeline_status: pipeline.status,
        pipeline_via: resolved.via,
        source_sha: sourceSha,
        tested_sha: resolved.tested_sha,
        merged_result: resolved.merged_result,
        job_id: p.job?.id ?? null,
        job_status: p.job?.status ?? null,
        failure_reason: p.job?.failure_reason ?? null,
        cases: p.judge?.cases ?? [],
        red_on_assertion: p.judge?.redOnAssertion ?? false,
      };
      if (p.fp) {
        facts.test_fingerprint = p.fp.fingerprint;
        facts.test_files = p.fp.files;
        if (!p.check.test_fingerprint && p.judge?.redOnAssertion) {
          // G5：第一次红在断言上 → 锁定测试指纹
          await w.tx.query(`update "check" set test_fingerprint = $2, fingerprint_locked_at = $3, updated_at = now() where id = $1 and test_fingerprint is null`, [
            p.check.id,
            p.fp.fingerprint,
            ctx.deps.now().toISOString(),
          ]);
          w.emit({
            action: "evidence.test_locked",
            projectId: project.id,
            subjectType: "check",
            subjectId: p.check.id,
            payload: { task_id: task.id, check: p.check.code, fingerprint: p.fp.fingerprint, commit: sourceSha, pipeline_id: pipeline.id, files: p.fp.files },
          });
          facts.red_first = true;
          p.check.test_fingerprint = p.fp.fingerprint;
          res.locked.push({ check: p.check.code, fingerprint: p.fp.fingerprint, commit: sourceSha });
        } else if (p.check.test_fingerprint && p.fp.fingerprint !== p.check.test_fingerprint) {
          if (await noteTestChanged(w, project, task, p.check, p.fp, sourceSha))
            res.test_changed.push({ check: p.check.code, old: p.check.test_fingerprint, new: p.fp.fingerprint, commit: sourceSha });
        }
      }
      res.fetched.push(
        await writeEvidence(ctx, w, project, task, p.check, {
          check_id: p.check.id,
          source: "ci",
          level: "independent",
          subject_fingerprint: null,
          commit_sha: sourceSha,
          tested_sha: resolved.tested_sha,
          criteria_hash: criteriaHashOf(p.check),
          env: { pipeline_ref: pipeline.ref || null, job: p.job?.name ?? null },
          outcome,
          raw_ref: p.junit?.rawRef ?? null,
          raw_sha256: p.junit?.sha256 ?? null,
          facts,
          job_ref: `ci:pipeline/${pipeline.id}${p.job ? `/job/${p.job.id}` : ""}`,
        }),
      );
    }
  });
  return res;
}

/* ───────── Remote 真机 ───────── */

export interface RemoteInput {
  registration: string;
  run_ids: string[];
  debug_id?: string;
  export_dir?: string;
}

export const remoteJobRef = (i: RemoteInput) => `remote:${i.debug_id ?? "-"}/${[...i.run_ids].sort().join(",")}`;

/** F2-3：同一 runId 只许挂一个登记——已有别的登记的 Remote 证据用过这些 runId → 拒（同一登记重取可以） */
export async function assertRunsNotClaimed(q: Queryable, projectId: string, regId: string, runIds: readonly string[]): Promise<void> {
  const r = await q.query<{ job_ref: string; registration_id: string }>(
    `select e.job_ref, e.registration_id from evidence e join verify_registration vr on vr.id = e.registration_id
      where vr.project_id = $1 and e.source = 'remote' and e.registration_id <> $2 and e.job_ref is not null`,
    [projectId, regId],
  );
  const want = new Set(runIds);
  for (const row of r.rows) {
    const used = row.job_ref.slice(row.job_ref.lastIndexOf("/") + 1).split(",").filter((x) => want.has(x));
    if (used.length)
      throw new GixError(
        "bad_input",
        `Remote 运行 ${used.join("、")} 已挂在登记 ${regCode(row.registration_id)} 下，不能再交给 ${regCode(regId)}`,
        "一次运行只算一个登记的证据：按这个登记的包与断言重新跑 Remote，交新的 runId",
      );
  }
}

/** Remote 运行的开始时间（毫秒）：运行记录 startedAt / createdAt，没有再找报告运行列表里的同名项；都没有返回 null */
function runStartMs(record: Record<string, unknown>, report: Record<string, unknown> | null): number | null {
  const ms = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
  const own = ms(record.startedAt) ?? ms(record.createdAt);
  if (own !== null) return own;
  const listed = Array.isArray(report?.runs) ? (report!.runs as Array<Record<string, unknown>>).find((x) => x && x.runId === record.runId) : undefined;
  return listed ? (ms(listed.startedAt) ?? ms(listed.createdAt)) : null;
}

/** 容忍 Remote 主机与 GIX 的时钟差 */
const RUN_CLOCK_SKEW_MS = 60_000;

/** F2-3：运行开始早于登记（减时钟容差）的 runId；报告里没有时间字段的不核 */
export function runsBeforeRegistration(regCreatedAt: string, records: Array<Record<string, unknown>>, report: Record<string, unknown> | null): string[] {
  const at = Date.parse(regCreatedAt);
  return records.filter((rec) => {
    const t = runStartMs(rec, report);
    return t !== null && t < at - RUN_CLOCK_SKEW_MS;
  }).map((rec) => String(rec.runId));
}

export async function fetchRemote(ctx: ToolCtx, project: Project, task: Task, i: RemoteInput, opts: { skipIfExists?: boolean } = {}): Promise<FetchResult> {
  const reg = await getRegistration(ctx.deps.db, project.id, i.registration);
  const check = await getCheckById(ctx.deps.db, reg.check_id);
  if (check.task_id !== task.id) throw new GixError("bad_input", `登记 ${regCode(reg.id)} 不属于任务 ${task.code}`, "核对登记号与任务编号");
  if (!i.run_ids.length) throw new GixError("bad_input", "没给 runId", "把 Remote 的 runId（run-…）列在 run_ids 里");
  const jobRef = remoteJobRef(i);
  if (opts.skipIfExists && (await evidenceExists(ctx.deps.db, check.id, jobRef, criteriaHashOf(check)))) return { ...emptyResult(), skipped: [jobRef] };
  await assertRunsNotClaimed(ctx.deps.db, project.id, reg.id, i.run_ids);
  const expect0 = (reg.expect ?? {}) as Record<string, unknown>;
  // F1-4：登记要覆盖当前判据（判据在登记之后改过 → 要重新登记）
  assertCoversCriteria(check, Array.isArray(expect0.assertions) ? expect0.assertions : [], typeof expect0.min_runs === "number" ? expect0.min_runs : 1, `登记 ${regCode(reg.id)} `);

  const sealed: SealedReport[] = [];
  for (const runId of i.run_ids) {
    const s = await ctx.deps.ports.remote.getSealedReport(runId, { debugId: i.debug_id, exportDir: i.export_dir });
    if (!s) throw notFound(`Remote 运行 ${runId}`, "运行要先 run.finish 封存；闭合报告 7 天后会被 Remote 回收；mediactl 导出要给 debug_id，或给 export_dir");
    sealed.push(s);
  }
  const expect = (reg.expect ?? {}) as Record<string, unknown>;
  const assertions = Array.isArray(expect.assertions) ? expect.assertions : [];
  const minRuns = typeof expect.min_runs === "number" ? expect.min_runs : 1;
  const reportJson = (sealed.find((s) => s.report)?.report?.json ?? null) as Record<string, unknown> | null;
  const records = sealed.map((s) => (s.json && typeof s.json === "object" ? (s.json as Record<string, unknown>) : { runId: s.runId, schemaVersion: "unparsable" }));
  const j = judgeRemote(reportJson, records, { fingerprint: reg.subject_fingerprint, assertions, minRuns });
  const badArtifacts = sealed.flatMap((s) => (s.artifacts ?? []).filter((a) => !a.ok).map((a) => a.name));

  // 归档：每份 run / report 原文 + 一份清单
  const dataDir = ctx.deps.config.dataDir;
  const runsArch = sealed.map((s) => ({ runId: s.runId, ...archiveRaw(dataDir, s.raw) }));
  const rep = sealed.find((s) => s.report)?.report;
  const repArch = rep ? archiveRaw(dataDir, rep.raw) : null;
  const bundle = archiveRaw(
    dataDir,
    stableJson({ kind: "remote-bundle", debug_id: i.debug_id ?? null, via: sealed[0]?.via ?? null, report: repArch, runs: runsArch, artifacts: sealed.flatMap((s) => s.artifacts ?? []) }),
  );

  let outcome: EvidenceOutcome = j.outcome === "conflict" ? "incomplete" : j.outcome;
  let reason = j.reason;
  if (badArtifacts.length && outcome === "pass") [outcome, reason] = ["incomplete", `产物 sha256 复核不符：${badArtifacts.join("、")}`];
  const early = runsBeforeRegistration(reg.created_at, records, reportJson);
  if (early.length && outcome === "pass") [outcome, reason] = ["incomplete", `运行 ${early.join("、")} 开始早于登记 ${regCode(reg.id)}（${reg.created_at}）：先登记后跑，重跑 Remote`];

  const res = emptyResult();
  await runWrite(ctx.deps.db, ctx.actor, { action: "evidence.fetch", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    res.fetched.push(
      await writeEvidence(ctx, w, project, task, check, {
        check_id: check.id,
        registration_id: reg.id,
        source: "remote",
        level: "sealed",
        subject_fingerprint: reg.subject_fingerprint,
        commit_sha: typeof expect.commit === "string" ? expect.commit : null,
        scenario_hash: stableHash(reg.scenario ?? null),
        criteria_hash: criteriaHashOf(check),
        env: { ...j.env, via: sealed[0]?.via ?? null },
        outcome,
        raw_ref: bundle.rawRef,
        raw_sha256: bundle.sha256,
        facts: {
          reason,
          conflict: j.outcome === "conflict" ? `登记的断言被少传或改写：${j.reason}` : null,
          passed: j.passed,
          min_runs: j.minRuns,
          runs: j.runs,
          registration: regCode(reg.id),
          reg_criteria_hash: stableHash(regCriteria(reg.expect)),
          via: sealed[0]?.via ?? null,
        },
        job_ref: jobRef,
      }),
    );
  });
  return res;
}

/* ───────── 本机冒烟（L3） ───────── */

export interface SmokeInput {
  check: string;
  path: string;
  registration?: string;
  package_fingerprint?: string;
}

export async function fetchSmoke(ctx: ToolCtx, project: Project, task: Task, i: SmokeInput, opts: { skipIfExists?: boolean } = {}): Promise<FetchResult> {
  const check = await getCheck(ctx.deps.db, task.id, i.check);
  const file = await ctx.deps.ports.localSmoke.readReport(i.path);
  if (!file) throw notFound(`冒烟报告 ${i.path}`, "给 L3 报告（l3-report/v1）的绝对路径");
  const jobRef = `smoke:${i.path}@${file.sha256.slice(0, 16)}`;
  if (opts.skipIfExists && (await evidenceExists(ctx.deps.db, check.id, jobRef, criteriaHashOf(check)))) return { ...emptyResult(), skipped: [jobRef] };
  const reg: VerifyRegistration | null = i.registration ? await getRegistration(ctx.deps.db, project.id, i.registration) : await latestRegistration(ctx.deps.db, check.id);
  const caseIds = check.criteria.tests ?? (Array.isArray(check.criteria.expect?.cases) ? (check.criteria.expect.cases as string[]) : []);
  const expected = i.package_fingerprint ?? reg?.subject_fingerprint ?? null;
  const j = judgeL3(file.json, { caseIds, expectedFingerprint: expected, requireDevice: check.category === "iphone" || check.category === "android" });
  const isL3 = (file.json as { schema?: unknown } | null)?.schema === L3_SCHEMA;
  const a = archiveRaw(ctx.deps.config.dataDir, file.raw);
  const res = emptyResult();
  await runWrite(ctx.deps.db, ctx.actor, { action: "evidence.fetch", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    res.fetched.push(
      await writeEvidence(ctx, w, project, task, check, {
        check_id: check.id,
        registration_id: reg?.id ?? null,
        source: "local_smoke",
        // 决策 M-3：只认 L3；其他冒烟报告只算自述
        level: isL3 ? "sealed" : "self_report",
        subject_fingerprint: j.buildHash ?? file.packageFingerprint,
        commit_sha: j.sdkCommit,
        scenario_hash: j.scenarioHash,
        criteria_hash: criteriaHashOf(check),
        env: j.env,
        outcome: isL3 ? j.outcome : "incomplete",
        raw_ref: a.rawRef,
        raw_sha256: a.sha256,
        facts: { reason: j.reason, cases: j.cases.slice(0, 200), expected_fingerprint: expected, path: i.path },
        job_ref: jobRef,
      }),
    );
  });
  return res;
}

/* ───────── 人工勾选 ───────── */

export interface ManualInput {
  check: string;
  outcome: "pass" | "fail";
  note?: string;
  quote?: string;
  commit?: string;
  mr_iid?: number;
}

export async function recordManual(ctx: ToolCtx, project: Project, task: Task, i: ManualInput): Promise<FetchResult> {
  const check = await getCheck(ctx.deps.db, task.id, i.check);
  if (ctx.actor.kind === "agent" && !i.quote)
    throw new GixError("forbidden", "人工勾选只能由人做", "人用 CLI / 客户端勾选；或人在对话里明确回答后，智能体带上人的原话（quote）代为登记（G7）");
  let commit = i.commit ?? null;
  if (!commit && i.mr_iid) commit = (await forgeOf(ctx.deps, project).getMr(project.gitlab_path, i.mr_iid))?.sha ?? null;
  if (!commit) {
    const m = await latestTaskMr(ctx.deps.db, task.id);
    if (m?.mr_iid) commit = (await forgeOf(ctx.deps, project).getMr(project.gitlab_path, m.mr_iid))?.sha ?? m.head_sha;
  }
  if (!commit) throw new GixError("bad_input", "不知道勾选的是哪个版本", "给 commit 或 mr_iid");
  const res = emptyResult();
  await runWrite(ctx.deps.db, ctx.actor, { action: "evidence.fetch", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    res.fetched.push(
      await writeEvidence(ctx, w, project, task, check, {
        check_id: check.id,
        source: "manual",
        level: "independent",
        commit_sha: commit,
        criteria_hash: criteriaHashOf(check),
        outcome: i.outcome,
        facts: { reason: i.note ?? (i.outcome === "pass" ? "人工看过：通过" : "人工看过：不通过"), via: ctx.actor.kind === "human" ? "direct" : "chat", quote: i.quote ?? null },
        job_ref: `manual:${actorText(ctx.actor)}@${ctx.deps.now().toISOString()}`,
      }),
    );
  });
  return res;
}

/* ───────── 真机前登记 ───────── */

export interface RegisterInput {
  project: string;
  task?: string;
  /** 版本级检查：版本号（与 task 二选一，F1-9） */
  release?: string;
  check: string;
  scenario?: unknown;
  package_fingerprint: string;
  commit: string;
  assertions?: unknown[];
  min_runs?: number;
}

/**
 * F1-4：登记只许加不许减——断言必须包含检查项判据里的全部断言（逐条原样），次数下限不低于判据。
 * 判据没写断言 / 次数的不限。
 */
export function assertCoversCriteria(check: Pick<CheckRow, "code" | "criteria">, assertions: unknown[], minRuns: number, who = "登记"): void {
  const want = Array.isArray(check.criteria.expect?.assertions) ? (check.criteria.expect.assertions as unknown[]) : [];
  const have = new Set(assertions.map((a) => stableJson(a)));
  const lost = want.filter((a) => !have.has(stableJson(a)));
  if (lost.length)
    throw new GixError("bad_input", `${who}少了检查项 ${check.code} 判据里的 ${lost.length} 条断言`, `断言只能在判据之上加，不能删改；判据要改用 checks_upsert 改检查项。缺：${lost.map((a) => stableJson(a)).join("；").slice(0, 400)}`);
  const wantRuns = typeof check.criteria.expect?.min_runs === "number" ? (check.criteria.expect.min_runs as number) : 1;
  if (minRuns < wantRuns) throw new GixError("bad_input", `${who}的通过次数下限 ${minRuns} 低于检查项 ${check.code} 判据的 ${wantRuns}`, `min_runs 至少 ${wantRuns}；判据要改用 checks_upsert 改检查项`);
}

export async function registerVerify(ctx: ToolCtx, i: RegisterInput) {
  // r2 G11 / SL-P3-D2：发版冻结——智能体不能再新建版本级登记（人经 CLI / HTTP 不受限）
  if (i.release !== undefined && ctx.actor.kind !== "human")
    throw new GixError("frozen", `发版功能已冻结：不再登记版本级检查（release=${i.release}）`, "verify_register 只给 task（项目#issue号）+ check（C1..）登记任务检查项；版本级检查要恢复须由人决定解冻", { release: i.release });
  if (!!i.task === !!i.release) throw new GixError("bad_input", "task 与 release 要给且只给一个", "任务检查项给 task（#issue号）；版本级检查给 release（版本号）+ check（V1..）");
  const commit = i.commit.trim().toLowerCase();
  if (!/^[0-9a-f]{7,64}$/.test(commit)) throw new GixError("bad_input", `构建提交格式不对：${i.commit}`, "commit 填构建这个包的提交号（应等于 MR 头提交）");
  const fp = i.package_fingerprint.trim().toLowerCase();
  if (!/^[0-9a-f]{12,64}$/.test(fp)) throw new GixError("bad_input", `包指纹格式不对：${i.package_fingerprint}`, "H5 用交付 manifest 的 buildHash（64 位十六进制）；原生 App 用包 sha256");
  let projectId: string;
  let owner: string;
  let check: CheckRow;
  if (i.task) {
    const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
    check = await getCheck(ctx.deps.db, task.id, i.check);
    projectId = project.id;
    owner = task.code;
  } else {
    const project = await getProject(ctx.deps.db, i.project);
    const rel = await ctx.deps.db.query(`select id, version, candidate_fingerprint from release where project_id = $1 and version = $2`, [project.id, i.release!.trim()]);
    if (!rel.rows[0]) throw notFound(`发版 ${i.release}`, "用 release_status 看版本号");
    const c = await ctx.deps.db.query(`select * from "check" where release_id = $1 and code = $2 and status = 'active'`, [rel.rows[0].id, i.check.trim().toUpperCase()]);
    if (!c.rows[0]) throw notFound(`${i.release} 的版本级检查 ${i.check}`, "用 release_status 看版本级检查编号（V1..）");
    check = toCheck(c.rows[0]);
    if (rel.rows[0].candidate_fingerprint !== fp)
      throw new GixError("bad_input", `登记的包 ${fp.slice(0, 12)} 不是 ${i.release} 的候选包 ${String(rel.rows[0].candidate_fingerprint ?? "").slice(0, 12)}`, "版本级检查只在候选包上跑；换了包先 release_update");
    projectId = project.id;
    owner = rel.rows[0].version;
  }
  const assertions = i.assertions ?? (Array.isArray(check.criteria.expect?.assertions) ? (check.criteria.expect.assertions as unknown[]) : []);
  const minRuns = i.min_runs ?? (typeof check.criteria.expect?.min_runs === "number" ? (check.criteria.expect.min_runs as number) : 1);
  assertCoversCriteria(check, assertions, minRuns);
  const scenario = i.scenario === undefined ? null : typeof i.scenario === "string" ? i.scenario : stableJson(i.scenario);
  const expect = { assertions, min_runs: minRuns, commit };
  return runWrite(ctx.deps.db, ctx.actor, { action: "evidence.register", projectId, requestId: ctx.requestId }, async (w) => {
    // F2-3：一个包只由一个提交构建——同一包指纹已以别的提交登记过 → 拒（短提交号按前缀算同一个）
    await w.tx.query("select pg_advisory_xact_lock(hashtext($1))", [`verify_registration:${projectId}:${fp}`]);
    const prev = await w.tx.query<{ id: string; commit: string }>(
      `select id, expect->>'commit' as commit from verify_registration where project_id = $1 and subject_fingerprint = $2 and expect ? 'commit'`,
      [projectId, fp],
    );
    const other = prev.rows.find((x) => x.commit && !x.commit.startsWith(commit) && !commit.startsWith(x.commit));
    if (other)
      throw new GixError(
        "bad_input",
        `包 ${fp.slice(0, 12)} 已在登记 ${regCode(other.id)} 里登记为提交 ${other.commit.slice(0, 8)} 构建，不能再登记成 ${commit.slice(0, 8)}`,
        `一个包只由一个提交构建：提交 ${commit.slice(0, 8)} 要重新构建出它自己的包再登记；包确实是 ${other.commit.slice(0, 8)} 构建的就照实填 commit`,
      );
    const r = await w.tx.query(
      `insert into verify_registration(project_id, check_id, scenario, subject_fingerprint, expect, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id, created_at`,
      [projectId, check.id, scenario, fp, expect, actorText(ctx.actor), ctx.deps.now().toISOString()],
    );
    const id = r.rows[0].id as string;
    w.emit({
      action: "evidence.register",
      projectId,
      subjectType: "check",
      subjectId: check.id,
      payload: { registration_id: id, task: i.task ? owner : null, release: i.release ? owner : null, check: check.code, package_fingerprint: fp, commit, assertions: assertions.length, min_runs: minRuns, criteria_hash: stableHash(regCriteria(expect)) },
    });
    return { registration: regCode(id), registration_id: id, task: i.task ? owner : null, release: i.release ? owner : null, check: check.code, package_fingerprint: fp, assertions, min_runs: minRuns, commit };
  });
}

/* ───────── 轮次汇报里的证据位置 → 自动去取 ───────── */

export type EvidenceRef =
  | ({ source: "ci" } & CiInput)
  | ({ source: "remote" } & RemoteInput)
  | ({ source: "local_smoke" } & SmokeInput);

/**
 * 解析证据位置。字符串写法（决策 W2-D5）：
 * - `ci:mr/<iid>`、`ci:pipeline/<id>`、`ci:job/<id>`
 * - `remote:<登记号>:<debugId>:<runId>[,<runId>…]`（debugId 不知道写 `-`）
 * - `smoke:<检查项>:<报告路径>`
 * 也认对象写法 { source, … }（字段同 evidence_fetch）。认不出的返回 null（当数据原样报回）。
 */
export function parseEvidenceRef(ref: unknown): EvidenceRef | null {
  if (ref && typeof ref === "object") {
    const o = ref as Record<string, unknown>;
    const num = (k: string) => (typeof o[k] === "number" ? (o[k] as number) : typeof o[k] === "string" && /^\d+$/.test(o[k] as string) ? Number(o[k]) : undefined);
    if (o.source === "ci") return { source: "ci", mr_iid: num("mr_iid"), pipeline_id: num("pipeline_id"), job_id: num("job_id"), check: typeof o.check === "string" ? o.check : undefined };
    if (o.source === "remote" && typeof o.registration === "string" && Array.isArray(o.run_ids))
      return {
        source: "remote",
        registration: o.registration,
        run_ids: o.run_ids.map(String),
        debug_id: typeof o.debug_id === "string" ? o.debug_id : undefined,
        export_dir: typeof o.export_dir === "string" ? o.export_dir : undefined,
      };
    if (o.source === "local_smoke" && typeof o.check === "string" && typeof o.path === "string") return { source: "local_smoke", check: o.check, path: o.path };
    return null;
  }
  if (typeof ref !== "string") return null;
  const s = ref.trim();
  let m = /^ci:(mr|pipeline|job)\/(\d+)$/i.exec(s);
  if (m) return { source: "ci", ...(m[1]!.toLowerCase() === "mr" ? { mr_iid: Number(m[2]) } : m[1]!.toLowerCase() === "pipeline" ? { pipeline_id: Number(m[2]) } : { job_id: Number(m[2]) }) };
  m = /^remote:([^:\s]+):([^:\s]+):([^\s]+)$/i.exec(s);
  if (m) return { source: "remote", registration: m[1]!, debug_id: m[2] === "-" ? undefined : m[2]!, run_ids: m[3]!.split(",").map((x) => x.trim()).filter(Boolean) };
  m = /^smoke:([^:\s]+):(.+)$/i.exec(s);
  if (m) return { source: "local_smoke", check: m[1]!, path: m[2]!.trim() };
  return null;
}

/**
 * 读本任务各轮汇报里的证据位置（round.report.evidence_refs / evidence），逐个去取；auto=true 时已有完成取证的跳过（r4 I6：incomplete 不算）。
 * opts.ci：合入门这次选好的流水线（r4 H2）——`ci:mr/<同一 MR>` 的位置直接用这条，不再各自选。
 */
export async function fetchFromRoundReports(ctx: ToolCtx, project: Project, task: Task, opts: { auto: boolean; ci?: { mrIid: number; head: string; pick: MrPipelinePick } }): Promise<FetchResult> {
  const r = await ctx.deps.db.query(`select n, report from round where task_id = $1 and report is not null order by n desc`, [task.id]);
  const refs: unknown[] = [];
  for (const row of r.rows) {
    const rep = (row.report ?? {}) as Record<string, unknown>;
    for (const k of ["evidence_refs", "evidence"]) if (Array.isArray(rep[k])) refs.push(...(rep[k] as unknown[]));
  }
  const out: FetchResult = { ...emptyResult(), unrecognized: [], errors: [], skipped: [] };
  const seen = new Set<string>();
  for (const raw of refs) {
    const ref = parseEvidenceRef(raw);
    if (!ref) {
      out.unrecognized!.push(raw);
      continue;
    }
    const key = stableJson(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const got =
        ref.source === "ci"
          ? await fetchCi(ctx, project, task, ref, {
              skipIfExists: opts.auto,
              ...(opts.ci && !ref.pipeline_id && !ref.job_id && (ref.mr_iid === undefined || ref.mr_iid === opts.ci.mrIid) ? { head: opts.ci.head, pick: opts.ci.pick } : {}),
            })
          : ref.source === "remote"
            ? await fetchRemote(ctx, project, task, ref, { skipIfExists: opts.auto })
            : await fetchSmoke(ctx, project, task, ref, { skipIfExists: opts.auto });
      out.fetched.push(...got.fetched);
      out.locked.push(...got.locked);
      out.test_changed.push(...got.test_changed);
      out.skipped!.push(...(got.skipped ?? []));
    } catch (e) {
      out.errors!.push({ ref: raw, code: (e as GixError).code ?? "error", message: (e as Error).message });
    }
  }
  return out;
}

/** 给 W1 的 round_report 汇报后调用（注入点之一）：按汇报里的证据位置去取 */
export async function fetchAfterReport(ctx: ToolCtx, projectKey: string, taskCode: string): Promise<FetchResult> {
  const { project, task } = await loadTask(ctx.deps.db, projectKey, taskCode);
  return fetchFromRoundReports(ctx, project, task, { auto: true });
}

/** 检查项行（库里原样）→ 当前判据哈希（F1-4） */
export const criteriaHashOfRow = (row: Record<string, unknown>): string => criteriaHashOf(toCheck(row));
