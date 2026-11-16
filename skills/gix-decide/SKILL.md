---
name: gix-decide
description: 人在对话里拍板 GIX 待确认卡（立项卡 / 方案卡 / 验证卡 / 方案与验证卡 / 归因卡 / 审批卡 / 绕过卡）：把卡原样摆出来，等人明确回答，记下人的原话再提交。用户说「看看待确认 / 有什么要我确认 / 确认 K-n / K-n 按建议 / 这张卡要改 / 先放着 / 不做」，或别的 GIX 技能出了卡需要人当场确认时使用。
version: 3.0.2
---

# gix-decide：对话内确认卡

你只是**传话的**：把卡原样摆给人，人明确回答后替人提交，并附人的原话。**不替人选，不预选，不揣测。**
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

## 1. 找卡

- 点了卡号：直接 `card_get { project, card: "K-n" }`。
- 没点：`card_list { project }`（默认只列待确认；阻塞推进的在前），列出 `code · type_label · title · task · waited_minutes`，让人挑。

## 2. 原样摆出来（照这个顺序，不删不改）

1. **`K-n · type_label · title`**，任务 `task.code task.title`（`tier_label`），`reason_text`（如「方案有改动」「测试有改动」）。
2. **图解链接**：`explain_urls.plan` / `explain_urls.verify` / `explain_url`，有几个列几个，写成可点的完整地址（`http://127.0.0.1:7331/explain/...`），请人先打开看。
3. **锁定预览** `lock_preview`（确认后锁什么）。
4. 立项卡另列 `payload` 里的：整合结论、范围（做 / 不做）、并入的线索、轻重缓急、档位（规则档 → 建议档 + 理由）、依赖、issue 处理。
5. 验证类卡列验证清单 `checks`：`code 名称 · 类别 · 何时验 · 要求级别 · 判据`，有测试草稿注明行数；**`missing_by_rule` 每条用「✕ 规则要求但缺：…」单独标出**。
6. **每个问题** `questions[]`：题干；选项逐个列 `id = label`；建议写成「建议：<选项>，理由：<reason>」——**只是建议，不打勾**。只有带 `preselected` 的题（立项卡的档位题）写「默认：<preselected>（规则档，可改）」。
7. 最后问：「请逐题回答；或者说『要改 / 先放着 / 不做』并说理由。」
   **改动卡**（`reason` 是 `plan_changed` 方案有改动 / `test_changed` 测试有改动，或 `reason_text` 写「验证设计有改动」）改问：「接受这次改动（确认），还是驳回改动（保持原来锁定的版本）？要改请说改什么。」——改动卡**没有「先放着」**，「驳回」也**不是不做任务**。

## 3. 等人明确回答

- 算明确：逐题选了选项；「都按建议」「按你的建议来」（人自己点头接受建议也是人选的）；「要改：……」「先放着」「不做，因为……」。
- 不算：「你看着办」「都行」「随便」、只回了一部分题、答非所问。→ 再问一次缺的那几题，**不要自己补**。
- 人要先看图解 / 问问题：回答问题，等他回来。

## 4. 提交：`card_decide`

```jsonc
{ "project": "h5player", "card": "K-2",
  "decision": "confirm",                 // confirm 确认 / revise 要改 / shelve 先放着（改动卡不行）/ reject 不做；改动卡上 = 驳回改动
  "answers": { "q1": "a", "tier": "large" }, // 问题 id → 选项 id；档位题人没改可省（按默认）
  "reason": "要改 / 不做时必填：人的理由；人把档位改得比规则档高时也写上",
  "via": "chat",
  "humanQuote": "人在对话里的原话，一字不改（多句就拼起来）" }
```

改动卡上 `reject` 的效果：新提交的方案 / 验证设计作废，原锁定版本照旧，任务回到出卡前那一格（通常是实现）；测试有改动卡被驳回时测试指纹不改、合入门对该项仍判「冲突」——要把测试文件改回锁定时的样子才能过。

成功后把 `data.status`、`data.stage` 和 `next` 告诉人（确认后通常是「领取 GIX 任务 X」——由人决定何时领，你不要自己马上领，除非人说「接着做」）。

## 失败码

- `need_answer`：还有题没答 → 只问那一题，再提交。
- `need_reason`：要改 / 不做没给理由 → 问人理由。
- `need_human_quote`：漏了 `humanQuote` → 补上人的原话。
- `card_not_pending`：卡已被处理或作废（可能人在 CLI 里拍过了）→ `card_get` 看结果告诉人。
- `forbidden`：你没用 `via: "chat"`。智能体只能走对话内确认。
- `bad_input`：问题 id / 选项 id 写错 → 对照 `card_get` 的 `questions` 改；改动卡给了 `shelve` → 问人是确认还是驳回改动。

## 人不在对话里

只告诉人：「K-n 等你确认，可以在终端 `gix3 card K-n` 看、`gix3 decide K-n ...` 拍板，或回到这里跟我说。」然后结束，不要自己拍。
