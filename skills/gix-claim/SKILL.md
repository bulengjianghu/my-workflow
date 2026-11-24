---
name: gix-claim
description: '做 / 继续做一个 GIX 任务（任务 = GitLab issue，编号写 项目#iid）：task_claim 领任务包 → 开始：用人的语言写任务模型、判断信息齐不齐（不齐才找人对齐）→ 自己定做法 → 期间按需报节点、在对话里问人并报「在等人」、要改开工约定就回开始门、交方案档案与图解、增改检查项、回答人的追问、记审核意见、取证 → 建合入请求并登记 → 让合入门变绿（不合入，人在 GitLab 点）。用户说「做 media-platform#104」「做 #104」「继续做 #104」「继续做 media-platform#104」「接手 / 开始做 GIX 任务」「有哪些 GIX 任务 / 领一个」时使用。'
version: 5.5.0
---

# gix-claim：领任务包 → 开始 → 自己做 → 必须上报的都报 → 让门变绿

GIX 只记账和判定，不派活、不规定做法。本技能只写 **GIX 的接口怎么用**、**必须交什么 / 交成什么样**。
人只在两处参与：**开始门**（对齐要做什么、怎么算做到）和**放行门**（凭证据判断能不能合入）。中间你自主执行：想问人就在自己的对话里问（GIX 只记「在等人」）；只有动到开工约定里人看得见的条文才回开始门请人授权。两道门都先让人建立心智模型，需要人判断的地方就地标出来。

**本文件是主流程；细则在同目录的参考文件里，走到那一步先读对应文件再动手**（规则只写在一处，这里不重复）：

| 走到哪一步 | 先读 |
|---|---|
| 要写开始档案（`start_contract` 为 null，或要重交）、人退回重写 | `start.md` |
| 中途要改开工约定里的条文（回开始门） | `back.md` |
| 建 / 改检查项 | `checks.md` |
| 交方案档案（放行门给人看的结果、偏离、动了哪里） | `plan.md` |
| 画任务图解或方案图解、或写不画的理由 | `explain.md`（再看 `explain/TEMPLATE.md` 和示例 `explain/505.html`） |
| 交叉审核、审核意见、回答人在审阅页的追问 | `review.md` |
| 取证（CI / 真机 / 本机冒烟 / 本机 runner / 人工） | `evidence.md` |

工具在 MCP 服务 `gix3`（`mcp__gix3__<工具名>`）；返回 `{ ok, data, next }`；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。** 失败先看 `class`：`transient` 过一会重试；`input` 改入参再调；`unsupported` 不要硬试，告诉人、请人定；没有 `class` 按 `hint`。
MCP 上只有智能体用得到的工具；规则 / 回归场景、发版、溯源归因、统计、名词表、审核配置只给人，不要用 `gix3 call` 绕过去调。
**没有 MCP / 调不通时**：`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`，同一接口、同一返回；写操作在服务不可达时进离线队列，恢复后任意一次 `gix3 call` 自动补发（也可 `gix3 queue flush` / `gix3 queue list`）。
**每个调用都带 `project`**；**所有写调用都带 `sessionId`**，记录人才不是「来路不明」。

## 0. 编号与会话号

- **任务 = GitLab issue**，对人写 `项目#iid`。`task` 可写 `media-platform#104`、`#104`、`104` 或 issue 链接，后三种要同时带 `project`。卡 `K-n`、线索 `L-n`、检查项 `C1…`。
- 人只说「做 #104」：`project_list` 按当前目录 `git remote get-url origin` 对 `gitlab_path` 找；只有一个项目就用它；对不上在对话里问一句。
- 会话号：`sessionId: "${CLAUDE_SESSION_ID}"`（GIX 靠它认是不是同一个你）；`session_id: "${CLAUDE_SESSION_ID}"`（只在 `task_claim` 带，hook 报的 token / 耗时按它记到任务）。还是字面的 `${…}`：`session_id` 不带，`sessionId` 自己生成 `cc-<年月日时分>-<4 位随机>` 一直用；当前目录只有你一个 Claude Code 会话时，`ls -t ~/.claude/projects/<当前目录把 / 和 . 换成 ->/*.jsonl | head -1` 的文件名（去掉 `.jsonl`）可当 `session_id`，拿不准就不带（在汇报里说明）。

## 1. 领取：`task_claim { project, task, sessionId, session_id }`

**任务只由人发起**：只领人让你做的。范围外的问题录线索（`gix-lead`），不要自己 `task_open` / `task_claim` 没人让你做的 issue（这样建的任务标「智能体自建」进人的「等你」）。
- 人没给编号：`task_list { project }`（或 `mine: true, sessionId`）列 `ref · title · state_label · now · next.text`，**让人挑**。
- 新动静（可选）：`updates { project, sessionId }`，发问被回答、门判结果、提醒，和你相关的先告诉人；`questions` 是人在审阅页的追问，按 `review.md` 答。
- 只看不领：`task_get { project, task }` 给摘要（`gate.stale: true` = 旧规则下的门判，重跑 `gate_check`）；全量带 `detail: "full"`。

| 返回 | 怎么办 |
|---|---|
| 成功 | `created`：刚按 issue 建了任务；`resumed`：你之前领过，接着做；`expired_previous`：上一段到期作废了 |
| `round_busy` | 别人在做：告诉人领取人和到期时间，**不要抢** |
| `not_claimable` / `task_closed` | 已合入 / 不做 / 先放着：把 message 告诉人（改回进行中只有人能做） |
| `not_found` | 没这个 issue：核对编号；新想法走 `gix-lead` |
| `port_error` | GitLab 不通：没建的任务领不了，请人切内网；已建的照常能领 |
| `need_session_id` | 漏了 `sessionId` |

租约 2 小时：每 30 分钟或做完一大步 `task_renew`；`round_expired` / `no_active_round` → 重新 `task_claim`（新的一段）。要交给别人：先 `round_report` 写清做到哪；实在交不了才 `task_release { …, reason }`。

## 2. 任务包 `data.package`（读完再定做法）

每样只给一份、给到够用；省掉的全文在 `more` 里写了怎么取（多数是 `task_get detail=full`）；超过 16KB 时截短了哪些写在 `trimmed`（列表只给了前面几条时，总数在 `cut_lists`）。

| 字段 | 是什么 |
|---|---|
| `start_contract` | **开工约定，条文只在这一份**：`status`（见下）、`goal_line`、`items: [{ id, part, text, origin?, src, gist? }]`（没写 `origin` 的是 `you` 你确认过的；`agent` 开工时智能体的理解、没人看过；`ai` 智能体定的；`src` 是出处一行）、`review` / `review_text` 审法；null = 还没开始档案 |
| `intent` / `checks_baseline` / `checks_diff` | 最新开始档案的版本、`readiness`、推断计数（条文见约定）；基线只有编号和指纹；当前检查项相对基线的增删改 |
| `task` / `issue` / `leads` | 基本信息；有约定时 issue 只给标题和链接（全文 `more`）；线索只给编号和结论一句（原话 `lead_get`） |
| `plan` / `plan_history` | 最新方案档案（正文、影响范围、结果一句话、图解地址、偏离标题）；历次只给版本列表 |
| `checks` / `missing` | 检查项：通过的一行，没过的给判据；合入前还缺的（`reason`、`hint`） |
| `rules` / `open_review_findings` / `asks` | 命中的项目规则；没结论的审核意见（都要下结论）；发问与回答 |
| `milestones` / `mrs` / `dependencies` | 最近的节点、登记的合入请求、依赖任务（没合入的留意） |
| `last_segment` | 上一段：`abnormal = true` = 没正常汇报就断了，先对照分支核实做到哪 |
| `capabilities` | 验证能力摘要；要用前 `capabilities { project, name }` 取全文按指南做 |
| `forge` | 本地托管项目的分支、worktree（见第 7 节） |

## 3. 开始：领取之后、动手之前

开始门回答一件事：**任务是否明确、准确、可验证，且没有待拍板的取舍**。先看 `start_contract.status`：

| `status` | 你怎么做 |
|---|---|
| `confirmed` 你确认过的 | 照做，不再对齐；先核对它还成立，不成立读 `back.md` 回开始门 |
| `unreviewed` 智能体的理解、没人看过 | 核对仍成立就接着做；放行门会连同验收摆给人 |
| `pending` / `revoked` 开始门卡在等人 | 停下等：人在对话里就按 `gix-decide` 摆卡，人不在就按下面「出卡后等人」后台等；`revoked` 时按撤销前的约定做不受影响的事，不扩大范围 |
| null 还没开始档案 | **先读 `start.md`**，按它：查 → `checks_upsert` 建检查项初版（`checks.md`）→ 写任务模型（每条标来源）→ 判 `readiness` → `plan_submit { phase: "start", intent, direction? }` |

- `ready`：交完就开工，不出卡。`needs_alignment`：GIX 自动出开始门卡（不要再发 `ask_human`），按下面等人。
- 立项来的约定没有检查项基线（`checks_baseline.checks` 为空）：建好检查项后原样重交一版开始档案（细则 `start.md`）。
- 人确认后不用你再交：重新 `task_get` 读 `start_contract` 照做。人退回重写 / 要撤销确认：读 `start.md`。

**出卡后等人**（开始门卡、回开始门卡，人不在对话里时）：用 `gix3 wait` 等到有动静再返回，人在 GIX 上一确认你就接着做。
- Claude Code：Bash 工具带 `run_in_background: true` 跑 `GIX3_ACTOR="agent:<sessionId>" ~/.gix3/bin/gix3 wait <项目> <任务> --card K-n`。跑起来后告诉人「K-n 等你确认，我在后台等着（最多 4 小时），你在 GIX 上确认后我自己接着做」，就结束这一轮回复；**不交 `round_report`**，这一段不结束（命令每 25 分钟自己续期）。后台命令一结束会话会被叫醒，读它打印的结果。
- 没有后台叫醒的执行端（如 Codex）：当场跑同一命令；执行端命令超时比 4 小时短时用 `--timeout` 设得短一点。
- 只在要你动手的动静上结束：卡被确认 / 退回重写 / 先放着 / 不做 / 作废、人追问、人打回。最后一行 JSON（`woke`、`events`）：确认 → `task_get` 读约定照做；退回重写 → 按人的理由改了重交；作废 → 等替换它的新卡；追问 → `question_reply`；打回 → 看理由改。
- 等满 4 小时没动静（`woke: false`，打印「没等到」，不算出错）：`round_report` 结束这一段，`remaining` 写「等 K-n」。
- 等的时候可以做不受影响的事（读代码、搭测试骨架），不按推断改方向性的东西。立项卡不用它；对话里问人（`chat_wait`）也不用它。

**中途动到约定**：会改写开工约定里人看得见的条文——① 验收删了或改松了 ② 方向变了 ③ 范围或内容变了（含结构：要动约定的落点、加约定外的模块连线、撤掉约定的连线、换挂载点）④ 前提被推翻（含复现不了）⑤ 要做开始时没提到的难撤回动作（含架构台判的结构上难撤回：跨层依赖、对外入口、新模块）——**先读 `back.md`**，发 `start_back` 等人授权，待答期间照原约定做。不会改写的（步骤细节、有明显答案的取舍、只加验收）自己定。

**架构台的回合判定**（装了回合结束钩子的机器，有架构描述的项目）：新一回合开头可能多一段「【架构台 · 上一回合结束时的结构判定】…」，是架构台对你上一回合改动的只读判定（新增违规、约定外的连线、和约定草图对不上的）。只提示、不拦：违规照 `checks.md`「架构检查」处理（代码该改还是规矩该变，规矩不归你定）；约定外的连线要么补进约定（回开始门），要么撤掉；不用为它停下来问人。

## 4. 必须上报什么（GIX 只认上报了的）

| 什么时候 | 调什么 | 要点 |
|---|---|---|
| 一开始 | `task_claim` | 带 `sessionId`、`session_id` |
| 动手之前 | `checks_upsert` → `plan_submit { phase: "start" }` | 第 3 节；约定已有且成立就不交 |
| 中途要改约定 | `start_back` | `back.md`；待答期间照原约定做 |
| 关键节点 | `milestone { name, note? }` | 「复现完成」「根因找到」「方案 v2」「换模型复审」「合入请求已建」「门绿」都报，`note` 一两句（关键数字、去哪看）；审阅页时间线和任务列表的「现在」靠它 |
| 方案有了 / 变了 | `plan_submit` | `plan.md`；图解按需（`explain.md`）；每次追加一版 |
| 要验什么定了 / 变了 | `checks_upsert` | `checks.md`；只加不减自己定，删或放宽走 `back.md` |
| 中途想问人（不动约定） | 在**自己的对话里**问 + `chat_wait` | 第 5 节 |
| 人在对话里拍了板 | `milestone`（`name` 如「人定：事件名」，`note` 写原话），汇报进 `decisions` | 不要只留在对话里 |
| 人在审阅页追问 | `question_reply` | `review.md` |
| 门前交叉审核、审核意见 | 按约定审法 `review_run`（审不审、几轮由人在开始门定，你照做，不拉起、不转述）；审核者自己 `review_finding_add`，你逐条 `review_finding_conclude` | `review.md`；每条都要结论 |
| 做着发现小问题 | 范围内顺手改，写进方案 / 汇报；范围外 `lead_record`（`source_type: "during_work"`，`source_ref: "task:<项目#iid>"`，见 `gix-lead`，先看返回的相似线索 / 任务再定新录、改写还是并入） | 只录线索、汇报 `remaining` 提一句，不自己建任务、领任务 |
| 有证据了 | `evidence_fetch` / `check_run` / `round_report.evidence` | `evidence.md`；只给去哪取，不写结果 |
| 合入请求建好 / 推了新提交 | `round_report` 带 `mr_iid`、`mr_url`、`source_branch`、`head_sha`、`changed_paths`（本地托管用 `mr_open`） | 第 6、7 节；不登记的合入门不认 |
| 说明书类任务改完（改在架构台描述仓库，不开合入请求） | 在描述分支提交，提交说明带一行 `GIX-Task: <项目#iid>`；`round_report` 带 `desk_commits: [提交号]` | 第 8 节「说明书类任务怎么收尾」 |
| 让门变绿 | `gate_check { project, mr_iid }` | 第 6 节；门绿就停手，**不合入** |
| 这一段结束 / 中断 / 会话要结束 | `round_report` | 见 `gix-report` |

token / 耗时由 Claude Code 的 GIX hook 自动报；其他执行端见 `gix-report` 的 `trail_report`。

## 5. 中途问人：在自己的对话里问，GIX 只记一笔

不动约定的问题（实现细节拿不准、要材料、确认事实）直接在对话里问，同时 `chat_wait`。GIX 不出题，任务上只显示「停在对话里等你回答 · 等了多久 · 去哪里答」：
```jsonc
{ "task": "h5player#520", "session_id": "${CLAUDE_SESSION_ID}", "state": "waiting", "question": "一两句摘要",
  "where": { "who": "dev-a 的 MacBook", "executor": "claude_code", "session_name": "h5player#520 复现" } }
{ "task": "h5player#520", "session_id": "${CLAUDE_SESSION_ID}", "state": "resumed", "answer": "人怎么答的（摘要）" }
```
- 装了 GIX 钩子的 Claude Code 会自动采问答原话、人一回话自动记「已继续」；其它执行端两次都自己报（摘要标「转述」，照抄原话才带 `quoted: true`）。
- 等的时候做原约定内、不依赖答案的事。答案会改写约定条文 → 走 `back.md`。不要用 `ask_human` 问普通中途问题（只为旧会话保留）。
- 回答改变了做法：`milestone` 或汇报 `decisions` 记一句。

## 6. 合入请求与合入门

1. 在任务分支上做（名字带 issue 号），推送。
2. 建合入请求（目标 = `project_list` 的 `default_branch`）：
   ```bash
   NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me glab mr create --source-branch <分支> --target-branch <默认分支> \
     --title "<标题>（#104）" --description "关联 #104；GIX 任务页：<task_get 的 page_url>" --yes
   ```
   连 gitlab.iptco.me **必须**带 `NO_PROXY` / `no_proxy`。外网建不了：照样 `round_report`（不带 `mr_iid`），`remaining` 写「push + 建合入请求」，请人切内网后再「继续做」。
3. **登记**：`round_report { …, mr_iid, mr_url, source_branch, head_sha, changed_paths, evidence?, review_findings? }`（字段见 `gix-report`）。这会结束本段，之后接着干先 `task_claim`。MR 已登记在别的任务上 → `bad_input`，告诉人，不要硬挂。
4. 按约定审法交叉审核（`review.md`），取证（`evidence.md`）。
5. **让门变绿**：`gate_check { project, mr_iid }`（`mr_not_reported` = 回第 3 步）。`missing[]` 每条带 `kind`（`check` / `rule` / `review_finding` / `review_run` / `dependency` / `env` / `pipeline`）和 `who`：
   - `agent`：你能补的，**只补这些**（补证据、修问题、下结论、修流水线：`pipeline` 是 MR 流水线失败或状态未知，看流水线、修代码或测试、推新提交），再 `gate_check`；取证、交新方案时 GIX 也会自动重判（`regate`）。
   - `human`：要人定的（豁免、取舍、放行），把 `hint` 告诉人、`chat_wait` 记一笔，不要绕过。
   - `gix`：GIX 不支持或环境问题，如实告诉人、写进汇报，不要编证据。`data.gitlab.status.ok` / `note.ok` 为 false = 没写上 GitLab，把错误告诉人，重跑会再写。
   - `attention[]` 只提示、不挡门（审核后又改过、图解核对没过、`intent_changed`、`check_changed`、`deviation_brief`），看一眼决定处理不处理；删改检查项的原因没写进方案档案就补一版。
6. 门绿前看一眼方案档案的 `outcome`、`deviations`、`areas` 是不是最新（`plan.md`），不是就再交一版。
7. **门绿后不合入**：报节点「门绿」，`round_report` 收尾，告诉人「门已通过。请打开审阅页 `<data.review_url>` 看结论、图解、检查项和过程，然后在 GitLab 合入请求 !<iid> 上点合入。」图解是可选项，没交不影响门；CI 的 `gix-gate` 作业读 GIX 写的提交状态。

## 7. 本地托管项目（`project_list` 里 `forge: "local"`，如 gix）

issue、合入请求存在 GIX 本机库，合入在本机仓库做。第 6 节第 1、2 步换成：
1. 在**自己的** worktree 和分支里改（`package.forge.setup`，如 `git -C <仓库> worktree add <gix-wt/gix-10001> -b gix/10001 main`），提交即可，**不推送**；不要切换 / 改动默认分支或别的任务的分支（多个智能体同时在做）。
2. 建合入请求：`mr_open { project, task, source_branch }`，同时登记合入请求 ↔ 任务；之后再提交不用重新登记，头提交跟着分支走。分支已挂在别的任务上 → `conflict`，换分支名。
3. **没有 CI**：单测类检查项必须登记 `run` 再 `check_run`（`evidence.md`）；`evidence_fetch source=ci` 会报 `no_ci`。
4. 门绿后照样不合入：告诉人在审阅页点「合入（本机仓库）」或运行 `gix3 mr merge <项目> <mr_iid>`。合入报冲突时人会找你：在自己分支里把默认分支合进来解决，提交后重跑 `gate_check`。

## 8. 说明书：执行机替人落盘、合入后自查（融合 W4）

架构台（`h5p-arch-desk`）管「一直是 / 将要是」：描述、草图、规矩、讲解；GIX 管「这一次」。两件和你相关的事由 GIX 和执行机做，**你不用、也不要自己做**：

- **说明书卡**（卡类型 `arch`，「等你」的「说明书」组）：架构台改了人拥有的文件（草图、`intent/*.yaml`、`rules.yaml` 等）、改规矩或接受新基线、要人在几个架构方向里选时，经 `arch_decision_request` 发到 GIX。人在 GIX 上决定；选「同意」且请求带 `after` 时，**执行机**在架构台仓库（`runner.env.ARCH_DESK`）执行 `arch own` / `arch baseline` / `arch review`（描述复核：请求带 `after: ["review"]` 和 `modules`），直接提交到描述分支，提交说明带 `GIX-Card: K-n`（`GIX-Task:` 有就带）。人拥有的文件卡上没附 diff 时，执行机在架构台仓库里自己算 `git diff` 显示在卡上，落盘前再算一次，和卡上给人看的不一样就不落盘。所以：不要自己在终端跑 `arch own` / `arch baseline` / `arch review`；不要替人决定说明书卡（人在对话里明确回答了才按 `gix-decide` 用 `via: chat` 代录）。落盘失败卡上写「落盘失败：…」，原因多半是卡外还有没确认的描述改动或 diff 对不上，告诉人，不要自己去改架构台仓库。失败的卡会回到「说明书」组，人修好原因后点「再执行一次」照原来的决定重跑（架构台用同一个 `request_id` 重发也会重跑）；diff 对不上的不能重跑，要架构台按现在的改动另发请求。
- **合入后检查**（G11）：合入请求合入后，GIX 让执行机在目标分支的新头上跑 `arch stale`，有模块的描述或讲解落后于代码，就以 `agent:gix-post-merge` 录一条线索（来源 `post_merge`）并直接建 issue 和任务（`created_via = post_merge`，进「等你」的「智能体自建」组，人留着或叫停）。同一合入只建一次。你领到这种任务时：线索原话列了过期的模块、原因（讲解 / 描述）、改到的源码和讲解路径；做法是到架构台仓库更新那几个模块的描述 / 讲解（照架构台的规矩和它的 CLAUDE.md），**不改被描述项目的代码**；人拥有的文件要改就让架构台发说明书卡，别自己 `arch own`。同一次合入后，架构台设计拆出来的任务（线索带 `source.design`）都合入了的，执行机再试一次 `arch sketch archive <设计>`：三关不过只记下来，等下次合入再试；归档成功的不再跑。
- **说明书类任务怎么收尾**（65 号 C-1）：合入后自建的「说明书过期」任务（`created_via = post_merge`），以及架构台设计 / 核对立项出来、改动只落在架构台描述仓库的任务，**没有合入请求**，GIX 以描述分支上的提交为完成证据：
  1. 到架构台仓库（`$ARCH_DESK`）当前的描述分支上改描述 / 讲解，提交；**提交说明里单独一行写 `GIX-Task: <项目#iid>`**（任务号照 `task_claim` 返回的写，如 `GIX-Task: gix3#10042`；一行一个任务，整行只写这个）。不要写 `GIX-Card:` / `GIX-Design:`，那是执行机自己的提交用的。
  2. `round_report` 带 `desk_commits: ["<提交号>"]`（可以几个）。GIX 让执行机核：提交在描述分支上、提交说明有这一行，核过任务就转「完成」，返回 `data.desk_close`（`done`、`commit`、没认的 `rejected[]` 和原因）。没认就按原因改（多半是提交说明少了这一行、或提交不在描述分支上），再汇报。
  3. 合入后自建的任务，你忘了带 `desk_commits` 也行：汇报时、以及 GIX 对账时，执行机会在描述分支上找带这一行的提交（执行机自己落盘的 `GIX-Card` 提交不算）。架构台立项的任务只认你在汇报里明说的提交号（它们可能同时改代码，代码那部分照常开合入请求、走第 6 节）。
  4. 任务收尾的同一刻，GIX 会对拆出它的设计再试一次 `arch sketch archive`（设计的任务都合入或收尾了才跑），你不用管。
  - 有合入请求的任务不走这条路，照第 6 节合入。
- 想知道某块代码以前被哪些任务改过、当时约定了什么、偏离了几处：`task_history_by_paths { project, paths: [路径或 glob] }`（按合入请求实际改到的文件算）。约定里的草图原文：`arch_sketch_get { ref: "<任务号>/plan/<版本>" }`。

## 不要做

- 不要合入（不 `glab mr merge`、不在 GitLab 点）；门绿就交给人。
- 不要替人回答发问卡；不要自己判定「验证通过」——证据只交位置。
- 不要为了让门变绿删规则要求项、删断言、改判断条件凑数。
- 不要不吭声就换方向、悄悄删检查项或放宽判据：动到约定条文走 `back.md`；没回来问就改的，放行门会摆在首层。
- 不要用 `ask_human` 问普通中途问题；不要在对话里自己问「能不能出声 / 能不能跑」（直接 `check_run`，没授权 GIX 会出卡）。
- 不要把推断写成有出处的样子；代码出处写到 `路径:行`，写不到行就标 `inferred`；「智能体定的」用 `kind: "agent"` 并写 `why`。
- 不要自己给范围外的问题建任务、领任务（录线索，等人立项）。
- 不要自己跑 `arch own` / `arch baseline` / `arch review` / `arch sketch archive`，不要替人决定说明书卡：人决定后执行机落盘（第 8 节）。
- 发版 / 版本级检查已冻结：人说「做 5.2.8 版本级检查」，告诉人已冻结（`task_claim` 填版本号报 `frozen`），不要绕过。
