-- gix#10010 / L-35：人放行多审一轮。每行 = 人放行了一次，本任务交叉审核轮数上限 = 2 + 行数。
-- 只给人（review_allow 不挂 MCP），必填原因；不删不改，留痕。
create table review_allowance (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  reason text not null check (length(reason) between 1 and 500),
  granted_by text not null,
  created_at timestamptz not null default now()
);
create index review_allowance_task on review_allowance(task_id);
