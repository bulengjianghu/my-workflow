---
name: gix-decide
description: 人在对话里拍板 GIX 等你的卡（发问卡 ask / 立项卡 intake / 审批卡 approval / 绕过卡 bypass）：把卡原样摆出来，等人明确回答，记下人的原话再提交（card_decide）。用户说「看看等我的 / 有什么要我确认 / 回答 K-n / K-n 按建议 / 这张卡要改 / 先放着 / 不做」，或智能体刚发了问、立项出了卡需要人当场回答时使用。
version: 4.2.1
---

# gix-decide：对话内拍板

你只是**传话的**：把卡原样摆给人，人明确回答后替人提交，并附人的原话。**不替人选，不预选，不揣测。**
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 告诉人）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来**（服务不是默认实例时 `gix3 …` 命令前会带 `GIX3_HOME=… GIX3_URL=…`，照原样贴）。

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）；任务编号写 `项目#iid`。

卡只有四种：**发问**（`ask`，智能体发起的拍板请求）、**立项**（`intake`，只用于还没有 issue 的线索）、**审批**（`approval`：改规则 / 回归场景变更等；发版、溯源归因已冻结，这类卡一般不会再出现，碰到旧卡照样摆）、**绕过**（`bypass`：合入请求没经过 GIX 门就合了）。合入审阅不是卡：人看审阅页后在 GitLab 点合入。

## 1. 找卡

- 点了卡号：`card_get { project, card: "K-n" }`。
- 没点：`card_list { project }`（默认只列等你的；发问·停着等 → 发问·先按建议做 → 立项 → 审批 / 绕过），列 `code · type_label · title · task · mode · waited_minutes`，让人挑。

## 2. 原样摆出来（不删不改）

**先讲任务，再讲要决定的事**：人要先知道这个任务是要做什么，才判断得了。卡上带了任务模型（立项卡 `card_get` 返回的 `intake.intent`；开始门对齐的发问卡把任务模型放在 `ask.context` 或图解里），先把它讲给人：现在是什么情况 → 做完变成什么样 → 不做什么 → 怎么算做到（→ 大致怎么做，有才讲）。每条按卡上原文摆，**来源是 `inferred`（推断）的就地标「推断，请确认」**，有出处的标出处（线索 `L-n`、issue 原文、代码位置、规则）。然后再摆需要人决定的事。卡上没有任务模型（旧卡、普通发问）就跳过这一步。

**发问卡**（`type = ask`）：开始门对齐的卡（题干问任务理解对不对、`ask.context` 里是任务模型）先按「先讲任务」把任务模型讲清，再按下面摆选项。
1. `K-n · 发问 · <mode：blocking「智能体停着等你」/ proceeding「智能体先按建议做，你可以改」>`，任务 `<项目#iid> <标题>`。
2. 题干 `ask.question`；为什么要人 `ask.why_human`。
3. **按三块摆**（卡上有什么摆什么，原文不改）：
   - **背景**：`ask.context`（业务语言，人不看代码也能懂）。
   - **选项对比**：逐个列 `id = label`，下面跟「会看到什么：`effect`」「以后改的代价：`change_cost`」；选项多于两个或字段齐全时摆成一张表（选项 / 会看到什么 / 以后改的代价）。
   - **能否回退**：`reversible.can`（能 / 不能）；有 `done_so_far` 写「已经做了：…」，有 `rework_if_switch` 写「换选项要返工：…」。
   卡上缺某块（旧卡、发问方没写）就照实写「（发问方没给）」，**不要自己补编**；blocking 卡缺块时可以提醒人「这张卡缺背景 / 对比，可以先问智能体再答」——智能体补齐后会带 `replaces: "K-n"` 重发，旧卡自动作废（`void`，不再等你），新卡的 `payload.replaces` 写着替的是哪张；人那时回答新卡即可。`check_run` 出的「同意执行」卡不能替换（GIX 拒），请人直接答原卡。
4. 有一屏图解 `explain_url` 就写成可点的完整地址，请人先看。
5. 建议写成「建议：<选项>，理由：<reason>」——**只是建议，不打勾**。
6. 问：「请选一个选项，或者直接写你的回答。」

**`check_run` 出的「同意执行」发问卡**（题干说某检查项有副作用、要不要现在跑）：照上面摆，同意只放行这一次。人说「以后都可以」时告诉人：常驻授权由人自己用 `gix3 runner allow <项目> …` 登记（`next.command` 有就照贴），你不替人登记。

**立项卡**（`intake`）：分两块摆，任务模型在前。
`card_get` 返回的 `intake` 字段就是这两块（`intake.authorize`、`intake.intent`）；原有字段（`payload.draft` 的标题、`payload.summary` 整合结论、`payload.scope` 范围、`questions` 范围题等）照旧在。
1. **任务模型**（`intake.intent`：`statements`、`readiness`、`reason`，另带推断条数 `inferred` 和 `hint`）：先用标题和整合结论说一句这是什么事，再按上面「先讲任务」摆，推断项就地标出；接着摆范围题（选项 + 建议，不预选），并说明每道题对应任务模型里哪一处。`intake.intent` 为 null（草稿没带任务模型）就摆整合结论和范围（做 / 不做）。
2. **要不要做**（`intake.authorize`：`leads` 并入的线索、`priority` 轻重缓急和理由、`severity`、`depends_on` 依赖）。旧卡也有这一块（GIX 从原字段补出来）。
问：「确认 / 要改（说改什么，包括任务理解哪里不对）/ 先放着 / 不做（说理由）？」确认后 GIX 建 issue、按 issue 建任务，卡上的任务模型**原样**成为任务的第一版开始档案（范围题的回答记在卡上，领取的智能体会按回答更新任务模型）。

**审批卡**（`approval`）：列改什么 `payload.change` 与改前 `payload.before`；归因来的列「为什么」`payload.attribution`（归类、理由、溯源链、引入任务、文件:行、回归场景）。问：「批准 / 驳回（说理由）？」

**绕过卡**（`bypass`）：列哪个合入请求、什么时候合的、为什么判为绕过。问：「确认（知道了，记一次绕过）/ 驳回（说理由）？」

## 3. 等人明确回答

- 算明确：选了选项；写了自己的回答；「按建议」「按你的建议来」（人自己点头接受建议也是人选的）；「要改：……」「先放着」「不做，因为……」。
- 不算：「你看着办」「都行」「随便」、答非所问 → 再问一次，**不要自己补**。
- 人要先看图解 / 问问题：回答问题，等他回来。

## 4. 提交：`card_decide`

```jsonc
// 发问卡：只能 confirm；answers.q = 选项 id 和 / 或 text = 人写的回答（至少一个）
{ "project": "media-platform", "card": "K-3", "decision": "confirm",
  "answers": { "q": "a" }, "text": "人写的回答（人没写就省）",
  "via": "chat", "humanQuote": "人在对话里的原话，一字不改（多句就拼起来）" }

// 立项卡：confirm / revise 要改 / shelve 先放着 / reject 不做；审批卡、绕过卡：confirm / reject
{ "project": "media-platform", "card": "K-5", "decision": "revise", "answers": { "q1": "no" },
  "reason": "要改 / 不做 / 驳回时必填：人的理由", "via": "chat", "humanQuote": "…" }
```
- **人的原话必须记全**：`humanQuote` 一字不改；人自己写了回答（不只是选项）就同时放进 `text`。这些进审阅页过程时间线，是「中间决策」的唯一记录。
- 成功后把 `next` 告诉人。发问卡答完：如果你就是发问的那个智能体，按回答接着做（选了和建议不同的，按人的改、再交一版方案；开始门对齐的卡按回答改任务模型、交新一版开始档案，见 `gix-claim`「开始」一节）；否则告诉人「智能体下次领取或看 `updates` 时会读到」。立项卡确认后 `next.command` 是「做 <项目#iid>」——由人决定何时做。

## 失败码

- `need_answer`：发问卡没给选项也没给 `text` / 范围题没答 → 只问缺的，再提交。
- `need_reason`：要改 / 不做 / 驳回没给理由 → 问人理由。
- `need_human_quote`：漏了 `humanQuote` → 补上人的原话。
- `card_not_pending`：卡已被处理或作废（可能人在审阅页 / CLI 里答过了）→ `card_get` 看结果告诉人。
- `forbidden`：没用 `via: "chat"`。智能体只能走对话内确认。
- `bad_input`：问题 id / 选项 id 写错，或这类卡不能这样拍（如发问卡给了 reject）→ 对照 `card_get` 改。

## 人不在对话里

只告诉人：「K-n 等你回答，可以在 GIX 客户端「等你」里看、终端 `gix3 card K-n` / `gix3 decide K-n …`，或回到这里跟我说。」然后结束，不要自己拍。
