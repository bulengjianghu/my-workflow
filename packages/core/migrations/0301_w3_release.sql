-- W3 发版：候选包名（如 rc2）与出包时间，就绪一览「发版包指纹 + 候选包名与出包时间」要显示。只加列。
alter table release add column candidate_label text;
alter table release add column candidate_built_at timestamptz;
