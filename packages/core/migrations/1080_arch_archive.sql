-- 架构台 × GIX 融合 W4 补丁（fx-g6；59 号裁决 C-8，X10「合入后尝试归档」）：
-- G11 合入后，对由 R3（线索 source.design）拆出、任务都已合入的设计，执行机跑 arch sketch archive <设计>。
-- 一个（架构台项目, 设计）一行：archived 归档成功（不再重复跑）/ failed 没过（三关不过、环境异常），等下一次合入再试。
create table arch_design_archive (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  arch_project text not null,
  design text not null,
  status text not null check (status in ('archived', 'failed')),
  attempts integer not null default 0,
  -- 最近一次是哪个合入触发的
  last_mr_iid integer,
  note text,
  result jsonb,
  commit_sha text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (arch_project, design)
);
