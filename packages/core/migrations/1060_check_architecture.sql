-- 架构台 × GIX 融合 W1（FX-D3）：检查项加类别「架构」architecture。
-- 命令是架构台的 arch gate（契约 X3），本机 runner 在 MR 头提交的干净 worktree 里跑，红绿按退出码；守卫型，不要求改前红。
alter table "check" drop constraint check_category_check;
alter table "check" add constraint check_category_check check (category in ('unit', 'local_smoke', 'iphone', 'android', 'manual', 'regression', 'architecture'));
