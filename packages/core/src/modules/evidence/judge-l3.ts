import type { EvidenceOutcome } from "../../domain/enums.ts";
import { buildHashOf, stableHash } from "./hash.ts";

/**
 * 本机冒烟 L3（`l3-report/v1`）判定（调研 §4.1 / §4.3，决策 M-3）。纯函数。
 * 不读 owner.conclusion 当结论（那是执行器签的人名结论），只从 cases[] 自己判。
 */

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length ? v : null);

export const L3_SCHEMA = "l3-report/v1";
const REQUIRED = ["runId", "sdk", "demo", "cases", "stats", "environment", "owner"];

export interface L3Judge {
  outcome: EvidenceOutcome;
  reason: string;
  /** buildHash(sdk.artifacts)；算不出为 null */
  buildHash: string | null;
  sdkCommit: string | null;
  /** 判据用例的 revision 合成的场景哈希（复用键） */
  scenarioHash: string | null;
  cases: Array<{ caseId: string; status: string; reason?: string }>;
  env: Record<string, unknown>;
}

export function judgeL3(json: unknown, opts: { caseIds: string[]; expectedFingerprint: string | null; requireDevice: boolean }): L3Judge {
  const r = obj(json);
  const empty = { buildHash: null, sdkCommit: null, scenarioHash: null, cases: [], env: {} };
  if (!json || typeof json !== "object") return { ...empty, outcome: "env_error", reason: "冒烟报告不是 JSON 对象" };
  if (r.schema !== L3_SCHEMA) return { ...empty, outcome: "env_error", reason: `冒烟报告 schema 不是 ${L3_SCHEMA}（收到 ${JSON.stringify(r.schema)}）；L2 / release 冒烟目前只算自述（决策 M-3）` };
  const lack = REQUIRED.filter((k) => !(k in r));
  if (lack.length) return { ...empty, outcome: "env_error", reason: `冒烟报告缺字段：${lack.join("、")}` };

  const sdk = obj(r.sdk);
  const artifacts = arr(sdk.artifacts)
    .map((a) => ({ path: str(obj(a).path), sha256: str(obj(a).sha256) }))
    .filter((a): a is { path: string; sha256: string } => !!a.path && !!a.sha256);
  const buildHash = artifacts.length ? buildHashOf(artifacts) : null;
  const environment = obj(r.environment);
  const demo = obj(r.demo);
  const env = {
    environmentClass: str(environment.environmentClass),
    browser: str(environment.browser),
    os: str(environment.os),
    driver: str(environment.driver),
    demoCommit: str(demo.commit),
    demoDirty: demo.dirty === true,
    manifestDigest: str(sdk.manifestDigest),
  };
  const all = arr(r.cases).map(obj);
  const wanted = opts.caseIds.length ? opts.caseIds : all.map((c) => String(c.caseId));
  const picked = wanted.map((id) => {
    const c = all.find((x) => x.caseId === id);
    return c ? { caseId: id, status: String(c.status), revision: str(c.revision), reason: str(obj(c.failure).reason) ?? undefined } : { caseId: id, status: "missing", revision: null };
  });
  const scenarioHash = stableHash(picked.map((c) => [c.caseId, c.revision]));
  const cases = picked.map(({ caseId, status, reason }) => (reason ? { caseId, status, reason } : { caseId, status }));
  const base = { buildHash, sdkCommit: str(sdk.sdkCommit), scenarioHash, cases, env };

  if (!buildHash) return { ...base, outcome: "incomplete", reason: "报告没有 sdk.artifacts，算不出包指纹" };
  if (opts.expectedFingerprint && opts.expectedFingerprint.toLowerCase() !== buildHash)
    return { ...base, outcome: "incomplete", reason: `包不符：报告包指纹 ${buildHash.slice(0, 16)}，登记 ${opts.expectedFingerprint.slice(0, 16)}` };
  if (opts.requireDevice && env.environmentClass !== "device-matrix")
    return { ...base, outcome: "incomplete", reason: `判据要求真机，报告环境是 ${env.environmentClass ?? "未知"}` };

  const listedOnly = opts.caseIds.length > 0;
  const failed = cases.filter((c) => c.status === "failed");
  const bad = cases.filter((c) => (listedOnly ? c.status !== "passed" && c.status !== "failed" : c.status === "aborted" || c.status === "blocked" || c.status === "missing"));
  if (failed.length) return { ...base, outcome: "fail", reason: `${failed.length} 条不通过：${failed.slice(0, 3).map((c) => `${c.caseId}${c.reason ? `（${c.reason}）` : ""}`).join("；")}` };
  if (bad.length) return { ...base, outcome: "incomplete", reason: `${bad.length} 条没跑完或缺失：${bad.slice(0, 5).map((c) => `${c.caseId}=${c.status}`).join("、")}` };
  const passed = cases.filter((c) => c.status === "passed").length;
  if (passed === 0) return { ...base, outcome: "incomplete", reason: "没有通过的用例" };
  return { ...base, outcome: "pass", reason: `${passed} 条通过${cases.length > passed ? `（${cases.length - passed} 条跳过）` : ""}，包指纹相符` };
}
