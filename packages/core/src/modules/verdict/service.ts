import { Evidence, type Project, type Task } from "../../domain/entities.ts";
import type { CheckCategory, EvidenceLevel, VerdictState, VerdictSubjectKind } from "../../domain/enums.ts";
import type { Queryable } from "../../db/pool.ts";
import type { ServiceDeps } from "../../context.ts";
import { PortError } from "../../ports/index.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { stableHash } from "../evidence/hash.ts";
import type { CheckRow } from "../evidence/repo.ts";
import { forgeOf } from "../../forge/index.ts";

/**
 * 六状态判定：检查项 × 对象版本（MR 头提交 / 包指纹）→ 通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突，带依据的 evidence id。
 * 单测、人工看、架构检查绑提交；真机、本机冒烟、回归场景绑包指纹（决策 W2-D2；架构检查 FX-D3）。
 */

/**
 * 判定对象：单测、人工看、架构检查绑提交；真机、冒烟、回归场景绑包指纹。登记了执行命令（criteria.run）的检查项一律绑提交（本机 runner 验的是这个提交的代码，决策 R-D4）。
 * 架构检查（FX-D3）查的是源码结构，没有包：不论带不带 run 都绑提交，绝不落到包指纹。
 */
export const subjectKindOf = (c: Pick<CheckRow, "category" | "criteria">): VerdictSubjectKind =>
  c.category === "unit" || c.category === "manual" || c.category === "architecture" || hasRunSpec(c) ? "commit" : "package";

/** 检查项登记了本机 runner 执行命令 */
export const hasRunSpec = (c: Pick<CheckRow, "criteria">): boolean => !!c.criteria && typeof c.criteria.run === "object" && c.criteria.run !== null;

export interface Subject {
  headSha: string | null;
  packageFp: string | null;
  /**
   * Codex 审核 r4 H2：本次合入门选中的流水线的受测 SHA（普通流水线 = 头提交；合并结果流水线 = 临时合并提交）。
   * 给了（含 null）时，source = ci 的证据只有 tested_sha 等于它才算数；null = 这次没选出流水线，CI 证据一律不算。
   * 不给（undefined）= 不按流水线核（取证后即时判定、check_status 等不经门的地方）。其他来源不受影响。
   */
  ciTestedSha?: string | null;
  /**
   * Codex 审核 r5 H2：本次合入门选中的流水线 id。给了（含 null）时，source = ci 的证据还要来自这条流水线（证据 facts.pipeline_id，
   * 缺时按 job_ref `ci:pipeline/<id>/…` 解析）才算数——重跑得到新流水线、受测 SHA 不变时，旧流水线的证据不算。
   * null = 这次没选出流水线；不给 = 不核流水线 id。与 ciTestedSha 一起给。
   */
  ciPipelineId?: number | null;
}

/** CI 证据来自哪条流水线：facts.pipeline_id 优先，没有时解析 job_ref（ci:pipeline/<id>[/job/<id>]）；都没有 = null */
export function ciEvidencePipelineId(row: { facts?: unknown; job_ref?: unknown }): number | null {
  const f = (row.facts ?? {}) as Record<string, unknown>;
  const n = Number(f.pipeline_id);
  if (f.pipeline_id !== undefined && f.pipeline_id !== null && Number.isInteger(n) && n > 0) return n;
  const m = /^ci:pipeline\/(\d+)(?:\/|$)/.exec(String(row.job_ref ?? ""));
  return m ? Number(m[1]) : null;
}

export interface CheckVerdict {
  check_id: string;
  code: string;
  name: string;
  category: CheckCategory;
  run_when: string;
  state: VerdictState;
  subject_kind: VerdictSubjectKind;
  subject_ref: string | null;
  /** 依据（算数的证据；复用来的也在内） */
  evidence_ids: string[];
  /** 只作参考的自述证据 */
  reference_ids: string[];
  reused: boolean;
  reason: string;
  hint: string;
}

const RANK: Record<EvidenceLevel, number> = { self_report: 0, runner: 1, sealed: 2, independent: 3 };
/** 真机 / 冒烟 / 回归场景类：工具封存即算数（W2-D4）。架构检查不在内：它没有封存来源，证据走本机 runner（带 run 才算数）或将来的 CI 作业（独立） */
const SEALED_OK = new Set<CheckCategory>(["iphone", "android", "local_smoke", "regression"]);

export function countsFor(check: Pick<CheckRow, "category" | "required_level" | "criteria">, level: EvidenceLevel): boolean {
  if (level === "self_report") return false;
  // R-D3：本机 runner 证据只对登记了执行命令的检查项算数（不论 required_level）；别的检查项上只作参考
  if (level === "runner") return hasRunSpec(check);
  return RANK[level] >= RANK[check.required_level] || SEALED_OK.has(check.category);
}

const MISSING_HINT: Record<CheckCategory, string> = {
  unit: "推测试与修复建 MR 后，调 evidence_fetch(source=ci, mr_iid) 让 GIX 取 CI 报告",
  local_smoke: "跑 L3 冒烟（l3-report/v1）后调 evidence_fetch(source=local_smoke, check, path)",
  iphone: "先 verify_register 登记包指纹与断言，再驱动 Remote 跑，跑完把 debugId / runId 交给 evidence_fetch(source=remote)",
  android: "先 verify_register 登记包指纹与断言，再驱动 Remote 跑，跑完把 debugId / runId 交给 evidence_fetch(source=remote)",
  manual: "请人勾选：人用 CLI / 客户端，或在对话里明确确认后智能体调 evidence_fetch(source=manual, quote=人的原话)",
  regression: "按回归场景跑 Remote（先 verify_register）或 L3 冒烟，再调 evidence_fetch 交出作业号 / 报告路径",
  architecture: "给这条架构检查登记执行命令（checks_upsert 带 run：setup 放 arch gate --preflight，commands 放 arch gate --base <目标分支> --tap <文件> --schema 1，见 gix-claim 的 checks.md），再调 check_run",
};

const RUNNER_HINT = "这条检查项登记了执行命令：调 check_run 让 GIX 在本机 runner 里按 MR 头提交跑（你不用自己跑、也不用转述结果）";

function hintOf(state: VerdictState, check: CheckRow, reason: string): string {
  switch (state) {
    case "pass":
      return "";
    case "missing":
      return hasRunSpec(check) ? RUNNER_HINT : MISSING_HINT[check.category];
    case "fail":
      return "证据显示不通过：修复后重新取证（同一判据、同一被测对象）";
    case "incomplete":
      return `补齐后重新取证：${reason}`;
    case "env_error":
      return "环境异常，不算不通过：环境恢复后重跑，再让 GIX 取证";
    case "conflict":
      return "登记的判据被改了：按 verify_register 登记的断言原样重跑";
  }
}

const mapOutcome = (e: Evidence): VerdictState => {
  if (typeof e.facts.conflict === "string" && e.facts.conflict) return "conflict";
  return e.outcome === "pass" ? "pass" : e.outcome === "fail" ? "fail" : e.outcome === "env_error" ? "env_error" : "incomplete";
};

/** 测试指纹（G5）：该检查项在这个提交上最近一次观测到的指纹 */
export async function observedTestFp(q: Queryable, checkId: string, headSha: string): Promise<string | null> {
  const r = await q.query(
    `select facts->>'test_fingerprint' as fp from evidence where check_id = $1 and commit_sha = $2 and facts ? 'test_fingerprint' order by fetched_at desc limit 1`,
    [checkId, headSha],
  );
  return r.rows[0]?.fp ?? null;
}

/** 有结论的证据：通过 / 不通过 / 冲突 */
const decisive = (e: Evidence | undefined): e is Evidence =>
  !!e && (e.outcome === "pass" || e.outcome === "fail" || (typeof e.facts.conflict === "string" && !!e.facts.conflict));

/**
 * R-D3：本机 runner 低于其他算数来源——其他来源最新一条有结论就用它；没有（没证据 / 只有不完整、环境异常）时用 runner 最新一条有结论的；
 * 都没有结论取最新一条。列表按时间倒序。
 */
export function pickEvidence(list: Evidence[]): Evidence {
  const strong = list.filter((e) => e.level !== "runner");
  const weak = list.filter((e) => e.level === "runner");
  if (decisive(strong[0])) return strong[0];
  if (decisive(weak[0])) return weak[0];
  return list[0]!;
}

export async function judgeCheck(q: Queryable, check: CheckRow, subj: Subject, opts: { currentTestFp?: string | null } = {}): Promise<CheckVerdict> {
  const kind = subjectKindOf(check);
  const ref = kind === "commit" ? subj.headSha : subj.packageFp;
  const base = { check_id: check.id, code: check.code, name: check.name, category: check.category, run_when: check.run_when, subject_kind: kind, subject_ref: ref };
  const out = (state: VerdictState, reason: string, ids: string[] = [], refs: string[] = [], reused = false): CheckVerdict => ({
    ...base,
    state,
    evidence_ids: ids,
    reference_ids: refs,
    reused,
    reason,
    hint: hintOf(state, check, reason),
  });

  if (!ref) return out("missing", kind === "commit" ? "不知道 MR 头提交：先汇报 MR" : "没有被测包指纹：先 verify_register 登记被测包");

  // K1（X11）：测试文件在首次红后被改不再判冲突，只在审阅页提示（opts.currentTestFp 保留入参兼容，不再使用）
  void opts;

  // F1-4：只认按当前判据取的证据（判据哈希 = 当前检查项判据），判据一改旧证据就不算
  const crit = criteriaHashOf(check);
  // r4 H2：门判时 CI 证据要对上本次选中流水线的受测 SHA（目标分支推进使合并结果从 M1 变 M2，M1 上的证据不算）
  const ciWant = subj.ciTestedSha === undefined ? undefined : subj.ciTestedSha === null ? null : subj.ciTestedSha.toLowerCase();
  // r5 H2：还要来自本次选中的那条流水线（重跑 = 新流水线 id、受测 SHA 不变，旧流水线的证据不算）
  const plWant = subj.ciPipelineId;
  const ciOff: Array<{ tested: string | null; pipeline: number | null; why: "sha" | "pipeline" }> = [];
  const ciMatches = (row: Record<string, unknown>): boolean => {
    if (row.source !== "ci" || (ciWant === undefined && plWant === undefined)) return true;
    const tested = String(row.tested_sha ?? row.commit_sha ?? "").toLowerCase() || null;
    const pipeline = ciEvidencePipelineId(row);
    if (ciWant !== undefined && (ciWant === null || tested !== ciWant)) {
      ciOff.push({ tested, pipeline, why: "sha" });
      return false;
    }
    if (plWant !== undefined && (plWant === null || pipeline !== plWant)) {
      ciOff.push({ tested, pipeline, why: "pipeline" });
      return false;
    }
    return true;
  };
  const own = (
    await q.query(
      `select * from evidence where check_id = $1 and ${kind === "commit" ? "commit_sha" : "subject_fingerprint"} = $2 and criteria_hash = $3 order by fetched_at desc, id desc`,
      [check.id, ref, crit],
    )
  ).rows
    .filter(ciMatches)
    .map((r) => Evidence.parse(r));
  const refs = own.filter((e) => !countsFor(check, e.level)).map((e) => e.id);
  let counting = own.filter((e) => countsFor(check, e.level));
  let reused = false;

  if (counting.length === 0) {
    // G6 复用：同一被测对象 + 同判据 + 同类检查项的「通过 / 确定不通过」
    const r = await q.query(
      `select e.* from evidence e join "check" c on c.id = e.check_id
        where e.check_id <> $1 and c.category = $2 and e.outcome in ('pass','fail') and e.level <> 'self_report'
          and e.${kind === "commit" ? "commit_sha" : "subject_fingerprint"} = $3 and e.criteria_hash = $4
        order by e.fetched_at desc limit 5`,
      [check.id, check.category, ref, crit],
    );
    counting = r.rows.filter(ciMatches).map((x) => Evidence.parse(x)).filter((e) => countsFor(check, e.level));
    reused = counting.length > 0;
  }

  if (counting.length === 0) {
    if (ciOff.length) {
      const o0 = ciOff[0]!;
      const was = o0.tested ? `测的是 ${o0.tested.slice(0, 8)}` : "没记受测提交";
      const from = o0.pipeline ? `来自流水线 #${o0.pipeline}` : "没记来自哪条流水线";
      return out(
        "missing",
        ciWant === null || plWant === null
          ? `这次门判没选出 MR 流水线，CI 证据（${ciOff.length} 条）对不上，不算数`
          : o0.why === "sha"
            ? `CI 证据（${ciOff.length} 条）${was}，不是本次门判选中流水线的受测提交 ${ciWant!.slice(0, 8)}（目标分支推进 / 流水线换了），要按这条流水线重新取证`
            : `CI 证据（${ciOff.length} 条）${from}，不是本次门判选中的流水线 #${plWant}（流水线重跑 / 换了，受测提交相同也不算），要按这条流水线重新取证`,
        [],
        refs,
      );
    }
    return out("missing", refs.length ? `只有自述（${refs.length} 条），不算数` : "还没有证据", [], refs);
  }

  const latest = pickEvidence(counting);
  let state = mapOutcome(latest);
  let reason = String(latest.facts.reason ?? "") || `${latest.source} 证据：${latest.outcome}`;
  if (typeof latest.facts.conflict === "string" && latest.facts.conflict) reason = latest.facts.conflict;

  // F1-3：任务的包类证据必须声明构建提交（登记 commit / L3 sdkCommit），合入前项还必须等于 MR 头提交
  if (kind === "package" && check.task_id && state !== "conflict" && state !== "incomplete") {
    if (!latest.commit_sha) {
      state = "incomplete";
      reason = "证据没声明被测包的构建提交（登记要带 commit；L3 报告要有 sdk.sdkCommit），核不了验的是不是这一版";
    } else if (check.run_when === "pre_merge" && !subj.headSha) {
      state = "incomplete";
      reason = "不知道 MR 头提交，核不了被测包是不是这一版：先汇报合入请求";
    } else if (check.run_when === "pre_merge" && latest.commit_sha !== subj.headSha) {
      state = "incomplete";
      reason = `被测包是从提交 ${latest.commit_sha.slice(0, 8)} 构建的，不是 MR 头提交 ${subj.headSha!.slice(0, 8)}`;
    }
  }
  // 改前红（G5）：要求改前红的单测，没有锁定记录 → 证据不完整
  if (state === "pass" && check.needs_red_first && check.category === "unit" && !check.test_fingerprint) {
    state = "incomplete";
    reason = "缺改前红记录：这条单测要求先在 CI 上红在断言上（先推测试再推修复）";
  }
  return out(state, reason, [latest.id], refs, reused);
}

/** 检查项判据哈希（复用键之一） */
export const criteriaHashOf = (check: Pick<CheckRow, "criteria">): string => stableHash(check.criteria);
/** 登记的判据（Remote 断言 + 次数下限） */
export const regCriteria = (expect: unknown): unknown => {
  const e = (expect ?? {}) as Record<string, unknown>;
  return { assertions: e.assertions ?? [], min_runs: e.min_runs ?? 1 };
};

export async function persistVerdict(w: WriteScope, v: CheckVerdict, at: Date): Promise<void> {
  if (!v.subject_ref) return;
  await w.tx.query(`insert into verdict(check_id, subject_kind, subject_ref, state, evidence_ids, reason, decided_at) values ($1,$2,$3,$4,$5,$6,$7)`, [
    v.check_id,
    v.subject_kind,
    v.subject_ref,
    v.state,
    v.evidence_ids,
    v.reason,
    at.toISOString(),
  ]);
}

/** 本任务最新登记的 MR（task_mr，W1 汇报时写） */
export async function latestTaskMr(q: Queryable, taskId: string): Promise<{ mr_iid: number; head_sha: string | null } | null> {
  const r = await q.query(`select mr_iid, head_sha from task_mr where task_id = $1 order by updated_at desc, mr_iid desc limit 1`, [taskId]);
  return r.rows[0] ?? null;
}

/** 本任务最近登记的包指纹（verify_register） */
export async function latestPackageFp(q: Queryable, taskId: string): Promise<string | null> {
  const r = await q.query(
    `select vr.subject_fingerprint from verify_registration vr join "check" c on c.id = vr.check_id where c.task_id = $1 order by vr.created_at desc limit 1`,
    [taskId],
  );
  if (r.rows[0]) return r.rows[0].subject_fingerprint;
  const e = await q.query(
    `select e.subject_fingerprint from evidence e join "check" c on c.id = e.check_id where c.task_id = $1 and e.subject_fingerprint is not null and e.source in ('remote','local_smoke') order by e.fetched_at desc limit 1`,
    [taskId],
  );
  return e.rows[0]?.subject_fingerprint ?? null;
}

/** 确定判定对象：头提交（给的 > MR 实时 > task_mr 记的）、包指纹（给的 > 最近登记 > 最近包证据） */
export async function resolveSubject(
  deps: ServiceDeps,
  project: Project,
  task: Task,
  o: { mr_iid?: number; head_sha?: string; package_fingerprint?: string },
): Promise<Subject & { mr_iid: number | null }> {
  let mrIid = o.mr_iid ?? null;
  let head = o.head_sha ?? null;
  if (!mrIid) {
    const m = await latestTaskMr(deps.db, task.id);
    mrIid = m?.mr_iid ?? null;
    if (!head) head = m?.head_sha ?? null;
  }
  if (!o.head_sha && mrIid) {
    // R-D12：GitLab 不通时不卡死，用 task_mr 记下的头提交（check_status 只读，不做本机存在核对）
    try {
      const mr = await forgeOf(deps, project).getMr(project.gitlab_path, mrIid);
      if (mr) head = mr.sha;
    } catch (e) {
      if (!(e instanceof PortError)) throw e;
    }
  }
  const packageFp = o.package_fingerprint ?? (await latestPackageFp(deps.db, task.id));
  return { headSha: head, packageFp, mr_iid: mrIid };
}
