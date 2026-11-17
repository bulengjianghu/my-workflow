-- GitLab 不通时头提交回退到 GIX 记录（决策 R-D12）：记下这次判定 / 执行用的头提交从哪来
-- null = GitLab 实时取到（之前的全部门判都是）；否则 {source:'gix_record', record, recorded_at, reason, other_record, local_present}
alter table gate_decision add column head_source jsonb;
alter table runner_run add column head_source jsonb;
