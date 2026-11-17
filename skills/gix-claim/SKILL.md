---
name: gix-claim
description: '做 / 继续做一个 GIX 任务（任务 = GitLab issue，编号写 项目#iid）：task_claim 领任务包 → 自己定做法 → 期间按需报节点、发问、交方案档案与图解、增改检查项、记审核意见、取证 → 建合入请求并登记 → 让合入门变绿（不合入，人在 GitLab 点）。用户说「做 media-platform#104」「做 #104」「继续做 #104」「继续做 media-platform#104」「接手 / 开始做 GIX 任务」「有哪些 GIX 任务 / 领一个」「做 5.2.8 版本级检查」时使用。'
version: 4.4.0
---

# gix-claim：领任务包 → 自己做 → 必须上报的都报 → 让门变绿

GIX 只记账和判定，不派活、不规定做法。你领任务包，自己决定怎么做；本技能只写两件事：**GIX 的接口怎么用**、**必须交什么 / 交成什么样**。
工具在 MCP 服务 `gix3`（`mcp__gix3__<工具名>`）；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**

**没有 MCP / 工具调不通时（命令行兜底，L10）**：用 `~/.gix3/bin/gix3 call` 调同一接口、同一入参、同一返回：
`GIX3_ACTOR="agent:<本会话 id>" ~/.gix3/bin/gix3 call <工具名> '<JSON 入参>'`
写操作在服务不可达时自动进离线队列：恢复后任意一次 `gix3 call` 会自动补发，也可 `gix3 queue flush` 手动补发、`gix3 queue list` 看队列。**所有写调用都带 `sessionId` 入参**（lead_record / plan_submit / milestone / round_report / checks_upsert / evidence_fetch 等），记录人才不是「来路不明」。

**每个调用都带 `project`**（项目 key，如 `media-platform`；只有一个项目时也带）。

## 0. 编号与会话号

- **任务 = GitLab issue**，对人一律写 `项目#iid`（如 `media-platform#104`）。`task` 参数可写 `media-platform#104`、`#104`、`104` 或 issue 链接；后三种必须同时带 `project`。卡 `K-n`、线索 `L-n`、检查项 `C1…`、版本级检查 `V1…`。
- 人只说「做 #104」没说项目：`project_list` 看已登记项目，按当前目录的 git 远端（`git remote get-url origin`）对 `gitlab_path` 找；只有一个项目就用它；对不上再在对话里问人一句（这不是发问卡）。
- **会话号**（领取 / 续期 / 释放 / 汇报 / 发问都带）：
  - `sessionId: "${CLAUDE_SESSION_ID}"`——GIX 靠它认「是不是同一个你」；
  - `session_id: "${CLAUDE_SESSION_ID}"`（只在 `task_claim` 带）——Claude Code 的真实会话 id，GIX 据此把 hook 自动上报的 token / 耗时记到这个任务。
  - 上面这串没被替换成真实值（还是字面的 `${…}`）：`session_id` **不带**；`sessionId` 自己生成 `cc-<年月日时分>-<4 位随机>`，本会话一直用它。可选：当前目录只有你一个 Claude Code 会话时，`ls -t ~/.claude/projects/<当前目录把 / 和 . 换成 ->/*.jsonl | head -1` 的文件名（去掉 `.jsonl`）就是会话 id，可以当 `session_id`；拿不准就不带（只是费用记不到这个任务上，在汇报里说明）。

## 1. 领取：`task_claim { project, task, sessionId, session_id }`

- 人没给编号（「有哪些任务 / 领一个」）：`task_list { project }`（或 `mine: true, sessionId`）列 `ref · title · state_label · now · next.text`，**让人挑，不替人挑**。
- 先看新动静（可选）：`updates { project, sessionId }`，发问被回答、门判结果、提醒，和你相关的先告诉人。

| 返回 | 怎么办 |
|---|---|
| 成功 | `data.created = true`：GitLab 上有这个 issue、GIX 刚按它建了任务（不出立项卡）；`resumed = true`：你这会话之前领过，接着做；`expired_previous`：上一段到期作废了 |
| `round_busy` | 别人在做：把领取人和到期时间告诉人，**不要抢** |
| `not_claimable` / `task_closed` | 任务已合入完成 / 不做 / 先放着：把 message 告诉人（改回进行中只有人能做） |
| `not_found` | GitLab 上没有这个 issue（或已关闭）：核对编号；是新想法就走 `gix-lead` 录线索 |
| `port_error` | GitLab 不通（外网 Cloudflare 403 等）：任务还没建时领不了，告诉人切内网；已建的任务照常能领 |
| `need_session_id` | 漏了 `sessionId` |

租约 2 小时：每 30 分钟（`segment.renew_every_minutes`）或做完一大步顺手 `task_renew { project, task, sessionId }`；`round_expired` / `no_active_round` → 重新 `task_claim`（会是新的一段）。干不下去要交给别人：先 `round_report` 写清做到哪；实在交不了才 `task_release { project, task, sessionId, reason }`。

## 2. 任务包 `data.package`（读完再定做法）

| 字段 | 是什么 |
|---|---|
| `issue` | issue 原文（标题、描述、标签、指派人）；`fetched=false` 表示 GitLab 没取到，用库里的标题 |
| `task` | `ref`、类型、事实态 `state_label`、整合结论 / 范围（立项来的才有） |
| `leads` | 来源线索原文 |
| `plan` / `plan_history` | 最新方案档案（正文、影响范围、图解地址、核对结果）与历次版本；没交过为 null |
| `checks` / `missing` | 全部检查项（六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突）/ 合入前还没过的（带 `reason`、`hint`） |
| `rules` | 命中的项目规则（改到哪里、必须有什么检查、什么时候验） |
| `open_review_findings` | 还没下结论的审核意见（每条都要下结论，否则挡门） |
| `asks` | 发过的问与人的回答原话 |
| `milestones` / `mrs` / `dependencies` | 已报的节点、已登记的合入请求、依赖任务（没合入的要留意） |
| `last_segment` | 上一段：`abnormal = true` 表示没正常汇报就断了——先对照分支实际状态核实做到哪，不要假设做完了；`report` 是上一段的汇报 |
| `capabilities` | 项目能用的验证能力摘要（CI / Remote 真机 / 本机冒烟 / 人工）。要用某类验证前 `capabilities { project, name }` 取指南全文，**按指南做** |
| `must_report` | 必须上报什么（同第 3 节） |

## 3. 必须上报什么（GIX 只认上报了的；中间决策、阶段、问答都要完整记在 GIX）

| 什么时候 | 调什么 | 交成什么样 |
|---|---|---|
| 一开始 | `task_claim` | 带 `sessionId`、`session_id`（第 0 节） |
| 做到一个关键节点 | `milestone { project, task, sessionId, name, note? }` | `name` ≤40 字、自己起：如「复现完成」「根因找到」「方案 v2」「换模型复审」「合入请求已建」「门绿」；`note` 一两句（关键数字、去哪看）。**关键节点都报**，审阅页过程时间线和任务列表的「现在」靠它 |
| 方案有了 / 变了 | `plan_submit`（第 4 节） | 正文 + 影响范围 + 图解；可多次，只追加一版。`data.explain_lint.ok = false` 必须改到通过 |
| 要验什么定了 / 变了 | `checks_upsert`（第 5 节） | 随时增改；规则要求项 GIX 自动补、删不掉 |
| 你自己判断必须找人 | `ask_human`（第 6 节） | 只在必须时；其余自己定、写进方案档案和汇报的 `decisions` |
| 人在对话里直接拍了板 / 给了要求 | `milestone`，`name` 如「人定：事件名」，`note` 写人的**原话**；汇报时进 `decisions` | 不要只留在对话里 |
| 门前交叉审核 | `review_run`（第 7 节）：GIX 拉起另一种模型只读审核，最多 2 轮 | 你不拉起、不转述；每条意见都下结论 |
| 有审核意见（人提的 / 换模型审的） | 审核者自己调 `review_finding_add`，执行者再调 `review_finding_conclude` | 审核者身份、提示词、原始输出与每条意见都要留在 GIX；每条都要有结论 |
| 有证据了 | `evidence_fetch` 或 `round_report.evidence`（第 8 节） | 只给「去哪取」，不写结果 |
| 合入请求建好 / 推了新提交 | `round_report` 带 `mr_iid`、`mr_url`、`source_branch`、`head_sha`、`changed_paths`（第 9 节） | 不登记的合入请求合入门不认 |
| 让门变绿 | `gate_check { project, mr_iid }`（第 9 节） | 门绿就停手，告诉人去审阅页 + GitLab；**不合入** |
| 这一段结束 / 要中断 / 会话要结束 | `round_report`（见 `gix-report`） | 做了什么、决策、还剩什么、合入请求、证据位置、审核意见结论 |

token / 耗时由 Claude Code 的 GIX hook 自动报（按 `session_id` 记到任务）；不是 Claude Code 的执行端见 `gix-report` 手动 `trail_report`。

## 4. 方案档案 + 图解：`plan_submit`

```jsonc
{ "project": "media-platform", "task": "media-platform#104",
  "body": "markdown：问题 / 根因或目标 / 改哪里、不改哪里 / 怎么证明",   // 缺陷建议写复现（几次几次、什么环境）和根因（指到代码 文件:行）——只是建议，不是关卡
  "impact_paths": ["media-sdk-kits/packages/media-player/src/timeshift/**"],  // 影响范围 glob；命中项目规则时 GIX 自动补规则要求的检查项（返回 rule_added）
  "summary": "一句话结论（可省，省了取图解第一句）",
  "rejected": [{ "option": "拉长等待时间", "why": "收益 / 代价 / 为什么放弃" }],
  "asks": ["K-3"],                                   // 这一版关联的发问卡（可省）
  "explain_path": "/tmp/media-platform-104.html" }    // 图解：本机 .html 文件绝对路径（≤2MB）；或 explain_html 内联，二选一
```
- 返回 `version`、`explain_url`（人看的地址）、`explain_lint`、`rule_added[]`；任务有开着且门判过的合入请求时还有 `regate`（GIX 按新一版自动重判的门）。
- 方案变了（复现后改判断、审核后改做法、人回答后改方向）就再交一版，旧版留在过程里。

**图解标准**（模板与样例在本技能目录 `explain/`：`TEMPLATE.md`、一屏版 `498.html`、标准版 `505.html`、大版 `501.html`）：
- **一个任务一份图解**：方案和「怎么证明的」合在一起；方案改了就交新一版图解。
- **三种大小**：一屏版 ≤150 字（小改动：一句话 + 一张改前改后图 + 一行怎么证明）；标准版 ≤600 字（默认：问题、根因 / 目标、方案 + 放弃的方案、影响范围矩阵、怎么证明的覆盖图）；大版 = 标准版 + 关键流程时序图（≤750 字，其中关键流程 ≤150）。改动超过 3 个文件或 80 行不能交一屏版；拿不准往大选。
- **正文不用技术名词**：查 `glossary_get { project }`；代码路径、函数名只出现在 `data-ref` 里，正文写大白话。
- **可点引用**：代码位置 `data-ref="code:路径:行"`（或 `路径:起-止`），检查项 `data-ref="check:C1"`；每个检查项都要在「怎么证明的」里可点；数据块 `#gix-explain` 的 `refs`、`checks`、`scope_files` 与页面一致。
- 不写检查项通过与否（审阅页按证据实时显示）；不放按钮表单、不引外部资源。
- 做法：从同篇幅样例复制到本机文件 → 只改 `.wrap` 内容和数据块 → `explain_lint { project, task, explain_path }` 自查到 `ok: true` → `plan_submit`。返回的 `explain_lint.problems[]` 不空（`structure` 结构 / `words` 字数 / `term` 技术名词，带 `use` 改用 / `ref` 引用 / `size_floor` 篇幅太小 / `template`）就改了再交一版，直到通过。合入门会按最新一版 + MR 实际改动重核，没过报「图解」缺项。

## 5. 检查项：`checks_upsert`

```jsonc
{ "project": "media-platform", "task": "#104",
  "checks": [
    { "name": "进出时移各发一条事件", "category": "unit", "needs_red_first": true,
      "criteria": { "text": "判断条件", "tests": ["测试名"] }, "test_draft": "10–20 行：准备 / 操作 / 判断条件" },
    { "name": "iPhone Safari 往回拖 10 秒", "category": "iphone", "required_level": "sealed",
      "criteria": { "text": "5/5 落点 1 秒内出画面", "expect": { "assertions": [ /* 按 Remote 指南 */ ], "min_runs": 5 } } }
  ],
  "remove": ["C4"] }                                  // 删自己加的（作废）；规则要求的删不掉（rule_required）
```
- 带 `code` = 改那一条，不带 = 新增（GIX 分配 C1…）。返回全部检查项与 `rule_added`（GIX 按规则自动补的，`source=rule`：不能删、不能改类别 / 回归场景，判据可改）。
- 类别：`unit` 自动测试 / `local_smoke` 本机冒烟 / `iphone` / `android` / `manual` 人工看 / `regression` 回归场景（带 `scenario_ref`）。
- **真机、本机冒烟、回归场景一律 `required_level: "sealed"`**（只认 Remote / 冒烟报告的原始记录）；`when` 默认 `pre_merge`，合入后验收的写 `post_merge`。
- **判断条件拆成情形 `criteria.cases[]`**（建项时就把「哪种结局被哪个用例证明」写清）：每条 `{ situation: 情形（人话）, expect: 期望, test: 用例名 }`；用例名写法同判据 tests（`<测试文件> › <用例名>`，也认裸用例名）。GIX 建项时就去代码里找用例名，找不到不算对上、只提醒（返回 `cases_unmatched`，先写判据后补测试的正常路径不拦）。
- **可取证预检（建项当场）**：返回 `probes[]` 逐条说这条的证据从哪来（本机替跑 / CI / 真机 / 冒烟报告 / 人确认）、能不能取到；`status: "block"` = 取不到（本地托管没 CI 的单测没登记 run、项目没登记真机能力等），当场把 `hint` 里怎么办做掉或转等人（`ask_human`）；`"warn"` = 能取但要留意。取不到的项靠后补，门判时还是会挡。
- `needs_red_first: true` 的项：GIX 要先看到这条测试**在断言上红过**（推测试 → CI 红 → `evidence_fetch` 取到，GIX 锁测试指纹），再看到修复后绿。之后改测试文件不拦，审阅页会标「测试首次失败后被改过」。
- **执行命令（本机 runner）**：单测 / 本机冒烟项在 CI 上跑不到（MR 流水线不跑这组测试、CI 挂了），或冒烟脚本本来就是本机跑的，就给检查项登记 `run`，之后由 GIX 自己在本机跑、自己出证据：
  ```jsonc
  { "code": "C1", "name": "播放器单测全过", "category": "unit", "criteria": { "text": "web 播放器单测全部通过" },
    "run": { "setup": ["pnpm install --frozen-lockfile --offline"],          // 准备：装依赖 / 构建；失败 = 环境异常
             "commands": ["pnpm --filter <包> test -- --run"],              // 仓库根执行；退出码全 0 = 通过
             "timeout_sec": 900,                                             // 每条命令超时（超时 = 未通过）
             "tap": "out/tests.tap",                                         // 可选：TAP 逐用例报告（node --test / vitest --reporter=tap 的输出重定向成的文件，如 `pnpm test -- --reporter=tap > out/tests.tap`）；junit 同理。跑完 GIX 按它给每条情形单独的通过 / 失败（证据 case_results，任务页接口先就绪）
             "shell_init": "source ~/.nvm/nvm.sh && nvm use 22 >/dev/null",  // 可选：每步前先执行
             "requires": { "bins": ["pnpm"] },                               // 可选：前提（缺 = 环境异常）
             "link": ["<被 git 忽略的缓存目录>"],                            // 可选：从本机工作目录软链进临时工作区
             "test_files": ["<测试文件>"],                                    // 可选：记哈希
             "side_effects": ["会出声"] } }                                  // 有副作用才写：要人同意才跑
  ```
  - 命令按项目真实的跑法写（看 `capabilities` 的指南和仓库脚本），不要为 GIX 改测试脚本或输出格式。临时工作区是 MR 头提交的干净检出，**没有** `node_modules`、构建产物：用 `setup` 现装 / 现建；现建太慢的被忽略缓存（如构建目录）才用 `link`（会记进证据，审阅页看得到）。
  - 只用于 `unit` / `local_smoke`。`run` 存进判据：改命令 = 改检查项，旧证据不再算；增改都进审阅页过程时间线。改检查项时不带 `run` = 去掉命令。
- 规则不要求、你也觉得不用验的改动（如只改文档）可以零检查项；写清原因（图解「怎么证明的」那一行）。

## 6. 发问：`ask_human`（只在你自己判断必须找人时）

判断不了、或判断错了代价大（对外接口命名、要不要改变用户可感知的行为、范围取舍、复现不了要不要按代码推断继续）才问；能自己定的自己定，写进方案档案。
```jsonc
{ "project": "media-platform", "task": "#104", "sessionId": "${CLAUDE_SESSION_ID}",
  "question": "题干（一句话）", "context": "问题背景（人不看代码也能懂）",
  "options": [{ "id": "a", "label": "…" }, { "id": "b", "label": "…" }],
  "suggestion": { "option": "a", "reason": "建议与理由（不预选）" },
  "why_human": "为什么需要人",
  "mode": "blocking",                                  // 或 proceeding
  "explain_path": "/tmp/104-ask.html" }                // 可选：一屏版小图解（≤150 字，结构同一屏版）
```
- **`blocking`**：答之前你停下这件事（可以做别的不受影响的部分）；用在答案会推翻后面的工作、或做错代价大时。
- **`proceeding`**：你先按建议做、人可以改（必须给 `suggestion`）；用在建议大概率被接受、改起来便宜时。人后来选了别的，就按人的改，再报一版方案。
- 返回 `card`（K-n）。人在对话里就按 `gix-decide` 把卡摆给人；人不在：blocking 的先 `round_report` 汇报、结束这一段，等回答（`updates` / `card_get` 看原话）；proceeding 的接着做。

## 7. 审核意见（门前交叉审核，审核者自己落账）

- **门前自动交叉审核（默认做法）**：合入请求建好、自己的检查过了之后、`gate_check` 之前，调 `review_run { project, task, sessionId, wait_seconds: 600 }`（或让人跑 `gix3 review run <项目> <任务>`）。GIX 按你会话的执行记录判你是哪种模型，拉起不同的审核者（Claude 执行→Codex 审，Codex 执行→Opus 审，GLM 执行→Codex 审；项目可用 `review_config` 改，只给人），在合入请求头提交的临时副本里只读审核、只抓阻塞问题；审核者拿 GIX 给这一次专发的令牌连 gix3（身份由令牌证明，只能看任务、记意见、交完成回执），自己记意见、最后交完成回执 `review_done`；结束后 GIX 补原话（任务页显示「GIX 拉起的审核者」）。你不拉起、不转述。
  - 返回 `running` 就用 `review_run_status { project, task, run: "RV-…", wait_seconds }` 等；`failed` / `aborted`（审核者账户不可用、没交完成回执、回执条数和实际记下的对不上等）不算一轮，把 `error` 告诉人，修好再调。
  - 合入门会看交叉审核：还在审、最近一次没审成、上一轮提了意见而你推了修复还没审下一轮，都会报 `review_run` 缺项。
  - 有意见：逐条修、提交、下结论（见下），再调一次 `review_run` 审第 2 轮（GIX 会把上一轮意见和你的结论带给审核者）。**最多 2 轮**：第 2 轮后还有没结论的意见，GIX 出等你卡，按 `gix-decide` 摆给人；第 3 次调会报 `review_round_limit`。两轮用完后方向又改了、代码大改，新代码需要再审时，告诉人：只有人能放行再审一轮（`gix3 review allow <项目> <任务> --reason "…"`），放行后再调 `review_run`；不要自己想办法绕过。
  - 指定审核者用 `reviewer: "codex" | "claude" | "glm"`；不能和你同一种（报 `bad_input`）。
- **手动拉起（兜底：服务拉不起审核者，或人要指定别的审核方式）**：
  - **执行者**先起一个审核会话号 `review-<任务号>-<年月日时分>`（如 `review-10006-202611171530`），写进审核提示词，再拉起审核者。Codex：`"${GIX3_HOME:-$HOME/.gix3}/bin/gix3-codex" exec -s read-only --json -o "<临时目录>/gix-review-<任务号>-<时间>.md" "<提示词>"`（包装命令每次启动从令牌文件读 `GIX3_TOKEN`；输出文件按任务号和时间命名，几轮不会互相覆盖）。
  - **审核者**每次调 gix3 都带 `sessionId: "<提示词里给的审核会话号>"`（GIX 把它记成审核者身份 `agent:<会话号>`）。新开一轮：`review_finding_add { project, task, text, by_kind: "model", by: "<模型名>", reviewer_executor: "codex", prompt: "<提示词原文>", sessionId }`；返回 `batch` 后，同轮后续意见只带 `batch`、`text`、`sessionId`。
  - **执行者**在审核结束后，把 `-o` 文件内容原样用 `review_batch_finalize { project, task, batch, raw_output, sessionId: <执行者自己的> }` 补进这一轮（只补一次，GIX 记下收尾人）。没补原始输出的模型审核批次挡门。
  - 手动拉起的审核者会话号是自报的：任务页写「已登记（审核者自报会话号）」；与本任务任何一段执行会话相同会标「同会话」。同一轮只有那个审核者本人能追加意见，补过原话（收尾）后不能再追加；原话有多条意见时别在第一条就带 `raw_output`，审完再 `review_batch_finalize`。
  - 本机 `~/.local/bin/codex` 太旧时 ChatGPT 账户会报「model is not supported when using Codex with a ChatGPT account」：改用 ChatGPT 桌面端自带的 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`，或升级命令行。
- 执行者逐条调用 `review_finding_conclude { project, finding, conclusion: fixed（带 fix_commit）| wont_fix（带 detail 理由）| out_of_scope（带 lead，或不带由 GIX 自动录线索）}`。`round_report.review_findings` 只收人提的意见，以及已有意见（原文一致）的结论；新的模型意见会被拒收。查看原始提示词和输出用 `review_batch_get { project, task, batch }`。
- 报节点「换模型复审」，`note` 写谁审、几条、怎么处理的。没结论的意见挡门。

## 8. 证据与取证

GIX 只认它自己读到的原始记录；你写「通过 / 5/5」不算数。
- **先看能力指南**：`capabilities { project, kind: "ci" | "remote" | "local_smoke" | "human" }` 取全文，按指南跑（怎么构建、怎么跑、报告在哪），技能里不写死。
- CI：`evidence_fetch { project, task, source: "ci", mr_iid }`（或 `pipeline_id` / `job_id`，可加 `check`）。返回 `evidence_not_ready` = 流水线还没跑完，过一会再取。
- 真机（Remote）：走 `gix-verify`（先 `verify_register` 登记，再按 Remote 指南跑，跑完交登记号 + runId）。
- 本机冒烟：按本机冒烟指南出报告（GIX 只认 `l3-report/v1` 报告，报告里的构建提交必须等于 MR 头提交；L2 / 自己拼的结果只算自述），然后 `evidence_fetch { project, task, source: "local_smoke", check: "C6", path: "<报告绝对路径>" }`，或汇报里写 `"smoke:C6:<报告绝对路径>"`。
- **本机 runner**（检查项登记了 `run`）：建好 MR 并 `round_report` 登记后，`check_run { project, task, check: "C1" }`（可加 `mr_iid`）。你不传命令、不交结果：GIX 取 MR 头提交，在本机仓库建临时干净 git worktree（不动你的工作目录），按登记的命令跑、记退出码和完整输出，自己写证据。默认立即返回执行号 `RUN-…`（后台在跑），用 `check_run_status { project, task, run: "RUN-…", wait_seconds: 120 }` 等结果（没跑完就再等一次），也可以 `check_run` 时直接带 `wait_seconds`（≤120 为宜）。
  - 判定：退出码全 0 = 通过；非 0 或超时 = 未通过；缺命令 / 缺环境 / 准备步骤失败 = 环境异常（不算未通过，修好环境或命令后重跑）。失败也留证据；推新提交后要在新头提交上重跑。
  - 证据级别「本机 runner」，低于 CI：同一提交上 CI 有结论（通过 / 未通过）时以 CI 为准；CI 没跑这组测试（证据不完整）时用 runner 的结论。
  - 标了 `side_effects`（如会出声）：你调 `check_run` 会返回 `awaiting_consent` 和一张发问卡 `K-n`，**不会跑**。按 `gix-decide` 把卡摆给人；人选「同意，现在跑」后，你再调一次同样的 `check_run` 才开跑（一次同意只跑一次）。人选不同意 → `declined`。人也可以自己在终端跑 `gix3 run <项目> <任务> <检查项>`（人自己跑 = 同意）。
  - GitLab 不通（403 / 外网）时，`check_run` 和 `gate_check` 会退回 GIX 记下的头提交（上次门判核对过的，没有就用 `round_report` 登记的 `head_sha`），要求这个提交在本机仓库里；结果标「头提交未经 GitLab 实时核对」，把这句告诉人，GitLab 恢复后重跑 `gate_check` 核对。所以 `round_report` 要带准 `head_sha`。
  - 返回 `no_run_spec` = 检查项没登记命令；`runner_busy` = 这条正在跑，等它；项目没登记本机仓库时告诉人用 `gix3.sh project add` 补上。
- 人工看：人在对话里明确说了结论 → `evidence_fetch { project, task, source: "manual", check, outcome: "pass" | "fail", quote: "人的原话", commit: "<MR 头提交>" }` 代登记；人没说就让人在审阅页确认。
- 看判定：`check_status { project, task, check?, mr_iid? }`，用 GIX 的原话告诉人，不要自己总结成「修好了」。
- 不要拿旧提交、旧包上的结果当新版本的证据；推了新提交，单测 / 冒烟 / 真机要在新头提交（新包）上重取（本机 runner 重新 `check_run`）。

## 9. 合入请求与合入门

1. 在任务分支上做（名字带 issue 号，如 `feat/104-timeshift-events`），推送。
2. 建合入请求（目标分支 = 项目默认分支，`project_list` 的 `default_branch`，如 media-platform 是 `release/0.0.1`）：
   ```bash
   NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me glab mr create --source-branch <分支> --target-branch <默认分支> \
     --title "<标题>（#104）" --description "关联 #104；GIX 任务页：<task_get 的 page_url>" --yes
   ```
   连 gitlab.iptco.me **必须**带 `NO_PROXY` / `no_proxy`（否则走本机代理被 Cloudflare 403）。外网建不了：照样 `round_report`（不带 `mr_iid`），`remaining` 写「push + 建合入请求」，告诉人切内网后再「继续做 #104」。
3. **登记**：`round_report { project, task, sessionId, done, mr_iid, mr_url, source_branch, head_sha, changed_paths, evidence?, review_findings? }`（字段见 `gix-report`）。这会结束本段；之后还要接着改代码 / 补证据，先 `task_claim` 再干。MR 已登记在别的任务上 → `bad_input`，告诉人（只有人能改挂），不要硬挂。
4. **让门变绿**：`gate_check { project, mr_iid }`（`mr_not_reported` = 还没登记，回第 3 步）。返回 `result`、`missing[]`（`kind`：`check` 检查项 / `rule` 规则要求 / `review_finding` 没结论的意见 / `dependency` 依赖没合 / `env` 环境异常 / `explain` 图解没交或核对没过），每条带 `hint`。照着补（补证据、修问题、交新一版图解），再 `gate_check`；`evidence_fetch` 取到新证据、`plan_submit` 交新一版时 GIX 也会自动重判（返回 `regate`）。GIX 判完会写 MR 头提交的提交状态 `gix/gate` 和一条 MR 备注（`data.gitlab.status.ok` / `data.gitlab.note.ok` 为 false 表示没写上 GitLab，`next.text` 会说清，把错误告诉人，重跑 `gate_check` 会再写）。
5. **门绿后不合入**：报节点「门绿」，`round_report` 收尾，告诉人：「门已通过。请打开审阅页 `<data.review_url>` 看结论、图解、检查项和过程，然后在 GitLab 合入请求 !<iid> 上点合入。」合入由人在 GitLab 点；CI 的 `gix-gate` 作业读 GIX 写的提交状态。

### 本地托管项目（`project_list` 里 `forge: "local"`，如 gix）

不连内网也能走完：issue、合入请求存在 GIX 本机库，合入在本机仓库做。任务包 `package.forge` 给了分支、worktree 和规矩，照做，第 1、2 步换成：

1. 在**自己的** worktree 和分支里改（`package.forge.setup`，如 `git -C <仓库> worktree add <gix-wt/gix-10001> -b gix/10001 main`），提交即可，**不推送**。不要切换 / 改动默认分支或别的任务的分支——多个智能体同时在做同一项目的不同任务。
2. 建合入请求：`mr_open { project, task, source_branch }`，它同时登记合入请求 ↔ 任务（不用再带 `mr_iid` 汇报）；之后再提交不用重新登记，头提交跟着分支走。分支已挂在别的任务上 → `conflict`，换分支名。
3. **没有 CI**：单测类检查项必须登记 `run`（命令同 CI 里跑的），再 `check_run`；`evidence_fetch source=ci` 会报 `no_ci`。
4. 门绿后照样不合入：告诉人在审阅页点「合入（本机仓库）」或运行 `gix3 mr merge <项目> <mr_iid>`（`next.text` 里有）。合入报冲突时，人会找你：在自己分支里把默认分支合进来解决冲突，提交后重跑 `gate_check`。

## 10. 实战经验（建议，不是关卡）

- **复现不了**（没设备、桌面复现不出、偶发）：这通常值得 `ask_human`（blocking），两个选项摆给人：A 先加观测、等再出现（`round_report` 写清加了哪些观测、等哪些信号，结束这一段，任务留在进行中）；B 人同意按代码推断继续——方案正文根因段以「【代码推断，未经真机证实】」开头，并把真机复现写成检查项（`category: "iphone"` 等、`needs_red_first: true`、`required_level: "sealed"`），合入前用真机证明。
- **查来源**（可选）：找到根因位置后 `trace { project, task, file, line }`，GIX 返回 提交 → 合入请求 → 当时的任务 → 当时的检查项；是漏网就 `attribution_propose { project, task, trace_id, category, note, scenario?, rule? }` 给归类建议（前两类会出审批卡等人批改规则）。`trace` 报 `port_error`（GitLab 不通）时本机手查：
  ```bash
  git blame -L <行>,<行> -- <文件>
  git log -1 --format='%H %an %ad %s' <提交>      # 提交说明里通常带 !MR 号 / issue 号
  git log --oneline --follow -- <文件> | head -20
  ```
  结果用 `milestone { name: "查来源（本机手查）", note: "trace 报 port_error，改用 git blame：提交 <短号> <标题> → !244（提交说明里的，未经 GitLab 核实）" }` 记下；手查结果不调 `attribution_propose`，在汇报里说明。
- **本机冒烟的包要对上头提交**：用 MR 当前头提交构建；推了新提交要重新构建、重跑。

## 11. 版本级检查（「做 5.2.8 版本级检查」）

`task_claim { project, task: "5.2.8", sessionId }`（`task` 填版本号），任务包里有 `version_checks`（回归场景全集 `V1…` + 发版冒烟），证据都绑候选包指纹：真机项先 `verify_register { project, release: "5.2.8", check: "V1", package_fingerprint: <候选包>, commit }` 再按 Remote 指南跑（见 `gix-verify`）；冒烟交 `smoke:V4:<报告路径>`；`round_report { project, task: "5.2.8", sessionId, done, evidence }` 汇报，`release_status { project, version }` 看还剩什么。回归场景定义要改（`scenario_upsert` / `scenario_retire`）只会出审批卡等人批。

## 不要做

- 不要合入（不 `glab mr merge`、不在 GitLab 点合入）；门绿就交给人。
- 不要替人回答发问卡；不要自己判定「验证通过」——证据只交位置。
- 不要为了让门变绿删规则要求项、删断言、改判断条件凑数。
