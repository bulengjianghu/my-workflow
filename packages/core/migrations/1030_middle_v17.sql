-- 中间第 17 版（落地文档 P2；决策 P2-D*）：不出题，只记录；动到约定才回开始门。
-- 1) 回开始门（M2–M5）：新卡类型 back = 一笔「待授权提案」（五种情况的哪一种、改前改后、四段出题）。
--    人授权 = 追加一行 start_confirm(kind='amend')：随这次授权生效的全部条文（改了的来历 you、注明来自哪张卡）+ 同一事务追加的那版开始档案。
--    没答就按原约定合入 → 卡作废（card.void 事件留时间）。
-- 2) 对话里等人（M1）：chat_wait 只追加——wait（停在对话里等人）/ resume（已继续）/ question / answer（问答原话或转述）。
--    当前状态由任务视图按每个会话最后一条 wait / resume 推出。
-- 3) 免审（M7）：review_skip 只追加——智能体为很简单的任务记「免审 + 理由」。

alter table card drop constraint card_type_check;
alter table card add constraint card_type_check check (type in ('intake', 'ask', 'approval', 'bypass', 'start', 'back'));
alter table card drop constraint card_subject_type_check;
alter table card add constraint card_subject_type_check check (subject_type in ('intake', 'ask', 'rule_change', 'waiver', 'merge_request', 'start', 'back'));

alter table start_confirm drop constraint start_confirm_kind_check;
alter table start_confirm add constraint start_confirm_kind_check check (kind in ('confirm', 'revoke', 'amend'));
alter table start_confirm drop constraint start_confirm_check;
alter table start_confirm add constraint start_confirm_check check (kind = 'revoke' or doc_version is not null);

create table chat_wait (
  id uuid primary key default gen_random_uuid(),
  -- 同一时刻写的几行（wait + question）按写入顺序排
  n bigserial not null,
  task_id uuid not null references task(id),
  session_id text not null,
  kind text not null check (kind in ('wait', 'resume', 'question', 'answer')),
  -- question / answer：原话（quoted=true，钩子采的或人原样贴的）或智能体的转述（quoted=false）
  text text,
  quoted boolean not null default false,
  -- 去哪里答：执行人（谁的电脑）、执行端、会话名
  who text,
  executor text,
  session_name text,
  by text not null,
  source text not null default 'agent' check (source in ('agent', 'hook')),
  at timestamptz not null
);
create index chat_wait_task on chat_wait(task_id, at);
create index chat_wait_session on chat_wait(session_id, at);

create table review_skip (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references task(id),
  reason text not null,
  by text not null,
  at timestamptz not null
);
create index review_skip_task on review_skip(task_id, at desc);

create function p2_append_only() returns trigger language plpgsql as $$
begin
  raise exception '% 只追加，不能 %', tg_table_name, tg_op;
end;
$$;
create trigger chat_wait_no_update before update or delete on chat_wait for each row execute function p2_append_only();
create trigger chat_wait_no_truncate before truncate on chat_wait for each statement execute function p2_append_only();
create trigger review_skip_no_update before update or delete on review_skip for each row execute function p2_append_only();
create trigger review_skip_no_truncate before truncate on review_skip for each statement execute function p2_append_only();
