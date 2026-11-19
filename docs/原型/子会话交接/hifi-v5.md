# 高保真 v5（开始门 / 放行门按低保真 v5.8）· 11-18

- 临时 Artifact（验收稿，私有）：https://claude.ai/artifact/3EvihWoP68e4DSF4wch7CL （版本 1795003368-4904）
- 原型 5YP2J7xYiCJgu2YWTRQjhf 未动；等主会话说「可以发布」后，用 hifi-v5-src/work/ 下的 index.html、prototype.html、gates.html、explain/* 原地更新它。
- 源与脚本：hifi-v5-src/（build_gates.py 从低保真 v5.8 生成 gates.html；patch_proto.py 给 v4.1 prototype.html 加路由；hifi.css 视觉层；rel.js 放行门数据模型；shell.js 演示面板 / 注记 / 主题；measure.js 字数口径）。scratchpad 曾被清空过一次，以这里为准。

## 结构
- prototype.html（v4.1 外壳）新增 12-gates.js：#/waiting → 新「等你」；#/gate/{a0,a,a2,b,c,c2,c3,m} → gates.html 内嵌；侧栏高亮、面包屑、「等你」角标（5 / 4）、深浅色都和内嵌页同步，内嵌页内跳转不重载。其他页面保持 v4.1。
- gates.html：低保真 v5.8 的信息架构和交互原样，换成 v4.1 的 token 与组件；演示切换器收进右下「演示」面板；设计注记做成右侧栏，默认收起。

## 两条实现层验收项
1. 报告绑定运行记录：每次运行按提交 + 流水线 + 检查项存 log；单项报告、门禁报告、端到端报告都从记录读。当前提交没结果：写运行中，下面放旧报告并标「验的是 X，不算当前提交」。端到端没有当前提交记录：卡片写「当前提交尚无验证记录」，报告里旧记录留 V-207 · 52ef697。新状态「失败后推了新提交」：顶部写「上一版 7a1c2e0 6/7」，报告里旧报告是未通过的原文。
2. C7 回归贯穿：首屏一行「并发立项回归：同一批建出两个任务 · 回归改动 7a1c2e0 · 曾修于 3c1d9e4」；审核行写「修过（3c1d9e4），7a1c2e0 回归」并带失败报告和改动；失败报告里有归因和「看引起回归的改动 7a1c2e0」；新证据 diff-c7reg（52ef697 → 7a1c2e0，查同批任务挪到锁外）、diff-c7fix（9c4e1b2 改回）。

## 字数（同一计数脚本，低保真 v5.8 → 高保真）
见回复正文的表。

## 发布（11-18）
- 375 补测「整单打回 → 写意见 → 确认 → 撤销」真实点击通过：只一份确认框（底部弹层）；结论、卡片、时间线都有意见原文；撤销后结论回到「检查已通过 · 还有 1 处待你认可」，「去看待认可」「整单打回…」「认可 / 打回这处」恢复，等你角标 4 → 5。截图 shots/375-补测1~3。
- 原型 5YP2J7xYiCJgu2YWTRQjhf：基于线上 1794992076-bebd，无冲突、未用 force。1795005435-ee48 更新 prototype.html、新增 gates.html；1795005509-cc05 把外壳 index.html 恢复为原文（上一版多带了一行结尾标签）。explain/* 原样保留。
- 线上 prototype.html、gates.html 的 sha256 与本地自检文件一致（8d7d6ea3…、e0b4d413…）。

## 新旧样例统一（11-19）
- 验收稿 3EvihWoP68e4DSF4wch7CL → 1795051240-cc26；原型 5YP2J7xYiCJgu2YWTRQjhf → 1795052900-f98e（外壳 index.html 保持原样，explain/* 保留，新增 gix-data.js）。
- 线上文件下载到 hifi-v5-src/live-accept、live-proto，sha256 与本地成品、两边互相逐个一致。
- 截图：hifi-v5-src/shots-live/（在下载的验收稿文件上起本地服务截的，1440 / 375 各 4 张）。
