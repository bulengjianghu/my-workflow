-- 只让启用新审核协议后创建的批次受身份核验和收尾门禁约束。
alter table review_batch add column audit_protocol boolean not null default false;
