-- 精简改造审核第 2 轮（Codex r2 F11 / G2）。
-- F11：门判记下按哪版规则判的。新门判写 2（gate 模块 GATE_RULES_VERSION）；旧门判为 null，读取侧按旧规则（过期）处理。
alter table gate_decision add column rules_version integer;
-- G2：门判取作业的那条流水线（pipeline_id、via = head_pipeline | sha、流水线自身 sha），与绑定的源头 SHA（head_sha）分开留。
alter table gate_decision add column pipeline jsonb;
