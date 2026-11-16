-- K3（11-16 会后改造 X7 / X8）：图解核对 + 合入门回写 GitLab
-- 1. 项目技术名词表（null = 用默认表）
alter table project add column glossary jsonb;

-- 2. 方案档案每版的图解核对结果（plan_submit 时跑；plan_doc 只追加，插入时一并写）
alter table plan_doc add column explain_lint jsonb;

-- 3. 门判时的图解核对（按 MR 实际改动规模重核）+ 回写 GitLab 的结果（commit status / MR 备注；写失败不影响判定）
alter table gate_decision add column explain_check jsonb;
alter table gate_decision add column gitlab_sync jsonb;

-- 4. MR 上那条 GIX 备注（同一条更新，不刷新多条）
alter table task_mr add column gix_note_id text;

-- 5. plan_doc 仍只追加；唯一例外：插入后回填一次 explain_lint（核对要在规则要求项自动补上之后跑，见决策 K3-D5）
create or replace function plan_doc_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old.explain_lint is null and (to_jsonb(old) - 'explain_lint') = (to_jsonb(new) - 'explain_lint') then
    return new;
  end if;
  raise exception 'plan_doc 只追加，不能 % ', tg_op;
end;
$$;
