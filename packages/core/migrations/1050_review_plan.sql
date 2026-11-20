-- gix#10016（K-37 人确认）：交叉审核的「怎么审」由人在开始门配。
-- 1) 项目默认审法（在项目的规则页里配）：{ mode: skip | review, rounds: [{ reviewer?, model?, effort? }], note? }；空 = 没设，开始门预填 GIX 按风险算的建议。
-- 2) 每次审核记下：谁配的（human 你配的 / project 项目默认 / gix GIX 建议；旧记录为空 = 按今天的规则）、用的模型、推理强度、当时计划审几轮。
-- 任务的审法本身随开工约定存在开始档案的 intent.review（jsonb）里，不另建表。
-- 只加列，不删不改旧数据；撤回时把这几列删掉即可。
alter table project add column review_policy jsonb;

alter table review_run add column configured_by text check (configured_by in ('human', 'project', 'gix'));
alter table review_run add column model text;
alter table review_run add column effort text;
alter table review_run add column plan_rounds integer;
