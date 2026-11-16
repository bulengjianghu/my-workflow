-- gix3 初始表：实施计划第 2 节全部领域对象。
-- 约定：主键 uuid；对人编号（R-n / B-n / L-n / K-n / C1..）存 code + no，按项目唯一；
-- 枚举一律 text + check 约束，取值与 packages/core/src/domain/enums.ts 一一对应；
-- 时间 timestamptz；actor 文本形如 human:<名> / agent:<会话 id> / system:<名>。

-- ───────── 项目与编号 ─────────

create table project (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z0-9][a-z0-9_-]*$'),
  name text not null,
  gitlab_path text not null,
  default_branch text not null default 'main',
  local_repo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 编号计数：每项目每序列一行；任务内检查项 C1.. 用 scope = 任务 id。
-- 分配用 insert ... on conflict do update ... returning，行锁保证并发安全。
create table counter (
  project_id uuid not null references project(id),
  seq text not null check (seq in ('R', 'B', 'L', 'K', 'C')),
  scope text not null default '',
  last integer not null,
  primary key (project_id, seq, scope)
);

-- ───────── 线索 ─────────

create table lead (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  no integer not null,
  code text not null,
  kind text not null check (kind in ('requirement', 'defect')),
  text text not null,
  source_type text not null check (source_type in ('conversation', 'meeting', 'document', 'gitlab_issue', 'customer_feedback', 'mr_review', 'during_work')),
  source_ref text,
  recorder text not null,
  decided boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'merged', 'parked', 'withdrawn', 'rejected')),
  merged_into uuid,
  duplicate_of uuid references lead(id),
  withdraw_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, code)
);

-- ───────── 任务 ─────────

create table task (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  no integer not null,
  code text not null,
  kind text not null check (kind in ('requirement', 'defect')),
  title text not null,
  tier text not null default 'medium' check (tier in ('large', 'medium', 'small', 'tiny')),
  tier_source text not null default 'rule_default' check (tier_source in ('rule_default', 'raised')),
  tier_reason text,
  stage text not null default 'intake' check (stage in ('lead', 'intake', 'plan', 'verify_design', 'implement', 'review_verify', 'merge', 'accept', 'done', 'dropped', 'shelved')),
  sub_status text check (sub_status in ('reproduce', 'root_cause', 'trace_source', 'observing')),
  parent_task_id uuid references task(id),
  intake_skipped_reason text,
  impact_paths text[] not null default '{}',
  severity text check (severity in ('normal', 'severe', 'online_regression')),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, code),
  check ((kind = 'requirement' and code ~ '^R-[0-9]+$') or (kind = 'defect' and code ~ '^B-[0-9]+$'))
);

alter table lead add constraint lead_merged_into_fk foreign key (merged_into) references task(id);

-- 任务关联的 GitLab issue：main 至多一个，related 多个，parent 指父 issue
create table task_issue (
  task_id uuid not null references task(id) on delete cascade,
  role text not null check (role in ('main', 'related', 'parent')),
  issue_iid integer not null,
  issue_url text,
  primary key (task_id, role, issue_iid)
);
create unique index task_issue_one_main on task_issue(task_id) where role = 'main';

create table task_dependency (
  task_id uuid not null references task(id) on delete cascade,
  depends_on uuid not null references task(id),
  primary key (task_id, depends_on),
  check (task_id <> depends_on)
);

create table task_lead (
  task_id uuid not null references task(id) on delete cascade,
  lead_id uuid not null references lead(id),
  primary key (task_id, lead_id)
);

-- 任务对应的合入请求（汇报登记；合入门、绕过核对、溯源按 MR 反查任务）
create table task_mr (
  project_id uuid not null references project(id),
  mr_iid integer not null,
  task_id uuid not null references task(id),
  source_branch text,
  head_sha text,
  state text not null default 'opened' check (state in ('opened', 'merged', 'closed')),
  merged_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, mr_iid)
);
create index task_mr_task on task_mr(task_id);

-- 缺陷子步骤记录（复现：判据 + 结果 + 场景；根因；查来源；观测中）
create table defect_step (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id) on delete cascade,
  step text not null check (step in ('reproduce', 'root_cause', 'trace_source', 'observing')),
  body jsonb not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now()
);

-- ───────── 方案与验证设计 ─────────

create table plan_version (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  version integer not null check (version >= 1),
  body text not null,
  explain_path text,
  impact_paths text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'pending', 'locked', 'void')),
  locked_at timestamptz,
  locked_by text,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (task_id, version)
);
create unique index plan_version_one_locked on plan_version(task_id) where status = 'locked';

create table verify_design (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  version integer not null check (version >= 1),
  explain_path text,
  checks jsonb not null default '[]',
  missing_by_rule jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'pending', 'locked', 'void')),
  locked_at timestamptz,
  locked_by text,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (task_id, version)
);
create unique index verify_design_one_locked on verify_design(task_id) where status = 'locked';

-- ───────── 规则与回归场景 ─────────

create table regression_scenario (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  code text not null,
  name text not null,
  source_task_id uuid references task(id),
  remote_scenario jsonb,
  smoke_case jsonb,
  status text not null default 'active' check (status in ('active', 'retired')),
  created_at timestamptz not null default now(),
  unique (project_id, code)
);

create table rule (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  paths text[] not null check (cardinality(paths) > 0),
  must_have jsonb not null default '[]',
  run_when text not null default 'pre_merge' check (run_when in ('pre_merge', 'post_merge')),
  tier text check (tier in ('large', 'medium', 'small', 'tiny')),
  reason text not null,
  source_kind text not null check (source_kind in ('human', 'attribution')),
  source_card_id uuid,
  status text not null default 'active' check (status in ('active', 'retired')),
  history jsonb not null default '[]',
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ───────── 发版（检查项可挂在发版上 = 版本级检查） ─────────

create table release (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  version text not null,
  candidate_fingerprint text,
  status text not null default 'preparing' check (status in ('preparing', 'ready', 'released')),
  marked_by text,
  marked_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, version)
);

create table release_task (
  release_id uuid not null references release(id) on delete cascade,
  task_id uuid not null references task(id),
  primary key (release_id, task_id)
);

-- ───────── 检查项 ─────────

create table "check" (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references task(id),
  release_id uuid references release(id),
  verify_design_id uuid references verify_design(id),
  code text not null,
  name text not null,
  category text not null check (category in ('unit', 'local_smoke', 'iphone', 'android', 'manual', 'regression')),
  scenario_id uuid references regression_scenario(id),
  run_when text not null default 'pre_merge' check (run_when in ('pre_merge', 'post_merge')),
  required_level text not null default 'independent' check (required_level in ('independent', 'sealed')),
  criteria jsonb not null default '{}',
  needs_red_first boolean not null default false,
  test_draft text,
  from_rule_id uuid references rule(id),
  test_fingerprint text,
  fingerprint_locked_at timestamptz,
  status text not null default 'active' check (status in ('active', 'void')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((task_id is not null) <> (release_id is not null))
);
create unique index check_task_code on "check"(task_id, code) where task_id is not null and status = 'active';
create unique index check_release_code on "check"(release_id, code) where release_id is not null and status = 'active';

-- ───────── 待确认卡 ─────────

create table card (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid references task(id),
  release_id uuid references release(id),
  no integer not null,
  code text not null,
  type text not null check (type in ('intake', 'plan', 'verify', 'plan_verify', 'attribution', 'approval', 'bypass')),
  subject_type text not null check (subject_type in ('intake', 'plan_version', 'verify_design', 'plan_and_verify', 'rule_change', 'waiver', 'attribution', 'merge_request')),
  subject_id text,
  reason text not null default 'first' check (reason in ('first', 'plan_changed', 'test_changed', 'other')),
  reason_text text,
  title text not null,
  explain_url text,
  questions jsonb not null default '[]',
  missing_by_rule jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'revise', 'parked', 'rejected', 'void')),
  answers jsonb,
  decided_by text,
  decided_at timestamptz,
  via text check (via in ('ui', 'chat', 'cli')),
  quote text,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (project_id, code),
  check (status = 'pending' or status = 'void' or (decided_by is not null and via is not null))
);
create index card_pending on card(project_id) where status = 'pending';

alter table rule add constraint rule_source_card_fk foreign key (source_card_id) references card(id);

-- ───────── 领取轮次 ─────────

create table round (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references task(id),
  release_id uuid references release(id),
  n integer not null check (n >= 1),
  kind text not null check (kind in ('implement', 'fix', 'rework', 'plan', 'intake', 'release_check')),
  actor text not null,
  claimed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  renewed_at timestamptz,
  ended_at timestamptz,
  end_kind text check (end_kind in ('report', 'release', 'expired')),
  report jsonb,
  check ((task_id is not null) <> (release_id is not null)),
  check ((ended_at is null) = (end_kind is null))
);
create unique index round_task_n on round(task_id, n) where task_id is not null;
create unique index round_release_n on round(release_id, n) where release_id is not null;
-- 同一任务（或发版）同时最多一轮在途
create unique index round_task_active on round(task_id) where task_id is not null and ended_at is null;
create unique index round_release_active on round(release_id) where release_id is not null and ended_at is null;

-- ───────── 证据、真机登记、判定 ─────────

create table verify_registration (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  check_id uuid not null references "check"(id),
  scenario text,
  subject_fingerprint text not null,
  expect jsonb not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now()
);

create table evidence (
  id uuid primary key default gen_random_uuid(),
  check_id uuid not null references "check"(id),
  registration_id uuid references verify_registration(id),
  source text not null check (source in ('ci', 'remote', 'local_smoke', 'manual', 'review', 'self_report')),
  level text not null check (level in ('independent', 'sealed', 'self_report')),
  subject_fingerprint text,
  commit_sha text,
  scenario_hash text,
  criteria_hash text,
  env jsonb not null default '{}',
  outcome text not null check (outcome in ('pass', 'fail', 'incomplete', 'env_error')),
  raw_ref text,
  raw_sha256 text,
  facts jsonb not null default '{}',
  job_ref text,
  fetched_at timestamptz not null default now(),
  created_by text not null
);
create index evidence_check on evidence(check_id);
create index evidence_reuse on evidence(subject_fingerprint, scenario_hash, criteria_hash);

create table verdict (
  id uuid primary key default gen_random_uuid(),
  check_id uuid not null references "check"(id),
  subject_kind text not null check (subject_kind in ('commit', 'package')),
  subject_ref text not null,
  state text not null check (state in ('pass', 'fail', 'missing', 'incomplete', 'env_error', 'conflict')),
  evidence_ids uuid[] not null default '{}',
  reason text,
  decided_at timestamptz not null default now()
);
create index verdict_check_subject on verdict(check_id, subject_ref, decided_at desc);

-- ───────── 审核意见、合入门 ─────────

create table review_finding (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  round_id uuid references round(id),
  text text not null,
  by_kind text not null check (by_kind in ('model', 'human')),
  by text not null,
  conclusion text not null default 'open' check (conclusion in ('open', 'fixed', 'wont_fix', 'out_of_scope')),
  conclusion_detail text,
  fix_commit text,
  lead_id uuid references lead(id),
  created_at timestamptz not null default now(),
  concluded_at timestamptz
);

create table gate_decision (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid references task(id),
  mr_iid integer not null,
  head_sha text not null,
  package_fingerprint text,
  result text not null check (result in ('pass', 'fail')),
  missing jsonb not null default '[]',
  mr_note_id text,
  created_by text not null,
  created_at timestamptz not null default now()
);
create index gate_decision_mr on gate_decision(project_id, mr_iid, head_sha);

-- ───────── 发版豁免 ─────────

create table release_waiver (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references release(id) on delete cascade,
  task_id uuid references task(id),
  check_id uuid references "check"(id),
  reason text not null,
  card_id uuid references card(id),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_by text not null,
  created_at timestamptz not null default now()
);

-- ───────── 在途提醒、溯源 ─────────

create table reminder (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  kind text not null check (kind in ('unpushed', 'stuck', 'maybe_stale', 'gate_bypass')),
  task_id uuid references task(id),
  dedupe_key text not null,
  detail jsonb not null default '{}',
  card_id uuid references card(id),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index reminder_open on reminder(project_id, kind, dedupe_key) where resolved_at is null;

create table trace (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  file text not null,
  line integer not null,
  commit_sha text,
  mr_iid integer,
  origin_task_id uuid references task(id),
  origin_check_ids uuid[] not null default '{}',
  chain jsonb not null default '[]',
  category text check (category in ('missed_with_check', 'missing_check', 'preexisting', 'external')),
  category_note text,
  proposed_by text not null,
  card_id uuid references card(id),
  created_at timestamptz not null default now()
);

-- ───────── 审计流水（只追加） ─────────

create table event (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null check (actor ~ '^(human|agent|system):.+$'),
  action text not null,
  project_id uuid references project(id),
  subject_type text,
  subject_id text,
  payload jsonb not null default '{}',
  request_id text
);
create index event_subject on event(subject_type, subject_id);
create index event_project_at on event(project_id, id);

create function event_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'event 只追加，不能 % ', tg_op;
end;
$$;
create trigger event_no_update before update or delete on event for each row execute function event_append_only();
create trigger event_no_truncate before truncate on event for each statement execute function event_append_only();
