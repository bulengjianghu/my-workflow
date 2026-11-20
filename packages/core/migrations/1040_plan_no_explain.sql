-- gix#10014（L-42 方向 1；K-31 人授权选 A）：方案档案不画图时，智能体写一句为什么（放行门在图的位置显示「智能体判断不需要图解：<理由>」）。
-- 可为空：旧版本、画了图的版本都是空；撤回时这一列直接删，不丢别的数据。开始档案的理由存在 intent.no_explain（jsonb），不用这一列。
alter table plan_doc add column no_explain text;
