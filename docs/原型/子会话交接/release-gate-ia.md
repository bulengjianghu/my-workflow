# 放行门四层（分支 claude/release-gate-ia-5b3c56，未合入、未推送）
提交：213f2af 服务端（迁移 1011 + task_get brief）/ 391deff 界面（10-x-release.js）/ 32124f2 技能、模板 v5、决策 RG-D1–D10
与立项卡 v3（claude/intake-card-v3-ed71fb）预合并 git merge-tree 无冲突：本分支没动 01-head.html、10-v5.js；11-live.js 两边改的是不同段。
新迁移 1011_release_brief.sql：后合的分支若也加 1011 要改号。
演示：GIX3_HOME=<临时目录> node packages/server/scripts/release-demo.ts --port 7393（gix3_test 库 schema releasedemo）。
已知非本分支问题：packages/cli/test/k5-skills.test.ts 期望 gix-lead 版本 4.x，main 上 gix-lead 已是 5.0.0（gix#10011 升的）→ 1 条失败。
