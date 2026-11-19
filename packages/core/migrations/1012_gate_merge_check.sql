-- L-40：合入门判门时核对合入请求能不能干净合进目标分支，结果跟着门判存下来。
-- merge_check = { state: clean | conflict | checking | unknown, target_branch, target_sha, files[], detail }；
-- target_sha 是判门那一刻目标分支的头提交：目标分支之后前进了，这条门判就过期（审阅页 / 本地合入都按它判，要重跑 gate_check）。
-- 这之前的门判为 null（没核对过冲突；本地合入时 mergeInto 自己仍会拦冲突）。
alter table gate_decision add column merge_check jsonb;
