-- 精简改造审核第 3 轮（Codex r3 G12）。
-- SL-R2-D2 起到 / 超建议轮数只提示、不再出阻塞发问卡，review_run 也不再写 card_id；
-- 但升级前已挂在 review_run.card_id 上、仍待答的「到审核轮数上限」发问卡还让任务显示等人（task/state.ts 数待答 ask 卡）。
-- 这里把这些卡置为 void（保留卡记录与 review_run.card_id 关联，payload 记作废来源），
-- 并按作废卡的既有约定（card/create.ts、card/ask.ts：action = card.void，subject = card，payload { card, task_id, why }）补一条事件；
-- event 只追加（触发器只拦 update / delete / truncate），这里只 insert。
-- 事件时间取迁移执行时刻：这些卡确实挂到升级时才作废，等人区间截到这里（trail/slices.ts VOID_AT_SQL 取 card.void 事件时间）。
with voided as (
  update card c
     set status = 'void',
         payload = c.payload || jsonb_build_object('voided_by', 'migration:1006', 'void_reason', 'review_limit_card')
   where c.status = 'pending'
     and c.type = 'ask'
     and exists (select 1 from review_run r where r.card_id = c.id)
  returning c.id, c.code, c.project_id, c.task_id
)
insert into event(actor, action, project_id, subject_type, subject_id, payload)
select 'system:migration:1006', 'card.void', v.project_id, 'card', v.id::text,
       jsonb_build_object('card', v.code, 'task_id', v.task_id, 'why', '审核轮数到上限只提示、不再等人（SL-R2-D2），升级时作废旧轮数卡', 'voided_by', 'migration:1006')
  from voided v;
