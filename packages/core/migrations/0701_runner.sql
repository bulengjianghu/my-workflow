-- 本机 runner（11-17）：检查项登记执行命令（criteria.run），GIX 在 MR 头提交的临时干净 git worktree 里执行，机械出证据。
-- 1. 证据来源 / 级别加 runner（级别低于 CI，决策 R-D3）
alter table evidence drop constraint evidence_source_check;
alter table evidence add constraint evidence_source_check check (source in ('ci', 'remote', 'local_smoke', 'manual', 'review', 'self_report', 'runner'));
alter table evidence drop constraint evidence_level_check;
alter table evidence add constraint evidence_level_check check (level in ('independent', 'sealed', 'runner', 'self_report'));

-- 2. 每次执行一行（等人同意、在跑、跑完、中断都留着；跑完的指向它交的证据）
create table runner_run (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  check_id uuid not null references "check"(id),
  mr_iid integer,
  commit_sha text not null,
  spec jsonb not null,
  spec_hash text not null,
  criteria_hash text not null,
  status text not null check (status in ('awaiting_consent', 'declined', 'running', 'done', 'aborted')),
  card_id uuid references card(id),
  consent jsonb,
  requested_by text not null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  evidence_id uuid references evidence(id),
  outcome text check (outcome is null or outcome in ('pass', 'fail', 'incomplete', 'env_error')),
  summary text
);
create index runner_run_check on runner_run(check_id, created_at desc);
create index runner_run_task on runner_run(task_id, created_at desc);
