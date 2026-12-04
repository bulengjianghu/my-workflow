---
name: gix-intake
description: 把事情变成 GIX 任务（任务 = 托管端上的 issue）：已有 issue 直接 task_open 建任务（不出立项卡）；只有还没 issue 的线索才先看代码、写立项草稿（合并 / 拆分线索、任务模型、范围、轻重缓急、依赖），出立项卡请人确认要不要做、任务理解对不对，确认后 GIX 建 issue 并建任务。用户说「立项 / 给线索 L-n 立项 / 把这几条线索立成任务 / 把 media-platform#104 建成 GIX 任务」，或立项卡被「退回重写」需要重写时使用。
version: 4.16.0
---

# gix-intake：已有 issue 直接建任务；没 issue 的线索才出立项卡

工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参（返回是完整版；MCP 上写调用不回显入参、card_get / task_get 默认摘要）：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）。任务编号 = issue 号，写 `项目#iid`。

## 1. 已有 issue：直接建任务（不出卡）

- **只在人要求时建任务**：人说了「把 #104 建成任务 / 做 #104」才建。你在执行别的任务时发现的问题（哪怕已有 issue、哪怕很小），录线索（`gix-lead`）或在汇报里提，等人决定，**不要自己 `task_open` 再自己领**。GIX 不硬拦，但智能体建的任务（`task_open` / `task_claim` 顺手建 / 不出卡的 `intake_draft`）都标「智能体自建」，进人的「等你」等人留着或不做（人在开始门确认过开工约定就算「留着」，提示随之消掉）。
- 人给了 issue（`media-platform#104` / `#104` / issue 链接）：`task_open { project, task: "media-platform#104", kind?, depends_on? }`。`kind` 不给按标签判（bug / defect / 缺陷 / 故障 → 缺陷）。已建过就返回原任务；托管端（GitLab / GitHub）上会留一条评论（GIX 任务页链接 + 状态）。
- 线索其实对应一个已有 issue：`intake_draft` 带 `issue: { mode: "link", main: <iid>, related?: [...], parent?: <iid> }`，不出卡：那个 issue 还没任务就按它建任务并并入线索；**已经有任务（在做）就把线索并入它**（同 `lead_merge`：线索已并入、`scope.do` 追加到任务范围、时间线留痕、领任务的智能体收到通知；返回 `merged_into`）。只想并线索、不写草稿时直接 `lead_merge`（见 `gix-lead`）。已合入 / 不做 / 先放着的任务并不进（`task_closed`）。
- 失败：`not_found`（托管端没有 / 已关闭）→ 核对编号；`port_error`（托管端不通：GitLab 请人切内网，GitHub 看服务端令牌 / 网络）→ 处理后再试。
- 建好后把 `next`（通常是「做 media-platform#104」）告诉人。人要马上做就走 `gix-claim`（直接 `task_claim` 也会自动建任务，不必先调 `task_open`）。

## 2. 没 issue 的线索：立项草稿 → 立项卡

### 2.1 拿线索
- 人点了名（「给 L-3、L-5 立项」）：就用这几条。
- 没点名：`lead_list { project, status: ["pending"] }`，列给人挑；**不要替人挑**。
- **写草稿前先看线索状态**：人点了名也先 `lead_list`（或 `lead_get`）看一眼——已并入 / 撤回的不能立；已在别的待定立项卡里的，先看那张卡（`card_get`）是不是同一件事，是就带 `card` 重写它，不要另写一份。
- 两种来自架构台融合的线索（`source_type`）：
  - `arch`：架构台记的（55 号 X11）。R3「设计拆任务」记成需求，`source_ref` 写 `arch:<架构台项目>/design/<设计>@<版本>`；R4 核对里的「待修」记成缺陷，`source_ref` 写 `arch:<架构台项目>/check/<条目键>`。GIX **只录不立项**，照常走本流程：看代码、写任务模型、出立项卡等人确认（不要因为「架构台发的」就当已决定做）。设计拆任务时先在架构台看那版设计（草图、约定的落点），任务模型的 `structure` 照 `gix-claim` 的 `start.md`「改结构的任务」写。
  - `post_merge`：合入后检查自建任务时录的，GIX 当场就立项建了任务（线索已并入），一般轮不到你立项；看到还是「待立项」的 `post_merge` 线索（建任务那一步失败了），照常立项即可，`decided` 已为 true，不出立项卡。

### 2.1.1 攒批：小事并成一批再立项

每个任务都有固定开销（领取、方案、检查项、交叉审核、合入门、人审一次），人的审核注意力也按任务算。立项前看看同主题、同一块代码的待立项线索能不能并成一批（`leads` 列多条），但一批别大到难审、难回退（一般不超过 6 条；超过 GIX 会在返回里提醒 `batch_note`）。
`intake_draft` 返回 `batch_candidates`：本项目还没并进这批、也不在别的待定立项卡里的待立项线索，按文字相似或原文提到草稿 `paths` 里的同一块代码挑出来（`why` 写原因；立项卡上也带着）。逐条看：是同一批小事就加进 `leads`，带 `card: "K-n"`（刚出的、还没拍板的卡也行）重写，旧卡自动作废、新卡重新等人；不是就不管。

### 2.2 看代码（立项必须先看）
在本机仓库读相关代码，回答：现象 / 目标对应哪块；大概会改哪些路径（glob）；有没有同一件事的其他线索；是不是其实两件事（要拆）；依赖哪个还没合入的任务（`task_list` 查）。命中哪些项目规则不用你查：建任务后交方案 / 检查项时 GIX 自动按规则补要求项。

### 2.3 写任务模型（`intent`）

立项卡 = **要不要做**（授权、轻重缓急、代价，只有线索才有）+ 和开始门卡**同一套确认组件**（三句人话 → 任务说明图（或不画的理由）→ 要你拍板的（推断、智能体定的、范围题）→ 有出处的收成一行 → 确认清单）。人可以确认、按修订确认（逐条删掉 / 改成）、退回重写、先放着、不做。

**先判档**：按 `intake-model.md` 第 0 节，小档只写三句人话、检查项草案、不做什么和 `cost.files`；GIX 自动判，返回 `tier`。

**任务模型的写法、来源、四个条件、该不该问人、范围题结构、两层和三句人话、代价，全部按 `gix-claim` 的 `intake-model.md`**（立项和开始门同一套标准，只写在那一处）。立项时的不同只有这几点：
- **验收写成检查项草案 `checks`**（`intake-model.md` 第 8 节）：改结构或有明确验收的立项必带；不填 `code`，GIX 按顺序编 C1..，`done` 可写「C1：…」指回。没带草案的，领取后由执行的智能体建检查项（GIX 自动拍基线）。
- 结构条文（`structure` 派生的 a1..）和落点会和任务模型条文一起上立项卡，人确认的就是全部条文。
- 推断项不用另发问卡：标 `inferred`，随立项卡一起给人；取舍先按 `intake-model.md` 第 4 节判断该不该问人，该问的写成范围题 `questions`（0–2 个），不该问的你自己定、写成「智能体定的」陈述。
- `cost` 要写 `hold` / `drop`（先放着 / 不做会怎样）；`worth` 不用写（立项卡按 `priority` 显示）。
- **立项最常见的是并了几条线索的批量任务**：三句人话只讲这批的共同点，每条线索 / 每一处改动在 `plain.each` 里各占一行。
- 设计拆来的任务（`source_type: arch`）要写结构约定 `structure`：照 `gix-claim` 的 `start.md`「改结构的任务」。

GIX 收草稿时核对出处能不能定位、术语有没有人话，问题在返回的 `intent_lint` / `intent_hint` 里（只提示）。

**立项卡确认 = 开工约定的确认（立项卡就是开始门，不另出开工确认卡）**：GIX 建 issue、建任务，按卡上「怎么验收」建检查项，并按人确认的最终条文（含结构条文）写第一版开始档案和一条确认记录——人看过的条文来历变成「你确认过的」，选定方向的「怎么验」进约定、建检查项，检查项一起进基线。领取的智能体读 `start_contract`（`confirmed`）直接开工。草稿没带 `intent` 时，范围「做什么 / 不做什么」当条文确认。
**不出卡直接建任务时**（一批线索全部已决定做、人明说就做、严重或线上回归、已有 issue 的 `link`；混批里有一条没决定做照样出卡），带了 `intent` 就**原样**写成第一版开始档案（记录人 `system:intake`），约定标「开工时智能体的理解，你没确认过」；草稿带的任务说明图存为这版开始档案的任务图解。

### 2.4 写草稿：`intake_draft`

```jsonc
{ "project": "media-platform",
  "kind": "defect",                                   // 或 requirement
  "title": "iPhone 往回拖两片同时下",                    // 一句话
  "leads": ["L-1", "L-2"],                             // 并入的线索
  "duplicates": [{ "lead": "L-2", "of": "L-1" }],      // 可选：判为重复的
  "split_out": [{ "text": "Android 也慢", "kind": "defect" }],   // 可选：拆出去另立（记成新线索）
  "summary": "整合结论：合并了什么、拆出了什么、现象 / 目标",
  "scope": { "do": ["…"], "not": ["…"] },
  "intent": { "statements": [ … ], "readiness": "needs_alignment", "reason": "…", "line": "…",   // 写法见 gix-claim 的 intake-model.md
              "plain": { "problem": "…", "impact": "…", "change": "…" }, "cost": { "size": "约 2 天", "hard": [], "hold": "…", "drop": "…" } },
  "checks": [ { "name": "往回拖只下一片", "category": "unit", "criteria": { "text": "…" }, "run": { "commands": ["…"] } } ],   // 检查项草案：同 checks_upsert 一项、不填 code（intake-model.md 第 8 节）
  "priority": { "level": "high", "reason": "严重度 × 频率，如 高 × 7/10" },
  "severity": "normal",                                // 缺陷：severe 严重 / online_regression 线上回归 → 不出卡直接建
  "paths": ["media-sdk-kits/packages/media-player/src/hls/**"],  // 看代码判断会改的路径
  "depends_on": ["media-platform#86"],                 // 可选
  "issue": { "mode": "create" },                       // 确认后 GIX 建 issue
  "questions": [ { "id": "q1", "text": "Android 要不要一起查？", "situation": "…",   // 可选，0–2 个范围题：结构见 intake-model.md 第 5 节，建议不预选
                   "options": [ { "id": "no", "label": "不，另立一条线索", "short": "≤ 40 字：好处；代价", "effect": "…", "pros": "…", "cons": "…", "verify": "…" }, { "id": "yes", "…": "…" } ],
                   "suggestion": { "option": "no", "reason": "…" }, "wrong_cost": "…" } ],
  "decided_reason": "人明说「就做」时照抄原话（不出卡，直接建 issue + 任务）" }
```

**`summary`**：第一句说这件事是什么（现象 / 目标），第二句说合并 / 拆分了什么；不限字数，但先说结论。

#### 任务说明图（`explain_html` / `explain_path`，可选）

立项卡在「这件事」一句话下面直接显示这张图，人先看图建立整体印象，再看任务模型。

- **画不画、画成什么样**：和 `gix-claim` 的 `explain.md` 同一套判据（6 条满足任一条就画：先后顺序或兜底链、两个以上参与方、并发 / 重试 / 加锁、合并了多条线索、要人拍方向题、改界面布局）和画法（界面类画局部低保真原型、有先后的画流程、复杂批量的图文结合）。只看「是不是一处代码」会判错（反例 gix#10013）。一条都不满足才不画，写 `intent.no_explain`；人觉得该画会点「要图」退回。
- **立项卡上的说明图另有几条**：流程图每个框标对应的线索号（`L-n`）；「这次要做到的」和「现在断着的」用两种颜色并带图例；范围题和「怎么算做到」**不进图**（要人逐条确认）；不写函数名、表名、接口名；流程图尽量一屏（高度不超过约 420px），不要内部滚动和交互。
- **样式和头脚本**：照 `gix-claim/explain/TEMPLATE.md` 和示例 `gix-claim/explain/505.html` 拷（明暗两种主题都看得清、背景透明、发 `gix-height` 高度回报），正文自己写。
- **怎么交**：`explain_html` 直接带 HTML，或写到本机文件再给 `explain_path`（绝对路径，`.html`，≤ 2MB），二选一。重写卡时说明图随草稿一起重交。

**提交前自查（前后一致）**，有一条不一致先改：
0. `intent` 自身：每条先说人话、术语在括号里；`code` 出处都写到 `完整路径:行`；取舍类陈述是 `agent` 且带 `why`。
0. `intent` ↔ 其余字段：`goal` / `out` 和 `scope.do / not` 说的是同一件事；每个范围题对应任务模型里一处标了 `inferred` 或写明是取舍的陈述，过了 `intake-model.md` 第 4 节的三句判断、按第 5 节写全；`cost` 写了大概多大、难撤回的、先放着 / 不做的后果。
1. 标题 ↔ 范围题：有范围题时标题按最大可能范围写，范围题的每个选项都和标题说得通。
2. 标题 ↔ `scope.do / not`：标题说的事在 `do` 里，`not` 里的不出现在标题。
3. `severity` ↔ `priority.reason`：说法一致；`severe` / `online_regression` 会跳过立项卡，确认真是才填。
4. `priority.level` ↔ 理由：理由写「严重度 × 频率」，推得出这个级别。
5. `summary` ↔ `leads` / `duplicates` / `split_out`：对得上。
6. 说明图 ↔ 任务模型：图里的「断着的」对应 `now`，「要做到的」对应 `goal`；图上的线索号都在 `leads` 里；图里没有范围题和「怎么算做到」。
7. 上层 ↔ 底层：三句人话、逐项列表说的每件事在条文里都有；三句里没有用分号串起来的几件事（批量的逐项进了 `plain.each` 或图）；指回的编号都对得上。

### 2.5 看返回
- `data.card = "K-n"`：出了立项卡，**接着按 `gix-decide` 把卡原样摆给人**，人明确回答后才 `card_decide`。人不在 → 只把 `next`（`gix3 card K-n`）告诉人，结束；要等人确认后接着做，Claude Code 里后台跑 `~/.gix3/bin/gix3 wait --card K-n`（立项卡没有任务，只带卡号；最多 4 小时，确认后打印建成的任务）。
- `data.task` 不空、`card = null`：没出卡直接建了 issue + 任务（`skipped_reason` 写原因：一批线索**全部**已决定做 / 人明说就做 / 严重或线上回归 / 已有 issue；混批里只要有一条线索没决定做，照样出立项卡，已决定的在卡上标「已决定做」），把 `task` 与 `next` 告诉人；`start_version` = 任务模型写成的开始档案版本（没带 `intent` 为 null）；带了任务说明图时图存为这个任务的任务图解（开工约定页能看到），`explain_note` 不空 = 图没存下来、写了原因，要告诉人。`merged_into` 不空 = issue 已有任务、线索并入了它（没建新任务，不写开始档案）。
- `batch_candidates` 不空：按 2.1.1 看要不要并进这一批；`batch_note` 不空：这一批太大，考虑拆。
- `intent_hint` 不空（判了 `ready` 却有推断；或 `intent_lint` 有问题：代码出处定位不了、术语没人话）：按 `intent_lint.problems[].detail` 补到行、补人话，或改判 `needs_alignment`；出了卡的带 `card` 重写一张（不重写，卡上那几条就标「待补到行」按推断给人看）。
- 立项卡确认后 `next.command` 是「做 <项目#iid>」——由人决定何时做。
- 立项卡被「退回重写」（状态 `revise`）：人的理由在 `answers._reason`，逐条修订在 `answers._revisions`（`[{ id, mode: del | rep, text }]`，`id` 对应卡上 `payload.items`）。按人的原话改草稿（任务模型也一起改，人说过的改成 `human` 来源），`intake_draft` **带 `card: "K-n"`**（被退回的那张）重写，出新卡再摆给人；新卡 `payload.rewrite` 只列相对旧卡删了 / 加了哪些条文，人不用从头再看。旧卡自动作废（`void`，记 `replaced_by` 新卡号），不再占着线索；还要再改就带新卡号重写。说明图要随草稿一起重交。
- 不出卡直接建任务时（一批线索全部已决定做、人明说就做、严重或线上回归、已有 issue），`intent` 也照写，同样会写成开始档案、说明图跟着存；推断项和取舍没经人看过，领取的智能体会在开始门按 `gix-claim` 的 `start.md` 处理（需要时出开始门卡对齐）。

## 失败码

- `lead_not_pending`：线索已并入 / 撤回，或在别的待定立项卡里，从 `leads` 里拿掉，或告诉人。在别的卡里时返回的 `details.card` 是那张卡的摘要（卡号、标题、状态、条文要点、提交时间）：讲的是同一件事就带 `card: K-n` 重写那张卡（沿用它的条文），不是就等它拍板。线索在等人确认的立项卡里时不能 `lead_amend`：要改先改，再带那张卡重写。
- `task_closed`：`link` 指向的 issue 已有任务但已合入 / 完成 / 不做 / 先放着，线索并不进去；要做就另立项（`mode: "create"`）。
- `bad_input`：按 `hint` 改字段（常见：issue 号不存在、同一线索已在另一张待处理立项卡里、多项目没带 `project`；范围题结构不全——按 `hint` 补情境 / 每个选项的会怎样·好处·代价 / 选错的代价，或按 `intake-model.md` 第 4 节改成「智能体定的」陈述）；「智能体定的」陈述缺 `why`——按 `hint` 指的那条补理由。
- `port_error`：托管端不通（GitLab 外网 403 等；GitHub 服务端没配令牌 / 网络），建 issue / 读 issue 失败；立项卡仍待确认可重试，告诉人处理后再试。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <托管端路径> [--forge github] --repo <本机仓库路径>`（或 `deploy/gix3.sh project add …`）。

## 不要做

- 不要替人确认立项卡，不要预选范围题。
- 不要把有明显答案、可撤回的技术取舍丢给人当范围题（`intake-model.md` 第 4 节）；也不要把真该人定的偏好、价值、外部约束自己定了。
- 已有 issue 的不要再写立项草稿出卡。
- 不要自己给执行中发现的范围外问题建任务、领任务。
- 不要在立项时写方案、写代码。
- 不要把推断写成有出处的样子；推断就标 `inferred`。
