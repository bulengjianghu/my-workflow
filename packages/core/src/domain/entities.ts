import { z } from "zod";
import * as E from "./enums.ts";

/**
 * 领域实体（库行的形状，字段名与表列一致，snake_case）。
 * 服务层读库后用这些 schema 校验 / 收窄；对外返回时可再挑字段。
 */

const Id = z.uuid();
const Ts = z.string(); // timestamptz 以 ISO 字符串进出（见 db/pool.ts）
const Nullable = <T extends z.ZodType>(t: T) => t.nullable();
/** actor 文本：human:<名> / agent:<会话 id> / system:<名> */
export const ActorText = z.string().regex(/^(human|agent|system):.+$/);

export const Project = z.object({
  id: Id,
  key: z.string(),
  name: z.string(),
  gitlab_path: z.string(),
  default_branch: z.string(),
  local_repo_path: Nullable(z.string()),
  created_at: Ts,
  updated_at: Ts,
});

export const Lead = z.object({
  id: Id,
  project_id: Id,
  no: z.number().int(),
  code: z.string(),
  kind: E.TaskKind,
  text: z.string(),
  source_type: E.LeadSourceType,
  source_ref: Nullable(z.string()),
  recorder: z.string(),
  decided: z.boolean(),
  status: E.LeadStatus,
  merged_into: Nullable(Id),
  duplicate_of: Nullable(Id),
  withdraw_reason: Nullable(z.string()),
  created_at: Ts,
  updated_at: Ts,
});

export const Task = z.object({
  id: Id,
  project_id: Id,
  no: z.number().int(),
  code: z.string(),
  kind: E.TaskKind,
  title: z.string(),
  tier: E.Tier,
  tier_source: E.TierSource,
  tier_reason: Nullable(z.string()),
  stage: E.Stage,
  sub_status: Nullable(E.DefectStep),
  parent_task_id: Nullable(Id),
  intake_skipped_reason: Nullable(z.string()),
  impact_paths: z.array(z.string()),
  severity: Nullable(E.Severity),
  created_by: z.string(),
  created_at: Ts,
  updated_at: Ts,
});

export const TaskIssue = z.object({ task_id: Id, role: E.IssueRole, issue_iid: z.number().int(), issue_url: Nullable(z.string()) });
export const TaskMr = z.object({
  project_id: Id,
  mr_iid: z.number().int(),
  task_id: Id,
  source_branch: Nullable(z.string()),
  head_sha: Nullable(z.string()),
  state: E.MrState,
  merged_at: Nullable(Ts),
  created_at: Ts,
  updated_at: Ts,
});

export const DefectStepRow = z.object({ id: Id, task_id: Id, step: E.DefectStep, body: z.record(z.string(), z.unknown()), created_by: z.string(), created_at: Ts });

export const PlanVersion = z.object({
  id: Id,
  task_id: Id,
  version: z.number().int(),
  body: z.string(),
  explain_path: Nullable(z.string()),
  impact_paths: z.array(z.string()),
  status: E.VersionStatus,
  locked_at: Nullable(Ts),
  locked_by: Nullable(z.string()),
  created_by: z.string(),
  created_at: Ts,
});

export const VerifyDesign = z.object({
  id: Id,
  task_id: Id,
  version: z.number().int(),
  explain_path: Nullable(z.string()),
  checks: z.array(z.unknown()),
  missing_by_rule: z.array(z.unknown()),
  status: E.VersionStatus,
  locked_at: Nullable(Ts),
  locked_by: Nullable(z.string()),
  created_by: z.string(),
  created_at: Ts,
});

/** 规则的「必须有」项：类别 + 可选回归场景编号 */
export const MustHave = z.object({ category: E.CheckCategory, scenario: z.string().optional() });

export const Rule = z.object({
  id: Id,
  project_id: Id,
  paths: z.array(z.string()),
  must_have: z.array(MustHave),
  run_when: E.RunWhen,
  tier: Nullable(E.Tier),
  reason: z.string(),
  source_kind: E.RuleSourceKind,
  source_card_id: Nullable(Id),
  status: E.RuleStatus,
  history: z.array(z.unknown()),
  created_by: z.string(),
  created_at: Ts,
  updated_at: Ts,
});

export const RegressionScenario = z.object({
  id: Id,
  project_id: Id,
  code: z.string(),
  name: z.string(),
  source_task_id: Nullable(Id),
  remote_scenario: z.unknown().nullable(),
  smoke_case: z.unknown().nullable(),
  status: E.RuleStatus,
  /** 改动历史（迁移 0102，F1-10） */
  history: z.array(z.unknown()).default([]),
  created_at: Ts,
});

/** 判据：文字 + 机器可读期望（如 Remote 的 expect、单测名列表） */
export const Criteria = z.object({
  text: z.string().optional(),
  expect: z.unknown().optional(),
  tests: z.array(z.string()).optional(),
});

export const Check = z.object({
  id: Id,
  task_id: Nullable(Id),
  release_id: Nullable(Id),
  verify_design_id: Nullable(Id),
  code: z.string(),
  name: z.string(),
  category: E.CheckCategory,
  scenario_id: Nullable(Id),
  run_when: E.RunWhen,
  required_level: E.RequiredLevel,
  criteria: Criteria,
  needs_red_first: z.boolean(),
  test_draft: Nullable(z.string()),
  from_rule_id: Nullable(Id),
  test_fingerprint: Nullable(z.string()),
  fingerprint_locked_at: Nullable(Ts),
  status: E.ActiveStatus,
  created_at: Ts,
  updated_at: Ts,
});

/** 卡上的拍板问题：建议不预选；唯一可预选的是立项卡档位题（preselected = 规则档） */
export const CardQuestion = z.object({
  id: z.string(),
  text: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  suggestion: z.object({ option: z.string(), reason: z.string() }).optional(),
  preselected: z.string().optional(),
});

export const Card = z.object({
  id: Id,
  project_id: Id,
  task_id: Nullable(Id),
  release_id: Nullable(Id),
  no: z.number().int(),
  code: z.string(),
  type: E.CardType,
  subject_type: E.CardSubjectType,
  subject_id: Nullable(z.string()),
  reason: E.CardReason,
  reason_text: Nullable(z.string()),
  title: z.string(),
  explain_url: Nullable(z.string()),
  questions: z.array(CardQuestion),
  missing_by_rule: z.array(z.unknown()),
  status: E.CardStatus,
  answers: z.record(z.string(), z.unknown()).nullable(),
  decided_by: Nullable(z.string()),
  decided_at: Nullable(Ts),
  via: Nullable(E.DecideVia),
  quote: Nullable(z.string()),
  created_by: z.string(),
  created_at: Ts,
});

/** 轮次汇报 */
export const RoundReport = z.object({
  mr_url: z.string().optional(),
  done: z.string().optional(),
  decisions: z.array(z.string()).optional(),
  remaining: z.string().optional(),
  evidence_refs: z.array(z.string()).optional(),
  log: z.string().optional(),
});

export const Round = z.object({
  id: Id,
  task_id: Nullable(Id),
  release_id: Nullable(Id),
  n: z.number().int(),
  kind: E.RoundKind,
  actor: z.string(),
  claimed_at: Ts,
  expires_at: Ts,
  renewed_at: Nullable(Ts),
  ended_at: Nullable(Ts),
  end_kind: Nullable(E.RoundEndKind),
  report: RoundReport.nullable(),
});

export const VerifyRegistration = z.object({
  id: Id,
  project_id: Id,
  check_id: Id,
  scenario: Nullable(z.string()),
  subject_fingerprint: z.string(),
  expect: z.unknown(),
  created_by: z.string(),
  created_at: Ts,
});

export const Evidence = z.object({
  id: Id,
  check_id: Id,
  registration_id: Nullable(Id),
  source: E.EvidenceSource,
  level: E.EvidenceLevel,
  subject_fingerprint: Nullable(z.string()),
  commit_sha: Nullable(z.string()),
  scenario_hash: Nullable(z.string()),
  criteria_hash: Nullable(z.string()),
  env: z.record(z.string(), z.unknown()),
  outcome: E.EvidenceOutcome,
  raw_ref: Nullable(z.string()),
  raw_sha256: Nullable(z.string()),
  facts: z.record(z.string(), z.unknown()),
  job_ref: Nullable(z.string()),
  fetched_at: Ts,
  created_by: z.string(),
});

export const Verdict = z.object({
  id: Id,
  check_id: Id,
  subject_kind: E.VerdictSubjectKind,
  subject_ref: z.string(),
  state: E.VerdictState,
  evidence_ids: z.array(Id),
  reason: Nullable(z.string()),
  decided_at: Ts,
});

export const ReviewFinding = z.object({
  id: Id,
  task_id: Id,
  round_id: Nullable(Id),
  text: z.string(),
  by_kind: E.FindingBy,
  by: z.string(),
  conclusion: E.FindingConclusion,
  conclusion_detail: Nullable(z.string()),
  fix_commit: Nullable(z.string()),
  lead_id: Nullable(Id),
  created_at: Ts,
  concluded_at: Nullable(Ts),
});

export const GateDecision = z.object({
  id: Id,
  project_id: Id,
  task_id: Nullable(Id),
  mr_iid: z.number().int(),
  head_sha: z.string(),
  package_fingerprint: Nullable(z.string()),
  result: E.GateResult,
  missing: z.array(z.unknown()),
  mr_note_id: Nullable(z.string()),
  created_by: z.string(),
  created_at: Ts,
});

export const Release = z.object({
  id: Id,
  project_id: Id,
  version: z.string(),
  candidate_fingerprint: Nullable(z.string()),
  status: E.ReleaseStatus,
  marked_by: Nullable(z.string()),
  marked_at: Nullable(Ts),
  created_by: z.string(),
  created_at: Ts,
  updated_at: Ts,
});

export const ReleaseWaiver = z.object({
  id: Id,
  release_id: Id,
  task_id: Nullable(Id),
  check_id: Nullable(Id),
  reason: z.string(),
  card_id: Nullable(Id),
  status: E.WaiverStatus,
  created_by: z.string(),
  created_at: Ts,
});

export const Reminder = z.object({
  id: Id,
  project_id: Id,
  kind: E.ReminderKind,
  task_id: Nullable(Id),
  dedupe_key: z.string(),
  detail: z.record(z.string(), z.unknown()),
  card_id: Nullable(Id),
  first_seen: Ts,
  last_seen: Ts,
  resolved_at: Nullable(Ts),
});

export const Trace = z.object({
  id: Id,
  task_id: Id,
  file: z.string(),
  line: z.number().int(),
  commit_sha: Nullable(z.string()),
  mr_iid: Nullable(z.number().int()),
  origin_task_id: Nullable(Id),
  origin_check_ids: z.array(Id),
  chain: z.array(z.unknown()),
  category: Nullable(E.TraceCategory),
  category_note: Nullable(z.string()),
  proposed_by: z.string(),
  card_id: Nullable(Id),
  created_at: Ts,
});

export const Event = z.object({
  id: z.string(), // bigserial 以字符串进出
  at: Ts,
  actor: z.string(),
  action: z.string(),
  project_id: Nullable(Id),
  subject_type: Nullable(z.string()),
  subject_id: Nullable(z.string()),
  payload: z.record(z.string(), z.unknown()),
  request_id: Nullable(z.string()),
});

export type Project = z.infer<typeof Project>;
export type Lead = z.infer<typeof Lead>;
export type Task = z.infer<typeof Task>;
export type TaskIssue = z.infer<typeof TaskIssue>;
export type TaskMr = z.infer<typeof TaskMr>;
export type DefectStepRow = z.infer<typeof DefectStepRow>;
export type PlanVersion = z.infer<typeof PlanVersion>;
export type VerifyDesign = z.infer<typeof VerifyDesign>;
export type MustHave = z.infer<typeof MustHave>;
export type Rule = z.infer<typeof Rule>;
export type RegressionScenario = z.infer<typeof RegressionScenario>;
export type Criteria = z.infer<typeof Criteria>;
export type Check = z.infer<typeof Check>;
export type CardQuestion = z.infer<typeof CardQuestion>;
export type Card = z.infer<typeof Card>;
export type RoundReport = z.infer<typeof RoundReport>;
export type Round = z.infer<typeof Round>;
export type VerifyRegistration = z.infer<typeof VerifyRegistration>;
export type Evidence = z.infer<typeof Evidence>;
export type Verdict = z.infer<typeof Verdict>;
export type ReviewFinding = z.infer<typeof ReviewFinding>;
export type GateDecision = z.infer<typeof GateDecision>;
export type Release = z.infer<typeof Release>;
export type ReleaseWaiver = z.infer<typeof ReleaseWaiver>;
export type Reminder = z.infer<typeof Reminder>;
export type Trace = z.infer<typeof Trace>;
export type Event = z.infer<typeof Event>;
