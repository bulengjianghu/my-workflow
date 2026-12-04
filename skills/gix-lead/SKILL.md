---
name: gix-lead
description: 把对话里冒出来的需求 / 缺陷原样录成 GIX 线索（原话 + 来源，不查代码、不加工；录前查重：相似的改写已有线索或并入在做的任务），也用来改写结论、撤回、标重复、并入任务、列线索。用户说「记一下 / 录成线索 / 提个缺陷 / 这个以后做 / 记到 GIX」，或讨论、会议、客户反馈、审核里出现不在当前任务范围内的新问题时使用。取代旧的 gix-signal。
version: 5.3.0
---

# gix-lead：录线索

线索是「有人提过这件事」的记录：**原话 + 当前结论 + 来源**。可以随手记，不分讨论过没有；但**记之前先查重**，有新结论就改写原线索的结论，不留互相矛盾的两条。不查代码、不判断范围——那是立项（`gix-intake`）的事。已经有托管端 issue（GitLab / GitHub）的事不用录线索，人要做就「做 <项目#iid>」或 `gix-intake` 建任务。**执行某个任务时发现的范围外问题**（含已有 issue 的小问题）：录成线索（`source_type: "during_work"`、`source_ref: "task:<项目#iid>"`，已有 issue 就把链接写进 `text`），等人立项——不要自己建任务、自己领。线索不进待确认，人不用拍板。

工具在 MCP 服务 `gix3`（如 `mcp__gix3__lead_record`）。看不到这些工具 → 请人跑 `gix3 doctor`。

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参（返回是完整版；MCP 上写调用不回显入参、card_get / task_get 默认摘要）：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

所有返回是 `{ ok, data, next }`；`ok:false` 时先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办。**`next.text` 原样告诉人；有 `next.command` 就单独一行贴出来让人复制。**

## 录一条：`lead_record`

| 入参 | 怎么填 |
|---|---|
| `project` | **必带**：项目 key（`project_list` 里的 key，如 `media-platform`、`archdeck`）。只有一个项目时也带，多项目时漏了会报错 |
| `kind` | `defect` 缺陷 / `requirement` 需求 |
| `text` | **原话**：人怎么说的就怎么写（可去掉寒暄），不改写成方案、不加你的推测 |
| `conclusion` | 可选：讨论已经有结论时写「当前结论」（人定的说法）；结论不写进原话 |
| `new` | 看过返回的 `similar`、确认是新的一件事时填 `true` 再录（见下「先查重」） |
| `source_type` | `conversation` 对话 / `meeting` 会议 / `document` 文档 / `gitlab_issue` / `github_issue` / `customer_feedback` 客户反馈 / `mr_review` 合入请求审核 / `during_work` 执行中发现 |
| `source_ref` | 能找回出处的东西：issue 链接、文档路径、会议名 + 日期；对话里录的写 `session:${CLAUDE_SESSION_ID}`；执行某个任务时发现的写 `task:<项目#iid>` |
| `decided` | 只有人**明说**「就做 / 一定要做」才填 `true`（以后立项卡会跳过），**同时**把人那句原话照抄进 `decided_quote`（不带 GIX 拒收）；否则不填 |
| `sessionId` | 本会话 id（所有写调用都带）：录出来的记录人记到这个会话，方便溯源，不再是「来路不明」 |

示例：
```jsonc
{ "project": "media-platform", "kind": "defect", "text": "iPhone 上切后台 20 秒再回来，画面卡住不动",
  "source_type": "customer_feedback", "source_ref": "session:${CLAUDE_SESSION_ID}" }
```
其他工具（`lead_amend` / `lead_withdraw` / `lead_mark_duplicate` / `lead_list`）同样都带 `project`。

## 先查重（录之前 GIX 替你扫一遍）

`lead_record` 先拿原话 + 结论去比本项目的**待立项线索**和**进行中的任务**（文字相似度，只给候选、不下结论）。智能体调用时有相似的就**先不记**，返回 `recorded: false` 和 `similar: { leads, tasks }`。你对照原文判断，三选一：

| 判断 | 做什么 |
|---|---|
| 和某条待立项线索是同一件事，只是有了新说法 / 新结论 | `lead_amend { lead: "L-n", conclusion: "<新结论>" }`：覆盖结论、原话保留；结论冲突时改结论，不另录一条 |
| 某个进行中的任务已经在做这件事，或该顺带做 | `lead_record` 带 `new: true` 录下，再 `lead_merge { leads: ["L-新"], task: "<项目#iid>", scope_do?: ["追加到范围的一句话"] }` 并进去；只是同一件事（任务已覆盖）就不录 |
| 确实是新的一件事 | 带 `new: true` 再调 `lead_record` |

没有相似的直接记下；人在界面 / 命令行录照记，返回里也列 `similar`。拿不准是不是同一件事，把候选摆给人问一句（这不是发问卡）。

一次说了几件事 → 拆成几条分别录；同一件事说了几遍 → 录一条。录完把返回的 `L-n` 和 `next` 告诉人（`next.command` 一般是「在 GIX 上给线索 L-n 立项」——要立项就走 `gix-intake`）。

## 改结论、撤回、标重复、并入、列

- 讨论有了新结论：`lead_amend { project, lead: "L-3", conclusion: "<当前结论>" }`——覆盖结论，**原话不动**；改前的内容记在历史里
- 人补充 / 更正原话：`lead_amend { project, lead, text?, kind?, source_ref?, decided?, decided_quote? }`（`decided: true` 同样要带人的原话）
- 看一条线索和它的历史（录入、每次改写改前改后、并入）：`lead_get { project, lead }`
- 并进进行中的任务：`lead_merge { project, leads: ["L-5"], task: "<项目#iid>", scope_do? }`——线索标「已并入」、任务范围追加、任务页时间线留痕、领任务的智能体在新动静里收到；只能并进行中的任务（关了的报 `task_closed`）。**那个任务已经开工（有开工约定）时，并入等于扩大它的范围**（第 17 版 M3）：GIX 不直接并，而是在那个任务上发一笔回开始门的提案（返回 `pending_authorization: true` 和卡号 `back`），人授权「并入」后线索才标「已并入」；授权前那个任务照原约定做，没答就按原约定合入时提案作废、线索回到待立项。把返回的 `next.text` 原样告诉人
- 不要了：`lead_withdraw { project, lead, reason }`（reason 写人的原话）
- 和已有的重复：`lead_mark_duplicate { project, lead: "L-4", of: "L-2" }`
- 看有哪些：`lead_list { project, status?: ["pending"], kind? }`，把 `code / text / status_label` 列给人

## 失败码

- `lead_not_pending`：线索已并入任务 / 已撤回 / 在等人确认的立项卡里，不能改（在卡里的：等人拍板，或改完带那张卡重写立项草稿，见 `gix-intake`）。已并入的有新结论 / 新范围：另录一条再 `lead_merge` 并进那个任务；或告诉人去看对应任务（`task_get`）。
- `task_closed`：要并的任务已合入 / 完成 / 不做 / 先放着，不能再并；这件事要另做就走立项（`gix-intake`）。
- `not_found`：编号不对，`lead_list` 查一下。
- `bad_input` 且提示「登记了不止一个项目」：带上 `project`（`project_list` 看有哪些）。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <托管端路径> [--forge github] --repo <本机仓库路径>`。

## 不要做

- 不要顺手查代码、写方案；不要自己调 `intake_draft`（除非人接着说「立项」）。
- 不要替人把 `decided` 设成 true。
- 不要不看 `similar` 就无脑带 `new: true`；不要把结论写进原话（`text`），结论放 `conclusion`。
- 不要因为「只是个小问题」就自己建任务、自己领（`task_open` / `task_claim` 一个没人让你做的 issue）：录线索，等人攒批立项。
