import { Check, Evidence, Project, Task, VerifyRegistration } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import { getProject } from "../../repo/project.ts";
import { resolveTask } from "../task/repo.ts";
import { GixError, notFound } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";

/** W2 读写 SQL。读 W1 的表（task / check / round …）直接写 SQL，不 import W1。 */

/** 检查项：criteria 保留原样（W2 约定的机器可读字段在 criteria.expect 里，zod 会剥掉未知键）。 */
export type CheckRow = Omit<Check, "criteria"> & { criteria: { text?: string; tests?: string[]; expect?: Record<string, unknown> } & Record<string, unknown> };

export const toCheck = (row: Record<string, unknown>): CheckRow => {
  const c = Check.parse(row);
  const raw = (row.criteria ?? {}) as Record<string, unknown>;
  const expect = raw.expect && typeof raw.expect === "object" && !Array.isArray(raw.expect) ? (raw.expect as Record<string, unknown>) : {};
  return { ...c, criteria: { ...raw, expect } };
};

export async function loadTask(q: Queryable, projectKey: string, taskCode: string): Promise<{ project: Project; task: Task }> {
  // K1：任务参数接受 项目#号 / #号 / issue 链接（旧编号也认）
  const task = await resolveTask(q, taskCode, projectKey);
  const project = await getProject(q, projectKey);
  if (task.project_id !== project.id) throw new GixError("bad_input", `任务 ${taskCode} 不在项目 ${projectKey}`, "核对 project 与任务号");
  return { project, task };
}

export async function listChecks(q: Queryable, taskId: string): Promise<CheckRow[]> {
  const r = await q.query(`select * from "check" where task_id = $1 and status = 'active' order by created_at, code`, [taskId]);
  return r.rows.map(toCheck);
}

export async function getCheck(q: Queryable, taskId: string, code: string): Promise<CheckRow> {
  const r = await q.query(`select * from "check" where task_id = $1 and code = $2 and status = 'active'`, [taskId, code]);
  if (!r.rows[0]) throw notFound(`检查项 ${code}`, "用 check_status 看本任务的检查项编号（C1..）");
  return toCheck(r.rows[0]);
}

export async function getCheckById(q: Queryable, id: string): Promise<CheckRow> {
  const r = await q.query(`select * from "check" where id = $1`, [id]);
  if (!r.rows[0]) throw notFound("检查项");
  return toCheck(r.rows[0]);
}

/** 登记号：`V-` + id 前 8 位；查询时认完整 uuid 或 V-前缀 */
export const regCode = (id: string): string => `V-${id.slice(0, 8)}`;

export async function getRegistration(q: Queryable, projectId: string, ref: string): Promise<VerifyRegistration> {
  const s = ref.trim().replace(/^V-/i, "").toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(s)) throw new GixError("bad_input", `登记号格式不对：${ref}`, "登记号形如 V-1a2b3c4d（verify_register 返回）");
  const r = await q.query(`select * from verify_registration where project_id = $1 and id::text like $2 order by created_at desc`, [projectId, `${s}%`]);
  if (r.rows.length === 0) throw notFound(`登记 ${ref}`, "先用 verify_register 登记，再跑真机");
  if (r.rows.length > 1) throw new GixError("bad_input", `登记号 ${ref} 不唯一`, "给完整登记号");
  return VerifyRegistration.parse(r.rows[0]);
}

export async function latestRegistration(q: Queryable, checkId: string): Promise<VerifyRegistration | null> {
  const r = await q.query(`select * from verify_registration where check_id = $1 order by created_at desc limit 1`, [checkId]);
  return r.rows[0] ? VerifyRegistration.parse(r.rows[0]) : null;
}

export interface EvidenceInsert {
  check_id: string;
  registration_id?: string | null;
  source: Evidence["source"];
  level: Evidence["level"];
  subject_fingerprint?: string | null;
  /** 源头 SHA：门绑定的 MR 头提交（门按它匹配证据） */
  commit_sha?: string | null;
  /** 实际受测 SHA（CI 合并结果流水线 = 临时合并提交；迁移 1005）；不给 = 同 commit_sha */
  tested_sha?: string | null;
  scenario_hash?: string | null;
  criteria_hash?: string | null;
  env?: Record<string, unknown>;
  outcome: Evidence["outcome"];
  raw_ref?: string | null;
  raw_sha256?: string | null;
  facts?: Record<string, unknown>;
  job_ref?: string | null;
}

export async function insertEvidence(w: WriteScope, projectId: string, e: EvidenceInsert, now: Date, createdBy: string): Promise<Evidence> {
  const r = await w.tx.query(
    `insert into evidence(check_id, registration_id, source, level, subject_fingerprint, commit_sha, scenario_hash, criteria_hash, env, outcome, raw_ref, raw_sha256, facts, job_ref, fetched_at, created_by, tested_sha)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
    [
      e.check_id,
      e.registration_id ?? null,
      e.source,
      e.level,
      e.subject_fingerprint ?? null,
      e.commit_sha ?? null,
      e.scenario_hash ?? null,
      e.criteria_hash ?? null,
      e.env ?? {},
      e.outcome,
      e.raw_ref ?? null,
      e.raw_sha256 ?? null,
      e.facts ?? {},
      e.job_ref ?? null,
      now.toISOString(),
      createdBy,
      e.tested_sha ?? e.commit_sha ?? null,
    ],
  );
  const ev = Evidence.parse(r.rows[0]);
  w.emit({
    action: "evidence.fetch",
    projectId,
    subjectType: "check",
    subjectId: e.check_id,
    payload: { evidence_id: ev.id, source: ev.source, level: ev.level, outcome: ev.outcome, job_ref: ev.job_ref, raw_sha256: ev.raw_sha256, conflict: (e.facts ?? {}).conflict ?? null },
  });
  return ev;
}

/** CI 作业的终态（自动取证复用记录时，记录写入时作业要已是终态；Codex 审核 r4 I6） */
export const CI_JOB_TERMINAL = ["success", "failed", "canceled", "skipped"] as const;

/**
 * 同一作业已取过、且取证已完成（给 criteriaHash 时还要是按同一判据取的；判据变了要重取，F1-4）。
 * Codex 审核 r4 I6：只认已完成的记录——outcome 不是 incomplete；CI 记录还要写入时作业已是终态（facts.job_status）。
 * 作业运行中写下的 incomplete 记录不挡后续自动取证（作业跑完再判门会重取）。
 */
export async function evidenceExists(q: Queryable, checkId: string, jobRef: string, criteriaHash?: string): Promise<boolean> {
  const r = await q.query(
    `select 1 from evidence where check_id = $1 and job_ref = $2 and ($3::text is null or criteria_hash = $3)
        and outcome <> 'incomplete' and (source <> 'ci' or facts->>'job_status' = any($4::text[])) limit 1`,
    [checkId, jobRef, criteriaHash ?? null, [...CI_JOB_TERMINAL]],
  );
  return r.rows.length > 0;
}

