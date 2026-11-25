---
name: gix-verify
description: 真机 / 回归场景验证的 GIX 侧流程：先 capabilities 取项目的 Remote（或本机冒烟）指南按指南做，跑之前 verify_register 登记，跑完只把登记号、debugId、runId 交给 GIX，让 GIX 按原始记录判定。检查项是 iphone / android / regression 类、缺陷要真机复现、或合入门报某真机项缺证据时使用。不要转述结果。
version: 4.3.0
---

# gix-verify：取指南 → 登记 → 按指南跑 → 交作业号

你自己驱动 Remote（选设备、装包、跑、看日志），**怎么驱动以项目登记的指南为准**；GIX 只做两件事：**事先登记要验什么**，**事后自己去取 Remote 封存的原始记录判定**。你说「验过了」不算数。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人或发问卡请人定）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参（返回是完整版；MCP 上写调用不回显入参、card_get / task_get 默认摘要）：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）；任务编号写 `项目#iid`（或 `#104` + `project`）。

## 1. 先取指南：`capabilities`

```jsonc
{ "project": "media-platform", "kind": "remote" }        // 本机冒烟用 "local_smoke"；只要一条就给 "name"
```
- 返回每条能力的 `guide.body`（指南全文，由提供方维护、GIX 缓存下发）。**按指南做**：用哪个命令行 / 工具、怎么选设备、怎么构建被测包、怎么算包身份、报告在哪。
- `guide.stale = true` / `guide.error`：指南没取到最新的（用的是旧正文），告诉人一句，照旧正文做。
- 返回空（项目没登记这类能力）：告诉人「这个项目没登记 Remote 能力，真机项没法自动取证」，请人 `gix3 capability add …` 登记，或在审阅页人工确认；不要自己编跑法。
- 本机冒烟（`local_smoke`）不走 Remote、不用登记：按指南出报告，`evidence_fetch { project, task, source: "local_smoke", check, path }` 或汇报写 `"smoke:<检查项>:<报告绝对路径>"`。
- 冒烟脚本不出 `l3-report/v1` 报告（只有退出码）时，不要自己拼报告：给检查项登记 `run`（命令、准备步骤、超时，有副作用如会出声的标 `side_effects`：被人登记的常驻授权覆盖就直接跑，没覆盖 GIX 出发问卡等人；这份授权只管本机 `check_run`，不管 Remote），再 `check_run` 让 GIX 本机 runner 跑（见 `gix-claim` 第 5、8 节）。

## 2. 登记：`verify_register`（跑之前）

```jsonc
{ "project": "media-platform", "task": "#104", "check": "C3",
  "package_fingerprint": "<被测包指纹：H5 = 交付 manifest 的 buildHash（64 位十六进制）；原生 App = 安装包 sha256>",
  "commit": "<构建这个包的提交 = MR 当前头提交>",
  "scenario": { "name": "iPhone Safari 往回拖 10 秒", "steps": ["…"] },
  "assertions": [ /* 原样：检查项判据 criteria.expect 里的全部断言 + 指南要求的包身份断言，只许加不许改 */ ],
  "min_runs": 5 }
```
GIX 判定只认满足下面这些的运行（做不到就是「证据不完整」）：
- **包由 MR 当前头提交构建**（`commit` 必填）。推了新提交 → 重新构建、重新登记、重新跑；旧包上的证据不算。
- **一个包只对应一个提交**：同一包指纹已经以别的提交登记过 → `bad_input`。
- **先登记、后跑**：运行开始时间早于登记时间（容差 1 分钟）不算。
- **断言一条不少、一字不改**：不给 `assertions` / `min_runs` 时用判据里的；给了必须包含判据里的全部（只许加）、次数不低于判据，否则 `bad_input`。判据本身要改走 `checks_upsert`（改了以后旧登记作废，要重新登记、重跑）。
- **一次运行只算一个登记**：交过给某个登记的 runId 不能再交给另一个。
- 记下返回的登记号 `V-xxxxxxxx`。失败码：`bad_input`（指纹格式、漏 `commit`、断言少了 / 次数低了、检查项编号不对 → `task_get` 看，默认摘要里有检查项小结）、`not_found`。

## 3. 按指南在 Remote 上跑

- 设备照检查项要求挑；没有合适的就等或换同样符合的，**不要放宽要求**。
- 每次运行带上登记的断言（原样）、跑完封存；中断、没封存的运行不算。跑够 `min_runs` 次。
- 记下 `debugId` 和每次的 `runId`。
- 需要人配合（锁屏、切后台）时按指南通知现场的人。
- **会出声 / 有副作用**：每次都先停下这条，在你自己的对话里问人（背景、选项对比、能否回退讲清楚），同时 `chat_wait state=waiting` 报「停在对话里等人」，等人明确答了再跑；人的原话记进 `milestone`（`name` 如「人定：允许出声」，`note` 写原话），没装钩子时再报 `chat_wait state=resumed`。`gix3 runner allow` 的常驻授权**只对本机 `check_run` 有效**，不是 Remote 设备 / 场景的放行依据。
- Remote 的原始记录有保留期（看指南），跑完尽快交。

## 4. 交作业号（不转述结果）

二选一：
- 当场取：`evidence_fetch { project, task, source: "remote", registration: "V-…", run_ids: ["run-…"], debug_id: "dbg-…" }`（没有 debugId 但已导出：给 `export_dir`）。
- 写进汇报（`gix-report` 的 `evidence`）：`{ "source": "remote", "check": "C3", "registration": "V-…", "debug_id": "dbg-…", "run_ids": ["run-…"] }`；汇报后 GIX 马上去取（`auto_fetch`），合入门判之前也会再取。

报节点 `milestone { name: "真机验证已交", note: "C3 登记 V-…，5 次 run" }`。

## 5. 看判定：`check_status { project, task, check: "C3", package_fingerprint? }`

六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突，带依据和补证据指引。**用 GIX 的原话告诉人**，不要自己总结成「修好了」。
- 证据不完整：包对不上（不是登记的包 / 提交不是 MR 头提交 / 证据没声明构建提交）、次数不够、没封存 → 补齐重跑。
- 冲突：运行带的断言和登记的不一致 → 不要删断言让它变绿，按登记的重跑。
- 环境异常：设备 / 网络问题 → 换设备重跑。

## 不要做

- 发版 / 版本级检查已冻结：`verify_register` 只给 `task` + `check`；带 `release` 会报 `frozen`（class unsupported），照实告诉人，不要换别的办法绕。
- 不要把结果抄进汇报当证据；不要拿旧提交、旧包的结果充新版本。
- 不要跳过封存，不要改断言凑「通过」；不要在技能外自编 Remote 跑法，以指南为准。
