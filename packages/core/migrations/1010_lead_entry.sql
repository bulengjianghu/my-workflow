-- gix#10011 线索 → 任务入口：
-- 1. 线索 = 原话（text）+ 当前结论（conclusion）：有新结论只改结论、原话保留，改前内容在 lead.amend 事件里；
-- 2. 智能体自建的任务（created_by = agent:*）标出来、进「等你」等人「留着 / 不做」（K-20 q1 = visible，不硬拦）：
--    created_via 记任务从哪来（open / claim / intake 不出卡直接建 / card 人确认立项卡后建），self_made_ack_* 记人看过（留着）。
--    人确认立项卡建的任务（哪怕是智能体在对话里代录确认）不算自建。
--    存量任务一律记为已看过：只打标签，不一次涌进「等你」。
alter table lead add column conclusion text;

alter table task add column created_via text check (created_via in ('open', 'claim', 'intake', 'card'));
alter table task add column self_made_ack_at timestamptz;
alter table task add column self_made_ack_by text;

update task t
   set created_via = e.via
  from (select distinct on (subject_id) subject_id, payload->>'via' as via
          from event where action = 'task.create' and payload->>'via' in ('open', 'claim', 'intake')
         order by subject_id, id) e
 where e.subject_id = t.id::text;

update task t set created_via = 'card'
 where exists (select 1 from card c where c.type = 'intake' and c.status = 'confirmed' and c.task_id = t.id);

update task set self_made_ack_at = now(), self_made_ack_by = 'system:migration:1010' where created_by like 'agent:%';
