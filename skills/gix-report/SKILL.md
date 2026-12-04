---
name: gix-report
description: GIX 执行段收尾汇报（round_report，结束这一段）：做了什么、新增决策、还剩什么、合入请求（登记到任务）、证据位置（CI 流水线 / Remote 作业号 / 冒烟报告路径）、审核意见及结论、遗留。建好或更新合入请求后、门绿后、一段告一段落、停在对话里等人回答而人不在、要中断或交给别人、会话要结束时使用；非 Claude Code 执行端还要手动 trail_report 报 token / 耗时。
version: 4.9.0
---

# gix-report：执行段收尾

汇报 = 结束这一段（`round_report`）。没汇报就走，下次领取任务包会标 `last_segment.abnormal = true`，在途对账也会提醒「卡住」。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败先看 `class`（`transient` 过一会重试 / `input` 改入参 / `unsupported` 在对话里告诉人、请人定）再按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参（返回是完整版；MCP 上写调用不回显入参、card_get / task_get 默认摘要）：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`）；任务编号写 `项目#iid`（如 `media-platform#104`），或 `#104` + `project`。

## 汇报前先补齐（都要在 GIX 里，不能只留在对话里）

- 关键节点都报过 `milestone` 了吗（复现完成 / 方案 v2 / 换模型复审 / 合入请求已建 / 门绿…）？
- 开始门过了吗？任务包里没有开始档案时，交了 `plan_submit { phase: "start", intent }` 吗（见 `gix-claim` 的 `start.md`）？判的是 `needs_alignment` 的，GIX 出了开始门卡，人确认了吗？
- 执行中有没有动到开工约定里人看得见的条文（五种情况：验收删了或改松了、方向变了、范围或内容变了、前提被推翻、要做开始时没提到的难撤回动作）？有就发了 `start_back` 回开始门吗（见 `gix-claim`「回开始门」）？还没答的在 `remaining` 写「回开始门 K-n 等授权（期间照原约定做）」；人授权过的，偏离说明里写 `asked: "K-n"`。没回来问就改了的，放行门会摆在首层。
- 中途在对话里问过人吗？问之前报了 `chat_wait state=waiting`、人答了报 `resumed` 吗（Claude Code 装了钩子会自动记「已继续」和问答原话；其它执行端要自己报，摘要标转述）？人不在、要等回答就结束这一段：`remaining` 写「停在对话里等你回答：问了什么、去哪里答」，不要用 `ask_human` 另发卡。
- 出了开始门卡 / 回开始门卡在等人吗？人不在时先按 `gix-claim`「出卡后等人」用 `gix3 wait` 等着（等着不结束这一段）；等满 4 小时没动静（命令打印「没等到」）才汇报，`remaining` 写「等 K-n」。
- 换模型审核做了吗？常规任务都要审（`review_run`）；只改文档、没有代码改动的很简单的任务才可以 `review_skip` 免审并写理由。
- 方案变了交新一版 `plan_submit` 了吗？（图解按需；`explain_lint` 只有引用和页面问题要改，名词提示是建议。）
- 人在审阅页的追问（`updates` 里 `human_question`）都用 `question_reply` 答了吗？
- 人在对话里拍的板、提的要求记了吗（`milestone` 写原话，汇报写进 `decisions`）？
- 做着发现的范围外问题录成线索了吗（`gix-lead`，`source_type: "during_work"`）？在 `remaining` 里提一句线索号；不要自己建任务、自己领。

## 写什么：`round_report`

`decisions` 里写清两类和开始门有关的事，用人的话：
- **开始判断**：判的 `ready` 还是 `needs_alignment`、为什么；对齐了的写哪张卡、人怎么定的。任务包已有开始档案、核对后仍成立的，写一句「沿用开始档案 v<n>」。
- **偏离**：任务模型改过几版、为什么改、人知不知道（哪张卡）；删了哪些检查项、放宽了哪些判据、原因。没有偏离就不写。

```jsonc
{ "project": "media-platform", "task": "media-platform#104", "sessionId": "${CLAUDE_SESSION_ID}",   // 和领取时同一个
  "done": "这一段做了什么（几句话，事实）",
  "decisions": ["开始判断：ready，目标和检查项都有出处（或：needs_alignment → K-2 人确认了 1 秒口径）",
                "偏离：复现发现问题不在下载而在解画面，开始档案改到 v3（K-4 人确认）",
                "事件名用 timeshift:enter（K-3 人选的）", "放弃定时轮询：耗电"],
  "remaining": "还剩什么 / 遗留；下次从哪接",
  // 有合入请求就带这一组（登记合入请求 ↔ 任务；合入门只认登记过的）。GitHub 托管项目：mr_iid 是 PR 号，mr_url 形如 https://github.com/<owner>/<repo>/pull/512；
  // 本地托管 / GitHub 项目用 mr_open 建好并登记过的，这里照样带上：
  "mr_iid": 512, "mr_url": "https://gitlab.iptco.me/<组>/<项目>/-/merge_requests/512",
  "source_branch": "feat/104-timeshift-events", "head_sha": "<MR 当前头提交 40 位>",
  "changed_paths": ["media-sdk-kits/packages/media-player/src/timeshift/events.ts"],
  "evidence": [ /* 证据位置，见下 */ ],
  "review_findings": [ /* 审核意见及结论，见下 */ ],
  "review_risk": "修过一类并发问题：两个人同时立项可能建出两个任务；已统一加锁顺序并补回归",  // 可省，见下
  "log": "执行记录：关键命令与输出所在文件（本机路径）" }
```

### 证据位置 `evidence`（只给「去哪取」，不写结果）

GIX 自己按位置去取原始记录判定；你写「通过 / 5/5」不算数。对象**字段名照下表写**（多写别的字段会被拒），或一行字符串：

| 来源 | 写法 |
|---|---|
| CI | `{ "source": "ci", "mr_iid": 512 }`，或 `pipeline_id` / `job_id`；可加 `"check": "C1"` |
| Remote（真机 / 回归场景） | `{ "source": "remote", "check": "C3", "registration": "V-1a2b3c4d", "debug_id": "dbg-…", "run_ids": ["run-…"] }`；没有 debugId 但已导出用 `"export_dir"` 代替（登记与跑法见 `gix-verify`） |
| 本机冒烟 | `{ "source": "local_smoke", "check": "C4", "path": "<冒烟报告绝对路径>" }`（报告怎么出看 `capabilities { project, kind: "local_smoke" }` 的指南） |
| 本机 runner | 不用写：`check_run` 跑完 GIX 自己记证据；汇报里写执行号（`RUN-…`）只作说明 |
| 字符串 | `"ci:mr/512"`、`"ci:pipeline/44362"`、`"ci:job/90002"`、`"remote:V-1a2b3c4d:dbg-…:run-1,run-2"`（debugId 不知道写 `-`）、`"smoke:C4:/abs/report.json"` |
| 人工看 | 不写在这里：人在审阅页确认；人在对话里明确说了结论，用 `evidence_fetch { project, task, source: "manual", check, outcome, quote: "人的原话", commit }` 代登记 |

### 审核意见 `review_findings`

人提的意见写在这里（同一次汇报的算一轮审核；同原文只记一次，原来没结论这次带了会补上）；已有意见（含模型审核的）也可以在这里按原文补结论。**新的模型审核意见这里不收**（整次汇报会被拒）：模型审核由 `review_run` 拉起的审核者自己落账（见 `gix-claim` 第 7 节）。你自己或你起的子智能体审出来的问题不算审核意见，直接改。
```jsonc
{ "text": "意见原文", "by_kind": "human",            // 给已有模型意见补结论时写 model，text 与原文一致
  "by": "人名 / 模型名",
  "conclusion": "fixed",                             // fixed 已改（带 fix_commit）/ wont_fix 不改（带 detail 理由）/ out_of_scope 范围外（可带 lead: "L-n"，不带 GIX 自动录线索）/ open 还没结论
  "fix_commit": "<合入请求分支上的提交号>", "detail": "…" }
```
**审核修过的风险 `review_risk`（一句人话，可省）**：交叉审核修过有分量的问题（会丢数据、并发出错、权限、对外行为变了）时写一句——什么类的问题、会造成什么、怎么收的。它显示在审阅页顶部「能信吗」那一栏，人据此判断要不要多看一眼。只修了小问题（命名、注释、补测试）就不写。**不要**把审核轮数、修了几条写进方案档案的结果一句话（`outcome`），那些 GIX 从审核记录算。

汇报之外：人提的意见 `review_finding_add { project, task, text, by_kind: "human", by, batch? }`；下结论 `review_finding_conclude { project, finding, conclusion, … }`。没结论的意见挡合入门。

## 汇报之后

- 把 `next` 告诉人。带了证据位置时 GIX 马上去取，结果在 `data.auto_fetch`（`fetched` 取到的 / `unrecognized` 写法认不出的 / `errors` 取失败的，不影响汇报）；`check_status { project, task, mr_iid }` 看六状态。
- 带 `mr_iid` 后接着 `gate_check { project, mr_iid }` 看门（见 `gix-claim` 第 6 节）：缺项带 `who`，只补 `who: "agent"` 的；`human` 的在对话里告诉人、请人定（`chat_wait` 记一笔）；`gix` 的如实写进下次汇报。门绿：告诉人「请打开审阅页 `<review_url>` 看完，在 GitLab 合入请求 !<iid> 上点合入」（GitHub 项目是 PR #<iid>；本地托管项目在审阅页点「合入（本机仓库）」）——**不要自己合入**。
- 还要接着干（补证据、改代码）：先 `task_claim` 再干，干完再汇报。
- MR 已登记在**别的**任务上 → `bad_input`（hint 写明属于哪个任务）：告诉人，只有人能改挂；本次先不带 `mr_iid`。
- 建不了合入请求（GitLab 在外网、GitHub 分支没推上去或服务端没配令牌）：不带 `mr_iid` 汇报，`remaining` 写「push + 建合入请求」。

## token / 耗时（执行记录）

- **Claude Code**：装了 GIX hook（`gix3 doctor` 里「执行记录钩子」是 ✓）就自动报：会话每次停下 / 结束时 hook 按 `session_id` 把 token、耗时、会话记录本机路径、两句摘要报给 GIX。前提是领取时带了 `session_id`（见 `gix-claim` 第 0 节），否则记不到任务上，在汇报 `log` 里说明。
- **其它执行端**（或 hook 没装）：这一段结束时手动报一次（同一会话重复报 = 用最新累计值覆盖）：
  ```jsonc
  { "session_id": "<执行端会话 id>", "project": "media-platform", "task": "#104", "executor": "codex",
    "model": "gpt-5", "started_at": "…", "ended_at": "…",
    "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0,
    "cost_cny": 1.2, "transcript_path": "<本机会话记录路径>", "summary": "两句摘要", "source": "manual" }
  ```
  调 `trail_report`；返回 `recorded: false, reason: "unmapped"` = 找不到任务，带上 `task` 再报。

## 失败码

- 发版已冻结：`task` 填版本号会报 `frozen`，不要绕过，告诉人。

- `no_active_round` / `round_expired`：这一段已经没了（没领、已汇报或到期）。要继续就重新 `task_claim` 再汇报；不要换个 sessionId 硬交。
- `not_your_round`：sessionId 和领取时不一样，换回领取时用的那个。
- `need_session_id`：漏了 sessionId。
- `bad_input`：按 hint 改字段（`evidence` 对象只认上表字段；「已改」要 `fix_commit`、「不改」要 `detail`）。
