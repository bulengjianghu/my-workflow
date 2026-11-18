-- 开始门（S1 / S2 / S4，计划「接口约定」第 2 条）：方案档案与开始档案共用 plan_doc，同一序号（version 跨两种 phase 连续编号）。
-- phase = 'start'：开始档案（任务模型 intent + 当时检查项快照 checks_baseline）；phase = 'plan'：方案档案（旧数据全部是 plan）。
-- 仍只追加：ADD COLUMN 不触发行级触发器；只追加函数比较的是 to_jsonb(old) - 'explain_lint'，新增列自动纳入比较，
-- 所以插入后 phase / intent / checks_baseline 都改不了，唯一例外仍是 explain_lint 首次回填。这里重建一次函数只为写清口径（逻辑不变）。
alter table plan_doc add column phase text not null default 'plan' check (phase in ('start', 'plan'));
alter table plan_doc add column intent jsonb;
alter table plan_doc add column checks_baseline jsonb;
alter table plan_doc add constraint plan_doc_start_has_intent check (phase <> 'start' or (intent is not null and checks_baseline is not null));

create index plan_doc_task_phase on plan_doc(task_id, phase, version desc);

create or replace function plan_doc_append_only() returns trigger language plpgsql as $$
begin
  -- 唯一例外：插入后回填一次 explain_lint（K3-D5）；其余列（含 1007 的 phase / intent / checks_baseline）一律不能改
  if tg_op = 'UPDATE' and old.explain_lint is null and (to_jsonb(old) - 'explain_lint') = (to_jsonb(new) - 'explain_lint') then
    return new;
  end if;
  raise exception 'plan_doc 只追加，不能 % ', tg_op;
end;
$$;
