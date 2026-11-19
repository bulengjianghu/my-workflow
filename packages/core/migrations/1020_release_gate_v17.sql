-- 放行门第 17 版（落地文档 P3；决策 P3-D*）。
-- 1) 打回带锚点、能撤销：feedback_reject 加 scope（whole 整单 / part 只打回某一处）、anchor（打回的是哪一处，如 { kind: 'deviation', ref: 'd1', what }）、
--    consequence（确认时给人看的后果和大概时长，原样存下）、withdrawn_*（人撤销打回；记录本身不删）。
--    撤销时同一事务把打回对应的人工审核意见结论记成 withdrawn（不再挡门），所以 review_finding.conclusion 放宽一个值。
-- 2) 运行固化（验收项 b）：check_run_scope 每次检查运行开始时记下当时的验收集合、每项定义和取证方式；只插不改（同一运行重复看到不覆盖）。
--    之后的授权、撤销、检查项增删都不改写已经发生的运行。

alter table feedback_reject add column scope text not null default 'whole' check (scope in ('whole', 'part'));
alter table feedback_reject add column anchor jsonb;
alter table feedback_reject add column consequence text;
alter table feedback_reject add column withdrawn_at timestamptz;
alter table feedback_reject add column withdrawn_by text;
alter table feedback_reject add column withdrawn_note text;

alter table review_finding drop constraint if exists review_finding_conclusion_check;
alter table review_finding add constraint review_finding_conclusion_check check (conclusion in ('open', 'fixed', 'wont_fix', 'out_of_scope', 'withdrawn'));

create table check_run_scope (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  commit_sha text not null,
  -- 哪次运行：流水线 #id / 本机 runner RN-… / 人工 / Remote … / 合入门（本地托管没有流水线时）
  run_ref text not null,
  -- 运行是怎么被 GIX 看到的：gate（判门）/ evidence（取证）/ runner（本机 runner 开跑）
  seen_via text not null,
  started_at timestamptz not null default now(),
  -- [{ code, name, category, when, criteria, required_level, source, how }]，how = 取证方式（人话）
  checks jsonb not null default '[]'::jsonb,
  unique (task_id, commit_sha, run_ref)
);
create index check_run_scope_task on check_run_scope(task_id, started_at);
create function check_run_scope_frozen() returns trigger language plpgsql as $$
begin
  raise exception 'check_run_scope 只插不改：已经发生的运行不改写';
end $$;
create trigger check_run_scope_no_update before update on check_run_scope for each row execute function check_run_scope_frozen();
