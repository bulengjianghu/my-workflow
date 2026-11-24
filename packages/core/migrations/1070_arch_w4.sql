-- 架构台 × GIX 融合 W4「决定与回流」（T4.1；契约 X6、X7，接口约定 55 号 X10、X11）。
-- 1) G10 说明书决定卡：卡类型 arch（「说明书」），对象 arch_decision；不挂任务，进「等你」的「说明书」组。
-- 2) 架构台发来的请求（决定请求 R1 / 线索 R3、R4）按 request_id 去重：arch_request 一行一个请求，存原样请求、回执和执行机落盘结果。
-- 3) G11 合入后自建任务：post_merge_check 一个合入一行（同一合入只判一次、只建一次），created_via 加 post_merge。
-- 4) 线索来源加 arch（架构台记的）/ post_merge（合入后检查记的）。
-- 5) R2 履历：合入请求实际改到的文件缓存（arch_mr_files），按头提交失效。

alter table card drop constraint card_type_check;
alter table card add constraint card_type_check check (type in ('intake', 'ask', 'approval', 'bypass', 'start', 'back', 'arch'));
alter table card drop constraint card_subject_type_check;
alter table card add constraint card_subject_type_check check (subject_type in ('intake', 'ask', 'rule_change', 'waiver', 'merge_request', 'start', 'back', 'arch_decision'));

alter table task drop constraint task_created_via_check;
alter table task add constraint task_created_via_check check (created_via in ('open', 'claim', 'intake', 'card', 'post_merge'));

alter table lead drop constraint lead_source_type_check;
alter table lead add constraint lead_source_type_check check (source_type in ('conversation', 'meeting', 'document', 'gitlab_issue', 'customer_feedback', 'mr_review', 'during_work', 'arch', 'post_merge'));

create table arch_request (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  -- decision = X6 说明书决定请求；lead = X11 线索
  kind text not null check (kind in ('decision', 'lead')),
  request_id text not null,
  -- 架构台项目 ID（X6 project / X11 source.archProject），A2 角标按它过滤
  arch_project text,
  body jsonb not null,
  card_id uuid references card(id),
  lead_id uuid references lead(id),
  -- 执行机落盘（只 decision）：none 不用执行 / queued 等执行 / running / done / failed
  exec_status text not null default 'none' check (exec_status in ('none', 'queued', 'running', 'done', 'failed')),
  exec jsonb,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, request_id),
  check ((kind = 'decision') = (card_id is not null)),
  check ((kind = 'lead') = (lead_id is not null))
);
create index arch_request_project on arch_request(project_id, kind);
create index arch_request_arch_project on arch_request(arch_project);

create table post_merge_check (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  mr_iid integer not null,
  task_id uuid references task(id),
  base text,
  head text,
  arch_project text,
  -- running 在判 / clean 没有过期 / created 建了任务 / failed 没判成（exit 2、环境异常）/ skipped 没法判（没本机仓库等）
  status text not null check (status in ('running', 'clean', 'created', 'failed', 'skipped')),
  result jsonb,
  note text,
  lead_id uuid references lead(id),
  new_task_id uuid references task(id),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (project_id, mr_iid)
);

create table arch_mr_files (
  project_id uuid not null references project(id),
  mr_iid integer not null,
  head_sha text not null,
  files text[] not null,
  fetched_at timestamptz not null default now(),
  primary key (project_id, mr_iid)
);
