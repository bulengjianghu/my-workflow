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
  /**
   * 托管端（决策 LF-D1、GH-D1）：gitlab = GitLab；local = issue / 合入请求存本机库、合入在本机仓库做；
   * github = issue / 合入请求 / 评论 / 提交状态存 GitHub，合入由人在 GitHub 点（gitlab_path 存 owner/repo）
   */
  forge: z.enum(["gitlab", "local", "github"]).default("gitlab"),
  /** 显式禁止改成本地托管（必须连内网走 GitLab，如 media-platform） */
  local_forbidden: z.boolean().default(false),
  /** 归档（决策 PA-D1）：只打标记不删数据；有值 = 已归档，读不限、写拒绝，列表与对账默认跳过 */
  archived_at: Nullable(Ts).default(null),
  archived_by: Nullable(z.string()).default(null),
  created_at: Ts,
  updated_at: Ts,
});

export const Lead = z.object({
  id: Id,
  project_id: Id,
  no: z.number().int(),
  code: z.string(),
  kind: E.TaskKind,
  /** 原话（照抄，不改写） */
  text: z.string(),
  /** 当前结论（gix#10011）：讨论有新结论就覆盖它，原话保留；改前内容在 lead.amend 事件里 */
  conclusion: Nullable(z.string()).default(null),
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
  /** 存的事实（open / merged / done / dropped / shelved）；对外的事实态见 task/state.ts */
  status: E.TaskStatus,
  /** 对应的 GitLab issue（任务号 code = `#<iid>`）；迁移前的旧任务没有 issue 时为空 */
  issue_iid: Nullable(z.number().int()),
  issue_url: Nullable(z.string()),
  /** GIX 在 issue 上写的那条评论（任务页链接 + 一行状态） */
  issue_note_id: Nullable(z.string()),
  parent_task_id: Nullable(Id),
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

/** 方案档案（K1，X3）：只追加，不锁定；最新一版就是现在的方案 */
export const PlanDoc = z.object({
  id: Id,
  task_id: Id,
  version: z.number().int(),
  body: z.string(),
  /** 一句话结论（没给时取图解第一句） */
  summary: Nullable(z.string()),
  explain_path: Nullable(z.string()),
  explain_sha256: Nullable(z.string()),
  impact_paths: z.array(z.string()),
  /** 放弃的方案：[{ option, why }] */
  rejected: z.array(z.object({ option: z.string(), why: z.string() })),
  /** 关联的发问卡 K-n */
  ask_codes: z.array(z.string()),
  /** 迁移来的旧版本（方案 / 验证设计）原状态 */
  legacy: z.record(z.string(), z.unknown()).nullable(),
  /** K3：这版图解的核对结果（explain_lint；没交图解为 null） */
  explain_lint: z.record(z.string(), z.unknown()).nullable().optional(),
  created_by: z.string(),
  created_at: Ts,
});

/** 执行节点（K1，X5）：智能体自报，名字自定 */
export const Milestone = z.object({ id: Id, task_id: Id, round_id: Nullable(Id), name: z.string(), note: Nullable(z.string()), actor: z.string(), created_at: Ts });

/** 规则的「必须有」项：类别 + 可选回归场景编号 */
export const MustHave = z.object({ category: E.CheckCategory, scenario: z.string().optional() });

export const Rule = z.object({
  id: Id,
  project_id: Id,
  paths: z.array(z.string()),
  must_have: z.array(MustHave),
  run_when: E.RunWhen,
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
/** 仓库根相对路径：不能是绝对路径、不能含 `..` */
const RepoRelPath = z.string().min(1).max(500).regex(/^(?![\/~])(?!.*(?:^|\/)\.\.(?:\/|$)).+$/, "要仓库根相对路径，不能以 / 或 ~ 开头、不能含 ..");
const ShellCmd = z.string().min(1).max(4000);

/**
 * 检查项的执行命令（本机 runner，决策 R-D1）：GIX 在 MR 头提交的临时干净 git worktree 里按顺序跑，按退出码判。
 * 存在 criteria.run 里，判据哈希包含它——改命令 = 改判据，旧证据不再算。
 */
export const RunSpec = z
  .object({
    commands: z.array(ShellCmd).min(1).max(20).describe("要跑的命令，工作目录 = 仓库根（bash -c）；按顺序跑，任一退出码非 0 = 未通过（126 / 127 命令不存在 = 环境异常）"),
    setup: z.array(ShellCmd).max(20).optional().describe("准备步骤（装依赖、构建等），在 commands 前按顺序跑；失败或超时 = 环境异常，不算未通过"),
    shell_init: z.string().max(2000).optional().describe("每一步前都先执行的 shell 片段（如 `source ~/.nvm/nvm.sh && nvm use 22 >/dev/null`）；它失败 = 环境异常"),
    timeout_sec: z.number().int().min(1).max(7200).optional().describe("每条 command 的超时（秒，默认 600）；超时 = 未通过"),
    setup_timeout_sec: z.number().int().min(1).max(7200).optional().describe("每条 setup 的超时（秒，默认 900）；超时 = 环境异常"),
    requires: z
      .object({
        bins: z.array(z.string().regex(/^[\w.+-]+$/)).max(20).optional().describe("必须有的命令（shell_init 之后 command -v 查）"),
        env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(20).optional().describe("必须有的环境变量名"),
        files: z.array(RepoRelPath).max(50).optional().describe("setup 之后必须存在的文件 / 目录（仓库根相对）"),
      })
      .strict()
      .optional()
      .describe("前提条件；不满足 = 环境异常"),
    link: z.array(RepoRelPath).max(20).optional().describe("从本机仓库工作目录软链进临时工作区的路径（只许被 git 忽略的缓存 / 构建产物，如 node_modules、.build）；会记进证据"),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(2000)).optional().describe("额外环境变量"),
    side_effects: z.array(z.string().min(1).max(100)).max(10).optional().describe("副作用标注（如「会出声」）；有标注的命令要人明确同意才跑"),
    junit: RepoRelPath.optional().describe("junit 报告路径（跑完读来展示用例、对情形，不作判定依据）"),
    tap: RepoRelPath.optional().describe("TAP 逐用例报告路径（展示用例、对情形，不作判定依据；与 junit 二选一）"),
    sketch_check: RepoRelPath.optional().describe(
      "架构检查用（融合 W2）：arch sketch-check --sketch \"$GIX_SKETCH\" --json 的输出文件路径；跑完读回存进证据，放行门据此标结构偏离（只提示，不作判定依据）",
    ),
    test_files: z.array(RepoRelPath).max(100).optional().describe("命令涉及的测试文件（记哈希；判据 tests 里的文件自动算上）"),
  })
  .strict();

/**
 * 情形（gix#10002）：判断条件拆成一条条情形，每条对应一个证明它的用例。
 * 存在 criteria.cases 里——判据哈希包含它，改情形 = 改判据，旧证据不再算。
 */
export const CheckCase = z.object({
  situation: z.string().min(1).max(500).describe("情形，人话（如「往回拖 10 秒，1 秒内出画面」）"),
  expect: z.string().max(500).optional().describe("这条情形的期望"),
  /** 证明这条情形的用例名；写法同判据 tests（`<测试文件> › <用例名>`，也认裸用例名） */
  test: z.string().max(500).optional(),
});
export type CheckCase = z.infer<typeof CheckCase>;

export const Criteria = z.object({
  text: z.string().optional(),
  expect: z.unknown().optional(),
  tests: z.array(z.string()).optional(),
  cases: z.array(CheckCase).max(50).optional(),
  run: RunSpec.optional(),
});

export const Check = z.object({
  id: Id,
  task_id: Nullable(Id),
  release_id: Nullable(Id),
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
  /** 规则要求（GIX 自动补，智能体删不掉）/ 智能体加 */
  source: E.CheckSource,
  test_fingerprint: Nullable(z.string()),
  fingerprint_locked_at: Nullable(Ts),
  status: E.ActiveStatus,
  created_at: Ts,
  updated_at: Ts,
});

/**
 * 卡上的拍板问题：建议不预选。
 * 立项卡 v3（IC-D6）起范围题可带固定结构：情境 situation、每个选项的会怎样 / 好处 / 代价、选错的代价 wrong_cost、对比小图 compare_html。
 * 全部可选：旧卡没有照旧显示；新提交的立项草稿由 intake/question-lint.ts 核对齐全。发问卡只用 id / label。
 */
export const CardOption = z.object({
  id: z.string(),
  label: z.string().describe("做法：一句话说选了这个就怎么做"),
  effect: z.string().optional().describe("会怎样：选了以后谁会看到什么，尽量带一个具体例子或时间线"),
  pros: z.string().optional().describe("好处"),
  cons: z.string().optional().describe("代价"),
  verify: z.string().optional().describe("怎么验：选了这个方向，用哪条验收证明做到了（人选定后这条进开工约定和检查项基线）"),
  line: z.string().optional().describe("选了这个方向后任务的一句话（确认后替换 intent.line）"),
  short: z.string().optional().describe("一行（≤ 40 字）：选它会怎样（好处；代价）。卡上每个选项只显示做法 + 这一行，会怎样 / 好处 / 代价 / 怎么验收进「为什么问」"),
  verify_category: E.CheckCategory.optional().describe("这条验收的检查项类别；不填按 manual"),
});
export const CardQuestion = z.object({
  id: z.string(),
  text: z.string().describe("题干：用人话问要定什么（工具名只能放括号里）"),
  situation: z.string().optional().describe("情境：一句人话说清现在发生什么、为什么要选；题目依赖的前提写在这里，不靠任务模型"),
  options: z.array(CardOption),
  suggestion: z.object({ option: z.string(), reason: z.string() }).optional(),
  wrong_cost: z.string().optional().describe("选错的代价：选错有多严重、以后能不能改"),
  compare_html: z.string().max(200_000).optional().describe("可选：一屏对比小图 HTML（如两条时间线），约定同任务说明图（明暗可读、发 gix-height）"),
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

/** 执行段收尾汇报 */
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
  /** 同一批提的意见算一轮审核（K1：审核轮次从批次推导） */
  batch: Id,
  text: z.string(),
  by_kind: E.FindingBy,
  by: z.string(),
  conclusion: E.FindingConclusion,
  conclusion_detail: Nullable(z.string()),
  fix_commit: Nullable(z.string()),
  lead_id: Nullable(Id),
  created_at: Ts,
  concluded_at: Nullable(Ts),
  /** gix#10023：结构化标签（旧意见没有：判停按「高」算） */
  severity: Nullable(z.enum(["critical", "high", "medium", "low"])).optional(),
  category: Nullable(z.string()).optional(),
  in_scope: Nullable(z.boolean()).optional(),
  regression: Nullable(z.boolean()).optional(),
  file: Nullable(z.string()).optional(),
});

/** 一次审核的原始交接记录；意见经 ReviewFinding.batch 关联到这一轮。 */
export const ReviewBatch = z.object({
  id: Id,
  task_id: Id,
  round_id: Nullable(Id),
  reviewer_session_id: Nullable(z.string()),
  reviewer_executor: Nullable(z.string()),
  prompt: Nullable(z.string()),
  raw_output: Nullable(z.string()),
  same_as_executor: z.boolean(),
  /** true = 审核者由 GIX 自己拉起（review_run）；调用方自报的会话号只算已登记，保持 false */
  identity_verified: z.boolean(),
  finalized_at: Nullable(Ts),
  /** 谁补的原始输出（执行者 / system:review-run） */
  finalized_by: Nullable(z.string()),
  audit_protocol: z.boolean(),
  /** 0904：按旧协议建、退出收尾门的批次写明原因 */
  protocol_note: Nullable(z.string()),
  created_by: z.string(),
  created_at: Ts,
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
export type PlanDoc = z.infer<typeof PlanDoc>;
export type Milestone = z.infer<typeof Milestone>;
export type MustHave = z.infer<typeof MustHave>;
export type Rule = z.infer<typeof Rule>;
export type RegressionScenario = z.infer<typeof RegressionScenario>;
export type Criteria = z.infer<typeof Criteria>;
export type RunSpec = z.infer<typeof RunSpec>;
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
