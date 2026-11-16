---
name: gix-report
description: 向 GIX 做阶段汇报并结束本轮（每一轮结束必须做）：做了什么、新增决策、还剩什么、合入请求、证据位置（CI 流水线 / Remote 作业号 / 冒烟报告路径）、审核意见及结论、执行记录。建好或更新合入请求后、方案轮卡已摆给人后、一轮告一段落、要中断或交给别人、会话要结束时使用。
version: 3.0.4
---

# gix-report：每轮结束必须汇报

汇报 = 结束本轮（`round_report`）。没汇报就走，下一轮接手资料会标「上一轮异常结束」，在途对账也会提醒「卡住」。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**
**每个调用都带 `project`**（项目 key，如 `h5player`）。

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

GIX 自己按位置去取原始记录判定；你写「通过 / 5/5」不算数。每条可以是对象（**字段名照下表写**，多写别的字段会被拒）或一行字符串：

| 来源 | 写法 |
|---|---|
| CI（单测） | `{ "source": "ci", "mr_iid": 307 }`，或 `{ "source": "ci", "pipeline_id": 44362 }` / `{ "source": "ci", "job_id": 90002 }`；可加 `"check": "C1"` |
| Remote（真机 / 回归场景） | `{ "source": "remote", "check": "C3", "registration": "V-1a2b3c4d", "debug_id": "dbg-…", "run_ids": ["run-…", "run-…"] }`；拿不到 debugId、但已导出时用 `"export_dir": "<导出目录>"` 代替 `debug_id` |
| 本机冒烟 | `{ "source": "local_smoke", "check": "C4", "path": "<l3-report/v1 报告绝对路径>" }`（报告怎么出、包指纹怎么算见 `gix-claim`「本机冒烟（L3）」；L2 / 自拼结果不算数） |
| 字符串写法 | `"ci:mr/307"`、`"ci:pipeline/44362"`、`"ci:job/90002"`、`"remote:V-1a2b3c4d:dbg-…:run-1,run-2"`（debugId 不知道写 `-`）、`"smoke:C4:/abs/l3-report.json"` |
| 版本级检查轮（`task` 填版本号） | 真机：`{ "source": "remote", "registration": "V-…", "debug_id": "dbg-…", "run_ids": [...] }` 或 `"remote:V-…:dbg-…:run-1,run-2"`（登记号来自 `verify_register { project, release, check: "V1", … }`，不再认 `remote:V1:…`）；冒烟：`"smoke:V4:<路径>"` |
| 人工看 | 不在这里写。人勾选走 CLI / 客户端；人在对话里明确说了结论，用 `evidence_fetch { project, task, source: "manual", check, outcome, quote: "人的原话", commit }` 代登记 |

方案轮没有证据，`evidence` 省掉。

### 审核意见 `review_findings`

换模型审核或人提的意见**直接写在汇报里**，GIX 落进审核意见表（同一任务同样原文的只记一次；原来没结论、这次带了结论的会补上结论）。

**谁审算「换模型审核」**：用**和写代码的不是同一个模型**的独立子代理或新会话来审（例：实现是 Opus 写的，派 Sonnet / GLM 子代理或另开会话审）。同一会话自己审（包括审自己派出的子代理写的代码）是**自审**：照样记，但 `by` 写 `self`（`by_kind: "model"`）；自审意见不能当成换模型审核交差——要求换模型审核时，另找不同模型审，再把那边的意见按它的模型名记。人提的意见 `by_kind: "human"`、`by` 写人名。
```jsonc
{ "text": "意见原文", "by_kind": "model", "by": "模型名（如 claude-sonnet-4-5）/ self（本会话自审）/ 人名",
  "conclusion": "fixed",        // fixed 已改（必带 fix_commit）/ wont_fix 不改（必带 detail 写理由）/ out_of_scope 范围外（可带 lead: "L-n"，不带 GIX 自动录一条线索）/ open 还没结论
  "fix_commit": "<提交>", "detail": "…" }
```
汇报之外临时要记一条，也可以用 `review_finding_add { project, task, … }` / `review_finding_conclude { project, … }`。
还没结论的意见合入门不过。

## 汇报之后

- 把 `data.stage` 和 `next` 告诉人。
- 实现 / 修复 / 返工轮没带 `mr_iid`（外网建不了 MR 等）：`data.missing` 列出还缺的（`mr_iid` 合入请求、`evidence` 证据位置），`next` 以「本轮还缺：……」开头，原样告诉人；下一轮仍是实现 / 修复的继续，不是返工。
- 汇报带了证据位置时，GIX 汇报后马上按位置去取，结果在 `data.auto_fetch`（`fetched` 取到的、`unrecognized` 写法不对认不出的、`errors` 取失败的；取失败不影响这次汇报）。再 `check_status { project, task, mr_iid }` 看各检查项六状态（通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突）。缺什么就补什么，补完再汇报一次（要先重新领取）。
- 审核意见的落表结果在 `data.review_findings`。
- 带 `mr_iid` 的汇报才把 MR 登记到任务，合入门只认登记过的 MR。
- MR 已登记在**别的**任务上（那个任务没完成 / 没放弃，或 MR 已合入）→ `bad_input`，hint 写明属于哪个任务。不要换个办法硬挂：把情况告诉人，确实挂错了由人用 `mr_reassign`（HTTP `POST /api/mr/reassign`，只许人调）改挂；本次汇报先不带 `mr_iid`。
- 要合入 → `gix-merge`。MR 已合入的任务，汇报 / 取证后 GIX 会顺手看合入后验收能否推进到完成。

## 失败码

- `no_active_round` / `round_expired`：这一轮已经没了（没领、已汇报或到期）。要继续就「领取 GIX 任务 X」再汇报；不要换个 sessionId 硬交。
- `not_your_round`：sessionId 和领取时不一样，换回领取时用的那个。
- `need_session_id`：漏了 sessionId。
- `bad_input`：按 hint 改字段（`evidence` 对象只认上表字段；「已改」要 `fix_commit`、「不改」要 `detail`）。
