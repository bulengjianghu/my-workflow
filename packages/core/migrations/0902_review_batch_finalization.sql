-- 模型审核的身份核验与原始输出收尾状态。
alter table review_batch add column identity_verified boolean not null default false;
alter table review_batch add column finalized_at timestamptz;

-- 已有批次来自迁移，不能假称已经由审核者完成身份核验或原始输出收尾。
