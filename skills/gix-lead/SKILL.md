---
name: gix-lead
description: 把对话里冒出来的需求 / 缺陷原样录成 GIX 线索（原文 + 来源，不查代码、不加工），也用来改写、撤回、标重复、列线索。用户说「记一下 / 录成线索 / 提个缺陷 / 这个以后做 / 记到 GIX」，或讨论、会议、客户反馈、审核里出现不在当前任务范围内的新问题时使用。取代旧的 gix-signal。
version: 4.1.0
---

# gix-lead：录线索

线索只是「有人提过这件事」的原始记录：**原文 + 来源**。不查代码、不判断范围——那是立项（`gix-intake`）的事。已经有 GitLab issue 的事不用录线索，人要做就「做 <项目#iid>」或 `gix-intake` 建任务。**执行某个任务时发现的范围外问题**（含已有 issue 的小问题）：录成线索（`source_type: "during_work"`、`source_ref: "task:<项目#iid>"`，已有 issue 就把链接写进 `text`），等人立项——不要自己建任务、自己领。线索不进待确认，人不用拍板。

工具在 MCP 服务 `gix3`（如 `mcp__gix3__lead_record`）。看不到这些工具 → 请人跑 `gix3 doctor`。

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

所有返回是 `{ ok, data, next }`；`ok:false` 时先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办。**`next.text` 原样告诉人；有 `next.command` 就单独一行贴出来让人复制。**

## 录一条：`lead_record`

| 入参 | 怎么填 |
|---|---|
| `project` | **必带**：项目 key（= GitLab 项目名，如 `media-platform`）。只有一个项目时也带，多项目时漏了会报错 |
| `kind` | `defect` 缺陷 / `requirement` 需求 |
| `text` | **原话**：人怎么说的就怎么写（可去掉寒暄），不改写成方案、不加你的推测 |
| `source_type` | `conversation` 对话 / `meeting` 会议 / `document` 文档 / `gitlab_issue` / `customer_feedback` 客户反馈 / `mr_review` 合入请求审核 / `during_work` 执行中发现 |
| `source_ref` | 能找回出处的东西：issue 链接、文档路径、会议名 + 日期；对话里录的写 `session:${CLAUDE_SESSION_ID}`；执行某个任务时发现的写 `task:<项目#iid>` |
| `decided` | 只有人**明说**「就做 / 一定要做」才填 `true`（以后立项卡会跳过）；否则不填 |
| `sessionId` | 本会话 id（所有写调用都带）：录出来的记录人记到这个会话，方便溯源，不再是「来路不明」 |

示例：
```jsonc
{ "project": "media-platform", "kind": "defect", "text": "iPhone 上切后台 20 秒再回来，画面卡住不动",
  "source_type": "customer_feedback", "source_ref": "session:${CLAUDE_SESSION_ID}" }
```
其他工具（`lead_amend` / `lead_withdraw` / `lead_mark_duplicate` / `lead_list`）同样都带 `project`。

一次说了几件事 → 拆成几条分别录；同一件事说了几遍 → 录一条。录完把返回的 `L-n` 和 `next` 告诉人（`next.command` 一般是「在 GIX 上给线索 L-n 立项」——要立项就走 `gix-intake`）。

## 改、撤回、标重复、列

- 人改口 / 补充：`lead_amend { project, lead: "L-3", text?, kind?, source_ref?, decided? }`
- 不要了：`lead_withdraw { project, lead, reason }`（reason 写人的原话）
- 和已有的重复：`lead_mark_duplicate { project, lead: "L-4", of: "L-2" }`
- 看有哪些：`lead_list { project, status?: ["pending"], kind? }`，把 `code / text / status_label` 列给人

## 失败码

- `lead_not_pending`：线索已并入任务 / 已撤回，不能改。告诉人去看对应任务（`task_get { project, task: "<项目#iid>" }`，默认返回摘要）。
- `not_found`：编号不对，`lead_list` 查一下。
- `bad_input` 且提示「登记了不止一个项目」：带上 `project`（`project_list` 看有哪些）。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <gitlab_path> --repo <本机仓库路径>`。

## 不要做

- 不要顺手查代码、写方案；不要自己调 `intake_draft`（除非人接着说「立项」）。
- 不要替人把 `decided` 设成 true。
