-- 精简改造 B3（11-18）：runner 副作用常驻授权。人登记「某项目（可细到任务 + 检查项）允许某种副作用」，
-- check_run 遇副作用时全部被有效授权覆盖就直接跑（consent 记 via=standing + 授权号），否则仍出发问卡。
-- 只给人（runner_allow / runner_revoke 不挂 MCP）；不删，撤销记 revoked_at，留痕。
create table runner_grant (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  -- 不填 = 全项目；check_code 必须和 task_id 一起给（检查项编号按任务）
  task_id uuid references task(id),
  check_code text,
  -- 副作用关键词：RunSpec.side_effects 的某个值等于它或包含它即算覆盖
  effect text not null check (length(effect) between 1 and 100),
  reason text not null check (length(reason) between 1 and 500),
  granted_by text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text,
  check (check_code is null or task_id is not null)
);
create index runner_grant_project on runner_grant(project_id) where revoked_at is null;
