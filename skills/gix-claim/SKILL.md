---
name: gix-claim
description: '做 / 继续做一个 GIX 任务（任务 = GitLab issue，编号写 项目#iid）：task_claim 领任务包 → 开始：用人的语言写任务模型、判断信息齐不齐（不齐才找人对齐）→ 自己定做法 → 期间按需报节点、在对话里问人并报「在等人」、要改开工约定就回开始门、交方案档案与图解、增改检查项、回答人的追问、记审核意见、取证 → 建合入请求并登记 → 让合入门变绿（不合入，人在 GitLab 点）。用户说「做 media-platform#104」「做 #104」「继续做 #104」「继续做 media-platform#104」「接手 / 开始做 GIX 任务」「有哪些 GIX 任务 / 领一个」时使用。'
version: 4.11.0
---

# gix-claim：领任务包 → 开始 → 自己做 → 必须上报的都报 → 让门变绿

GIX 只记账和判定，不派活、不规定做法。你领任务包，自己决定怎么做；本技能只写两件事：**GIX 的接口怎么用**、**必须交什么 / 交成什么样**。
人只在两处参与：**开始门**（对齐要做什么、怎么算做到）和**放行门**（凭证据判断能不能合入）。中间你自主执行：想问人就在你自己的对话里问（GIX 只记「在等人」）；只有动到开工约定里人看得见的条文才回开始门请人授权。两道门都先让人建立心智模型——开始门讲清任务，放行门讲清方案——需要人判断的地方就地标出来。
工具在 MCP 服务 `gix3`（`mcp__gix3__<工具名>`）；返回 `{ ok, data, next }`；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**失败先看 `class`，再按 `hint` 办**：`transient`（服务 / 网络故障）过一会重试；`input`（入参不对）改入参再调；`unsupported`（能力不支持、要人定）不要硬试，在对话里告诉人、请人定。没有 `class` 的按 `hint`。

**MCP 上只有智能体用得到的工具**：规则 / 回归场景、发版、溯源归因、统计、名词表、审核配置等只给人（CLI / 界面），技能里不用，也不要用 `gix3 call` 绕过去调。

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`；只有一个项目时也带）。

## 0. 编号与会话号

- **任务 = GitLab issue**，对人一律写 `项目#iid`（如 `media-platform#104`）。`task` 参数可写 `media-platform#104`、`#104`、`104` 或 issue 链接；后三种必须同时带 `project`。卡 `K-n`、线索 `L-n`、检查项 `C1…`。
- 人只说「做 #104」没说项目：`project_list` 看已登记项目，按当前目录的 git 远端（`git remote get-url origin`）对 `gitlab_path` 找；只有一个项目就用它；对不上再在对话里问人一句（这不是发问卡）。
- **会话号**（领取 / 续期 / 释放 / 汇报 / 发问都带）：
  - `sessionId: "${CLAUDE_SESSION_ID}"`——GIX 靠它认「是不是同一个你」；
  - `session_id: "${CLAUDE_SESSION_ID}"`（只在 `task_claim` 带）——Claude Code 的真实会话 id，GIX 据此把 hook 自动上报的 token / 耗时记到这个任务。
  - 上面这串没被替换成真实值（还是字面的 `${…}`）：`session_id` **不带**；`sessionId` 自己生成 `cc-<年月日时分>-<4 位随机>`，本会话一直用它。可选：当前目录只有你一个 Claude Code 会话时，`ls -t ~/.claude/projects/<当前目录把 / 和 . 换成 ->/*.jsonl | head -1` 的文件名（去掉 `.jsonl`）就是会话 id，可以当 `session_id`；拿不准就不带（只是费用记不到这个任务上，在汇报里说明）。

## 1. 领取：`task_claim { project, task, sessionId, session_id }`

**任务只由人发起**：只领人让你做的（「做 #104」、人在等你 / 任务列表里点的）。执行中发现的范围外问题录线索（`gix-lead`），不要自己 `task_open` / `task_claim` 一个没人让你做的 issue。GIX 不硬拦：`task_claim` 一个还没建任务的 issue 会顺手建任务，这样建的任务（和你 `task_open` 建的）标「智能体自建」，进人的「等你」，人会决定留着还是不做。

- 人没给编号（「有哪些任务 / 领一个」）：`task_list { project }`（或 `mine: true, sessionId`）列 `ref · title · state_label · now · next.text`，**让人挑，不替人挑**。
- 先看新动静（可选）：`updates { project, sessionId }`，发问被回答、门判结果、提醒，和你相关的先告诉人；返回的 `questions`（人在审阅页的追问，`kind: "human_question"`）按「回答人的追问」一节答。
- 只想看任务现在怎样（不领取）：`task_get { project, task }` 默认返回**摘要**（状态、门结果与缺项（每条带 `who`）、检查项小结、未答发问、最新方案一句话、`attention`、`next`；`gate.stale: true` = 这是升级前旧规则下的门判，已按新规则过滤显示，重跑 `gate_check`）；要看全量（完整方案、全部证据、过程）再传 `detail: "full"`。

| 返回 | 怎么办 |
|---|---|
| 成功 | `data.created = true`：GitLab 上有这个 issue、GIX 刚按它建了任务（不出立项卡）；`resumed = true`：你这会话之前领过，接着做；`expired_previous`：上一段到期作废了 |
| `round_busy` | 别人在做：把领取人和到期时间告诉人，**不要抢** |
| `not_claimable` / `task_closed` | 任务已合入完成 / 不做 / 先放着：把 message 告诉人（改回进行中只有人能做） |
| `not_found` | GitLab 上没有这个 issue（或已关闭）：核对编号；是新想法就走 `gix-lead` 录线索 |
| `port_error` | GitLab 不通（外网 Cloudflare 403 等）：任务还没建时领不了，告诉人切内网；已建的任务照常能领 |
| `need_session_id` | 漏了 `sessionId` |

租约 2 小时：每 30 分钟（`segment.renew_every_minutes`）或做完一大步顺手 `task_renew { project, task, sessionId }`；`round_expired` / `no_active_round` → 重新 `task_claim`（会是新的一段）。干不下去要交给别人：先 `round_report` 写清做到哪；实在交不了才 `task_release { project, task, sessionId, reason }`。

## 2. 任务包 `data.package`（读完再定做法）

| 字段 | 是什么 |
|---|---|
| `issue` | issue 原文（标题、描述、标签、指派人）；`fetched=false` 表示 GitLab 没取到，用库里的标题 |
| `task` | `ref`、类型、事实态 `state_label`、整合结论 / 范围（立项来的才有） |
| `leads` | 来源线索原文 |
| `start_contract` | **开工约定（唯一一份）**：`{ status: confirmed 你确认过的 / unreviewed 开工时智能体的理解、没人看过 / pending 开始门卡在等人 / revoked 人撤销了确认, goal_line 一句话, items: [{ id, part, text, origin: you 你确认过的 / agent 开工时智能体的理解、没人看过 / ai 智能体自己定的, source }] , card, direction }`；没有开始档案时为 null（见「开始」一节） |
| `intent` / `checks_baseline` / `checks_diff` | 最新开始档案（`{ version, readiness, reason, statements, at, by }`）、它的检查项基线（`{ version, checks }`）、当前检查项相对基线的差异（`added` / `removed` / `changed`）；没有开始档案时都为 null（见「开始」一节）。立项来的任务（带了任务模型的）会自带一版，`by` 是 `system:intake` |
| `plan` / `plan_history` | 最新方案档案（正文、影响范围、图解地址、核对结果）与历次版本；没交过为 null |
| `checks` / `missing` | 全部检查项（六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突）/ 合入前还没过的（带 `reason`、`hint`） |
| `rules` | 命中的项目规则（改到哪里、必须有什么检查、什么时候验） |
| `open_review_findings` | 还没下结论的审核意见（每条都要下结论，否则挡门） |
| `asks` | 发过的问与人的回答原话 |
| `milestones` / `mrs` / `dependencies` | 已报的节点、已登记的合入请求、依赖任务（没合入的要留意） |
| `last_segment` | 上一段：`abnormal = true` 表示没正常汇报就断了——先对照分支实际状态核实做到哪，不要假设做完了；`report` 是上一段的汇报 |
| `capabilities` | 项目能用的验证能力摘要（CI / Remote 真机 / 本机冒烟 / 人工）。要用某类验证前 `capabilities { project, name }` 取指南全文，**按指南做** |
| `must_report` | 必须上报什么（同第 3 节） |

## 开始：领取之后、动手之前

开始门要回答一件事：**这个任务是否明确、准确、可验证，且没有待拍板的取舍**（第 17 版 S1 的四个条件）。四条都满足就直接开工，只记一笔；有一条不满足，就把推断和取舍摆给人，由 GIX 出**开始门卡**让人逐条确认。标准只看任务本身，和它来自线索、issue 还是对话无关（线索在立项卡上多一问「要不要做」）。本节的任务模型标准也是 `gix-intake` 写立项草稿的标准（那边引用这里）。

**先看任务包里的开工约定 `start_contract`**（`status` 四种，GIX 只认这一份）：

| `status` | 意思 | 你怎么做 |
|---|---|---|
| `confirmed` | 你确认过的（立项卡或开始门卡上人确认的） | 照它做，**不再重复对齐**；先对照 issue、线索和代码核对它还成立，不成立按「回开始门」办 |
| `unreviewed` | 开工时智能体的理解，人没看过（上一段判了 `ready`） | 核对仍成立就接着做；放行门会把它连同验收一起摆给人 |
| `pending` | 开始门卡（`card`）在等人 | 停下等人确认；人在对话里就按 `gix-decide` 摆卡 |
| `revoked` | 人撤销了确认，新开始门卡在等人 | 同上；等的时候按撤销前的约定做不受影响的事，不扩大范围 |
| `null` | 还没有开始档案 | 改代码、写方案之前做完下面五步 |

**什么时候做**
- `start_contract` 为 null：做下面五步。
- 立项时生成的那版没有检查项基线（`checks_baseline.checks` 为空，立项时还没有检查项）：先 `checks_upsert` 建检查项初版，再**原样重交**一版 `phase: "start"`（`statements` 的文字和来源、`readiness`、`reason`、`line` 都照抄），基线就换成这一版；陈述没变的重交不算「任务模型改过」。已确认的约定（`confirmed`）不要改写陈述，要改先请人撤销确认（见下）。

**1. 查**：读 issue 原文、线索原文、相关代码、命中的规则（`package.rules`）、已有发问和回答（`package.asks`）。缺陷尽量找到现象对应的代码。

**2. 写任务模型**：用人的语言，对着一个没看过 issue、不看代码的人讲。一条陈述只说一件事：

| `part` | 写什么 |
|---|---|
| `now` | 现在是什么情况（用户 / 使用的人看到什么、哪里不对或缺什么） |
| `goal` | 做完变成什么样 |
| `out` | 不做什么（边界：容易被以为会做、其实不做的） |
| `done` | 怎么算做到：每条对应一个检查项初版，写上编号（如「C1：…」） |
| `how` | 大致怎么做：只在任务复杂、做法会影响人对任务的理解时写；纯属你自己的实现选择的放进方案档案，不放这里 |

简单任务几句话就够；复杂任务多写几条，必要时配图解（第 4 节，按需）。不要用技术名词去「显得准确」，代码位置放在来源里。

**先说人话，必要的术语放括号里**：「命令行连不上 GIX 时，没标明『只看不改』的调用会先存在本机、连上再发（离线队列、补发）」，不要写「没标只读的调用会入离线队列、恢复后补发」。工具名同理：「判门（`gate_check`）」。GIX 按项目技术名词表（人在「规则」页维护；项目 gix 用内置的 GIX 词表）核对：陈述里出现词表里的词、整份任务模型里都没有人话解释的，在返回的 `intent_lint` / `hint` 里逐条提示（只提示）。同一个词解释过一次就够；括号里是一句旁白（「（它们会写记录，不能简单标只读）」）不算解释。人在界面上点词能看到词表里的人话。

**3. 每条标来源** `source: { kind, ref? }`：

| `kind` | 什么时候用 | `ref` 写什么 |
|---|---|---|
| `issue` | issue 原文说了 | 原文片段（照抄） |
| `lead` | 来源线索原文说了 | `L-n` |
| `code` | 代码里的事实 | 仓库内**完整**相对路径 + 行号：`packages/cli/src/queue.ts:47-49`；几处用「；」分隔，同一文件的第二处也写全路径；括号说明可放在行号后（`…/index.ts:8-13（ping）`） |
| `rule` | 项目规则要求 | 规则名或编号 |
| `human` | 人已经明确说过 | `K-n`（发问卡）或人的原话 |
| `inferred` | 你推断出来的，输入里没有出处 | 可省；推断依据写进 `text` |
| `agent` | **智能体定的**：有明显答案、可撤回的技术取舍，你定了（判断标准见 `gix-intake` 2.3.1） | 可省；**必须带 `why`**：为什么答案明显、以后怎么改回。`text` 只写定了什么 |

引用要真能撑住这条陈述，不要硬套来源让任务看起来齐备——推断本身没错，没标出来才会让人以为是事实。

**代码出处要能定位**：只到目录（`gate/`）、只有文件名没行号（`cli/src/queue.ts`）、缩写路径（`queue.ts:40`，主干上能对上就提示你写全）、主干上找不到、行号超出文件的，GIX 在 `intent_lint` 里逐条指出该怎么补（只提示，不拒）。这些陈述在界面上标「待补到行」、按推断显示、点不开，`readiness` 也按推断算。还没合入主干的新文件不是代码事实，标 `inferred`。

**「智能体定的」**（`source: { "kind": "agent", "why": "…" }`）：缺 `why` 的提交会被拒（`bad_input`，指明哪一条）。人看到的是单独一组「智能体定的 · 你可推翻」，理由在下面一行。旧写法（`kind: "inferred"`、`ref: "智能体定"`）读的时候照样认，新写的一律用 `agent`。

**4. 判断要不要找人**（`readiness`，四个条件）：
- **明确**：做什么、不做什么说得清，两种理解都说得通的不算；
- **准确**：每条陈述都有 `inferred` 以外的来源（`agent` 不算推断；定位不了的代码出处算推断）；
- **可验证**：每条「做完」都有对应的「怎么算做到」，且能取到证据；
- **没有待拍板的取舍**：范围可大可小、方向有两种都说得通、偏好或价值上的选择。
四条都满足 → `ready`，直接开工；有一条不满足 → `needs_alignment`。`reason` 一句话写为什么。线索立项来的任务「要不要做」已在立项卡上由人定了，这里不再问。

**你建议的实现判据单独标**：比如「画面超过 1 秒没动就算卡住、重连」这种你定的口径，写成 `agent`（带 `why`），不要混进人确认的「怎么算做到」。人确认的是验收（结果），你定的是实现判据（做法），放行门会分开写。

**写上三句人话、代价和一句话**（第 17 版 S3；gix#10014 起人看开始门首屏的顺序：三句人话 → 任务图解（或不画的理由）→ 要你拍板的（推断、智能体定的、方向题）→ 有出处的收成一行「有出处的 N 条 · 展开」；每条条文只出现一次）：
- `intent.plain`：三句人话 `{ problem: "出了什么问题", impact: "对你有什么影响", change: "打算怎么改" }`，对着没看过 issue 的人写人能感受到的现象和影响，不是条文的复述（首屏最先显示；不给就退回显示一句话）；
- `intent.line`：一句话，这是什么事（不给取第一条 `goal`；列表、放行门也用它）；
- `intent.no_explain`：不画任务图解时写一句为什么（第 4 节的判据一条都不满足才不画）；交了图解就不写；
- `intent.worth`：值不值得做（issue 已有人决定要做时写影响面即可）；
- `intent.cost`：`{ size: "大概多大", hard: ["会动的难撤回的东西，不动就空数组"], lines?: 预计改动行数（去掉测试） }`。GIX 另按影响范围补一份 `hard_auto`（数据库表 / 对外接口 / 技能），两份都显示；`hard`、影响范围和 `lines`（超过约 800 行）也是开始门「怎么审」预填建议的依据（第 7 节）。

**先建检查项初版，再提交**：`done` 对应的检查项先用 `checks_upsert` 建好（第 5 节）。GIX 在提交开始档案时给**当时的**检查项（编号、名字、类别、判据、`when`、来源、证据级别）拍一份基线；人确认后以确认那一版为准，放行门按它标出之后的增删改。

**5. 提交开始档案：`plan_submit`（`phase: "start"`）**
```jsonc
{ "project": "h5player", "task": "h5player#312", "sessionId": "${CLAUDE_SESSION_ID}",
  "phase": "start",                                    // 开始档案；不写 = plan（方案档案）
  "intent": {
    "line": "iPhone 切后台约 20 秒回来画面停住、没声音；改成回来后自己恢复，恢复后播哪里等你定",
    "worth": "高 · iPhone 直播用户每次切后台都会撞上 · issue 已决定要做",
    "cost": { "size": "约 1 天；只动回前台那一处", "hard": [] },
    "statements": [
      { "part": "now",  "text": "切后台约 20 秒再回来，画面停在切走那一刻、没声音，要手动刷新", "source": { "kind": "issue", "ref": "大概 20 秒再切回来，画面停在切走那一刻不动" } },
      { "part": "out",  "text": "Android 不动", "source": { "kind": "issue", "ref": "Android 没这个问题" } },
      { "part": "goal", "text": "回来后画面和声音自己恢复，不用手动刷新", "source": { "kind": "inferred" } },
      { "part": "done", "text": "C1：iPhone 真机切后台 20 秒再回来，2 秒内画面继续动、声音恢复 ×5", "source": { "kind": "inferred" } },
      { "part": "how",  "text": "判断「卡住」用画面或声音超过 1 秒没动", "source": { "kind": "agent", "why": "常见做法，1 秒以内人感觉不到；以后改一个常数" } } ],
    "readiness": "needs_alignment",
    "reason": "issue 没写怎么算修好，也没说回来以后播哪里",
    "plain": { "problem": "iPhone 切到别的 App 再回来，直播画面停住、没声音", "impact": "每次切后台都要手动刷新，常以为直播断了", "change": "回来后自己恢复画面和声音；恢复后从哪播等你定" } },
  "direction": {                                       // 可选：方向题（只到方向；偏好或价值上的取舍才问）
    "id": "dir", "text": "切后台回来，跳到最新画面，还是接着从停住的地方播？",
    "situation": "切走 20 秒，直播已经往前走了 20 秒；两种都先恢复画面和声音，只差恢复后从哪播",
    "options": [
      { "id": "A", "label": "跳到最新画面", "effect": "看到正在发生的；中间 20 秒没看到", "pros": "和别人同步", "cons": "错过 20 秒",
        "verify": "恢复后的画面和直播最新进度相差不超过 3 秒 ×5", "verify_category": "iphone" },
      { "id": "B", "label": "接着从停住处播", "effect": "不漏内容，开头比直播晚约 20 秒", "pros": "不错过内容", "cons": "约 3 分钟和弹幕对不上",
        "verify": "恢复后接着播的位置离停住的那一秒不超过 2 秒 ×5", "verify_category": "iphone" } ],
    "wrong_cost": "代价小，能撤回：两种只差回来那一刻怎么拉流，改起来约半天",
    "suggestion": { "option": "A", "reason": "直播的价值在正在发生" } },
  "explain_path": "/tmp/h5player-312-start.html" }    // 可选：任务图解（第 4 节，同样会核对）；body / impact_paths / summary 开始档案可省
```
- 和方案档案共用一套版本号，只追加。返回 `version`、`phase`、`readiness`、`checks_baseline`、`start_card`、`hint`、`intent_lint`（`{ ok, problems: [{ i, at, kind: source|term, ref?, word?, code?, detail }], repo_checked }`），带图解时还有 `explain_url`、`explain_lint`。
- `hint` 不空时按它改再交一版：判了 `ready` 却有推断 → 要么补出处，要么改判 `needs_alignment`；`intent_lint` 里的出处 / 术语问题按 `detail` 补到行、补人话。
- **`ready`**：交完就开工，不打扰人，也不出卡。开工约定标「开工时智能体的理解，你没确认过」，放行门会把它和验收一并摆给人。审法按 GIX 预填的（项目默认，没设用 GIX 建议；见第 7 节）。
- **`needs_alignment`**：GIX 自动出**开始门卡**（`start_card`），不要再发普通发问卡（`ask_human`）。卡上有：三句人话（没写退回一句话）、任务图解直接嵌着显示（没画就显示你写的理由）和「要图 / 看不懂」、要你拍板的（推断、智能体定的、方向题，醒目）、有出处的收成一行、「怎么审」（GIX 预填，人可改，见第 7 节）、值不值得做和代价、确认清单。人逐条标对错（删掉 / 改成）、选方向，然后确认、按修订确认或退回重写。
  - **方向题**（`direction`）固定四段：情境 → 每个选项的做法（`label`）、会怎样（`effect`）、好处（`pros`）、代价（`cons`）、**怎么验**（`verify`，必填）→ 选错的代价和能否撤回（`wrong_cost`）→ 建议（`suggestion`，不预选）。有方向题就不能判 `ready`。先判断该不该问人：有明显答案、可撤回的技术取舍你自己定，写成「智能体定的」陈述，不出题（标准见 `gix-intake` 2.3.1）。
  - 人在对话里就按 `gix-decide` 当场摆卡；人不在就 `round_report` 结束这一段等。等的时候可以做不受影响的事（读代码、搭测试骨架），不要按推断改方向性的东西。
  - **人确认后不用你再交开始档案**：GIX 已追加一版人确认的开始档案和一条确认记录，人确认过的推断来源改成「人确认」，人改写的按人的原话，选定方向的「怎么验」以 `dir:<题号>` 进约定，并按 `verify_category`（不填按 manual）建了检查项、进了基线。重新 `task_get` 读 `start_contract` 照着做；要细化那条检查项的判据可以 `checks_upsert`，放行门会标出相对约定改了什么。
  - **人退回重写**（卡状态 `revise`，`updates` 里看得到；人的理由在 `answers._reason`，逐条修订在 `answers._revisions`）：按人的原话改任务模型，再交一版 `phase: "start"`，GIX 出新卡并只露出相对旧卡改了什么，旧卡作废。
  - **人要改已确认的约定**：先撤销确认。人在界面上点「撤销确认」，或在对话里明说要撤销时你调 `start_revoke { task, via: "chat", humanQuote: "<人的原话>", reason? }`；GIX 按撤销前的条文出一张新开始门卡（预填原方向），人改完再确认。不要自己改写已确认的约定。


### 回开始门（中途动到开始时定的东西，第 17 版 M2–M5）

开工以后，中途的问答和决定都是你的事。**判断只有一条：会不会改写开工约定（`start_contract`）里人看得见的条文。** 会，就必须回开始门请人重新授权；不会，就自己定。五种情况必须回来：

| 情况（`case`） | 例子 |
|---|---|
| ① `loosen` 验收删了，或改松了 | 某条「怎么算做到」取不到证据要换验法；次数、场景减少；从合入前挪到合入后 |
| ② `direction` 方向变了 | 选定的方向做不通，要换另一个方向 |
| ③ `scope` 范围或内容变了 | 要多做 / 少做；「不做」里的要做了；有人把线索并进这个任务 |
| ④ `premise` 前提被推翻 | 复现不了、问题不在 issue 以为的地方、代价远超预期 |
| ⑤ `hard` 要做开始时没提到的难撤回动作 | 改表结构、改对外接口、改技能分发，开始时约定里没有 |

不用回来、自己定的：步骤和方案细节、技术上有明显答案的取舍、**加**验收或加测试（只加不减）、措辞更清楚但意思没变。范围外的新问题记成线索（`gix-lead`），不顺手做。

做法：调 `start_back` 发一笔「待授权提案」，进人的「等你」：
```jsonc
{ "project": "h5player", "task": "#517", "sessionId": "${CLAUDE_SESSION_ID}",
  "case": "loosen",
  "title": "C4 Android 起播爆音：GIX 取不到证据，验收要改",          // 页头一句话
  "targets": ["s4"],                                                     // 改前：约定里哪几条（start_contract.items[].id）
  "situation": "情境：现在发生了什么、为什么必须改（业务语言，不限字数）",
  "options": [
    { "id": "A", "label": "改成读电平曲线（做法）", "effect": "会怎样：谁看到什么、多久、任务还要等什么", "pros": "好处", "cons": "代价",
      "after": "改后：约定里那条变成什么（原样给人看）",
      "edits": [{ "id": "s4", "mode": "rep", "text": "改后的条文" }],             // rep 改成 / del 删掉 / add 加一条（带 part）
      "checks": { "upsert": [{ "code": "C4", "name": "…", "category": "android", "criteria": { "text": "…" } }] } },  // 授权后验收怎么改：增改同 checks_upsert，remove 作废
    { "id": "B", "label": "这项去掉", "effect": "…", "cons": "…", "after": "（删去 C4）…", "edits": [{ "id": "s4", "mode": "del" }], "checks": { "remove": ["C4"] } } ],
  "wrong_cost": "选错的代价和能否撤回",
  "suggestion": { "option": "A", "reason": "建议与理由（不预选）" } }
```
- 至少两个选项（可以有一个是「不改，按原约定」）；四段都要写，不限字数。**只能改本任务的约定**：条文 id、检查项都只认本任务的。要扩大另一个在做任务的范围，在那个任务上发它自己的提案（线索并入在做的任务，GIX 会自动在那个任务上发提案）。
- **待答期间照原约定继续做**，不扩大范围、不按某个选项先改约定里的东西；可以做不受影响的部分。人在对话里就按 `gix-decide` 当场摆卡；人不在就接着做原约定内的事，在 `round_report` 的 `remaining` 里写一句「回开始门 K-n 等授权」。
- **人授权后**（`updates` / `card_get` 看到选了哪个）：GIX 已追加一版约定（改了的条文来历「你确认过的」，注明来自这张卡）、按选项增改作废了检查项。你不用再交开始档案；重新 `task_get` 读 `start_contract` 照着做。新增和改过判据的验收要有这一版的通过记录才能合，补跑取证。
- **没答就按原约定合入**：这笔提案自动作废，留记录。所以不要等着答案才建合入请求——原约定能做完就照常走到门绿。
- 放行门对照时，授权过的改动一句话带过（「改过 N 次，你已授权」）；**没回来问就改了的**会被摆在首层、写清改前改后（偏离只提示、不拦合入，但人会看到你没问）。偏离说明（`deviations[]`）里引用授权过的提案写 `asked: "K-n"`。
- 开始门还没确认完（`start_contract.status` 是 `pending` / `revoked`）时不发提案，直接在开始门卡上改；还没有开工约定（没交开始档案）就先交开始档案。
- 人在对话里直接说要改约定里的话：也走 `start_back`，人当场答了你用 `card_decide { via: "chat", humanQuote }` 记下原话。

## 3. 必须上报什么（GIX 只认上报了的；中间决策、阶段、问答都要完整记在 GIX）

| 什么时候 | 调什么 | 交成什么样 |
|---|---|---|
| 一开始 | `task_claim` | 带 `sessionId`、`session_id`（第 0 节） |
| 领取之后、动手之前 | `checks_upsert` 建检查项初版 → `plan_submit { phase: "start", intent, direction? }`（「开始」一节） | 用人的语言写任务模型，每条标来源，写一句话和代价，按四个条件判 `readiness`；`needs_alignment` 时 GIX 出开始门卡，停下等人确认。`start_contract` 已有且仍成立就不再交 |
| 中途要改开工约定里人看得见的条文 | `start_back`（「回开始门」一节） | 五种情况：验收删了或改松了、方向变了、范围或内容变了、前提被推翻、要做开始时没提到的难撤回动作。待答期间照原约定做 |
| 做到一个关键节点 | `milestone { project, task, sessionId, name, note? }` | `name` 自己起，一句话：如「复现完成」「根因找到」「方案 v2」「换模型复审」「合入请求已建」「门绿」；`note` 一两句（关键数字、去哪看）。**关键节点都报**，审阅页过程时间线和任务列表的「现在」靠它 |
| 方案有了 / 变了 | `plan_submit`（第 4 节） | 正文 + 影响范围；图解按需。可多次，只追加一版 |
| 要验什么定了 / 变了 | `checks_upsert`（第 5 节） | 新增随便加；**删除检查项或放宽判据，要在方案档案正文里写原因**；规则要求项 GIX 自动补、删不掉 |
| 人在审阅页追问 | `question_reply`（「回答人的追问」一节） | 附证据链接；解释不够时再交一版图解 |
| 中途想问人（不动约定） | 直接在**你自己的对话里**问，同时 `chat_wait`（第 6 节） | GIX 不出题，只记「停在对话里等人 · 等了多久 · 去哪里答」。其余自己定、写进方案档案和汇报的 `decisions` |
| 人在对话里直接拍了板 / 给了要求 | `milestone`，`name` 如「人定：事件名」，`note` 写人的**原话**；汇报时进 `decisions` | 不要只留在对话里 |
| 门前交叉审核 | 按开工约定里的审法（第 7 节）：要审就 `review_run`，GIX 按约定拉起另一种模型只读审核；约定定了免审就不审 | 审不审、几轮、每轮模型和强度由人在开始门定，你照做、不自己改；你不拉起、不转述；每条意见都下结论 |
| 有审核意见（人提的 / 换模型审的） | 审核者自己调 `review_finding_add`，执行者再调 `review_finding_conclude` | 每条都要有结论 |
| 做着发现小问题 | 在本任务范围内：顺手改，写进方案 / 汇报；不在范围内：`lead_record`（`source_type: "during_work"`，`source_ref: "task:<项目#iid>"`，见 `gix-lead`，先看返回的相似线索 / 任务再决定新录、改写还是并入） | 只录线索，等人攒批立项；**不要自己建任务、自己领**（哪怕已有 issue、哪怕很小）——自建的任务会标「智能体自建」进人的「等你」 |
| 有证据了 | `evidence_fetch` 或 `round_report.evidence`（第 8 节） | 只给「去哪取」，不写结果 |
| 合入请求建好 / 推了新提交 | `round_report` 带 `mr_iid`、`mr_url`、`source_branch`、`head_sha`、`changed_paths`（第 9 节） | 不登记的合入请求合入门不认 |
| 让门变绿 | `gate_check { project, mr_iid }`（第 9 节） | 门绿就停手，告诉人去审阅页 + GitLab；**不合入** |
| 这一段结束 / 要中断 / 会话要结束 | `round_report`（见 `gix-report`） | 做了什么、决策、还剩什么、合入请求、证据位置、审核意见结论 |

token / 耗时由 Claude Code 的 GIX hook 自动报（按 `session_id` 记到任务）；不是 Claude Code 的执行端见 `gix-report` 手动 `trail_report`。

## 4. 方案档案 + 图解：`plan_submit`

```jsonc
{ "project": "media-platform", "task": "media-platform#104",
  "body": "markdown：问题 / 根因或目标 / 改哪里、不改哪里 / 怎么证明",   // 缺陷建议写复现（几次几次、什么环境）和根因（指到代码 文件:行）——只是建议，不是关卡
  "impact_paths": ["media-sdk-kits/packages/media-player/src/timeshift/**"],  // 影响范围 glob；命中项目规则时 GIX 自动补规则要求的检查项（返回 rule_added）
  "summary": "一句话结论（旧字段，进过程与列表；可省，省了取图解第一句）",
  "outcome": "记线索前先查重、结论能改写；智能体自己建的任务会出现在你的「等你」里",   // 结果一句话：审阅页首屏，见下
  "deviations": [{ "what": "立项卡指向已有任务时也会并入",                     // 和开工时约定不一样的地方，见下；没有就不给
     "agreed": "不改立项流程（开工约定 · 不做第 2 条）", "actual": "立项卡选「指向已有任务」时，线索并进那个任务",
     "why": "不改的话立项仍报假成功",
     "reach": "被选中的那个在做的任务，范围会多出这批线索；领着它的智能体下次同步时才看到",
     "worst": "选错任务时，线索并进不相干的在做任务，那个任务没经人同意就变大",
     "fallback": "没有自动兜底；只能在线索页「移出任务」",
     "back_cost": "打回这处约 30 分钟，其余改动不受影响，重跑检查；不打回就上线这条没有兜底的新路径",
     "verify": { "claim": "选已有任务 → 线索并入 → 任务范围更新", "commit": "52ef697", "refs": ["check:C9"] },
     "anchor": "merge-into", "covers": ["intent:out"] }],
  "areas": [{ "name": "记线索：先查重、结论能改写", "paths": ["packages/core/src/modules/lead/**"], "anchor": "area-lead" },
            { "name": "库：线索加结论", "paths": ["packages/core/migrations/**"], "hard": "数据库表：线索多一列" }],
  "rejected": [{ "option": "拉长等待时间", "why": "收益 / 代价 / 为什么放弃" }],
  "asks": ["K-3"],                                   // 这一版关联的发问卡（可省）
  "explain_path": "/tmp/media-platform-104.html" }    // 图解：本机 .html 文件绝对路径（≤2MB）；或 explain_html 内联，二选一；不画时改写 "no_explain": "一句为什么不画"
```
- 返回 `version`、`explain_url`（人看的地址）、`explain_lint`、`brief_lint`（下面三样的核对，只提示）、`rule_added[]`；任务有开着且门判过的合入请求时还有 `regate`（GIX 按新一版自动重判的门）。
- 方案变了（复现后改判断、审核后改做法、人回答后改方向）就再交一版，旧版留在过程里。改变了「要做什么、怎么算做到」的（会改写开工约定里的条文），按「回开始门」发 `start_back` 等人授权。
- 删过检查项、放宽过判据（降低要求、减少场景或次数、从合入前挪到合入后），在正文里写清删了 / 改了哪条、为什么，并作为一条 `deviations`（`covers: ["check:C3"]`）交。

**放行门给人看的三样（方案档案里交；人决定合不合只问四件事：改完会怎样、和约定的一样吗、能信吗、要不要我拍板）**：
- **结果一句话 `outcome`**：合入后人能感受到的变化，挑人最能感受到的一两件事（不限字数，事情复杂就写长）。**不写**做法（「加了锁」「改了函数」）、代码标识（`lead_merge`、路径、驼峰 / 下划线名）、内部编号（L-n、K-n、C1、!iid）、审核过程（「审核 5 轮修了 20 条」「方案 v5」）——审核轮数和有没有收尾 GIX 从审核记录算，修过的有分量的问题用 `round_report` 的 `review_risk` 写一句（见 `gix-report`）。不给 `outcome`，审阅页退回用 `summary`（去掉写过程的分句）。
- **偏离 `deviations`**：只写和开工时约定（开工约定 / 检查项基线 / 方案影响范围）**实质**不一样的地方：范围变了、「做完 / 不做 / 怎么算做到」变了、对外接口或数据库变了、难撤回的。**偏离只提示、不拦合入，合不合由人定**，所以每处都要写到人能决定，都用人话：
  - `agreed` 约定的、`actual` 实际做成的、`why` 为什么；
  - 影响拆三项：`reach` 会波及谁（哪些人 / 任务 / 数据，他们什么时候知道）、`worst` 最坏会怎样、`fallback` 有没有兜底（没有就直说没有）；
  - `back_cost` 打回代价：打回这处要撤出什么、大概多久、其余改动受不受影响；不打回会怎样（人点「打回这处」时原样给人看）；
  - `verify` 核实：`claim` 验的是改后的哪一句，`commit` 你验的是哪一版，`refs` 证据引用——**写 `check:Cn`**，GIX 按这条检查项在当前这一版的结果判「这一版验没验过」；只写报告号 GIX 核对不了，放行门会写「这一版没有验证记录」；
  - `asked`：这处改动回开始门问过人、人已授权的，填人答过的卡号（K-n），放行门一句话带过「你已授权」；**没回来问就改的不填**，放行门会标「没回开始门问你」并逐处摆在首层；
  - `class: "decided"`：约定没说、你自己定的（比如「画面停多久算卡住」），放行门列成「智能体自己定的 · 知会，可推翻」；
  - `anchor` 写方案图解里对应元素的 `data-anchor`（同一版图解里要有，人点对照卡会滚到那里高亮）；`covers` 写这条说明覆盖 GIX 算出的哪些差异：`intent`（任务模型全部）/ `intent:goal|out|done|now|how` / `check:C3` / `scope`（改到影响范围外）/ `file:<路径>`。
  - 缺哪项 `brief_lint` 只提示（`kind: "deviation"`），不拒收、不挡门；人看不懂会追问，问了还不懂会只打回这一处或整单打回。
  - GIX 自己把任务模型新旧版逐条归类：只加编号、旧说法完整保留只补话、只换来源 / 补出处 → **措辞**（放行门折成「另有 N 处措辞调整」，你不用写）；「做完 / 不做 / 怎么算做到」的增删改、删检查项、放宽判据、挪到合入后、改到范围外 → **实质**：你没说明的，放行门照样出一张「GIX 自动判断」的卡，标「没回开始门问你」。
  - GIX 判不了的（「现在 / 大致怎么做」的增删、补的话里带「只 / 不 / 必须」这类限制词）：确实只是换说法，给一条 `class: "wording"` 的说明并 `covers` 它；是实质就当实质写。`class: "wording"` 盖不住 GIX 判成实质的差异。
- **动了哪里 `areas`**：一块一句人话 `name`（不写代码标识）+ 路径 glob `paths`，可带 `anchor`、`hard`（难撤回的说明）。GIX 按合入请求的实际改动把文件归到各块，算文件数和行数、是否在约定范围、是否难撤回（迁移、对外接口、技能按路径判，再并上你的 `hard`）。没写 `areas` 时按影响范围的 glob 退化，人看到的是路径。

**图解（按需，不卡合入门）**：帮人快速建立心智模型的一页图。

**画不画：看任务特征，满足任一条就画**（开始门的任务图解、立项卡的任务说明图、放行门的方案图解同一套判据，和 `gix-intake` 一致）：
1. 有先后顺序，或「前面不行就退到下一个做法」的一串（兜底链）；
2. 涉及两个以上参与方或环节（人、智能体、GIX、钩子、GitLab……）；
3. 有几件事同时发生（并发）、失败了再来一次（重试）、同一时刻只让一个人改其他人排队（加锁）；
4. 合并了多条线索；
5. 要人拍方向题；
6. 改的是界面布局（人要看到改前改后才知道会变成什么样）。

- **反例 gix#10013**：立项时判成「单点改动，不附图」，之后开始档案、方案档案也都没交图；可它有「领任务时记下执行端 → 钩子上报执行记录 → 审核时认不出就一层层退回去找」好几个环节，满足第 1、2 条，应当画。只看「是不是一处代码」会判错，要看人理解这件事需不需要看清先后和环节。
- **不画就写一句理由**：一条都不满足才不画。开始档案写 `intent.no_explain`，方案档案写 `plan_submit` 的 `no_explain`（如「只改接入文档的一节，没有先后环节」）。开始门、放行门会在放图的位置显示「智能体判断不需要图解：<理由>」；人觉得该画，会点「要图」：开始门卡 / 立项卡上是带「【要图】」理由的退回重写（重交开始档案时补图），开工约定页 / 放行门上是一条以「【要图】」开头的追问（补图交新一版，再 `question_reply` 说「图解已更新为 v<n>」）。
- **图的类型跟着任务走**：流程类（上面 1–3、5 条）画流程和断点——按顺序摆出各环节，标出现在断在哪；界面 / 布局类（第 6 条）画改前改后对比草图，不画流程框图——左边现在的样子（重复的、被埋的就地标出来），右边改后的样子，按人从上往下看的顺序编号（gix#10014 的开始门首屏对比图就是这样画的）。两种都沾的，以人最需要看清的那一样为主。
- 只是判据，不是格式要求：不限字数、不核格式，图解不挡门。

要表达什么：
- **开始门**（开始档案的图解）讲任务：现在是什么情况、做完变成什么样、不做什么、怎么算做到；推断出来、要人确认的地方就地标出来。
- **放行门**（方案档案的图解）讲方案：**画在任务图解的同一副骨架上**——开始门怎么画任务（流程、断点、编号），方案图解就沿用同样的节点和编号，每个节点写「这次怎么解决的」，人一眼对得上「当初那处问题 → 这次怎么解的」。并发、加锁、重试这类机制要画出来（谁先谁后、在哪儿挡住）。人已经拍过板、但合入后用户会感受到的代价，也就地标出来。
  - **偏离标在图上**：和约定不一样的那个节点给对应的框 / 段落加 `data-anchor="<名字>"`，和 `deviations[].anchor` 同名，并在图上写一句「和约定不一样：约定是…」；放行门会在那里加编号角标，点右栏对照卡时滚过去高亮。智能体自己定的（`class: "decided"`）也标出来。
  - 放行门首层顺序是：当初要做的（GIX 从开工约定读，你不用写）→ 改完会怎样（`outcome`）→ 方案图解 → 和开始时定的对照（`deviations`）→ 证据（GIX 自己取）。图解不用重复这几样，只讲清怎么解决的。
  - 「动了哪里」用 `ul.areas`（一行「名字 | 一句话」），**不要套用「怎么证明」的 `ul.checks`**（三列、首列 44px，字会挤成每行五六个——gix#10011 的图解就是这样塌的，`explain_lint` 会报 `template`）。写法见 `explain/TEMPLATE.md` 4.4。
- 一个任务的方案图解一份，方案改了交新一版。简单的事一两句话就讲清，不必交图解；复杂的才配图。

写法原则：
- **多图少文**：能用图（改前改后、流程先后、哪条检查项验哪一段）说清的就画图，文字只补图说不出的。
- **通俗易懂**：对着没看过代码的人讲，用人能感受到的现象和数字。
- **避免技术名词**：代码路径、函数名放进可点引用的 `data-ref`（`code:路径:行`、`check:C1`），正文写大白话名字。
- 篇幅跟着事情走：事情复杂就写长一点，简单就短；不凑字，也不为了显短硬删内容或把文字塞进图里。不写检查项通过与否（审阅页按证据实时显示）。

GIX 只核对两类事实，其余由人看懂没看懂来反馈：
- **引用**（`ref`）：`data-ref` 格式对（`code:路径:行` / `code:路径:起-止` / `check:C1`），引用的检查项在任务里真实存在。代码位置只核格式、不核文件在不在，写准靠你自己；
- **页面能用**（`template`）：有能看的内容、不引外部资源、带高度回报脚本（`gix-height`）；`.html` 普通文件、≤2MB。数据块 `#gix-explain` 可选。

参考材料在本技能目录 `explain/`：`TEMPLATE.md`（引用写法、和审阅页的配合、可选数据块、名词改写参考）和三份参考示例 `498.html`、`505.html`、`501.html`——看看别人怎么讲、怎么画，样式和头脚本（含高度回报）直接拷过来用，**正文结构和篇幅不必照抄**。
自查（可选）：`explain_lint { project, task, explain_path }`；`plan_submit` 交了图解也会自动核对，结果在 `explain_lint.problems[]`：`ref`、`template` 要改（`ok` 只看这两类）；`term`（技术名词，带 `use` 改用词、`advice: true`）只是建议，顺手改即可。

## 5. 检查项：`checks_upsert`

```jsonc
{ "project": "media-platform", "task": "#104",
  "checks": [
    { "name": "进出时移各发一条事件", "category": "unit", "needs_red_first": true,
      "criteria": { "text": "判断条件", "tests": ["测试名"] }, "test_draft": "10–20 行：准备 / 操作 / 判断条件" },
    { "name": "iPhone Safari 往回拖 10 秒", "category": "iphone", "required_level": "sealed",
      "criteria": { "text": "5/5 落点 1 秒内出画面", "expect": { "assertions": [ /* 按 Remote 指南 */ ], "min_runs": 5 } } }
  ],
  "remove": ["C4"] }                                  // 删自己加的（作废）；规则要求的删不掉（rule_required）
```
- 带 `code` = 改那一条，不带 = 新增（GIX 分配 C1…）。返回全部检查项与 `rule_added`（GIX 按规则自动补的，`source=rule`：不能删、不能改类别 / 回归场景，判据可改）。
- **检查项是开始时和人的约定**：新增随便加；删除、放宽判据（降低要求、减少场景或次数、`when` 从合入前挪到合入后）要在方案档案正文里写原因。GIX 拿开工约定（最近一次确认或授权的那版）的基线对照，在放行门首层标出删改（只提示，不挡门）。删除、放宽属于「① 验收删了或改松了」，先按「回开始门」发 `start_back`，人授权后 GIX 按选项改检查项；只加不减不用回来。
- 类别：`unit` 自动测试 / `local_smoke` 本机冒烟 / `iphone` / `android` / `manual` 人工看 / `regression` 回归场景（带 `scenario_ref`）。
- **真机、本机冒烟、回归场景一律 `required_level: "sealed"`**（只认 Remote / 冒烟报告的原始记录）；`when` 默认 `pre_merge`，合入后验收的写 `post_merge`。
- **判断条件拆成情形 `criteria.cases[]`**（建项时就把「哪种结局被哪个用例证明」写清）：每条 `{ situation: 情形（人话）, expect: 期望, test: 用例名 }`；用例名写法同判据 tests（`<测试文件> › <用例名>`，也认裸用例名）。GIX 建项时就去代码里找用例名，找不到不算对上、只提醒（返回 `cases_unmatched`，先写判据后补测试的正常路径不拦）。
- **可取证预检（建项当场）**：返回 `probes[]` 逐条说这条的证据从哪来（本机替跑 / CI / 真机 / 冒烟报告 / 人确认）、能不能取到；`status: "block"` = 取不到（本地托管没 CI 的单测没登记 run、项目没登记真机能力等），当场把 `hint` 里怎么办做掉；真取不到就是「① 验收要改」，按「回开始门」办；`"warn"` = 能取但要留意。取不到的项靠后补，门判时还是会挡。
- `needs_red_first: true` 的项：GIX 要先看到这条测试**在断言上红过**（推测试 → CI 红 → `evidence_fetch` 取到，GIX 锁测试指纹），再看到修复后绿。之后改测试文件不拦，审阅页会标「测试首次失败后被改过」。
- **执行命令（本机 runner）**：单测 / 本机冒烟项在 CI 上跑不到（MR 流水线不跑这组测试、CI 挂了），或冒烟脚本本来就是本机跑的，就给检查项登记 `run`，之后由 GIX 自己在本机跑、自己出证据：
  ```jsonc
  { "code": "C1", "name": "播放器单测全过", "category": "unit", "criteria": { "text": "web 播放器单测全部通过" },
    "run": { "setup": ["pnpm install --frozen-lockfile --offline"],          // 准备：装依赖 / 构建；失败 = 环境异常
             "commands": ["pnpm --filter <包> test -- --run"],              // 仓库根执行；退出码全 0 = 通过
             "timeout_sec": 900,                                             // 每条命令超时（超时 = 未通过）
             "tap": "out/tests.tap",                                         // 可选：TAP 逐用例报告（node --test / vitest --reporter=tap 的输出重定向成的文件，如 `pnpm test -- --reporter=tap > out/tests.tap`）；junit 同理。跑完 GIX 按它给每条情形单独的通过 / 失败（证据 case_results，任务页接口先就绪）
             "shell_init": "source ~/.nvm/nvm.sh && nvm use 22 >/dev/null",  // 可选：每步前先执行
             "requires": { "bins": ["pnpm"] },                               // 可选：前提（缺 = 环境异常）
             "link": ["<被 git 忽略的缓存目录>"],                            // 可选：从本机工作目录软链进临时工作区
             "test_files": ["<测试文件>"],                                    // 可选：记哈希
             "side_effects": ["会出声"] } }                                  // 有副作用才写：项目已常驻授权就直接跑，否则 GIX 出发问卡等人
  ```
  - 命令按项目真实的跑法写（看 `capabilities` 的指南和仓库脚本），不要为 GIX 改测试脚本或输出格式。临时工作区是 MR 头提交的干净检出，**没有** `node_modules`、构建产物：用 `setup` 现装 / 现建；现建太慢的被忽略缓存（如构建目录）才用 `link`（会记进证据，审阅页看得到）。
  - 只用于 `unit` / `local_smoke`。`run` 存进判据：改命令 = 改检查项，旧证据不再算；增改都进审阅页过程时间线。改检查项时不带 `run` = 去掉命令。
- 规则不要求、你也觉得不用验的改动（如只改文档）可以零检查项；写清原因（图解「怎么证明的」那一行）。

## 6. 中途问人：在你自己的对话里问，GIX 只记一笔（第 17 版 M1）

中途想问人（不动开工约定的事：实现细节拿不准、要人给个材料、要人确认个事实），**直接在你自己的对话里问**——那里上下文最全，人也在那里答。GIX 不出题、不放回答按钮，任务上只显示「停在对话里等你回答 · 等了多久 · 去哪里答」。
```jsonc
// 问之前：
{ "task": "h5player#520", "session_id": "${CLAUDE_SESSION_ID}", "state": "waiting",
  "question": "问了什么（一两句摘要）",
  "where": { "who": "dev-a 的 MacBook", "executor": "claude_code", "session_name": "h5player#520 复现" } }   // 去哪里答：执行人、执行端、会话名
// 人答了、你继续做时：
{ "task": "h5player#520", "session_id": "${CLAUDE_SESSION_ID}", "state": "resumed", "answer": "人怎么答的（摘要）" }
```
- 调 `chat_wait`。Claude Code 装了 GIX 钩子时，钩子会自动采问答原话（你调 `waiting` 之后对人说的那段话、人回的那条消息），人一回话就自动记「已继续」；你再报 `resumed` 也不会重复。其它执行端（Codex 等）或没装钩子：两次都要你自己报，`question` / `answer` 写摘要，GIX 标成「转述」；原样照抄人的话才带 `quoted: true`。
- 等的时候可以继续做原约定内、不依赖这个答案的事；人答完照常做。
- 问出来的答案会改写开工约定里的条文（验收、方向、范围、前提、难撤回动作）→ 不是普通问答，走「回开始门」（`start_back`）。
- 不要再用 `ask_human` 问普通中途问题：它只为旧会话保留，还能用，但会进「等你」变成一张卡，和第 17 版不一致。
- 人的回答改变了你的做法：`milestone`（`name` 如「人定：存储方式」，`note` 写人的话）或汇报的 `decisions` 里记一句。

## 回答人的追问：`question_reply`

人在审阅页看不懂某条主张，会在旁边写追问（编号 `Q-n`，可以锚在一条主张上：`anchor: { kind: "check" | "plan" | "intent" | "deviation" | "file", ref }`，如检查项 `C2`、方案版本 `2`）。去哪看：
- `updates { project, sessionId }` 的 `questions`：**你正领着的任务**上还没回答的追问，每条 `{ kind: "human_question", question: "Q-n", task, text, anchor, at, by }`，答了就不再出现；
- `updates` 的事件流里 `kind: "human_question"` 的条目：你领过 / 建过的任务上人发的追问（这一段结束后也看得到）；
- `task_get { project, task, detail: "full" }` 的 `feedback.questions`（带 `reply`）和 `deviations` 里 `kind: "human_question"`（还没回答的）。

看不懂缺的是解释，不信缺的是证据，按问的是哪种来答：
1. 先看锚点指的是哪条，读你当时交的材料和原始证据，弄清人卡在哪。
2. 回答：
   ```jsonc
   { "project": "media-platform", "task": "media-platform#104", "question": "Q-2", "sessionId": "${CLAUDE_SESSION_ID}",
     "text": "用人的语言直接回答问的那件事",
     "refs": ["<证据链接：证据 / 流水线 / 作业 / 代码位置 路径:行 / 图解地址>"] }   // 可选；不带时返回 hint 提醒。涉及「真的做到了吗」一定附原始证据
   ```
   只说证据能撑住的话；证据不够就直说不够，并说打算怎么补（补检查项、补证据），不要拿转述代替证据。
3. 追问暴露出材料本身没讲清：改图解（或方案正文）交新一版 `plan_submit`，在回答里说一句「图解已更新为 v<n>」。追问暴露出任务理解有偏差：按「回开始门」办。
4. 同一条可以再答一次补充，以最新一次为准（返回 `again: true`）。
5. `question_reply` 不要求你领着任务，这一段结束后也能答；建议在领着任务时答（顺手改图解、补证据都要领着）。

## 7. 交叉审核与审核意见：按开工约定里的审法审

**怎么审由人在开始门定**（gix#10016）：开始门卡上有一块「怎么审」——审不审、审几轮、每轮用哪种审核者、什么模型和推理强度、一段给审核者的提示。GIX 先预填：项目设了默认审法（人在规则页「默认审法」里配）就用项目默认，没设就用 GIX 按改动风险算的建议（只改文档 → 免审；有代码改动 → 标准：默认审核者两轮；碰到数据库表 / 接口定义 / 技能、约定里写了难撤回动作、或去掉测试后改动超过约 800 行 → 加强：两轮、第一轮最高推理强度），两者不一致时卡上都显示。人确认后，审法进开工约定（`start_contract.review`，一句话在 `review_text`），**人的选择压过你的判断**。

- **先看约定**：`task_get` 的 `start_contract.review`：`mode: "skip"` = 免审、人自己把关；`mode: "review"` = 要审，`rounds` 每轮一行（`reviewer` / `model` / `effort`，空 = 默认），`note` 是人给审核者的提示；`by` 是谁配的（`human` 你配的 / `project` 项目默认 / `gix` GIX 建议）。`review` 为 null 的是这个功能之前的旧任务，按下面「旧任务」办。
- **约定定了免审**：不调 `review_run`（调了报 `review_skipped`，GIX 不拉起）。合入门不报审核缺项，放行门写「你在开始门选了免审、自己把关」。你自己做完检查就去 `gate_check`。
- **约定定了要审**：合入请求建好、自己的检查过了之后、`gate_check` 之前，调 `review_run { project, task, sessionId, wait_seconds: 600 }`（或让人跑 `gix3 review run <项目> <任务>`）。**不带 `reviewer`**：GIX 第 n 轮按约定第 n 行的审核者、模型、推理强度拉起（那一行没写审核者时按你是哪种模型选另一种），提示词自动拼上人写的提示和开工约定里的重点（难撤回动作、你定的取舍、选定的方向）。约定确认过、那一轮写了审核者时，你带别的 `reviewer` 会被拒；`review_skip` 也会被拒。审核者在合入请求头提交的临时副本里只读审核、只抓阻塞问题，自己记意见、交完成回执；你不拉起、不转述，也不用补审核者的原始输出。每次审核记下谁配的、第几轮、模型、推理强度，任务页和放行门看得到。
- **轮数是计划，不是上限**：人设 N 轮，第 N 轮之后还有没结论的阻塞意见，你仍可以再调 `review_run`（沿用最后一行的配置），GIX 只在结果里提示「超出你设的 N 轮」、不拦。
- **要改审法**（多审 / 少审 / 免掉 / 换模型）：和改其他约定一样回开始门——`start_back`，在选项上带 `review: { mode, rounds, note }`，人授权后约定里的审法换成那份。不要自己绕开约定里的审法。
- **旧任务**（`start_contract.review` 为 null）：照这个功能之前的规则——常规任务都审（`review_run`，GIX 按你是哪种模型选另一种，可带 `reviewer` 指定，不能和你同一种）；只改文档、注释、文案、配置说明、**没有代码改动**的很简单任务可以 `review_skip { task, sessionId, reason }` 免掉，理由写清改了哪些、没动哪些，放行门写「智能体判断任务很简单，免了」。
  - 返回 `running` 就用 `review_run_status { project, task, run: "RV-…", wait_seconds }` 等；`failed` / `aborted` 不算一轮，把 `error` 告诉人（按 `class` 办：`transient` 过一会再调，其余找人）。
  - **什么不算交叉审核**：你自己审、你起的子智能体审、同一会话里换个提示词审——都不算「换模型审核」。这类自查发现的问题直接改，不当审核意见记。
  - 有意见：逐条修、提交、下结论（见下）。修复推上去后头提交在最近一次审核之后有改动，门**只在 `attention` 里提示、不挡门**；按约定还有下一轮、或修复改动大、意见涉及设计取舍时再调一次 `review_run` 审下一轮（GIX 会把上一轮意见和你的结论带给审核者）。到或超过约定的轮数时 `review_run` 结果里 `over_limit` / `next` 只作提示，GIX 不出卡、不把任务转成等人，接下来做什么看还没结论的意见（逐条修、下结论）；审了几轮还收不拢（意见反复、方向分歧），把情况告诉人、请人定，不要无限循环，也不要绕过。
  - 合入门只在两种情形报 `review_run` 缺项：还在审（`who: "agent"`，等它审完）；最近一次没审成（`who: "human"`，人定修好环境重审，或人用 `review_waive` 决定这次不审）。
- **手动兜底**（服务拉不起审核者，或人要指定别的审核方式）：起审核会话号 `review-<任务号>-<年月日时分>` 写进提示词，再拉起另一种模型的审核者（Codex：`"${GIX3_HOME:-$HOME/.gix3}/bin/gix3-codex" exec -s read-only --json "<提示词>"`）。审核者每次调 gix3 都带 `sessionId: "<审核会话号>"`，新开一轮 `review_finding_add { project, task, text, by_kind: "model", by: "<模型名>", reviewer_executor: "codex", prompt: "<提示词原文>", sessionId }`，返回 `batch` 后同轮每条后续意见都调 `review_finding_add { project, task, by_kind: "model", by: "<模型名>", text, batch: "<第一条返回的 batch>", sessionId }`（`project`、`task`、`by_kind` 必填，少了报 `bad_input`；后续意见不再带 `reviewer_executor` / `prompt`）。手动拉起的审核者身份是自报的，任务页会标出来。本机 `~/.local/bin/codex` 太旧报「model is not supported when using Codex with a ChatGPT account」时，改用 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`。
- **每条意见都下结论**：执行者逐条 `review_finding_conclude { project, finding, conclusion: fixed（带 fix_commit）| wont_fix（带 detail 理由）| out_of_scope（带 lead，或不带由 GIX 自动录线索）}`。`round_report.review_findings` 只收人提的意见，以及已有意见（原文一致）的结论；新的模型意见会被拒收。没结论的意见挡门。
- 报节点「换模型复审」，`note` 写谁审、几条、怎么处理的。
- 审核修过有分量的问题（并发、丢数据、权限、对外行为）：收尾的 `round_report` 带 `review_risk` 一句人话（什么类的问题、会造成什么、怎么收的），进审阅页顶部「能信吗」。审核过程不写进方案的 `outcome`。

## 8. 证据与取证

GIX 只认它自己读到的原始记录；你写「通过 / 5/5」不算数。
- **先看能力指南**：`capabilities { project, kind: "ci" | "remote" | "local_smoke" | "human" }` 取全文，按指南跑（怎么构建、怎么跑、报告在哪），技能里不写死。
- CI：`evidence_fetch { project, task, source: "ci", mr_iid }`（或 `pipeline_id` / `job_id`，可加 `check`）。返回 `evidence_not_ready` = 流水线还没跑完，过一会再取。
- 真机（Remote）：走 `gix-verify`（先 `verify_register` 登记，再按 Remote 指南跑，跑完交登记号 + runId）。
- 本机冒烟：按本机冒烟指南出报告（GIX 只认 `l3-report/v1` 报告，报告里的构建提交必须等于 MR 头提交；L2 / 自己拼的结果只算自述），然后 `evidence_fetch { project, task, source: "local_smoke", check: "C6", path: "<报告绝对路径>" }`，或汇报里写 `"smoke:C6:<报告绝对路径>"`。
- **本机 runner**（检查项登记了 `run`）：建好 MR 并 `round_report` 登记后，`check_run { project, task, check: "C1" }`（可加 `mr_iid`）。你不传命令、不交结果：GIX 取 MR 头提交，在本机仓库建临时干净 git worktree（不动你的工作目录），按登记的命令跑、记退出码和完整输出，自己写证据。默认立即返回执行号 `RUN-…`（后台在跑），用 `check_run_status { project, task, run: "RUN-…", wait_seconds: 120 }` 等结果（没跑完就再等一次），也可以 `check_run` 时直接带 `wait_seconds`（≤120 为宜）。
  - 判定：退出码全 0 = 通过；非 0 或超时 = 未通过；缺命令 / 缺环境 / 准备步骤失败 = 环境异常（不算未通过，修好环境或命令后重跑）。失败也留证据；推新提交后要在新头提交上重跑。
  - 证据级别「本机 runner」，低于 CI：同一提交上 CI 有结论（通过 / 未通过）时以 CI 为准；CI 没跑这组测试（证据不完整）时用 runner 的结论。
  - 标了 `side_effects`（如会出声）：**直接调 `check_run`，不要先在对话里问人「能不能出声」**。项目（或这个任务 / 检查项）已被人常驻授权（人用 `gix3 runner allow` 登记）→ GIX 直接跑，证据里记授权来源；没授权 → 返回 `awaiting_consent` 和一张发问卡 `K-n`，**不会跑**：你停下这条，人在对话里就按 `gix-decide` 把卡摆给人，人选「同意，现在跑」后再调一次同样的 `check_run`（一次同意只跑一次）；人选不同意 → `declined`。人也可以自己在终端跑 `gix3 run <项目> <任务> <检查项>`（人自己跑 = 同意）。想以后不再每次问，告诉人可以用 `gix3 runner allow` 给项目常驻授权——由人决定，你不登记。
  - GitLab 不通（403 / 外网）时，`check_run` 和 `gate_check` 会退回 GIX 记下的头提交（上次门判核对过的，没有就用 `round_report` 登记的 `head_sha`），要求这个提交在本机仓库里；结果标「头提交未经 GitLab 实时核对」，把这句告诉人，GitLab 恢复后重跑 `gate_check` 核对。所以 `round_report` 要带准 `head_sha`。
  - 返回 `no_run_spec` = 检查项没登记命令；`runner_busy` = 这条正在跑，等它；项目没登记本机仓库时告诉人用 `gix3.sh project add` 补上。
- 人工看：人在对话里明确说了结论 → `evidence_fetch { project, task, source: "manual", check, outcome: "pass" | "fail", quote: "人的原话", commit: "<MR 头提交>" }` 代登记；人没说就让人在审阅页确认。
- 看判定：`check_status { project, task, check?, mr_iid? }`，用 GIX 的原话告诉人，不要自己总结成「修好了」。
- 不要拿旧提交、旧包上的结果当新版本的证据；推了新提交，单测 / 冒烟 / 真机要在新头提交（新包）上重取（本机 runner 重新 `check_run`）。

## 9. 合入请求与合入门

1. 在任务分支上做（名字带 issue 号，如 `feat/104-timeshift-events`），推送。
2. 建合入请求（目标分支 = 项目默认分支，`project_list` 的 `default_branch`，如 media-platform 是 `release/0.0.1`）：
   ```bash
   NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me glab mr create --source-branch <分支> --target-branch <默认分支> \
     --title "<标题>（#104）" --description "关联 #104；GIX 任务页：<task_get 的 page_url>" --yes
   ```
   连 gitlab.iptco.me **必须**带 `NO_PROXY` / `no_proxy`（否则走本机代理被 Cloudflare 403）。外网建不了：照样 `round_report`（不带 `mr_iid`），`remaining` 写「push + 建合入请求」，告诉人切内网后再「继续做 #104」。
3. **登记**：`round_report { project, task, sessionId, done, mr_iid, mr_url, source_branch, head_sha, changed_paths, evidence?, review_findings? }`（字段见 `gix-report`）。这会结束本段；之后还要接着改代码 / 补证据，先 `task_claim` 再干。MR 已登记在别的任务上 → `bad_input`，告诉人（只有人能改挂），不要硬挂。
4. **让门变绿**：`gate_check { project, mr_iid }`（`mr_not_reported` = 还没登记，回第 3 步）。返回 `result`、`missing[]`，每条带 `kind`、`who`、`hint`：
   - `kind`：`check` 检查项 / `rule` 规则要求 / `review_finding` 没结论的意见 / `review_run` 交叉审核没审完 / `dependency` 依赖没合 / `env` 环境异常 / `pipeline` MR 流水线失败或状态未知（看流水线、修代码或测试，推新提交）。
   - `who: "agent"`：你能补的——**只补这些**（补证据、修问题、下结论、修流水线），再 `gate_check`；`evidence_fetch` 取到新证据、`plan_submit` 交新一版时 GIX 也会自动重判（返回 `regate`）。
   - `who: "human"`：要人定的（豁免、取舍、放行）——在对话里把 `hint` 告诉人请人定（`chat_wait` 记一笔）；不要自己想办法绕过。
   - `attention[]`：只提示、**不挡门**（如头提交在最近一次交叉审核之后又改过、图解核对没过、任务模型变了 `intent_changed`、检查项相对开始基线被删改 `check_changed`）；看一眼决定要不要处理，不处理也能绿。删改检查项的原因应已写在方案档案里，没写就补一版。
   - `who: "gix"`：GIX 不支持或环境问题（取不到证据、服务故障）——如实告诉人、写进汇报，不要编证据凑。GIX 判完会写 MR 头提交的提交状态 `gix/gate` 和一条 MR 备注（`data.gitlab.status.ok` / `data.gitlab.note.ok` 为 false 表示没写上 GitLab，`next.text` 会说清，把错误告诉人，重跑 `gate_check` 会再写）。
5. 门绿前看一眼方案档案的三样（`outcome`、`deviations`、`areas`）是不是最新：审核后改了做法、多动了地方，就再 `plan_submit` 一版（`brief_lint` 有提示顺手改）。
6. **门绿后不合入**：报节点「门绿」，`round_report` 收尾，告诉人：「门已通过。请打开审阅页 `<data.review_url>` 看结论、图解、检查项和过程，然后在 GitLab 合入请求 !<iid> 上点合入。」（图解是可选项，没交不影响门。）合入由人在 GitLab 点；CI 的 `gix-gate` 作业读 GIX 写的提交状态。

### 本地托管项目（`project_list` 里 `forge: "local"`，如 gix）

不连内网也能走完：issue、合入请求存在 GIX 本机库，合入在本机仓库做。任务包 `package.forge` 给了分支、worktree 和规矩，照做，第 1、2 步换成：

1. 在**自己的** worktree 和分支里改（`package.forge.setup`，如 `git -C <仓库> worktree add <gix-wt/gix-10001> -b gix/10001 main`），提交即可，**不推送**。不要切换 / 改动默认分支或别的任务的分支——多个智能体同时在做同一项目的不同任务。
2. 建合入请求：`mr_open { project, task, source_branch }`，它同时登记合入请求 ↔ 任务（不用再带 `mr_iid` 汇报）；之后再提交不用重新登记，头提交跟着分支走。分支已挂在别的任务上 → `conflict`，换分支名。
3. **没有 CI**：单测类检查项必须登记 `run`（命令同 CI 里跑的），再 `check_run`；`evidence_fetch source=ci` 会报 `no_ci`。
4. 门绿后照样不合入：告诉人在审阅页点「合入（本机仓库）」或运行 `gix3 mr merge <项目> <mr_iid>`（`next.text` 里有）。合入报冲突时，人会找你：在自己分支里把默认分支合进来解决冲突，提交后重跑 `gate_check`。

## 10. 实战经验（建议，不是关卡）

- **复现不了**（没设备、桌面复现不出、偶发）：这是「④ 前提被推翻」，走回开始门（`start_back`, `case: "premise"`），两个选项摆给人：A 先加观测、等再出现（`round_report` 写清加了哪些观测、等哪些信号，结束这一段，任务留在进行中）；B 人同意按代码推断继续——方案正文根因段以「【代码推断，未经真机证实】」开头，并把真机复现写成检查项（`category: "iphone"` 等、`needs_red_first: true`、`required_level: "sealed"`），合入前用真机证明。
- **查来源**（可选）：想知道问题代码是哪次改进来的，本机 `git blame -L <行>,<行> -- <文件>`、`git log -1 --format='%H %an %ad %s' <提交>` 查，结果写进方案正文或 `milestone` 的 `note`（「提交 <短号> → !244，提交说明里的，未经 GitLab 核实」）。GIX 的溯源 / 归因已冻结，不用调。
- **本机冒烟的包要对上头提交**：用 MR 当前头提交构建；推了新提交要重新构建、重跑。
- **范围外的问题**（执行中发现别的缺陷、顺手想改的地方）：录线索（`gix-lead`），在汇报 `remaining` 里提一句，等人立项；不要塞进本任务，也不要自己 `task_open` / `task_claim` 另起一个。

## 不要做

- 不要合入（不 `glab mr merge`、不在 GitLab 点合入）；门绿就交给人。
- 不要替人回答发问卡；不要自己判定「验证通过」——证据只交位置。
- 不要为了让门变绿删规则要求项、删断言、改判断条件凑数。
- 不要不吭声就换方向、悄悄删检查项或放宽判据：动到开工约定里的条文按「回开始门」发 `start_back`，等人授权；没回来问就改的，放行门会摆在首层。
- 不要用 `ask_human` 问普通中途问题：在对话里问并 `chat_wait`。
- 不要把推断写成有出处的样子；推断就标 `inferred`。代码出处写到 `路径:行`，写不到行的就是还没核实，标 `inferred`。
- 不要把「智能体定的」写成 `inferred` + `ref: "智能体定"`（旧写法），也不要不写 `why`。
- 不要自己给范围外的问题建任务、领任务（录线索，等人立项）。
- 不要在对话里自己问「能不能出声 / 能不能跑」：直接 `check_run`，没授权 GIX 会出发问卡。
- 发版 / 版本级检查已冻结：人说「做 5.2.8 版本级检查」，告诉人这项功能已冻结（`task_claim` 填版本号会报 `frozen`），不要绕过。
