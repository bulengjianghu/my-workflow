---
name: gix-intake
description: 把事情变成 GIX 任务（任务 = GitLab issue）：已有 issue 直接 task_open 建任务（不出立项卡）；只有还没 issue 的线索才先看代码、写立项草稿（合并 / 拆分线索、任务模型、范围、轻重缓急、依赖），出立项卡请人确认要不要做、任务理解对不对，确认后 GIX 建 issue 并建任务。用户说「立项 / 给线索 L-n 立项 / 把这几条线索立成任务 / 把 media-platform#104 建成 GIX 任务」，或立项卡被「退回重写」需要重写时使用。
version: 4.12.0
---

# gix-intake：已有 issue 直接建任务；没 issue 的线索才出立项卡

工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）。任务编号 = issue 号，写 `项目#iid`。

## 1. 已有 issue：直接建任务（不出卡）

- **只在人要求时建任务**：人说了「把 #104 建成任务 / 做 #104」才建。你在执行别的任务时发现的问题（哪怕已有 issue、哪怕很小），录线索（`gix-lead`）或在汇报里提，等人决定，**不要自己 `task_open` 再自己领**。GIX 不硬拦，但智能体建的任务（`task_open` / `task_claim` 顺手建 / 不出卡的 `intake_draft`）都标「智能体自建」，进人的「等你」等人留着或不做（人在开始门确认过开工约定就算「留着」，提示随之消掉）。
- 人给了 issue（`media-platform#104` / `#104` / issue 链接）：`task_open { project, task: "media-platform#104", kind?, depends_on? }`。`kind` 不给按标签判（bug / defect / 缺陷 / 故障 → 缺陷）。已建过就返回原任务；GitLab 上会留一条评论（GIX 任务页链接 + 状态）。
- 线索其实对应一个已有 issue：`intake_draft` 带 `issue: { mode: "link", main: <iid>, related?: [...], parent?: <iid> }`，不出卡：那个 issue 还没任务就按它建任务并并入线索；**已经有任务（在做）就把线索并入它**（同 `lead_merge`：线索已并入、`scope.do` 追加到任务范围、时间线留痕、领任务的智能体收到通知；返回 `merged_into`）。只想并线索、不写草稿时直接 `lead_merge`（见 `gix-lead`）。已合入 / 不做 / 先放着的任务并不进（`task_closed`）。
- 失败：`not_found`（GitLab 没有 / 已关闭）→ 核对编号；`port_error`（GitLab 不通）→ 告诉人切内网后再试。
- 建好后把 `next`（通常是「做 media-platform#104」）告诉人。人要马上做就走 `gix-claim`（直接 `task_claim` 也会自动建任务，不必先调 `task_open`）。

## 2. 没 issue 的线索：立项草稿 → 立项卡

### 2.1 拿线索
- 人点了名（「给 L-3、L-5 立项」）：就用这几条。
- 没点名：`lead_list { project, status: ["pending"] }`，列给人挑；**不要替人挑**。
- 两种来自架构台融合的线索（`source_type`）：
  - `arch`：架构台记的（55 号 X11）。R3「设计拆任务」记成需求，`source_ref` 写 `arch:<架构台项目>/design/<设计>@<版本>`；R4 核对里的「待修」记成缺陷，`source_ref` 写 `arch:<架构台项目>/check/<条目键>`。GIX **只录不立项**，照常走本流程：看代码、写任务模型、出立项卡等人确认（不要因为「架构台发的」就当已决定做）。设计拆任务时先在架构台看那版设计（草图、约定的落点），任务模型的 `structure` 照 `gix-claim` 的 `start.md`「改结构的任务」写。
  - `post_merge`：合入后检查自建任务时录的，GIX 当场就立项建了任务（线索已并入），一般轮不到你立项；看到还是「待立项」的 `post_merge` 线索（建任务那一步失败了），照常立项即可，`decided` 已为 true，不出立项卡。

### 2.1.1 攒批：小事并成一批再立项

每个任务都有固定开销（领取、方案、检查项、交叉审核、合入门、人审一次），人的审核注意力也按任务算。立项前看看同主题、同一块代码的待立项线索能不能并成一批（`leads` 列多条），但一批别大到难审、难回退（一般不超过 6 条；超过 GIX 会在返回里提醒 `batch_note`）。
`intake_draft` 返回 `batch_candidates`：本项目还没并进这批、也不在别的待定立项卡里的待立项线索，按文字相似或原文提到草稿 `paths` 里的同一块代码挑出来（`why` 写原因；立项卡上也带着）。逐条看：是同一批小事就加进 `leads`，带 `card: "K-n"`（刚出的、还没拍板的卡也行）重写，旧卡自动作废、新卡重新等人；不是就不管。

### 2.2 看代码（立项必须先看）
在本机仓库读相关代码，回答：现象 / 目标对应哪块；大概会改哪些路径（glob）；有没有同一件事的其他线索；是不是其实两件事（要拆）；依赖哪个还没合入的任务（`task_list` 查）。命中哪些项目规则不用你查：建任务后交方案 / 检查项时 GIX 自动按规则补要求项。

### 2.3 写任务模型（`intent`）

立项卡 = **要不要做**（授权、轻重缓急、代价，只有线索才有）+ 和开始门卡**同一套确认组件**（三句人话 → 任务图解（或不画的理由）→ 要你拍板的（推断、智能体定的、方向题）→ 有出处的收成一行 → 确认清单）。人可以确认、按修订确认（逐条删掉 / 改成）、退回重写、先放着、不做。
任务模型的写法、来源标注和齐备判断**全部按 `gix-claim` 的 `start.md`**（同一套标准，只写在那一处，包括一句话 `line`、代价 `cost`、四个条件）：用人的语言写 `now / goal / out / done / how`（先说人话，必要的术语放括号里），每条标来源（线索原文 `lead`、代码事实 `code`（完整路径 + 行号）、规则 `rule`、人说过的 `human`，推断的标 `inferred`，你定了的技术取舍标 `agent` 并带 `why`），再判 `readiness`。GIX 收草稿时核对出处能不能定位、术语有没有人话，问题在返回的 `intent_lint` / `intent_hint` 里（只提示）；立项卡上定位不了的出处标「待补到行」、按推断显示。立项时和领取后的不同只有两点：
- 这时还没有检查项编号，`done` 写「怎么算做到」本身，不写编号；领取后由执行的智能体建检查项。
- 推断项和输入没回答的取舍不用另发问卡：在任务模型里标 `inferred`，随立项卡一起给人；取舍**先按 2.3.1 判断该不该问人**，该问的才写成范围题（`questions`，结构见 2.3.2），不该问的你自己定、写成「智能体定的」陈述。
- **代价要写全**（第 17 版 S3）：`intent.cost = { size: "大概多大", hard: ["会动的难撤回的东西，不动就空数组"], hold: "先放着会怎样", drop: "不做会怎样" }`；`hold` / `drop` 各一句人话，写给要决定的人看（例：「先放着：重复线索继续每天漏到立项时才发现」）。GIX 另按 `paths` 补一份 `hard_auto`。
- `intent.line` 写一句话这是什么事；`intent.plain` 写三句人话（出了什么问题 / 对你有什么影响 / 打算怎么改，见 `gix-claim` 的 `start.md`）；不画任务说明图时写 `intent.no_explain`（见下「任务说明图」）；`worth` 不用写，立项卡按 `priority` 显示。
- **分两层写**（gix#10017，L-49；写法全部按 `gix-claim` 的 `start.md` 里「两层」「上层怎么写」两段，K-38 反例在 `docs/决策.md` gix#10021 一节）：条文是底层，求准求全，给执行的智能体和 GIX 核对；三句人话、逐项列表、说明图、要你拍板的那几条的要点是上层，求懂，给人。**立项最常见的是并了几条线索的批量任务**：三句人话只讲这批的共同点、一句一个意思，每条线索 / 每一处改动在 `intent.plain.each` 里各占一行「现在 → 改后」，不在三句里用分号串；推断和智能体定的条文可各写一句要点 `gist`。上层的话可指回条文编号（`plain.refs` / `each[].refs`，写 `s3`）；立项时还没有检查项，指 `C2` 只认「怎么算做到」里以「C2：」开头的那条，对不上在 `intent_hint` 里提示、照样收下。

#### 2.3.1 先判断：这个取舍该不该问人

人的注意力最贵。范围题只用来问**人比你判断得更好**的取舍：涉及偏好、价值、外部约束（人的工作习惯、对打断 / 风险的容忍度、业务方的要求、预算和时间、和别人的约定）。
**有明显答案、可撤回的技术取舍你自己定**——不出范围题，在任务模型里写一条「智能体定的」陈述：

```jsonc
{ "part": "goal",   // 按它说的是哪一块选 part
  "text": "<定了什么，一句人话>",
  "source": { "kind": "agent",
              "why": "<理由：两边各会怎样、为什么这边明显更好>。以后想改：<怎么改、代价多大>" } }   // why 必填，缺了 intake_draft 拒收
```

立项卡和开工约定上它单独一组，标「智能体定的 · 你可推翻」，理由淡色一行。它**不算推断**（理由摆出来了、人可推翻），也**不算人说的**：只有它、没有别的推断时可以判 `ready`；人确认立项卡就是认可，领取的智能体按 `gix-claim` 的 `start.md`把它改成 `human` 来源。人不同意会在卡上「要改」或开始门追问，你照改。旧写法（`inferred` + `ref: "智能体定"`，理由写在 `text` 里）GIX 读的时候照样认，新写的不要再用。

判断时问自己三句：①两个选项里有没有一个**按事实推得出更好**（不靠谁的喜好）？②选错了**能不能撤回**、撤回贵不贵？③人看完情境和后果，会不会做出和你不一样的选择、而且他的理由你没法替他判断？①是、②能撤回、③不会 → 你定；否则出范围题。

- **该问人（正例）**：「立项卡等你超过 4 小时没处理，用什么方式提醒你？A 群里 @你 一次 / B 不推送，只在『等你』里标红置顶」——取决于人对打断的容忍度和自己的工作习惯，你推不出来；选错也不严重，但只有人知道哪个更合适。
- **不该问人（反例，K-17 的 q1）**：「断线时判门（`gate_check`）、取证（`evidence_fetch`）、本机跑检查（`check_run`）怎么处理？A 不入队，直接报『GIX 不通，稍后重试』/ B 照旧入队，恢复后自动补发」——这三个调用按调用那一刻的合入请求和提交来判、来取，补发时提交可能已经变了，B 会补出一个判旧代码的绿灯、误导人合入；A 只是让智能体网恢复后重跑一次，慢一点，以后想改成入队也只改一个标记。答案明显、可撤回 → 你定 A，写成上面那样的「智能体定的」陈述：`text`「断线时判门（`gate_check`）、取证（`evidence_fetch`）、本机跑检查（`check_run`）不存起来补发，直接报『GIX 不通，稍后重试』」，`why`「补发时提交可能已经变了，补出来的绿灯判的是旧代码；直接报错只是让智能体重跑一次。以后想改只改一个标记」。

#### 2.3.2 范围题的固定结构（人要一次读懂、当场决定）

人做决定要四样东西：①情境 ②每个选项的后果 ③两边代价摆在同一把尺子上 ④选错的代价。①②④是推演，你做完；人只做③里的价值判断。

| 字段 | 写什么 |
|---|---|
| `text` | 题干：一句人话问要定什么。工具名只能放在括号里，前面先说它做什么（「判门（`gate_check`）」） |
| `situation` | 情境：一两句人话说清现在发生什么、为什么要你选；**题目依赖的前提写在这里**，不要让人回任务模型里找 |
| `options[].label` | 做法：选这个就怎么做，一句话 |
| `options[].effect` | 会怎样：选了以后谁会看到什么，尽量带一个具体例子或时间线（「10:00 出卡 → 14:00 群里 @你 → …」） |
| `options[].pros` / `cons` | 好处 / 代价：**每个选项都写**，不只建议项；两边用同一把尺子（都说时间、都说打扰、都说风险） |
| `options[].verify` | **怎么验**：选了这个方向，用哪条验收证明做到了（「恢复后的画面和直播最新进度相差不超过 3 秒 ×5」）。必填；人选定后这条进开工约定和检查项基线 |
| `options[].verify_category` | 可选：这条验收的检查项类别（unit / local_smoke / iphone / android / manual / regression / architecture 架构检查），不填按 manual 建 |
| `wrong_cost` | 选错的代价：选错有多严重、以后能不能改、改起来贵不贵 |
| `suggestion` | 建议与理由（照旧，不预选） |
| `compare_html` | 可选：一屏对比小图（如两条时间线），约定同任务说明图（明暗可读、发 `gix-height`、不超过约 260px 高） |

GIX 收到范围题会核对：缺情境、情境只有工具名没有人话、括号外出现工具名、某个选项缺 `effect` / `pros` / `cons` / `verify`、缺 `wrong_cost` → `bad_input`，`hint` 写清哪题哪个字段缺什么、怎么补。立项卡上范围题在左栏整块显示（情境 → 对比图 → 选项对齐 → 建议 → 选错的代价），右栏只留选择。

**立项卡确认 = 开工约定的确认**：GIX 建 issue、建任务，并按人确认的最终条文写第一版开始档案和一条确认记录——人看过的条文来历变成「你确认过的」（推断改成「人确认」，人改写的按人的原话），选定方向的「怎么验」进约定、建检查项、进基线。领取的智能体读 `start_contract`（`confirmed`）直接开工，不再重复对齐。草稿没带 `intent` 时，范围「做什么 / 不做什么」当条文确认。
**不出卡直接建任务时**（一批线索全部已决定做、人明说就做、严重或线上回归、已有 issue 的 `link`；混批里有一条没决定做照样出卡），带了 `intent` 就**原样**写成第一版开始档案（记录人 `system:intake`），没人看过，约定标「开工时智能体的理解，你没确认过」；草稿带的任务说明图存为这版开始档案的任务图解。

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
  "intent": {                                          // 任务模型：写法见 gix-claim 的 start.md
    "statements": [
      { "part": "now",  "text": "iPhone 上往回拖，两段视频同时在下，画面卡住", "source": { "kind": "lead", "ref": "L-1" } },
      { "part": "goal", "text": "往回拖只下需要的那一段，1 秒内出画面", "source": { "kind": "inferred" } },
      { "part": "out",  "text": "Android 不在这次范围（见范围题 q1）", "source": { "kind": "inferred" } },
      { "part": "done", "text": "iPhone Safari 往回拖 10 秒，5 次都在 1 秒内出画面", "source": { "kind": "inferred" } } ],
    "readiness": "needs_alignment",
    "reason": "线索没说多快算好；Android 要不要一起查是取舍，见 q1",
    "line": "iPhone 往回拖时两段视频同时在下、画面卡住；改成只下需要的那段，1 秒内出画面",
    "plain": { "problem": "iPhone 上往回拖，画面要卡 3~5 秒才出来", "impact": "看回放的人每拖一次都要等，常以为坏了", "change": "往回拖时只下需要的那一段，1 秒内出画面" },
    "cost": { "size": "约 2 天，只动 HLS 取片那一块", "hard": [], "hold": "先放着：iPhone 用户往回拖继续卡 3~5 秒", "drop": "不做：线索标不做，问题留着" } },
  "priority": { "level": "high", "reason": "严重度 × 频率，如 高 × 7/10" },
  "severity": "normal",                                // 缺陷：severe 严重 / online_regression 线上回归 → 不出卡直接建
  "paths": ["media-sdk-kits/packages/media-player/src/hls/**"],  // 看代码判断会改的路径
  "depends_on": ["media-platform#86"],                 // 可选
  "issue": { "mode": "create" },                       // 确认后 GIX 建 issue
  "questions": [                                       // 可选，0–2 个范围题：只问人比你判断得更好的（2.3.1），结构见 2.3.2；建议不预选
    { "id": "q1", "text": "Android 要不要一起查？",
      "situation": "线索只报了 iPhone；Android 用的是另一套播放器，有没有同样的问题没人试过。一起查范围会翻倍，要不要现在一起做取决于你这周想先保哪边",
      "options": [
        { "id": "no", "label": "不，另立一条线索",
          "effect": "这次只修 iPhone，2 天左右能合入；Android 记成新线索，等你排期",
          "pros": "iPhone 用户最快拿到修复", "cons": "Android 如果也有问题，要再等一轮" },
        { "id": "yes", "label": "一起查",
          "effect": "先在 Android 上复现，有问题一起修，合入大约推迟到第 4 天",
          "pros": "两边一次修完、只审一次", "cons": "iPhone 的修复晚两天；Android 没问题的话白查一天" } ],
      "suggestion": { "option": "no", "reason": "线索只报了 iPhone，先保住报问题的那边" },
      // 每个选项另带 "verify": "怎么验"，如 no：「iPhone Safari 往回拖 10 秒 ×5 都在 1 秒内出画面」；yes：再加「Android Chrome 同样 ×5」
      "wrong_cost": "不严重：选「不」之后随时可以给 Android 立项；选「一起查」最多多花一天" } ],
  "decided_reason": "人明说「就做」时照抄原话（不出卡，直接建 issue + 任务）" }
```

**`summary`**：第一句说这件事是什么（现象 / 目标），第二句说合并 / 拆分了什么；不限字数，但先说结论。

**出处写法**（立项卡上每条出处可点开看原文，写对格式才点得开）：`lead` 的 `ref` 写线索号 `L-n`（可带说明，如「L-32 讨论结论」）；`code` 的 `ref` 写仓库内**完整**相对路径加行号 `path:行` 或 `path:起-止`（如 `packages/core/src/modules/lead/index.ts:32-40`，不要写绝对路径、不要只写到目录或文件名、不要写缩写路径），几处用「；」隔开（同一文件的第二处也写全路径）；`lead` 和 `code` 都有时也用「；」（如「L-28；packages/core/src/modules/lead/index.ts:32」）；`human` 的 `ref` 写人在哪说的（卡号 `K-n` / 线索号 / 原话摘要）。

#### 任务说明图（`explain_html` / `explain_path`，可选）

立项卡在「这件事」一句话下面直接显示这张图，人先看图建立整体印象，再看任务模型。

- **画不画：看任务特征，满足任一条就画**（和 `gix-claim` 的 `explain.md` 同一套判据）：
  1. 有先后顺序，或「前面不行就退到下一个做法」的一串（兜底链）；
  2. 涉及两个以上参与方或环节（人、智能体、GIX、钩子、GitLab……）；
  3. 有几件事同时发生（并发）、失败了再来一次（重试）、同一时刻只让一个人改其他人排队（加锁）；
  4. 合并了多条线索；
  5. 要人拍方向题；
  6. 改的是界面布局（人要看到改前改后才知道会变成什么样）。
  - **反例 gix#10013**：立项时判成「单点改动，不附图」，可它有「领任务时记下执行端 → 钩子上报执行记录 → 审核时认不出就一层层退回去找」好几个环节，满足第 1、2 条，应当画。只看「是不是一处代码」会判错，要看人理解这件事需不需要看清先后和环节。
  - 只是判据，不是格式要求；不限字数、不核格式，图解不挡门。
- **不画就写一句理由**：一条都不满足才不画，并在任务模型里写 `intent.no_explain`（如「只改一处文案，没有先后环节」）。立项卡、开始门卡和开工约定页会在放图的位置显示「智能体判断不需要图解：<理由>」，人看了觉得该画会点「要图」退回给你。不要只写在 `summary` 末尾（人看不到）。
- **图的类型跟着任务走**（和 `gix-claim` 的 `explain.md` 同一套：界面类当局部低保真原型、有先后的画流程、方案复杂的图文结合）：
  - **流程类**（上面 1–3、5 条）：画流程和断点——按顺序摆出各环节，现在断着的地方一眼能看到。
    - 每个框标对应的线索号（`L-n`）；没有线索的环节不标。
    - 「这次要做到的」和「现在断着的」用两种颜色，并带图例（例：绿色实线 = 这次要做到；红色虚线 = 现在断着）。
  - **界面 / 布局类**（第 6 条）：当**局部低保真原型**画，不画流程框图——只画要改的那一块，灰框加真实文案；左边是现在的样子（重复的、被埋的地方就地标出来），右边是改后的样子，按人从上往下看的顺序编号，标出「点这里会怎样」。gix#10014 的开始门首屏对比图、K-39 的首屏原型就是这样画的。
  - **方案复杂 / 批量的**（并了几条线索、几处各改各的）：**图文结合**，按「哪件事」分块，每块一张小图加两三句话（现在 → 改后），编号和逐项列表对上。K-38 的说明图按「确认退回 / 混批立项 / 看板」分块，人是读了它才懂的——三句人话该把这层分块交给逐项列表和图，自己只讲共同点。
  - 都适用的（流程里有一块界面要改），以人最需要看清的那一样为主，另一样一句话带过。
- **怎么画**（两种都照这几条）：
  - 范围题和「怎么算做到」**不进图**，留在文字里（它们要人逐条确认，进图容易被当成已定）。
  - 不用技术黑话（不写函数名、表名、接口名），用人的话写环节名。
  - 流程图尽量一屏看完：宽度自适应，高度不超过约 420px；对比草图可以更高，但不要内部滚动、不要交互。
- **怎么交**：`explain_html` 直接带 HTML，或先写到本机文件再给 `explain_path`（绝对路径，`.html`，≤ 2MB），二选一。重写卡时新卡用新交的图，旧卡的图不带过去（不再需要图就不带）。
- 图里要发 `gix-height` 高度回报（下例最后一行），否则界面按默认高度显示。明暗两种主题都要看得清：颜色用 CSS 变量，跟 `prefers-color-scheme` 和地址里的 `?theme=dark|light` 走；背景留透明，并按主题声明 `color-scheme`（不声明的话暗色界面里图会是一块白底）。

最小示例（纯内联 SVG）：

```html
<!doctype html><html><head><meta charset="utf-8"><title>任务说明图</title>
<style>
:root{color-scheme:light;--fg:#1f2328;--mut:#656d76;--box:#f6f8fa;--ok:#1a7f37;--bad:#cf222e}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--ok:#3fb950;--bad:#f85149}}
:root[data-theme=dark]{color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--ok:#3fb950;--bad:#f85149}
body{margin:0;font:14px/1.5 -apple-system,"PingFang SC",sans-serif;color:var(--fg);background:transparent}
svg{display:block;width:100%;height:auto;max-height:420px}
.b{fill:var(--box);stroke:var(--mut)} .ok{stroke:var(--ok)} .bad{stroke:var(--bad);stroke-dasharray:6 4}
.t{fill:var(--fg);font-size:14px} .s{fill:var(--mut);font-size:12px}
</style></head><body>
<svg viewBox="0 0 640 170" role="img" aria-label="线索到任务：记线索、查重、出立项卡三步，查重现在断着">
  <rect class="b ok" x="10" y="30" width="160" height="60" rx="8" stroke-width="2"/>
  <text class="t" x="90" y="58" text-anchor="middle">记下线索</text><text class="s" x="90" y="78" text-anchor="middle">L-28</text>
  <rect class="b bad" x="240" y="30" width="160" height="60" rx="8" stroke-width="2"/>
  <text class="t" x="320" y="58" text-anchor="middle">先查有没有重复</text><text class="s" x="320" y="78" text-anchor="middle">L-32 · 现在没有这一步</text>
  <rect class="b ok" x="470" y="30" width="160" height="60" rx="8" stroke-width="2"/>
  <text class="t" x="550" y="58" text-anchor="middle">出立项卡给人看</text><text class="s" x="550" y="78" text-anchor="middle">L-30</text>
  <path d="M170 60H236M400 60H466" stroke="var(--mut)" stroke-width="2" fill="none"/>
  <line class="ok" x1="20" y1="140" x2="50" y2="140" stroke-width="3"/><text class="s" x="58" y="144">这次要做到的</text>
  <line class="bad" x1="170" y1="140" x2="200" y2="140" stroke-width="3"/><text class="s" x="208" y="144">现在断着的</text>
</svg>
<script>
var th=new URLSearchParams(location.search).get("theme");if(th)document.documentElement.dataset.theme=th;
parent.postMessage({type:"gix-height",h:document.body.scrollHeight},"*");
</script></body></html>
```

**提交前自查（前后一致）**，有一条不一致先改：
0. `intent` 自身：每条先说人话、术语在括号里；`code` 出处都写到 `完整路径:行`；取舍类陈述是 `agent` 且带 `why`。
0. `intent` ↔ 其余字段：`goal` / `out` 和 `scope.do / not` 说的是同一件事；每个范围题对应任务模型里一处标了 `inferred` 或写明是取舍的陈述；每个范围题都过了 2.3.1 的三句判断（有明显答案、可撤回的已改成「智能体定的」陈述），并按 2.3.2 写全情境、每个选项的会怎样 / 好处 / 代价 / 怎么验、选错的代价；`cost` 写了大概多大、难撤回的、先放着 / 不做的后果。
1. 标题 ↔ 范围题：有范围题时标题按最大可能范围写，范围题的每个选项都和标题说得通。
2. 标题 ↔ `scope.do / not`：标题说的事在 `do` 里，`not` 里的不出现在标题。
3. `severity` ↔ `priority.reason`：说法一致；`severe` / `online_regression` 会跳过立项卡，确认真是才填。
4. `priority.level` ↔ 理由：理由写「严重度 × 频率」，推得出这个级别。
5. `summary` ↔ `leads` / `duplicates` / `split_out`：对得上。
6. 说明图 ↔ 任务模型：图里的「断着的」对应 `now`，「要做到的」对应 `goal`；图上的线索号都在 `leads` 里；图里没有范围题和「怎么算做到」。
7. 上层 ↔ 底层：三句人话、逐项列表说的每件事在条文里都有；三句里没有用分号串起来的几件事（批量的逐项进了 `plain.each` 或图）；指回的编号都对得上。

### 2.5 看返回
- `data.card = "K-n"`：出了立项卡，**接着按 `gix-decide` 把卡原样摆给人**，人明确回答后才 `card_decide`。人不在 → 只把 `next`（`gix3 card K-n`）告诉人，结束。
- `data.task` 不空、`card = null`：没出卡直接建了 issue + 任务（`skipped_reason` 写原因：一批线索**全部**已决定做 / 人明说就做 / 严重或线上回归 / 已有 issue；混批里只要有一条线索没决定做，照样出立项卡，已决定的在卡上标「已决定做」），把 `task` 与 `next` 告诉人；`start_version` = 任务模型写成的开始档案版本（没带 `intent` 为 null）；带了任务说明图时图存为这个任务的任务图解（开工约定页能看到），`explain_note` 不空 = 图没存下来、写了原因，要告诉人。`merged_into` 不空 = issue 已有任务、线索并入了它（没建新任务，不写开始档案）。
- `batch_candidates` 不空：按 2.1.1 看要不要并进这一批；`batch_note` 不空：这一批太大，考虑拆。
- `intent_hint` 不空（判了 `ready` 却有推断；或 `intent_lint` 有问题：代码出处定位不了、术语没人话）：按 `intent_lint.problems[].detail` 补到行、补人话，或改判 `needs_alignment`；出了卡的带 `card` 重写一张（不重写，卡上那几条就标「待补到行」按推断给人看）。
- 立项卡确认后 `next.command` 是「做 <项目#iid>」——由人决定何时做。
- 立项卡被「退回重写」（状态 `revise`）：人的理由在 `answers._reason`，逐条修订在 `answers._revisions`（`[{ id, mode: del | rep, text }]`，`id` 对应卡上 `payload.items`）。按人的原话改草稿（任务模型也一起改，人说过的改成 `human` 来源），`intake_draft` **带 `card: "K-n"`**（被退回的那张）重写，出新卡再摆给人；新卡 `payload.rewrite` 只列相对旧卡删了 / 加了哪些条文，人不用从头再看。旧卡自动作废（`void`，记 `replaced_by` 新卡号），不再占着线索；还要再改就带新卡号重写。说明图要随草稿一起重交。
- 不出卡直接建任务时（一批线索全部已决定做、人明说就做、严重或线上回归、已有 issue），`intent` 也照写，同样会写成开始档案、说明图跟着存；推断项和取舍没经人看过，领取的智能体会在开始门按 `gix-claim` 的 `start.md`处理（需要时出开始门卡对齐）。

## 失败码

- `lead_not_pending`：线索已并入 / 撤回，或在别的待定立项卡里，从 `leads` 里拿掉，或告诉人。线索在等人确认的立项卡里时不能 `lead_amend`：要改先改，再带那张卡重写。
- `task_closed`：`link` 指向的 issue 已有任务但已合入 / 完成 / 不做 / 先放着，线索并不进去；要做就另立项（`mode: "create"`）。
- `bad_input`：按 `hint` 改字段（常见：issue 号不存在、同一线索已在另一张待处理立项卡里、多项目没带 `project`；范围题结构不全——按 `hint` 补情境 / 每个选项的会怎样·好处·代价 / 选错的代价，或按 2.3.1 改成「智能体定的」陈述）；「智能体定的」陈述缺 `why`——按 `hint` 指的那条补理由。
- `port_error`：GitLab 不通（外网 403 等），建 issue / 读 issue 失败；立项卡仍待确认可重试，告诉人切内网。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <gitlab_path> --repo <本机仓库路径>`（或 `deploy/gix3.sh project add …`）。

## 不要做

- 不要替人确认立项卡，不要预选范围题。
- 不要把有明显答案、可撤回的技术取舍丢给人当范围题（2.3.1）；也不要把真该人定的偏好、价值、外部约束自己定了。
- 已有 issue 的不要再写立项草稿出卡。
- 不要自己给执行中发现的范围外问题建任务、领任务。
- 不要在立项时写方案、写代码。
- 不要把推断写成有出处的样子；推断就标 `inferred`。
