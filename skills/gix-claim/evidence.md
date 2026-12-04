# gix-claim · 证据与取证

要取证（建好合入请求后、门报缺证据时）读这里。GIX 只认它自己读到的原始记录；你写「通过 / 5/5」不算数。

- **先看能力指南**：`capabilities { project, kind: "ci" | "remote" | "local_smoke" | "human" }` 取全文，按指南跑（怎么构建、怎么跑、报告在哪），技能里不写死。
- CI：`evidence_fetch { project, task, source: "ci", mr_iid }`（或 `pipeline_id` / `job_id`，可加 `check`）。返回 `evidence_not_ready` = 流水线还没跑完，过一会再取。本地托管项目、GitHub 托管项目没有 CI（报 `no_ci`），用本机 runner。
- 真机（Remote）：走 `gix-verify`（先 `verify_register` 登记，再按 Remote 指南跑，跑完交登记号 + runId）。
- 本机冒烟：按本机冒烟指南出报告（GIX 只认 `l3-report/v1` 报告，报告里的构建提交必须等于 MR 头提交；L2 / 自己拼的结果只算自述），然后 `evidence_fetch { project, task, source: "local_smoke", check: "C6", path: "<报告绝对路径>" }`，或汇报里写 `"smoke:C6:<报告绝对路径>"`。**包要对上头提交**：用 MR 当前头提交构建；推了新提交要重新构建、重跑。
- **本机 runner**（检查项登记了 `run`，见 `checks.md`）：建好 MR 并登记后，`check_run { project, task, check: "C1" }`（可加 `mr_iid`）。你不传命令、不交结果：GIX 取 MR 头提交，在本机仓库建临时干净 git worktree（不动你的工作目录），按登记的命令跑、记退出码和完整输出，自己写证据。默认立即返回执行号 `RUN-…`（后台在跑），用 `check_run_status { project, task, run: "RUN-…", wait_seconds: 50 }` 等结果（没跑完就再调一次），也可以 `check_run` 时直接带 `wait_seconds`。**MCP 上 `wait_seconds` 最多 50**（客户端约 60 秒超时）：给多了 GIX 截到 50 并在返回的 `wait_note` 里说明；要等得久用 `gix3 call` 或多调几次。
  - 判定：退出码全 0 = 通过；非 0 或超时 = 未通过；缺命令 / 缺环境 / 准备步骤失败 = 环境异常（不算未通过，修好环境或命令后重跑）。失败也留证据；推新提交后要在新头提交上重跑。
  - 证据级别「本机 runner」，低于 CI：同一提交上 CI 有结论（通过 / 未通过）时以 CI 为准；CI 没跑这组测试（证据不完整）时用 runner 的结论。
  - 标了 `side_effects`（如会出声）：**直接调 `check_run`，不要先在对话里问人「能不能出声」**。项目（或这个任务 / 检查项）已被人常驻授权（人用 `gix3 runner allow` 登记）→ GIX 直接跑，证据里记授权来源；没授权 → 返回 `awaiting_consent` 和一张发问卡 `K-n`，**不会跑**：你停下这条，人在对话里就按 `gix-decide` 把卡摆给人，人选「同意，现在跑」后再调一次同样的 `check_run`（一次同意只跑一次）；人选不同意 → `declined`。人也可以自己在终端跑 `gix3 run <项目> <任务> <检查项>`（人自己跑 = 同意）。想以后不再每次问，告诉人可以用 `gix3 runner allow` 给项目常驻授权——由人决定，你不登记。
  - 托管端不通（GitLab 403 / 外网，GitHub 令牌或网络）时，`check_run` 和 `gate_check` 会退回 GIX 记下的头提交（上次门判核对过的，没有就用 `round_report` 登记的 `head_sha`），要求这个提交在本机仓库里；结果标「头提交未经 GitLab / GitHub 实时核对」，把这句告诉人，托管端恢复后重跑 `gate_check` 核对。所以 `round_report` 要带准 `head_sha`。
  - 返回 `no_run_spec` = 检查项没登记命令；`runner_busy` = 这条正在跑，等它；项目没登记本机仓库时告诉人用 `gix3.sh project add` 补上。
- 人工看：人在对话里明确说了结论 → `evidence_fetch { project, task, source: "manual", check, outcome: "pass" | "fail", quote: "人的原话", commit: "<MR 头提交>" }` 代登记；人没说就让人在审阅页确认。
- 看判定：`check_status { project, task, check?, mr_iid? }`，用 GIX 的原话告诉人，不要自己总结成「修好了」。
- 不要拿旧提交、旧包上的结果当新版本的证据；推了新提交，单测 / 冒烟 / 真机要在新头提交（新包）上重取（本机 runner 重新 `check_run`）。
