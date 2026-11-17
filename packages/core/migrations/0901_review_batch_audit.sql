-- 审核轮次的原始上下文：审核者自己通过 MCP 记录，意见通过 batch 关联到这一轮。
create table review_batch (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  round_id uuid references round(id),
  reviewer_session_id text,
  reviewer_executor text,
  prompt text,
  raw_output text,
  same_as_executor boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now()
);

insert into review_batch(id, task_id, round_id, created_by, created_at)
select distinct on (f.batch, f.task_id) f.batch, f.task_id, f.round_id, 'system:migration-0901', f.created_at
from review_finding f
order by f.batch, f.task_id, f.created_at, f.id;

create index review_batch_task_created on review_batch(task_id, created_at);
