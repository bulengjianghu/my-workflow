# gix3 规则（Codex / 其他智能体；与 CLAUDE.md 同内容）

本仓库是 GIX 新版（gix3）的独立仓库，11-17 从老 gix 仓库 `feat/gix3` 的 `gix3/` 目录用 `git subtree split` 拆出（保留该目录历史）。老 gix（gix-next、gix-server、gix-web、harness 等）在 `~/Documents/work2/gix`，只读归档，它的 CLAUDE.md、AGENTS.md、hooks、harness 流程**一律不适用于这里**。

- 一律简体中文交流和写文档；代码标识符、命令、路径保留原样。
- 真源：`docs/实施计划.md`（含方案页 / 原型链接与 G 编号裁决）；执行中自行决定的取舍记 `docs/决策.md`。
- 不虚报：说「完成 / 通过」必须附真实命令和输出摘要。
- 不 import 老 gix 仓库的代码；旧代码只读来参考、拷过来改写。
- 主干 `main`。GIX 任务按任务包 `package.forge.setup` 在自己的 worktree 和分支里改，提交但不推送，不动 `main` 和别的任务分支；门绿后由人合入。
- 提交前缀 `feat(gix3):` / `fix(gix3):` / `test(gix3):` / `docs(gix3):` / `chore(gix3):`；提交用 `--no-verify`；不 push。
- Node 22（`source ~/.nvm/nvm.sh && nvm use 22`），pnpm，锁文件 `pnpm-lock.yaml`。
- 测试 vitest；外部命令必须带超时。只跑和改动相关的测试。
- 装机 / 重装：`bash deploy/gix3.sh install`（会重启服务，正在跑的智能体要重连 MCP）。
- 连 gitlab.iptco.me 带 `NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me`；测试一律用假 GitLab / 假 Remote。
- 会出声的测试先问人；不碰在用的 `~/.gix-p1`、`~/.gix-next` 与端口 7311/7312/7321/7322。
