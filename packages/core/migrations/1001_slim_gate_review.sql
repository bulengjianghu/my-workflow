-- 精简改造 P1（11-18）：合入门与交叉审核瘦身。
-- B2：不再发审核者专用令牌（意见按审核会话号关联到 review_run）→ token_sha256 可空；
--     最近一次没审成时人可决定这次不审 → status 加 waived。
alter table review_run alter column token_sha256 drop not null;
alter table review_run drop constraint review_run_status_check;
alter table review_run add constraint review_run_status_check check (status in ('running', 'done', 'failed', 'aborted', 'waived'));
-- B6：项目「门已强制」时间（只给人设置）。没设不做绕过扫描；设了只扫这之后合入、关联 GIX 任务的 MR。
alter table project add column gate_enforced_at timestamptz;
