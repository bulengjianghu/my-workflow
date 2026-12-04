import { z } from "zod";

/**
 * 领域枚举。取值与 migrations/0001_init.sql 的 check 约束一一对应（改一处必须改另一处，
 * test/enums-sync.test.ts 会对照库里的约束）。注释里是对人显示的中文叫法。
 */

/** 需求 / 缺陷 */
export const TaskKind = z.enum(["requirement", "defect"]);
/** 线索来源：对话 / 会议 / 文档 / GitLab issue / GitHub issue（GH-D1）/ 客户反馈 / 合入请求审核 / 执行中发现 / 架构台（融合 W4 X11）/ 合入后检查（融合 W4 G11） */
export const LeadSourceType = z.enum(["conversation", "meeting", "document", "gitlab_issue", "github_issue", "customer_feedback", "mr_review", "during_work", "arch", "post_merge"]);
/** 线索状态：待立项 / 已并入 / 先放着 / 已撤回 / 不做 */
export const LeadStatus = z.enum(["pending", "merged", "parked", "withdrawn", "rejected"]);
/** 任务存的事实（K1，X1）：进行中 / 已合入 / 完成 / 不做 / 先放着 */
export const TaskStatus = z.enum(["open", "merged", "done", "dropped", "shelved"]);
/**
 * 任务事实态（对外，K1）：进行中 / 等你（有未答的发问卡）/ 审阅中（有开着的合入请求）/ 已合入 / 完成 / 不做 / 先放着。
 * waiting_human、in_review 不落库，由卡与合入请求推导（task/state.ts）。
 */
export const TaskState = z.enum(["open", "waiting_human", "in_review", "merged", "done", "dropped", "shelved"]);
/** 发问卡的阻塞标记：答之前我先停下 / 我先按建议做、你可以改 */
export const AskMode = z.enum(["blocking", "proceeding"]);
/** 检查项来源：规则要求（GIX 自动补，智能体删不掉）/ 智能体加 */
export const CheckSource = z.enum(["rule", "agent"]);
/** 缺陷严重度：一般 / 严重 / 线上回归（后两者立项时不出立项卡） */
export const Severity = z.enum(["normal", "severe", "online_regression"]);
/** 任务关联 issue 的角色 */
export const IssueRole = z.enum(["main", "related", "parent"]);
export const MrState = z.enum(["opened", "merged", "closed"]);
/** 检查项七类：单测 / 本机冒烟 / iPhone 真机 / Android 真机 / 人工看 / 回归场景 / 架构检查（FX-D3，迁移 1060） */
export const CheckCategory = z.enum(["unit", "local_smoke", "iphone", "android", "manual", "regression", "architecture"]);
/** 何时：合入前 / 合入后验收 */
export const RunWhen = z.enum(["pre_merge", "post_merge"]);
/** 检查项要求的证据级别：独立 / 工具封存（自述永不够） */
export const RequiredLevel = z.enum(["independent", "sealed"]);
export const ActiveStatus = z.enum(["active", "void"]);
export const RuleStatus = z.enum(["active", "retired"]);
/** 卡（K1，X2；P1 加 start）：立项（只用于没 issue 的线索）/ 发问（智能体发起）/ 审批（改规则、发版豁免、归因后的规则变更）/ 绕过 / 开始门确认（任务理解有推断或方向取舍时，迁移 1013） */
export const CardType = z.enum(["intake", "ask", "approval", "bypass", "start", "back", "arch"]);
/** 卡的对象（融合 W4 G10：arch_decision = 架构台的说明书决定请求，卡类型 arch「说明书」，迁移 1070） */
export const CardSubjectType = z.enum(["intake", "ask", "rule_change", "waiver", "merge_request", "start", "back", "arch_decision"]);
/** 出卡原因：首次 / 其他 */
export const CardReason = z.enum(["first", "other"]);
/** 卡状态：待确认 / 已确认 / 要改 / 先放着 / 不做 / 已作废 */
export const CardStatus = z.enum(["pending", "confirmed", "revise", "parked", "rejected", "void"]);
/** 人拍板入口：客户端 / 对话内确认 / 命令行 */
export const DecideVia = z.enum(["ui", "chat", "cli"]);
/** 执行段（领取周期）结束方式：汇报 / 释放 / 到期 */
export const RoundEndKind = z.enum(["report", "release", "expired"]);
/** 规则来源：人 / 归因（审批卡 · 规则变更） */
export const RuleSourceKind = z.enum(["human", "attribution"]);
/** 证据来源 */
export const EvidenceSource = z.enum(["ci", "remote", "local_smoke", "manual", "review", "self_report", "runner"]);
/** 证据级别：独立 / 工具封存 / 本机 runner（GIX 在本机干净工作区跑登记的命令，低于 CI，决策 R-D3）/ 自述 */
export const EvidenceLevel = z.enum(["independent", "sealed", "runner", "self_report"]);
/** 本机 runner 一次执行的状态：等人同意（有副作用）/ 人不同意 / 在跑 / 跑完 / 中断（服务重启等） */
export const RunnerRunStatus = z.enum(["awaiting_consent", "declined", "running", "done", "aborted"]);
/** gix#10006 / L-25 交叉审核拉起 */
/** waived = 最近一次没审成、人决定这次不审（精简改造 B2） */
export const ReviewRunStatus = z.enum(["running", "done", "failed", "aborted", "waived"]);
export const ReviewerKindEnum = z.enum(["codex", "claude", "glm"]);
/** 证据结果：通过 / 不通过 / 不完整 / 环境异常 */
export const EvidenceOutcome = z.enum(["pass", "fail", "incomplete", "env_error"]);
/** 判定对象：提交（MR 头提交） / 包（包指纹） */
export const VerdictSubjectKind = z.enum(["commit", "package"]);
/** 六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突 */
export const VerdictState = z.enum(["pass", "fail", "missing", "incomplete", "env_error", "conflict"]);
/** 审核意见来源：换模型审核 / 人 */
export const FindingBy = z.enum(["model", "human"]);
/** 审核意见结论：未结论 / 已改 / 不改 / 范围外 */
export const FindingConclusion = z.enum(["open", "fixed", "wont_fix", "out_of_scope", "withdrawn"]);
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
export type TaskStatus = z.infer<typeof TaskStatus>;
export type TaskState = z.infer<typeof TaskState>;
export type AskMode = z.infer<typeof AskMode>;
export type CheckSource = z.infer<typeof CheckSource>;
export type Severity = z.infer<typeof Severity>;
export type IssueRole = z.infer<typeof IssueRole>;
export type MrState = z.infer<typeof MrState>;
export type CheckCategory = z.infer<typeof CheckCategory>;
export type RunWhen = z.infer<typeof RunWhen>;
export type RequiredLevel = z.infer<typeof RequiredLevel>;
export type CardType = z.infer<typeof CardType>;
export type CardSubjectType = z.infer<typeof CardSubjectType>;
export type CardReason = z.infer<typeof CardReason>;
export type CardStatus = z.infer<typeof CardStatus>;
export type DecideVia = z.infer<typeof DecideVia>;
export type RoundEndKind = z.infer<typeof RoundEndKind>;
export type RuleSourceKind = z.infer<typeof RuleSourceKind>;
export type EvidenceSource = z.infer<typeof EvidenceSource>;
export type EvidenceLevel = z.infer<typeof EvidenceLevel>;
export type RunnerRunStatus = z.infer<typeof RunnerRunStatus>;
export type ReviewRunStatus = z.infer<typeof ReviewRunStatus>;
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
  "task.status": TaskStatus,
  "task.severity": Severity,
  "task_issue.role": IssueRole,
  "task_mr.state": MrState,
  "regression_scenario.status": RuleStatus,
  "rule.run_when": RunWhen,
  "rule.source_kind": RuleSourceKind,
  "rule.status": RuleStatus,
  "release.status": ReleaseStatus,
  "check.category": CheckCategory,
  "check.run_when": RunWhen,
  "check.required_level": RequiredLevel,
  "check.status": ActiveStatus,
  "check.source": CheckSource,
  "card.type": CardType,
  "card.subject_type": CardSubjectType,
  "card.reason": CardReason,
  "card.status": CardStatus,
  "card.via": DecideVia,
  "round.end_kind": RoundEndKind,
  "evidence.source": EvidenceSource,
  "evidence.level": EvidenceLevel,
  "evidence.outcome": EvidenceOutcome,
  "runner_run.status": RunnerRunStatus,
  "review_run.status": ReviewRunStatus,
  "review_run.reviewer": ReviewerKindEnum,
  "verdict.subject_kind": VerdictSubjectKind,
  "verdict.state": VerdictState,
  "review_finding.by_kind": FindingBy,
  "review_finding.conclusion": FindingConclusion,
  "gate_decision.result": GateResult,
  "release_waiver.status": WaiverStatus,
  "reminder.kind": ReminderKind,
  "trace.category": TraceCategory,
};
