---
name: gix-report
description: 向 GIX 做阶段汇报并结束本轮（每一轮结束必须做）：做了什么、新增决策、还剩什么、合入请求、证据位置（CI 流水线 / Remote 作业号 / 冒烟报告路径）、审核意见及结论、执行记录。建好或更新合入请求后、方案轮卡已摆给人后、一轮告一段落、要中断或交给别人、会话要结束时使用。
version: 3.0.0
---

# gix-report：每轮结束必须汇报

汇报 = 结束本轮（`round_report`）。没汇报就走，下一轮接手资料会标「上一轮异常结束」，在途对账也会提醒「卡住」。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

## 写什么：`round_report`

```jsonc
{ "project": "h5player", "task": "B-1", "sessionId": "${CLAUDE_SESSION_ID}",   // 和领取时同一个
  "done": "本轮做了什么（几句话，事实）",
  "decisions": ["新增决策：卡住判据 3 秒（K-2 人选的）", "放弃定时轮询：耗电"],
  "remaining": "还剩什么；下一轮从哪接",
  // 实现 / 修复 / 返工轮必填这一组（带 mr_iid 汇报后任务进「审核与验证」）：
  "mr_iid": 307, "mr_url": "https://gitlab.iptco.me/<组>/<项目>/-/merge_requests/307",
  "source_branch": "fix/b-1-foreground", "head_sha": "<MR 当前头提交 40 位>",
  "changed_paths": ["src/fhls/foreground.ts", "src/fhls/__tests__/foreground.test.ts"],
  "evidence": [ /* 证据位置，见下 */ ],
  "review_findings": [ /* 审核意见及结论，见下 */ ],
  "log": "执行记录：路径或摘要（跑过的命令、关键输出所在文件）" }
```

### 证据位置 `evidence`（只给「去哪取」，不写结果）

GIX 自己按位置去取原始记录判定；你写「通过 / 5/5」不算数。每条一个对象，**字段名照下表写**（GIX 取证按这些名字读）：

| 来源 | 写法 |
|---|---|
| CI（单测） | `{ "source": "ci", "mr_iid": 307 }`，或 `{ "source": "ci", "pipeline_id": 44362 }` / `{ "source": "ci", "job_id": 90002 }`；可加 `"check": "C1"` |
| Remote（真机 / 回归场景） | `{ "source": "remote", "check": "C3", "registration": "V-1a2b3c4d", "debug_id": "dbg-…", "run_ids": ["run-…", "run-…"] }`；拿不到 debugId、但已导出时用 `"export_dir": "<导出目录>"` 代替 `debug_id` |
| 本机冒烟 | `{ "source": "local_smoke", "check": "C4", "path": "<l3-report/v1 报告绝对路径>" }` |
| 人工看 | 不在这里写。人勾选走 CLI / 客户端；人在对话里明确说了结论，用 `evidence_fetch { source: "manual", check, outcome, quote: "人的原话", commit }` 代登记 |

方案轮没有证据，`evidence` 省掉。

### 审核意见 `review_findings`

换模型审核或人提的意见，**先用工具登记、下结论**（合入门只认这里记下的）：
1. `review_finding_add { project, task, text: "意见原文", by_kind: "model" | "human", by: "模型名或人名" }` → 返回意见 id；
2. `review_finding_conclude { project, finding: "<id>", conclusion: "fixed" | "wont_fix" | "out_of_scope", fix_commit?, detail?, lead? }`（范围外不给 `lead` 时 GIX 自动录一条线索）。

汇报里再把每条意见和结论列一遍（给下一轮看）：
```jsonc
{ "text": "意见原文", "by_kind": "model", "by": "模型名或人名",
  "conclusion": "fixed",        // fixed 已改（带 fix_commit）/ wont_fix 不改（detail 写理由）/ out_of_scope 范围外（detail 写记成的线索 L-n）/ open 还没结论
  "fix_commit": "<提交>", "detail": "…" }
```
还没结论的意见合入门不过。

## 汇报之后

- 把 `data.stage` 和 `next` 告诉人。
- 实现轮汇报后，GIX 不会马上去取证（合入门判之前才自动取）。想现在看结果：先 `evidence_fetch { project, task, source: "report" }`（按汇报里的位置去取；返回的 `unrecognized` 是写法不对、GIX 认不出的位置，`errors` 是取失败的），再 `check_status { project, task, mr_iid }` 看各检查项六状态（通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突）。缺什么就补什么，补完再汇报一次（要先重新领取）。
- 要合入 → `gix-merge`。

## 失败码

- `no_active_round` / `round_expired`：这一轮已经没了（没领、已汇报或到期）。要继续就「领取 GIX 任务 X」再汇报；不要换个 sessionId 硬交。
- `not_your_round`：sessionId 和领取时不一样，换回领取时用的那个。
- `need_session_id`：漏了 sessionId。
- `bad_input`：按 hint 改字段（`evidence` 每条必须是对象且带 `source`）。
