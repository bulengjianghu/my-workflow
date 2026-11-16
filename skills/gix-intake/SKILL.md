---
name: gix-intake
description: 给 GIX 线索立项：先看代码，再合并 / 拆分线索、写立项草稿（范围、轻重缓急、档位、依赖、issue 处理），生成立项卡后在对话里请人确认。用户说「立项 / 给线索 L-n 立项 / 把这几条线索立成任务 / 在 GIX 上给线索 L-n 立项」，或立项卡被打回「要改」需要重写时使用。
version: 3.0.4
---

# gix-intake：线索 → 立项卡

立项 = 把一条或几条线索整理成一个**任务**（R-n 需求 / B-n 缺陷），等人在立项卡上确认后才进方案格。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**
每个调用都带 `project`（项目 key，如 `h5player`）。

## 1. 拿线索

- 人点了名（「给 L-3、L-5 立项」）：就用这几条。
- 没点名：`lead_list { project, status: ["pending"] }`，列给人挑；**不要自己替人挑**。

## 2. 看代码（立项必须先看）

在本机仓库里读相关代码，回答：现象 / 目标在代码里对应哪块；大概会改哪些路径（写成 glob，如 `src/fhls/foreground*`）；有没有同一件事的其他线索；是不是其实是两件事（要拆）；依赖哪个还没合入的任务（`task_list` 查）。
可选：`rule_match { project, paths }` 看会命中哪些项目规则、规则给几档。

## 3. 写立项草稿：`intake_draft`

```jsonc
{
  "project": "h5player",
  "kind": "defect",                       // 或 requirement
  "title": "iPhone 切后台 20 秒回来，画面卡住",   // 一句话
  "leads": ["L-1", "L-2"],                // 并入的线索
  "duplicates": [{ "lead": "L-2", "of": "L-1" }], // 可选：判为重复的
  "split_out": [{ "text": "Android 后台恢复也慢", "kind": "defect" }], // 可选：拆出去另立（会记成新线索）
  "summary": "整合结论：合并了什么、拆出了什么、现象 / 目标",
  "scope": { "do": ["回前台后画面能继续播放"], "not": ["Android 后台恢复（另立）"] },
  "priority": { "level": "high", "reason": "严重度 × 频率，如 高 × 7/10" },
  "severity": "normal",                   // 缺陷：severe 严重 / online_regression 线上回归 → 跳过立项卡
  "paths": ["src/fhls/foreground.ts"],    // 看代码判断会改的路径（算规则档）
  "tier_suggested": "large",              // 可省 = 规则档；只能等于或高于规则档
  "tier_reason": "高于规则档时必填",
  "depends_on": ["R-41"],                 // 可选
  "issue": { "mode": "create" },          // 或 { "mode": "link", "main": 512, "related": [513], "parent": 500 }
  "questions": [                          // 可选，0–2 个范围题：选项 + 建议与理由，不预选
    { "id": "q1", "text": "Android 要不要一起查？",
      "options": [{ "id": "no", "label": "不，另立" }, { "id": "yes", "label": "一起查" }],
      "suggestion": { "option": "no", "reason": "范围小、先保 iPhone" } }
  ],
  "decided_reason": "人明说「就做」时照抄原话（会跳过立项卡）"
}
```

- `issue`：GitLab 上已有对应 issue 就 `link`，否则 `create`（确认后 GIX 去建）。
- 档位题 GIX 自动加：只列不低于规则档的选项，预选规则档。

### 提交前自查（前后一致）

逐条对一遍，有一条不一致就先改草稿：
1. **标题 ↔ 范围题**：有范围题（如「要不要包括其他流 / Android」）时，标题按**最大可能范围**写，不要先收窄（别写死「FHLS 直播」又问要不要包括其他流）；范围题的每个选项都要和标题说得通。
2. **标题 ↔ `scope.do / not`**：标题说的事在 `do` 里，`not` 里的不出现在标题。
3. **`severity` ↔ `priority.reason`**：理由里的严重度说法要和 `severity` 一致（`severity: normal` 就别在理由里写「严重度高」）；`severe` / `online_regression` 会跳过立项卡，确认真是才填。
4. **`priority.level` ↔ 理由**：理由写「严重度 × 频率」两项，推得出这个级别。
5. **`tier_suggested` ↔ `tier_reason`**：高于规则档必须写理由；`paths` 和你看代码判断的改动路径一致。
6. **`summary` ↔ `leads` / `duplicates` / `split_out`**：整合结论里说合并 / 拆出的，和这几个字段对得上。
- 立项卡被「要改」后重写：领取立项轮（`task_claim { project, task, sessionId: "${CLAUDE_SESSION_ID}" }`，handoff 里有人的意见），再 `intake_draft` **带 `task: "B-n"`**，其余照改；写完 `round_report` 结束这一轮（见 `gix-report`）。

## 4. 看返回

- `data.skipped = true`：按规则跳过了立项卡（线索已决定做 / 严重或线上回归 / issue 已排期 / 极小档），任务直接进方案格。把 `skipped_reason` 和 `next` 告诉人。
- `data.card = "K-n"`：出了立项卡，**接着按 `gix-decide` 把卡原样摆给人**，人明确回答后才 `card_decide`。人不在场 / 说以后再看 → 只把 `next`（`gix3 card K-n`）告诉人，结束。
- 立项卡确认后 `next.command` 是「领取 GIX 任务 B-n」——告诉人，由人决定什么时候领。

## 失败码

- `tier_below_rule`：建议档低于规则档。档位只升不降：去掉 `tier_suggested` 或改成规则档。
- `lead_not_pending`：线索已并入 / 撤回，从 `leads` 里拿掉，或告诉人。
- `bad_input`：按 `hint` 改字段（常见：issue 号在 GitLab 上不存在、多项目没带 `project`）。
- GitLab 连不上（外网 403 等）：立项照常，任务照建；返回 / 确认结果里 issue 是 `pending: true`（「issue 待建」），GIX 在途对账会自动重试建 / 关联，成功后补上。告诉人一句即可，不用等。
- `no_project`：还没登记项目，请人 `gix3 project add <key> <gitlab_path> --repo <本机仓库路径>`。

## 不要做

- 不要替人确认立项卡，不要预选范围题（档位题 GIX 自动按规则档预选，人可改）。
- 不要在立项时写方案、写代码。
