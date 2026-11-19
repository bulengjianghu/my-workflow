# 任务模型质量（IQ）— 分支 claude/intent-quality-2835c1

提交：9a68c93（核对：agent 类别 / 出处定位 / 术语）、6b40135（缩写路径给全路径）、88b055c（界面 + 演示 + 截图）、535ab1d（技能 gix-claim 4.9.0 / gix-intake 4.7.0 + 决策 IQ-D1..D8）。未推送、未合入。

给并行会话（放行门 / 合入门）的提醒：
- `source.kind` 多了 `"agent"`（带 `why`）；旧数据读时归一。`IntentView` 多了可选字段 `lint / inferred / unlocated / agent`；`intentBrief` 多了 `agent`。
- 我没改 05-review.js、10-x-release.js、11-live.js 的任务审阅页；只在 10-v5.js 的 `srcTag` 加了 agent 与「待补到行」显示（放行门抽屉会受影响，属预期）。
- `glossaryOf` 对项目 gix（没配过时）返回新预置表 GIX_GLOSSARY，图解核对的用词建议会随之变化（advice，不影响 ok）。
- 演示：`GIX3_HOME=<临时目录> node packages/server/scripts/intent-demo.ts --port 7395`（schema intentqdemo）。
