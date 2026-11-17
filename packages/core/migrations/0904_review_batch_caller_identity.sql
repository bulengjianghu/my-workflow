-- gix#10006 第 3 轮重做（0901–0903 已在线上执行，内容与编号不改，修正都放这里）：
--  1. 审核者会话改取调用方身份（入参 sessionId → actor agent:<id>），不再查 trail_session；
--     identity_verified 的含义改为「审核者由 GIX 自己拉起（review_run）」，调用方自报的会话号只算已登记（false）。
--  2. 原始输出通常由执行者在审核进程结束后补（审核者在自己会话里拿不到 codex exec -o 的文件）：记收尾人。
--  3. 运行中的 GIX 曾回退到不认 review_batch 的代码，那期间新增的意见没有 review_batch 行：补行。
--  4. 本迁移之前按旧协议（trail_session 核验）建的批次，身份核验永远补不齐：退出收尾门，按历史批次处理，
--     已有的会话号、提示词、原始输出原样保留，identity_verified 保持 false，并写明原因。
alter table review_batch add column finalized_by text;
alter table review_batch add column protocol_note text;

insert into review_batch(id, task_id, round_id, created_by, created_at)
select distinct on (f.batch) f.batch, f.task_id, f.round_id, 'system:migration-0904', f.created_at
from review_finding f
where not exists (select 1 from review_batch b where b.id = f.batch)
order by f.batch, f.created_at, f.id;

update review_batch
   set audit_protocol = false,
       protocol_note = '0904：按旧协议（trail_session 核验）创建，身份核验与收尾无法补齐，按历史批次处理，不挡合入门'
 where audit_protocol;
