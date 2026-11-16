# gix3 规则

`gix3/` 是 GIX 新版（11-16 起按方案页第 16 版 / 原型第 4 版改造，见 `docs/会后改造计划.md`）的独立开发目录。仓库根目录及同级目录（gix-next、gix-server、gix-web、gix-agent、gix-qa、.harness 等）的 CLAUDE.md、AGENTS.md、hooks、skills、harness 流程**一律不适用于这里**，不要跑 `.harness/` 下任何脚本。

- 一律简体中文交流和写文档；代码标识符、命令、路径保留原样。
- 真源：`docs/实施计划.md`（含方案页 / 原型链接与 G 编号裁决）；执行中自行决定的取舍记 `docs/决策.md`。
- 不虚报：说「完成 / 通过」必须附真实命令和输出摘要。
- 只改 `gix3/` 里的文件；需要改别处写成说明交主会话。
- 不 import `gix-next/` 或其他目录代码；旧代码只读来参考、拷过来改写。
- 提交前缀 `feat(gix3):` / `fix(gix3):` / `test(gix3):` / `docs(gix3):` / `chore(gix3):`；提交用 `--no-verify`；不 push、不建 MR。
- Node 22（`source ~/.nvm/nvm.sh && nvm use 22`），pnpm，锁文件只在 `gix3/pnpm-lock.yaml`。
- 测试 vitest；外部命令必须带超时。只跑和改动相关的测试。
- 连 gitlab.iptco.me 带 `NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me`；测试一律用假 GitLab / 假 Remote。
- 会出声的测试先问人；不碰在用的 `~/.gix-p1`、`~/.gix-next` 与端口 7311/7312/7321/7322。
