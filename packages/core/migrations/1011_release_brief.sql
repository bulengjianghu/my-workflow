-- 放行门改造（审阅页四层）：方案档案多三样给人看的结构化内容，跟着方案版本走（锚点指向同一版图解）。
-- outcome    = 结果一句话（合入后人能感受到的变化；不写做法、代码标识、审核过程）。旧版本为 null，审阅页退回用 summary。
-- deviations = 智能体说明的偏离：[{ what, agreed, actual, why, impact, anchor?, covers?, class? }]，anchor 对应图解里的 data-anchor。
-- areas      = 动了哪里：[{ name, paths, anchor?, hard? }]，GIX 按合入请求实际改动把文件归到各区域、算规模。
alter table plan_doc add column outcome text;
alter table plan_doc add column deviations jsonb not null default '[]'::jsonb;
alter table plan_doc add column areas jsonb not null default '[]'::jsonb;
