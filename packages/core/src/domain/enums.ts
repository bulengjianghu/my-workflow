import { z } from "zod";

/**
 * 领域枚举。取值与 migrations/0001_init.sql 的 check 约束一一对应（改一处必须改另一处，
 * test/enums-sync.test.ts 会对照库里的约束）。注释里是对人显示的中文叫法。
 */

/** 需求 / 缺陷 */
export const TaskKind = z.enum(["requirement", "defect"]);
/** 线索来源：对话 / 会议 / 文档 / GitLab issue / 客户反馈 / 合入请求审核 / 执行中发现 */
export const LeadSourceType = z.enum(["conversation", "meeting", "document", "gitlab_issue", "customer_feedback", "mr_review", "during_work"]);
/** 线索状态：待立项 / 已并入 / 先放着 / 已撤回 / 不做 */
export const LeadStatus = z.enum(["pending", "merged", "parked", "withdrawn", "rejected"]);
/** 档位：大 / 中 / 小 / 极小 */
export const Tier = z.enum(["large", "medium", "small", "tiny"]);
/** 档位来源：规则默认 / 上调 */
export const TierSource = z.enum(["rule_default", "raised"]);
/** 八格 + 终态：线索 / 立项 / 方案 / 验证设计 / 实现 / 审核与验证 / 合入 / 验收，完成 / 不做 / 先放着 */
export const Stage = z.enum(["lead", "intake", "plan", "verify_design", "implement", "review_verify", "merge", "accept", "done", "dropped", "shelved"]);
/** 缺陷方案格子步骤：复现 / 根因 / 查来源 / 观测中 */
export const DefectStep = z.enum(["reproduce", "root_cause", "trace_source", "observing"]);
/** 缺陷严重度：一般 / 严重 / 线上回归（后两者跳过立项卡，G1） */
export const Severity = z.enum(["normal", "severe", "online_regression"]);
/** 任务关联 issue 的角色 */
export const IssueRole = z.enum(["main", "related", "parent"]);
export const MrState = z.enum(["opened", "merged", "closed"]);
/** 方案 / 验证设计版本状态：草稿 / 待确认 / 已锁定 / 已作废 */
export const VersionStatus = z.enum(["draft", "pending", "locked", "void"]);
/** 检查项六类：单测 / 本机冒烟 / iPhone 真机 / Android 真机 / 人工看 / 回归场景 */
export const CheckCategory = z.enum(["unit", "local_smoke", "iphone", "android", "manual", "regression"]);
/** 何时：合入前 / 合入后验收 */
export const RunWhen = z.enum(["pre_merge", "post_merge"]);
/** 检查项要求的证据级别：独立 / 工具封存（自述永不够） */
export const RequiredLevel = z.enum(["independent", "sealed"]);
export const ActiveStatus = z.enum(["active", "void"]);
export const RuleStatus = z.enum(["active", "retired"]);
/** 卡七种：立项 / 方案 / 验证 / 方案与验证 / 归因 / 审批 / 绕过 */
export const CardType = z.enum(["intake", "plan", "verify", "plan_verify", "attribution", "approval", "bypass"]);
/** 卡锁定的对象 */
export const CardSubjectType = z.enum(["intake", "plan_version", "verify_design", "plan_and_verify", "rule_change", "waiver", "attribution", "merge_request"]);
/** 出卡原因：首次 / 方案有改动 / 测试有改动 / 其他 */
export const CardReason = z.enum(["first", "plan_changed", "test_changed", "other"]);
/** 卡状态：待确认 / 已确认 / 要改 / 先放着 / 不做 / 已作废 */
export const CardStatus = z.enum(["pending", "confirmed", "revise", "parked", "rejected", "void"]);
/** 人拍板入口：客户端 / 对话内确认 / 命令行 */
export const DecideVia = z.enum(["ui", "chat", "cli"]);
/** 轮次种类：实现 / 修复 / 返工 / 方案 / 立项 / 版本级检查 */
export const RoundKind = z.enum(["implement", "fix", "rework", "plan", "intake", "release_check"]);
/** 轮次结束方式：汇报 / 释放 / 到期 */
export const RoundEndKind = z.enum(["report", "release", "expired"]);
/** 规则来源：人 / 归因卡 */
export const RuleSourceKind = z.enum(["human", "attribution"]);
/** 证据来源 */
export const EvidenceSource = z.enum(["ci", "remote", "local_smoke", "manual", "review", "self_report"]);
/** 证据级别：独立 / 工具封存 / 自述 */
export const EvidenceLevel = z.enum(["independent", "sealed", "self_report"]);
/** 证据结果：通过 / 不通过 / 不完整 / 环境异常 */
export const EvidenceOutcome = z.enum(["pass", "fail", "incomplete", "env_error"]);
/** 判定对象：提交（MR 头提交） / 包（包指纹） */
export const VerdictSubjectKind = z.enum(["commit", "package"]);
/** 六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突 */
export const VerdictState = z.enum(["pass", "fail", "missing", "incomplete", "env_error", "conflict"]);
/** 审核意见来源：换模型审核 / 人 */
export const FindingBy = z.enum(["model", "human"]);
/** 审核意见结论：未结论 / 已改 / 不改 / 范围外 */
export const FindingConclusion = z.enum(["open", "fixed", "wont_fix", "out_of_scope"]);
export const GateResult = z.enum(["pass", "fail"]);
/** 发版状态：准备中 / 可发 / 已发 */
export const ReleaseStatus = z.enum(["preparing", "ready", "released"]);
export const WaiverStatus = z.enum(["pending", "approved", "rejected"]);
/** 在途提醒：做完未推送 / 卡住 / 可能过期 / 绕过合入门 */
export const ReminderKind = z.enum(["unpushed", "stuck", "maybe_stale", "gate_bypass"]);
/** 归因四类：有检查项仍漏 / 漏写检查项 / 原本就有 / 外部变化 */
export const TraceCategory = z.enum(["missed_with_check", "missing_check", "preexisting", "external"]);
/** 编号序列 */
export const Seq = z.enum(["R", "B", "L", "K", "C"]);

export type TaskKind = z.infer<typeof TaskKind>;
export type LeadSourceType = z.infer<typeof LeadSourceType>;
export type LeadStatus = z.infer<typeof LeadStatus>;
export type Tier = z.infer<typeof Tier>;
export type TierSource = z.infer<typeof TierSource>;
export type Stage = z.infer<typeof Stage>;
export type DefectStep = z.infer<typeof DefectStep>;
export type Severity = z.infer<typeof Severity>;
export type IssueRole = z.infer<typeof IssueRole>;
export type MrState = z.infer<typeof MrState>;
export type VersionStatus = z.infer<typeof VersionStatus>;
export type CheckCategory = z.infer<typeof CheckCategory>;
export type RunWhen = z.infer<typeof RunWhen>;
export type RequiredLevel = z.infer<typeof RequiredLevel>;
export type CardType = z.infer<typeof CardType>;
export type CardSubjectType = z.infer<typeof CardSubjectType>;
export type CardReason = z.infer<typeof CardReason>;
export type CardStatus = z.infer<typeof CardStatus>;
export type DecideVia = z.infer<typeof DecideVia>;
export type RoundKind = z.infer<typeof RoundKind>;
export type RoundEndKind = z.infer<typeof RoundEndKind>;
export type RuleSourceKind = z.infer<typeof RuleSourceKind>;
export type EvidenceSource = z.infer<typeof EvidenceSource>;
export type EvidenceLevel = z.infer<typeof EvidenceLevel>;
export type EvidenceOutcome = z.infer<typeof EvidenceOutcome>;
export type VerdictSubjectKind = z.infer<typeof VerdictSubjectKind>;
export type VerdictState = z.infer<typeof VerdictState>;
export type FindingBy = z.infer<typeof FindingBy>;
export type FindingConclusion = z.infer<typeof FindingConclusion>;
export type GateResult = z.infer<typeof GateResult>;
export type ReleaseStatus = z.infer<typeof ReleaseStatus>;
export type WaiverStatus = z.infer<typeof WaiverStatus>;
export type ReminderKind = z.infer<typeof ReminderKind>;
export type TraceCategory = z.infer<typeof TraceCategory>;
export type Seq = z.infer<typeof Seq>;

/** 表名.列名 → 枚举；enums-sync 测试据此对照库里的 check 约束。 */
export const ENUM_COLUMNS: Record<string, z.ZodEnum> = {
  "counter.seq": Seq,
  "lead.kind": TaskKind,
  "lead.source_type": LeadSourceType,
  "lead.status": LeadStatus,
  "task.kind": TaskKind,
  "task.tier": Tier,
  "task.tier_source": TierSource,
  "task.stage": Stage,
  "task.sub_status": DefectStep,
  "task.severity": Severity,
  "task_issue.role": IssueRole,
  "task_mr.state": MrState,
  "defect_step.step": DefectStep,
  "plan_version.status": VersionStatus,
  "verify_design.status": VersionStatus,
  "regression_scenario.status": RuleStatus,
  "rule.run_when": RunWhen,
  "rule.tier": Tier,
  "rule.source_kind": RuleSourceKind,
  "rule.status": RuleStatus,
  "release.status": ReleaseStatus,
  "check.category": CheckCategory,
  "check.run_when": RunWhen,
  "check.required_level": RequiredLevel,
  "check.status": ActiveStatus,
  "card.type": CardType,
  "card.subject_type": CardSubjectType,
  "card.reason": CardReason,
  "card.status": CardStatus,
  "card.via": DecideVia,
  "round.kind": RoundKind,
  "round.end_kind": RoundEndKind,
  "evidence.source": EvidenceSource,
  "evidence.level": EvidenceLevel,
  "evidence.outcome": EvidenceOutcome,
  "verdict.subject_kind": VerdictSubjectKind,
  "verdict.state": VerdictState,
  "review_finding.by_kind": FindingBy,
  "review_finding.conclusion": FindingConclusion,
  "gate_decision.result": GateResult,
  "release_waiver.status": WaiverStatus,
  "reminder.kind": ReminderKind,
  "trace.category": TraceCategory,
};
