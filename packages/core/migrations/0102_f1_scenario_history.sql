-- F1-10：回归场景改动留历史（人直接改 / 审批卡确认后改，各追加一条：时间、谁、操作、改前改后、理由、卡）
alter table regression_scenario add column history jsonb not null default '[]';
