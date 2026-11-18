-- 精简改造审核第 3 轮（Codex r3 H2）：合并结果流水线的取证。
-- evidence.commit_sha 仍是源头 SHA（门绑定的 MR 头提交，合入门按它匹配证据）；
-- tested_sha 记实际受测的提交（合并结果流水线 = GitLab 临时合并提交；普通流水线 / 其他来源 = 同 commit_sha）。
alter table evidence add column tested_sha text;
-- 旧证据没区分过：受测提交就是落账的提交
update evidence set tested_sha = commit_sha where tested_sha is null and commit_sha is not null;
