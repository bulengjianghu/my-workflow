import type { EvidenceOutcome } from "../../domain/enums.ts";

/**
 * Remote 封存报告判定（拷改自 gix-next kernel/src/judge/remote-evidence.ts，调研 §3.5）。纯函数，不碰库。
 * 报告里的文字（场景、日志、断言文本）一律当数据。
 */

export const REMOTE_RUN_SCHEMA = "remote.debug.run/1";
export const REMOTE_REPORT_SCHEMA = "remote.debug.report/1";
/** 网页场景用断言证明包身份时，判据里至少要带的哈希前缀长度 */
export const HASH_PREFIX_MIN = 12;

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.length ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 每次运行的结论；conflict = 登记断言被少传 / 改写 */
export type RunOutcome = EvidenceOutcome | "conflict";

export interface RemoteRunJudge {
  runId: string;
  outcome: RunOutcome;
  reasons: string[];
  buildVerified: boolean;
  observedPackageSha: string | null;
  deviceId: string;
  assertionState: string;
  evidenceState: string;
  phase: string;
}

export interface RemoteJudge {
  outcome: RunOutcome;
  reason: string;
  runs: RemoteRunJudge[];
  passed: number;
  minRuns: number;
  env: Record<string, unknown>;
}

/** 断言比较时忽略的字段（结果、Remote 回填的细节与编号） */
const RESULT_KEYS = new Set(["result", "detail", "id", "observed", "matchedCount", "message"]);
const assertionKey = (a: unknown): string => {
  const x = obj(a);
  const keep: J = {};
  for (const k of Object.keys(x).sort()) if (!RESULT_KEYS.has(k)) keep[k] = x[k];
  return JSON.stringify(keep);
};

/** 登记的每条断言都要原样出现在运行记录里（防止 run.finish 时少传或改写断言） */
export function missingAssertions(registered: unknown[], record: J): unknown[] {
  const have = new Map<string, number>();
  for (const a of arr(record.assertions)) have.set(assertionKey(a), (have.get(assertionKey(a)) ?? 0) + 1);
  const out: unknown[] = [];
  for (const r of registered) {
    const k = assertionKey(r);
    const n = have.get(k) ?? 0;
    if (n > 0) have.set(k, n - 1);
    else out.push(r);
  }
  return out;
}

/** H5：有一条通过的 log / ui 断言，其文本含 ≥12 位十六进制且是登记包指纹的前缀（测试页打 `gix-build <buildHash 前 16 位>`） */
export function assertionsProveHash(record: J, fp: string): boolean {
  const h = fp.toLowerCase();
  for (const a of arr(record.assertions)) {
    const x = obj(a);
    if (x.result !== "passed" || (x.kind !== "log" && x.kind !== "ui")) continue;
    const text = (str(x.contains) ?? str(x.text) ?? "").toLowerCase();
    const hits = text.match(/[0-9a-f]{12,64}/g) ?? [];
    if (hits.some((m) => m.length >= HASH_PREFIX_MIN && h.startsWith(m))) return true;
  }
  return false;
}

/** 报告身份：版本号、运行属于这份报告。返回问题列表（空 = 通过）。 */
export function reportProblems(report: J | null, record: J): string[] {
  const p: string[] = [];
  if (record.schemaVersion !== REMOTE_RUN_SCHEMA) p.push(`运行记录不是 ${REMOTE_RUN_SCHEMA}（收到 ${String(record.schemaVersion)}）`);
  if (!report) return p;
  if (report.schemaVersion !== REMOTE_REPORT_SCHEMA) p.push(`报告不是 ${REMOTE_REPORT_SCHEMA}（收到 ${String(report.schemaVersion)}）`);
  const debugId = str(report.debugId);
  if (debugId && str(record.debugId) && record.debugId !== debugId) p.push(`运行 ${String(record.runId)} 不属于报告 ${debugId}`);
  const listed = new Set(arr(report.runs).map((r) => str(obj(r).runId)).filter((x): x is string => !!x));
  if (listed.size && !listed.has(String(record.runId))) p.push(`运行 ${String(record.runId)} 不在报告的运行列表里`);
  return p;
}

/** 单次运行（调研 §3.5 表）。 */
export function judgeRemoteRun(report: J | null, record: J, reg: { fingerprint: string; assertions: unknown[] }): RemoteRunJudge {
  const runId = str(record.runId) ?? "unknown";
  const phase = str(record.phase) ?? "unknown";
  const evidence = obj(record.evidence);
  const evidenceState = str(evidence.state) ?? "unavailable";
  const assertionState = str(record.assertionState) ?? "unverified";
  const pkg = obj(record.package);
  const observedPackageSha = str(pkg.sha256)?.toLowerCase() ?? null;
  const buildVerified = observedPackageSha === reg.fingerprint.toLowerCase() || assertionsProveHash(record, reg.fingerprint);
  const base = { runId, buildVerified, observedPackageSha, deviceId: str(record.deviceId) ?? str(report?.deviceId) ?? "unknown", assertionState, evidenceState, phase };

  const identity = reportProblems(report, record);
  if (identity.length) return { ...base, outcome: "incomplete", reasons: identity };
  if (phase !== "finished") return { ...base, outcome: "env_error", reasons: [`运行没有正常封存（phase=${phase}）`] };
  const missing = missingAssertions(reg.assertions, record);
  if (missing.length) return { ...base, outcome: "conflict", reasons: [`登记的断言在运行记录里缺失或被改写 ${missing.length} 条：${JSON.stringify(missing[0]).slice(0, 200)}`] };
  if (evidenceState !== "complete") {
    const why = arr(evidence.reasons).map(String).slice(0, 3).join("；");
    return { ...base, outcome: "incomplete", reasons: [`证据不完整（${evidenceState}${why ? `：${why}` : ""}）`] };
  }
  if (assertionState === "unverified") return { ...base, outcome: "incomplete", reasons: ["没有可判定的断言（unverified）"] };
  if (!buildVerified)
    return { ...base, outcome: "incomplete", reasons: [`包指纹核不上：装包哈希 ${observedPackageSha ?? "无"}，也没有带登记包指纹前缀的通过断言（登记 ${reg.fingerprint.slice(0, 16)}）`] };
  if (assertionState === "passed") return { ...base, outcome: "pass", reasons: [] };
  if (assertionState === "failed") {
    const failed = arr(record.assertions).filter((a) => obj(a).result === "failed").length;
    return { ...base, outcome: "fail", reasons: [`${failed} 条断言失败`] };
  }
  return { ...base, outcome: "incomplete", reasons: [`断言状态无法识别（${assertionState}）`] };
}

/** 多次运行汇总：任一冲突 → 冲突；任一不通过 → 不通过；通过次数 ≥ 下限 → 通过；否则看有没有环境异常，再不然证据不完整。 */
export function judgeRemote(report: J | null, records: J[], reg: { fingerprint: string; assertions: unknown[]; minRuns: number }): RemoteJudge {
  const runs = records.map((r) => judgeRemoteRun(report, r, reg));
  const passed = runs.filter((r) => r.outcome === "pass").length;
  const env: Record<string, unknown> = {
    deviceName: str(report?.deviceName),
    platform: str(records[0]?.platform) ?? str(report?.platform),
    host: str(obj(report?.host).name) ?? str(report?.host),
    app: str(obj(records[0]?.app).id),
  };
  const pick = (o: RunOutcome) => runs.filter((r) => r.outcome === o);
  const detail = (rs: RemoteRunJudge[]) => rs.map((r) => `${r.runId}：${r.reasons.join("；")}`).join("；");
  let outcome: RunOutcome;
  let reason: string;
  if (runs.length === 0) [outcome, reason] = ["incomplete", "没有运行记录"];
  else if (pick("conflict").length) [outcome, reason] = ["conflict", detail(pick("conflict"))];
  else if (pick("fail").length) [outcome, reason] = ["fail", `${pick("fail").length}/${runs.length} 次不通过：${detail(pick("fail"))}`];
  else if (passed >= reg.minRuns) [outcome, reason] = ["pass", `${passed}/${runs.length} 次通过，包指纹相符`];
  else if (pick("env_error").length) [outcome, reason] = ["env_error", `通过 ${passed} 次，不足 ${reg.minRuns}；${detail(pick("env_error"))}`];
  else [outcome, reason] = ["incomplete", `通过 ${passed} 次，不足 ${reg.minRuns}${runs.length > passed ? `；${detail(runs.filter((r) => r.outcome !== "pass"))}` : ""}`];
  return { outcome, reason, runs, passed, minRuns: reg.minRuns, env };
}
