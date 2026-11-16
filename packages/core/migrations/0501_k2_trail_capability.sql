-- K2 留痕与能力（会后改造 X6 X10）。
-- exec_trail：执行记录（一会话一行，hook 每次上报覆盖为最新累计值；只存摘要 + 本机路径，拍板 2）。
-- trail_session：会话 id → 任务 / 执行段（task_claim 时登记；hook 只知道会话 id）。
-- capability：项目能力目录（CI / Remote / 本机冒烟 / 人工），指南正文外部维护，GIX 只登记 + 缓存（拍板 6）。

create table trail_session (
  session_id text not null,
  task_id uuid not null references task(id),
  round_id uuid references round(id),
  registered_at timestamptz not null default now(),
  primary key (session_id, task_id)
);
create index trail_session_sid on trail_session(session_id, registered_at desc);

create table exec_trail (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  round_id uuid references round(id),
  session_id text not null,
  executor text not null default 'claude_code',
  model text,
  started_at timestamptz,
  ended_at timestamptz,
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  cache_read_tokens bigint not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens bigint not null default 0 check (cache_write_tokens >= 0),
  cost_cny numeric(14, 4),
  transcript_path text,
  summary text,
  detail jsonb not null default '{}',
  source text not null check (source in ('hook', 'manual')),
  reported_by text not null,
  reports integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, executor)
);
create index exec_trail_task on exec_trail(task_id);

create table capability (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  kind text not null check (kind in ('ci', 'remote', 'local_smoke', 'human')),
  name text not null check (name ~ '^[a-z0-9][a-z0-9_-]*$'),
  summary text not null,
  guide_source text not null,
  guide_body text,
  guide_sha256 text,
  guide_fetched_at timestamptz,
  guide_error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);
