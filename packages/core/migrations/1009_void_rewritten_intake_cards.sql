-- 立项卡重写后旧卡不作废（缺陷）：intake_draft 带 card 重写时只给旧卡写了 payload.rewritten_by，旧卡仍是 revise，
-- 继续占着线索，再次重写报 lead_not_pending「L-x 已在立项卡 K-y 里」。
-- 代码已改为重写时旧卡置 void + replaced_by（与发问卡 replaces 一致，card/ask.ts）；这里清理存量：
-- 已被重写（有 rewritten_by）还停在 revise 的立项卡置 void，补 replaced_by，并按作废卡的既有约定补一条 card.void 事件（event 只追加）。
with voided as (
  update card c
     set status = 'void',
         payload = c.payload || jsonb_build_object('replaced_by', c.payload->>'rewritten_by', 'voided_by', 'migration:1009')
   where c.type = 'intake'
     and c.status = 'revise'
     and c.payload ? 'rewritten_by'
  returning c.id, c.code, c.project_id, c.payload->>'rewritten_by' as replaced_by
)
insert into event(actor, action, project_id, subject_type, subject_id, payload)
select 'system:migration:1009', 'card.void', v.project_id, 'card', v.id::text,
       jsonb_build_object('card', v.code, 'task_id', null, 'why', '立项卡已重写为 ' || v.replaced_by || '，升级时作废旧卡', 'replaced_by', v.replaced_by, 'voided_by', 'migration:1009')
  from voided v;
