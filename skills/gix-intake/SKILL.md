---
name: gix-intake
description: 把事情变成 GIX 任务（任务 = GitLab issue）：已有 issue 直接 task_open 建任务（不出立项卡）；只有还没 issue 的线索才先看代码、写立项草稿（合并 / 拆分线索、任务模型、范围、轻重缓急、依赖），出立项卡请人确认要不要做、任务理解对不对，确认后 GIX 建 issue 并建任务。用户说「立项 / 给线索 L-n 立项 / 把这几条线索立成任务 / 把 media-platform#104 建成 GIX 任务」，或立项卡被「要改」需要重写时使用。
version: 4.2.1
---

# gix-intake：已有 issue 直接建任务；没 issue 的线索才出立项卡

工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）。任务编号 = issue 号，写 `项目#iid`。

## 1. 已有 issue：直接建任务（不出卡）

- **只在人要求时建任务**：人说了「把 #104 建成任务 / 做 #104」才建。你在执行别的任务时发现的问题（哪怕已有 issue、哪怕很小），录线索（`gix-lead`）或在汇报里提，等人决定，**不要自己 `task_open` 再自己领**。
- 人给了 issue（`media-platform#104` / `#104` / issue 链接）：`task_open { project, task: "media-platform#104", kind?, depends_on? }`。`kind` 不给按标签判（bug / defect / 缺陷 / 故障 → 缺陷）。已建过就返回原任务；GitLab 上会留一条评论（GIX 任务页链接 + 状态）。
- 线索其实对应一个已有 issue：`intake_draft` 带 `issue: { mode: "link", main: <iid>, related?: [...], parent?: <iid> }`，GIX 直接按那个 issue 建任务并并入线索，不出卡。
- 失败：`not_found`（GitLab 没有 / 已关闭）→ 核对编号；`port_error`（GitLab 不通）→ 告诉人切内网后再试。
- 建好后把 `next`（通常是「做 media-platform#104」）告诉人。人要马上做就走 `gix-claim`（直接 `task_claim` 也会自动建任务，不必先调 `task_open`）。

## 2. 没 issue 的线索：立项草稿 → 立项卡

### 2.1 拿线索
- 人点了名（「给 L-3、L-5 立项」）：就用这几条。
- 没点名：`lead_list { project, status: ["pending"] }`，列给人挑；**不要替人挑**。

### 2.2 看代码（立项必须先看）
在本机仓库读相关代码，回答：现象 / 目标对应哪块；大概会改哪些路径（glob）；有没有同一件事的其他线索；是不是其实两件事（要拆）；依赖哪个还没合入的任务（`task_list` 查）。命中哪些项目规则不用你查：建任务后交方案 / 检查项时 GIX 自动按规则补要求项。

### 2.3 写任务模型（`intent`）

立项卡要人回答两件事，分两块摆：**要不要做**（授权、轻重缓急，只有线索才有）和**任务模型**（要做什么、怎么算做到）。
任务模型的写法、来源标注和齐备判断**全部按 `gix-claim`「开始」一节**（同一套标准，只写在那一处）：用人的语言写 `now / goal / out / done / how`，每条标来源（线索原文 `lead`、代码事实 `code`、规则 `rule`、人说过的 `human`，推断的标 `inferred`），再判 `readiness`。立项时和领取后的不同只有两点：
- 这时还没有检查项编号，`done` 写「怎么算做到」本身，不写编号；领取后由执行的智能体建检查项。
- 推断项和输入没回答的取舍不用另发问卡：在任务模型里标 `inferred`，取舍写成范围题（`questions`），随立项卡一起给人。

建任务时（立项卡确认后，或不出卡直接建任务时——包括线索对应已有 issue 的 `link`），只要草稿带了 `intent`，GIX 就把它**原样**写成任务的第一版开始档案（`phase: "start"`，记录人 `system:intake`）。人对范围题的回答记在立项卡上，不改写这份任务模型；领取的智能体按 `gix-claim`「开始」一节核对、按回答更新，再开工。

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
  "intent": {                                          // 任务模型：写法见 gix-claim「开始」一节
    "statements": [
      { "part": "now",  "text": "iPhone 上往回拖，两段视频同时在下，画面卡住", "source": { "kind": "lead", "ref": "L-1" } },
      { "part": "goal", "text": "往回拖只下需要的那一段，1 秒内出画面", "source": { "kind": "inferred" } },
      { "part": "out",  "text": "Android 不在这次范围（见范围题 q1）", "source": { "kind": "inferred" } },
      { "part": "done", "text": "iPhone Safari 往回拖 10 秒，5 次都在 1 秒内出画面", "source": { "kind": "inferred" } } ],
    "readiness": "needs_alignment",
    "reason": "线索没说多快算好；Android 要不要一起查是取舍，见 q1" },
  "priority": { "level": "high", "reason": "严重度 × 频率，如 高 × 7/10" },
  "severity": "normal",                                // 缺陷：severe 严重 / online_regression 线上回归 → 不出卡直接建
  "paths": ["media-sdk-kits/packages/media-player/src/hls/**"],  // 看代码判断会改的路径
  "depends_on": ["media-platform#86"],                 // 可选
  "issue": { "mode": "create" },                       // 确认后 GIX 建 issue
  "questions": [                                       // 可选，0–2 个范围题：选项 + 建议与理由，不预选
    { "id": "q1", "text": "Android 要不要一起查？",
      "options": [{ "id": "no", "label": "不，另立" }, { "id": "yes", "label": "一起查" }],
      "suggestion": { "option": "no", "reason": "范围小、先保 iPhone" } } ],
  "decided_reason": "人明说「就做」时照抄原话（不出卡，直接建 issue + 任务）" }
```

**提交前自查（前后一致）**，有一条不一致先改：
0. `intent` ↔ 其余字段：`goal` / `out` 和 `scope.do / not` 说的是同一件事；每个范围题对应任务模型里一处标了 `inferred` 或写明是取舍的陈述。
1. 标题 ↔ 范围题：有范围题时标题按最大可能范围写，范围题的每个选项都和标题说得通。
2. 标题 ↔ `scope.do / not`：标题说的事在 `do` 里，`not` 里的不出现在标题。
3. `severity` ↔ `priority.reason`：说法一致；`severe` / `online_regression` 会跳过立项卡，确认真是才填。
4. `priority.level` ↔ 理由：理由写「严重度 × 频率」，推得出这个级别。
5. `summary` ↔ `leads` / `duplicates` / `split_out`：对得上。

### 2.5 看返回
- `data.card = "K-n"`：出了立项卡，**接着按 `gix-decide` 把卡原样摆给人**，人明确回答后才 `card_decide`。人不在 → 只把 `next`（`gix3 card K-n`）告诉人，结束。
- `data.task` 不空、`card = null`：没出卡直接建了 issue + 任务（`skipped_reason` 写原因：线索已决定做 / 人明说就做 / 严重或线上回归 / 已有 issue），把 `task` 与 `next` 告诉人；`start_version` = 任务模型写成的开始档案版本（没带 `intent` 为 null）。
- `intent_hint` 不空（判了 `ready` 却有 `inferred`）：按提示补出处或改判 `needs_alignment`；出了卡的带 `card` 重写一张。
- 立项卡确认后 `next.command` 是「做 <项目#iid>」——由人决定何时做。
- 立项卡被「要改」：按人的意见改草稿（任务模型也一起改，人说过的改成 `human` 来源），`intake_draft` **带 `card: "K-n"`**（被要改的那张）重写，出新卡再摆给人。
- 不出卡直接建任务时（人明说就做、严重或线上回归、已有 issue），`intent` 也照写，同样会写成开始档案；推断项和取舍没经人看过，领取的智能体会在开始门按 `gix-claim`「开始」一节处理（需要时发问对齐）。

## 失败码

- `lead_not_pending`：线索已并入 / 撤回，从 `leads` 里拿掉，或告诉人。
- `bad_input`：按 `hint` 改字段（常见：issue 号不存在、同一线索已在另一张待处理立项卡里、多项目没带 `project`）。
- `port_error`：GitLab 不通（外网 403 等），建 issue / 读 issue 失败；立项卡仍待确认可重试，告诉人切内网。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <gitlab_path> --repo <本机仓库路径>`（或 `deploy/gix3.sh project add …`）。

## 不要做

- 不要替人确认立项卡，不要预选范围题。
- 已有 issue 的不要再写立项草稿出卡。
- 不要自己给执行中发现的范围外问题建任务、领任务。
- 不要在立项时写方案、写代码。
- 不要把推断写成有出处的样子；推断就标 `inferred`。
