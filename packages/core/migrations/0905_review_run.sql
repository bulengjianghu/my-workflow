-- gix#10006 / L-25：GIX 自己拉起交叉审核（review_run）。
-- 一次拉起一行：审核者种类、GIX 发的审核会话号、验的提交、提示词原文、结果；只算 status = 'done' 的为一轮（最多两轮）。
create table review_run (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  n integer,
  reviewer text not null check (reviewer in ('codex', 'claude', 'glm')),
  executor_family text,
  session_id text not null unique,
  mr_iid integer,
  commit_sha text not null,
  prompt text not null,
  status text not null check (status in ('running', 'done', 'failed', 'aborted')),
  exit_code integer,
  timed_out boolean not null default false,
  raw_ref text,
  raw_sha256 text,
  error text,
  findings integer,
  card_id uuid references card(id),
  requested_by text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index review_run_task on review_run(task_id, created_at);

-- 项目默认审核者（执行者种类 → 审核者种类）；空 = 用代码里的默认表
alter table project add column review_defaults jsonb;
