-- 精简改造 P1 审核第 1 轮（Codex，F4 / F16）。
-- F4：意见批次按明确的 review_run id 关联到那次 GIX 拉起的审核（原来按会话号字符串关联，审完后迟到写入也会被算进去）。
--     回填只认「当时就关联上了」的批次：identity_verified = true、同一任务、会话号一致、建于那次审核起止之间。
alter table review_batch add column review_run_id uuid references review_run(id);
create index review_batch_review_run on review_batch(review_run_id) where review_run_id is not null;
update review_batch b set review_run_id = v.id
  from review_run v
 where b.review_run_id is null
   and b.identity_verified
   and v.session_id = b.reviewer_session_id
   and v.task_id = b.task_id
   and b.created_at >= v.created_at
   and (v.finished_at is null or b.created_at <= v.finished_at);
-- F16：人决定不审（review_waive）的理由与操作者另存，原失败原因 error 不再被覆盖 / 截断。
alter table review_run add column waived_by text;
alter table review_run add column waive_reason text;
alter table review_run add column waived_at timestamptz;
