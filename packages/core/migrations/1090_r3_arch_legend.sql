-- 第三轮 S2（89 号方案）：方案档案存一份落点图例（GIX 交方案时调架构台 arch summary 的结果：模块名、一句话、层、父模块、深链）。
-- plan_doc 只追加：插入时一并写，之后不改。旧版本为 null（放行门退回用卡上存的图例，再没有就只显示名字）。
alter table plan_doc add column arch_legend jsonb;
