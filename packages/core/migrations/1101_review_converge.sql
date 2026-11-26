-- gix#10023：交叉审核收敛。
-- 审核意见带结构化标签（严重度 / 类别 / 是否本任务范围 / 是否上一轮修复引起的回归 / 位置）；旧意见全为 null（判停按「高」算）。
alter table review_finding add column severity text check (severity in ('critical', 'high', 'medium', 'low'));
alter table review_finding add column category text;
alter table review_finding add column in_scope boolean;
alter table review_finding add column regression boolean;
alter table review_finding add column file text;

-- 每次审核：round = 普通一轮；recheck = 收敛后对修复补的复核（不算进开始门配的轮数）。
-- base_sha：第 2 轮起审核范围的起点（上一轮审过的提交）；null = 整个合入请求。
-- converge：这一次审完 GIX 的判停结论 { converged, blocking, light, leads, repeat }；旧记录 null。
alter table review_run add column kind text not null default 'round' check (kind in ('round', 'recheck'));
alter table review_run add column base_sha text;
alter table review_run add column converge jsonb;
