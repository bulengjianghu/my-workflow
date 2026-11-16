-- K1 去框定 + issue 为任务（会后改造 X1 X2 X3 X4 X5 X9 X11 X12 X16）。
-- 旧数据按事实映射：阶段 → 事实态、档位丢弃、方案 / 验证设计 → 方案档案（只追加）、缺陷子步骤 → 执行节点、
-- 方案 / 验证 / 方案与验证卡 → 发问卡（已拍板的留作过程记录，待确认的作废）、归因卡 → 审批卡。

-- ───────── 任务：事实态 + GitLab issue ─────────

alter table task add column status text not null default 'open' check (status in ('open', 'merged', 'done', 'dropped', 'shelved'));
alter table task add column issue_iid integer;
alter table task add column issue_url text;
alter table task add column issue_note_id text;

update task set status = case
  when stage in ('done', 'dropped', 'shelved') then stage
  when stage in ('merge', 'accept') then 'merged'
  else 'open' end;

-- 主 issue → 任务号（同项目同 issue 只给最早的任务；其余保留旧编号，issue_iid 留空）
with m as (
  select t.id, ti.issue_iid, ti.issue_url,
         row_number() over (partition by t.project_id, ti.issue_iid order by t.created_at, t.id) as rn
    from task t join task_issue ti on ti.task_id = t.id and ti.role = 'main')
update task t set issue_iid = m.issue_iid, issue_url = m.issue_url
  from m where m.id = t.id and m.rn = 1;

alter table task drop constraint task_check;
update task set code = '#' || issue_iid, no = issue_iid where issue_iid is not null;
alter table task add constraint task_code_issue check (issue_iid is null or (code = '#' || issue_iid and no = issue_iid));
create unique index task_project_issue on task(project_id, issue_iid) where issue_iid is not null;

-- ───────── 方案档案（plan_version + verify_design → plan_doc，只追加） ─────────

create table plan_doc (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id) on delete cascade,
  version integer not null check (version >= 1),
  body text not null,
  summary text,
  explain_path text,
  explain_sha256 text,
  impact_paths text[] not null default '{}',
  rejected jsonb not null default '[]',
  ask_codes text[] not null default '{}',
  legacy jsonb,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (task_id, version)
);

insert into plan_doc(task_id, version, body, explain_path, impact_paths, legacy, created_by, created_at)
select task_id, row_number() over (partition by task_id order by created_at, kind_order, v) as version, body, explain_path, impact_paths, legacy, created_by, created_at
  from (
    select task_id, version as v, 0 as kind_order, body, explain_path, impact_paths,
           jsonb_build_object('from', 'plan_version', 'version', version, 'status', status, 'locked_at', locked_at, 'locked_by', locked_by) as legacy,
           created_by, created_at
      from plan_version where status <> 'void' or locked_at is not null
    union all
    select v.task_id, v.version, 1, '验证设计 v' || v.version || '（迁移）：检查项 ' ||
             coalesce((select string_agg(c->>'code', '、') from jsonb_array_elements(v.checks) c), '无'),
           v.explain_path,
           coalesce((select p.impact_paths from plan_version p where p.task_id = v.task_id and p.created_at <= v.created_at order by p.created_at desc limit 1), '{}'),
           jsonb_build_object('from', 'verify_design', 'version', v.version, 'status', v.status, 'locked_at', v.locked_at, 'locked_by', v.locked_by, 'missing_by_rule', v.missing_by_rule),
           v.created_by, v.created_at
      from verify_design v where v.status <> 'void' or v.locked_at is not null
  ) x;

create function plan_doc_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'plan_doc 只追加，不能 % ', tg_op;
end;
$$;
create trigger plan_doc_no_update before update or delete on plan_doc for each row execute function plan_doc_append_only();

-- ───────── 检查项：来源（规则要求 / 智能体加） ─────────

alter table "check" add column source text not null default 'agent' check (source in ('rule', 'agent'));
update "check" set source = 'rule' where from_rule_id is not null;
alter table "check" drop column verify_design_id;

-- ───────── 执行节点（智能体自报，名字自定） ─────────

create table milestone (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id) on delete cascade,
  round_id uuid references round(id),
  name text not null,
  note text,
  actor text not null,
  created_at timestamptz not null default now()
);
create index milestone_task on milestone(task_id, created_at);

insert into milestone(task_id, name, note, actor, created_at)
select task_id,
       case step when 'reproduce' then '复现' when 'root_cause' then '根因' when 'trace_source' then '查来源' else '观测中' end,
       body::text, created_by, created_at
  from defect_step;

-- ───────── 卡：发问 ask + 立项 / 审批 / 绕过 ─────────

alter table card drop constraint card_type_check;
alter table card drop constraint card_subject_type_check;
alter table card drop constraint card_reason_check;

update card set status = 'void' where status = 'pending' and type in ('plan', 'verify', 'plan_verify', 'attribution');
update card set payload = payload || jsonb_build_object('legacy_type', type, 'legacy_reason', reason, 'mode', 'blocking')
 where type in ('plan', 'verify', 'plan_verify');
update card set type = 'ask', subject_type = 'ask' where type in ('plan', 'verify', 'plan_verify');
update card set payload = payload || jsonb_build_object('legacy_type', 'attribution'), type = 'approval', subject_type = 'rule_change'
 where type = 'attribution';
update card set reason = 'other' where reason in ('plan_changed', 'test_changed');
-- 立项卡的档位题随档位一起去掉（已拍板的答案留在 answers 里）
update card set questions = coalesce((select jsonb_agg(q) from jsonb_array_elements(questions) q where q->>'id' <> 'tier'), '[]'::jsonb)
 where type = 'intake';

alter table card add constraint card_type_check check (type in ('intake', 'ask', 'approval', 'bypass'));
alter table card add constraint card_subject_type_check check (subject_type in ('intake', 'ask', 'rule_change', 'waiver', 'merge_request'));
alter table card add constraint card_reason_check check (reason in ('first', 'other'));

-- ───────── 执行段（原领取轮次）：不再分种类 ─────────

alter table round drop column kind;

-- ───────── 审核意见批次（审核轮次从批次推导） ─────────

alter table review_finding add column batch uuid;
update review_finding set batch = coalesce(round_id, id);
alter table review_finding alter column batch set not null;
alter table review_finding alter column batch set default gen_random_uuid();

-- ───────── 删掉的框定：档位、阶段、缺陷子步骤、锁定版本、issue 待建 ─────────

alter table rule drop column tier;
alter table task drop column tier;
alter table task drop column tier_source;
alter table task drop column tier_reason;
alter table task drop column rule_tier;
alter table task drop column stage;
alter table task drop column sub_status;
alter table task drop column intake_skipped_reason;
drop table defect_step;
drop table verify_design;
drop table plan_version;
drop table task_issue_pending;
