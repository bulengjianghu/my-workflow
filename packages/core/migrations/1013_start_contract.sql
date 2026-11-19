-- P1 开始门（第 17 版 S5 / S6 / S7）：开始门卡 + 只追加的「确认 / 撤销确认」记录。
-- 1. 新卡类型 start（开始门确认卡）：智能体的任务理解里有推断或方向取舍时出这张卡，人逐条标对错、就地改写、选方向，
--    确认 / 按修订确认 / 退回重写。卡挂任务（task_id 非空）。
-- 2. start_confirm：人每次确认、按修订确认、撤销确认都追加一行，不改不删（同 event / plan_doc）。
--    kind = confirm：items 是随这次确认生效的全部条文（最终文本 + 来历 you / agent + 出处），doc_version 是同一事务里追加的那版开始档案；
--    kind = revoke：撤销最近一次确认（要改约定先撤销）。当前有效的约定由任务视图按这张表 + 开始档案推出（start_contract），各处只读它。
alter table card drop constraint card_type_check;
alter table card add constraint card_type_check check (type in ('intake', 'ask', 'approval', 'bypass', 'start'));
alter table card drop constraint card_subject_type_check;
alter table card add constraint card_subject_type_check check (subject_type in ('intake', 'ask', 'rule_change', 'waiver', 'merge_request', 'start'));

create table start_confirm (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  seq int not null,
  kind text not null check (kind in ('confirm', 'revoke')),
  card_id uuid references card(id),
  doc_version int,
  goal_line text,
  items jsonb not null default '[]',
  direction jsonb,
  revisions jsonb not null default '[]',
  reason text,
  by text not null,
  via text check (via in ('ui', 'chat', 'cli')),
  quote text,
  at timestamptz not null,
  unique (task_id, seq),
  check (kind <> 'confirm' or doc_version is not null)
);
create index start_confirm_task on start_confirm(task_id, seq desc);

create function start_confirm_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'start_confirm 只追加，不能 % ', tg_op;
end;
$$;
create trigger start_confirm_no_update before update or delete on start_confirm for each row execute function start_confirm_append_only();
create trigger start_confirm_no_truncate before truncate on start_confirm for each statement execute function start_confirm_append_only();
