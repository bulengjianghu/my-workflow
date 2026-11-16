import type { EvidenceOutcome } from "../../domain/enums.ts";
import type { GlJob, GlPipeline } from "../../ports/gitlab.ts";
import { matchCases, parseJunit, parseTestRef, type FailureKind, type JunitCase } from "./junit.ts";

/** job 失败原因属于这些 → 环境异常（调研 §1.5 表） */
export const ENV_FAILURE_REASONS = new Set([
  "runner_system_failure",
  "stuck_or_timeout_failure",
  "job_execution_timeout",
  "api_failure",
  "scheduler_failure",
  "data_integrity_failure",
  "unmet_prerequisites",
  "archived_failure",
  "runner_unsupported",
  "missing_dependency_failure",
]);
const UNFINISHED = new Set(["created", "pending", "running", "waiting_for_resource", "preparing", "scheduled", "manual", "waiting_for_callback"]);

export interface CiPipelineJudge {
  /** 流水线 / job 层的结论；null = 往下看用例 */
  outcome: EvidenceOutcome | null;
  reason: string;
  job: GlJob | null;
}

/** 流水线与 job 层（先外后内）。 */
export function judgePipeline(pipeline: GlPipeline, jobs: GlJob[], jobName: string): CiPipelineJudge {
  if (pipeline.yaml_errors) return { outcome: "env_error", reason: `流水线配置错：${pipeline.yaml_errors.slice(0, 200)}`, job: null };
  if (jobs.length === 0) return { outcome: "env_error", reason: `流水线 ${pipeline.id} 没有任何 job`, job: null };
  const job = jobs.filter((j) => j.name === jobName).sort((a, b) => b.id - a.id)[0] ?? null;
  if (!job) return { outcome: "incomplete", reason: `流水线 ${pipeline.id} 里没有 ${jobName} job`, job: null };
  if (UNFINISHED.has(job.status)) return { outcome: "incomplete", reason: `job ${job.id} 还没跑完（${job.status}）`, job };
  if (job.status === "canceled" || job.status === "skipped") return { outcome: "env_error", reason: `job ${job.id} 被${job.status === "canceled" ? "取消" : "跳过"}`, job };
  if (job.status === "failed" && job.failure_reason && ENV_FAILURE_REASONS.has(job.failure_reason))
    return { outcome: "env_error", reason: `job ${job.id} 环境失败（${job.failure_reason}）`, job };
  return { outcome: null, reason: "", job };
}

export interface CiCaseResult {
  ref: string;
  found: number;
  status: "passed" | "failed" | "skipped" | "missing";
  failureKind?: FailureKind;
  message?: string;
}

export interface CiCheckJudge {
  outcome: EvidenceOutcome;
  reason: string;
  cases: CiCaseResult[];
  /** 判据里的用例有红在断言上的（G5：可锁测试指纹） */
  redOnAssertion: boolean;
  /** 判据涉及的测试文件（测试指纹按这些文件算） */
  files: string[];
}

/** 用例层：判据列出的每个用例都找到且通过 → 通过；断言红 / 运行时错 → 不通过；编译错、缺失、跳过 → 证据不完整。 */
export function judgeJunitForCheck(xml: string | null, job: GlJob, tests: string[]): CiCheckJudge {
  const files = [...new Set(tests.map((t) => parseTestRef(t).file))];
  if (xml === null) {
    const why = job.status === "failed" ? `job ${job.id} 失败（${job.failure_reason ?? "script_failure"}）且没有 junit 报告：多半是编译或依赖错，单测没跑起来` : `job ${job.id} 没有 junit 报告`;
    return { outcome: job.status === "failed" ? "env_error" : "incomplete", reason: why, cases: [], redOnAssertion: false, files };
  }
  const all: JunitCase[] = parseJunit(xml);
  if (all.length === 0) return { outcome: "env_error", reason: "junit 报告里 0 个用例", cases: [], redOnAssertion: false, files };
  if (tests.length === 0) return { outcome: "incomplete", reason: "检查项判据没列单测（criteria.tests），无法对上用例", cases: [], redOnAssertion: false, files };

  const cases: CiCaseResult[] = tests.map((ref) => {
    const hit = matchCases(all, ref);
    if (hit.length === 0) return { ref, found: 0, status: "missing" };
    const failed = hit.find((c) => c.status === "failed");
    if (failed) return { ref, found: hit.length, status: "failed", failureKind: failed.failure!.kind, message: failed.failure!.message };
    if (hit.every((c) => c.status === "skipped")) return { ref, found: hit.length, status: "skipped" };
    return { ref, found: hit.length, status: "passed" };
  });
  const redOnAssertion = cases.some((c) => c.failureKind === "assertion");
  const load = cases.filter((c) => c.failureKind === "load");
  const realRed = cases.filter((c) => c.status === "failed" && c.failureKind !== "load");
  const missing = cases.filter((c) => c.status === "missing" || c.status === "skipped");
  if (load.length) return { outcome: "incomplete", reason: `测试文件加载失败（编译错，不算红在判断条件上）：${load.map((c) => c.ref).join("、")}`, cases, redOnAssertion, files };
  if (realRed.length)
    return {
      outcome: "fail",
      reason: realRed.map((c) => `${c.ref} 红在${c.failureKind === "assertion" ? "断言" : "运行时错"}上：${c.message ?? ""}`.slice(0, 300)).join("；"),
      cases,
      redOnAssertion,
      files,
    };
  if (missing.length) return { outcome: "incomplete", reason: `junit 里找不到或被跳过：${missing.map((c) => c.ref).join("、")}`, cases, redOnAssertion, files };
  return { outcome: "pass", reason: `${cases.length} 条单测全部通过`, cases, redOnAssertion, files };
}
