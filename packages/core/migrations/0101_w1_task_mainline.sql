-- W1 任务主线：立项草稿内容、卡的附带数据、拍板问题、轮次会话 id。
-- 只加列，不改 0001 的约束。

-- 卡的附带数据：立项说明（线索、整合结论、范围、轻重缓急、档位建议、issue 处理、依赖）、
-- 方案与验证卡锁定的两个版本、审批卡的改前改后、回退前阶段等。
alter table card add column payload jsonb not null default '{}';

-- 立项结论落在任务上（立项卡确认后定稿；任务详情要显示）
alter table task add column summary text;
alter table task add column scope jsonb not null default '{}';
alter table task add column priority text check (priority in ('high', 'medium', 'low'));
alter table task add column priority_reason text;
-- 立项时按规则算出的默认档（档位只升不降的下限）
alter table task add column rule_tier text check (rule_tier in ('large', 'medium', 'small', 'tiny'));

-- 方案 / 验证设计附带的拍板问题（出卡时搬到卡上）
alter table plan_version add column questions jsonb not null default '[]';
alter table verify_design add column questions jsonb not null default '[]';

-- 领取轮次的智能体会话 id（MCP 拿不到会话头，入参带，见决策 W0-D5）
alter table round add column session_id text;
create index round_actor_active on round(actor) where ended_at is null;
