-- GitHub 托管 + 项目归档（决策 GH-D1 / PA-D1）。
-- 1. 托管端加 github：issue、合入请求、评论、提交状态存 GitHub，合入由人在 GitHub 点；本期不接 CI 取证（单测类检查项走本机 runner）。
alter table project drop constraint project_forge_check;
alter table project add constraint project_forge_check check (forge in ('gitlab', 'local', 'github'));

-- 2. 归档：只打标记不删数据。引用 project 的表都没有级联删除，event 等只追加表也删不了，物理删除走不通；
--    归档项目读不限、写拒绝（runWrite 兜底），列表与对账默认跳过。
alter table project add column archived_at timestamptz;
alter table project add column archived_by text;

-- 3. 线索来源加 GitHub issue
alter table lead drop constraint lead_source_type_check;
alter table lead add constraint lead_source_type_check check (source_type in ('conversation', 'meeting', 'document', 'gitlab_issue', 'github_issue', 'customer_feedback', 'mr_review', 'during_work', 'arch', 'post_merge'));
