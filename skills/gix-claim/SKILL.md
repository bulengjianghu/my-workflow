---
name: gix-claim
description: 领取 GIX 任务的一轮并按接手资料干活——方案轮写方案、图解和验证设计；实现 / 修复轮先推测试再推修复；缺陷先复现、找根因、查来源；领取后定期续期。用户说「领取 GIX 任务 R-n / B-n」「接手 / 开始做 / 继续做 GIX 任务」「有哪些 GIX 任务 / 领一个」「做 5.2.8 版本级检查」时使用。
version: 3.0.4
---

# gix-claim：领取一轮，按 handoff 干活

GIX 只记账和判定，不派活。你领一轮 → 干 → 每轮结束用 `gix-report` 汇报。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**
**每个调用都带 `project`**（项目 key，如 `h5player`；只有一个项目时也带，多项目时漏了会报错）。领取 / 续期 / 释放 / 汇报都带 **`sessionId: "${CLAUDE_SESSION_ID}"`**（MCP 拿不到会话号，靠它认是不是同一个你）。如果上面这串没被替换成真实的会话号，自己生成一个 `cc-<年月日时分>-<4 位随机>`，本会话内一直用它。

## 0. 先看新动静

`updates { project, sessionId }`：卡被确认 / 驳回、证据取到、提醒。有和你相关的先告诉人。

## 1. 确定领哪个

- 人给了编号：直接领。
- 没给：`task_list { project }`（或 `mine: true, sessionId`）列出 `code · title · phase · next.text`，让人挑，**不替人挑**。

## 2. 领取：`task_claim { project, task, sessionId }`

| 返回 | 怎么办 |
|---|---|
| 成功 | 读 `data.handoff`（下一节）；`resumed: true` = 你这会话之前领过，接着做 |
| `awaiting_card` | 在等人确认某张卡。人在对话里 → 按 `gix-decide` 摆卡；否则把 hint 告诉人，结束 |
| `round_busy` | 别人在做，告诉人领取人和到期时间，**不要抢** |
| `not_claimable` | 不在智能体干活的阶段（等证据 / 已完成 / 立项格没「要改」），把 message 告诉人。合入门不过、合入失败时任务还在「审核与验证」（或旧数据停在「合入」但 MR 没合）——这些都能领返工轮 |
| `need_session_id` | 你漏了 sessionId |

## 3. 读 handoff（按这个顺序）

1. `last_round.abnormal = true`：上一轮没正常汇报。先对照分支实际状态核实做到哪，不要假设做完了。
2. `goal`、`task.scope`（做 / 不做）、`task.issues`。
3. `plan`（锁定的方案正文与图解）、`verify_design`、`checks`（检查项：判据、测试草稿、是否要改前红、要求级别）。
4. `rules`（命中的项目规则）与 `missing_by_rule`（规则要求但缺的，必须补或说明）。
5. `decisions`（人拍过的卡与原话）、`last_round.report.remaining`、`open_review_findings`（返工要逐条处理）、`dependencies`（没合入的依赖）、`defect_steps`。
6. `todo`：这一轮要做的事，照做。

## 4. 续期

`round.expires_at` 前汇报，或每 `renew_every_minutes`（30）分钟 `task_renew { project, task, sessionId }`；做完一大步（跑完测试、推了提交）顺手续一次。`round_expired` → 停手，告诉人，要继续就重新领（会是新一轮）。干不下去 → 先 `gix-report` 汇报进度；实在交不了汇报才 `task_release { project, task, sessionId, reason }`。

## 5. 方案轮（`round.kind = plan`）

**缺陷先做这三步**（没根因 `plan_submit` 会报 `need_root_cause`）：
1. 复现：`defect_update { project, task, update: { step: "reproduce", criteria: "什么算复现", result: "如 切后台 20 秒 ×10 → 7 次卡住", scenario: "设备 / 系统 / 浏览器 / 步骤", evidence_ref?: "Remote runId 或报告路径" } }`。真机复现走 `gix-verify` 的驱动方法。
   **复现不了（没设备、桌面复现不出、偶发）只有两条路，先把两条摆给人选，不要自己定：**
   - **A 等观测**：`defect_update { project, task, update: { step: "observing", reason: "缺什么（如 手上没 iPhone）", observation: "加了哪些观测、等哪几个信号" } }`，然后 `gix-report` 汇报、**结束本轮**；任务显示「观测中」，等下次出现再领。
   - **B 人同意按代码推断继续**：先照实记 `observing`（同 A），再记根因，`summary` **必须以「【代码推断，未经真机证实】」开头**，接着查来源、写方案；验证设计里把真机复现写成要求改前红的真机检查项（`category: "iphone"` 等、`needs_red_first: true`、`required_level: "sealed"`），合入前用真机证明。人没明确同意就走 A。
2. 根因：`{ step: "root_cause", summary: "一句话", location: "file:line", detail? }`。
3. 查来源：调 `trace { project, task, file, line }`（GIX 返回 提交 → 合入请求 → 当时的任务 → 当时的检查项），再按结果 `attribution_propose { project, … }` 给归类建议。
   **`trace` 不可用（没有这个工具，或报 `port_error`——外网 / GitLab 不通）**：退回本机手查——
   ```bash
   git blame -L <行>,<行> -- <文件>            # 找引入这行的提交
   git log -1 --format='%H %an %ad %s' <提交>  # 提交说明里通常带 !MR 号 / 任务号
   git log --oneline --follow -- <文件> | head -20
   ```
   用 `defect_update { project, task, update: { step: "trace_source", summary: "【本机手查】trace 报 port_error，改用 git blame / git log：…", chain: ["提交 <短号> <标题>", "!244（提交说明里的，未经 GitLab 核实）", "R-12（如能对上）"] } }` 记下；对不上合入请求 / 任务的写「待查」。手查结果不调 `attribution_propose`，在汇报里说明原因。

**写方案：`plan_submit`**
```jsonc
{ "project": "h5player", "task": "B-1",
  "body": "markdown：根因 / 改哪里不改哪里 / 放弃的方案（收益、代价、为什么放弃）",
  "impact_paths": ["src/fhls/foreground*"],          // 影响范围 glob；命中更高档规则时档位自动上调
  "explain_path": "/tmp/B-1-plan.html",               // 图解先写到本机文件，传绝对路径（推荐）；或 explain_html 内联，二选一。小档可省
  "questions": [{ "id": "q1", "text": "…", "options": [{ "id": "a", "label": "…" }], "suggestion": { "option": "a", "reason": "…" } }] }
```

**写验证设计：`verify_submit`**（大档等方案卡确认后；中档紧接方案；小档直接写）
```jsonc
{ "project": "h5player", "task": "B-1", "explain_path": "/tmp/B-1-verify.html", "questions": [],
  "checks": [
    { "name": "回前台后画面在走", "category": "unit", "needs_red_first": true,
      "criteria": { "text": "判据", "tests": ["测试名"] }, "test_draft": "10–20 行：准备 / 操作 / 判断条件" },
    { "name": "iPhone 切后台 20 秒 ×5", "category": "iphone", "required_level": "sealed",
      "criteria": { "text": "5/5 回前台 3 秒内画面在走",
                    "expect": { "assertions": [ /* Remote 断言，见 gix-verify */ ], "min_runs": 5 } },
      "test_draft": "场景脚本草稿" },
    { "name": "↺B-07 长暂停恢复", "category": "regression", "scenario_ref": "B-07", "required_level": "sealed", "criteria": { "text": "…" } }
  ] }
```
- 六类：`unit` 单测 / `local_smoke` 本机冒烟 / `iphone` / `android` / `manual` 人工看 / `regression` 回归场景。
- **真机、本机冒烟、回归场景一律 `required_level: "sealed"`**（不写默认「独立」，这几类证据永远不算数）；单测、人工看用默认。
- 何时验 `when`：默认 `pre_merge` 合入前；规则写合入后验收的填 `post_merge`。
- 改了上一版的检查项要带原 `code`（C1…）；新增的不带。
- 返回 `missing_by_rule` 不空 → 补上对应类别的检查项重新 `verify_submit`；确实做不到的写进验证图解「没覆盖什么」并在汇报里说明。

**图解**：**默认从 `explain/short.html`（本技能目录下，精简模板，方案 / 验证共用）复制**到本机文件（如 `/tmp/B-1-plan.html`），按注释填空、删掉用不上的节，再把**文件绝对路径**传给 `explain_path`（GIX 读取、存档、返回 `explain_sha256`；只认 `.html` 普通文件、≤ 2MB）。不要把整段 HTML 塞进入参。要点：先列拍板问题和建议；问题 / 根因 / 方案 / 影响范围用图说；写放弃的方案；大档加关键流程时序图；正文不用技术名词。截图自查可选，不是必做。返回的 `explain_url` 就是人看的地址。
大档、或人要更完整的图解时，才照 `explain/TEMPLATE.md` 用完整样例（`R-41-plan.html`；验证图解从 `R-43-verify.html` 复制、只改 `#gix-verify` 的 JSON 和 SVG）。

**开工后改方案**：任务已在实现 / 审核与验证格时再 `plan_submit`，任何档位（含小档、极小档）都会出「方案有改动」卡、任务回方案格，不再自动锁定；人驳回改动 = 保持原方案、回原阶段。改动卡被人「要改」后再交新版本，仍出改动卡、回的还是改动前那一格（通常是实现），直到人确认或驳回。

**升档**：合入门报缺项 `tier`（MR 实际改动命中更高档规则）→ `plan_submit` 把改动路径写进 `impact_paths`，GIX 自动升档出卡；极小档任务已登记 MR 时，`verify_submit` 也会按 MR 改动升档、出卡，不再自动锁定。升档后合入门报 `verify_design`（`auto_locked`）→ 重交 `verify_submit` 等人确认验证卡。

**出卡后**：返回 `card` 不空 → 按 `gix-decide` 摆卡请人确认。大档方案卡确认后**同一轮**接着写验证设计。全部确认（或人不在、要等）→ `gix-report` 汇报，结束本轮。

## 6. 实现 / 修复 / 返工轮（`round.kind = implement | fix | rework`）

1. 在任务分支上（没有就新建，名字带任务号，如 `fix/b-1-foreground`）。
2. **先推测试**：照检查项的测试草稿写正式测试，确认它**红在判断条件上**（断言失败，不是编译 / 环境错），提交并推送、建合入请求（草稿状态也行）。等这条流水线跑完，**马上** `evidence_fetch { project, task, source: "ci", mr_iid }`：GIX 看到第一次断言红才锁定测试指纹、记下改前红（要求改前红的检查项缺这条记录 = 证据不完整）。返回 `evidence_not_ready` = 流水线还没跑起来，等一会再取。之后再改这个测试文件会出「测试有改动」卡。
3. **再推修复**，CI 绿。
4. 真机 / 回归场景项走 `gix-verify`（先登记再跑，跑完交作业号）。本机冒烟（`local_smoke`）项见下面「本机冒烟（L3）」。
5. 外网建不了合入请求：照样 `gix-report` 汇报（不带 `mr_iid`），把「push + 建合入请求」写进 `remaining`。GIX 会在 `next` 里写「本轮还缺：合入请求 / 证据位置」，下一轮仍是实现 / 修复的继续（不是返工）；切内网建好 MR 后重新领取再汇报。
6. 返工轮：先逐条处理 `open_review_findings`（改了 / 不改 + 理由 / 范围外记成线索），汇报时带结论。
7. 审核：要求换模型审核时，用**不同模型的独立子代理或新会话**审（见 `gix-report`「审核意见」）；本会话自己审的意见 `by` 记 `self`。
8. `gix-report` 汇报（带 `mr_iid`、头提交、证据位置），任务进「审核与验证」。合入走 `gix-merge`。

### 本机冒烟（L3）怎么出证据

GIX 只认 `l3-report/v1` 报告（L2 Playwright 冒烟、自己拼的结果行都只算自述，不算数）。以 h5player 为例：
1. 用 **MR 头提交** 构建交付包（报告里的 `sdk.sdkCommit` 必须等于 MR 头提交，否则「证据不完整」）。
2. 跑 L3 并落报告：`node scripts/l3-collect.mjs --run --out-dir <仓内相对目录，如 .runs/l3>`（已有结果用 `--from <文件>`），它写出 `<out-dir>/l3-record-<runId>-<时间>.json` 并打印 sha256。一次性工作树里跑时用 `SMOKE_MEDIA_SERVER_BIN` 指定 media-server，别动主仓。
3. 包指纹 = `buildHash`：报告 `sdk.artifacts[]` 按 path 排序，每行 `path:sha256`，换行连接后取 sha256（64 位十六进制）——GIX 读报告时自己算，你不用填；要核对就和交付 manifest 的 `buildHash` 比。L3 冒烟可以不 `verify_register`，GIX 按报告里的 `sdkCommit` = 头提交认包。
4. 判据里列的用例（`criteria.tests`）都要在报告里且 `passed`；没列就按报告全部用例判。
5. 汇报 `evidence` 写 `"smoke:<检查项>:<报告绝对路径>"`，如 `"smoke:C6:/Users/me/h5player/.runs/l3/l3-record-run-1-20261116.json"`；或当场 `evidence_fetch { project, task, source: "local_smoke", check: "C6", path }`。

## 7. 版本级检查轮（`round.kind = release_check`）

`task_claim { project, task: "5.2.8", sessionId }`（`task` 填版本号）。按 handoff 的 `version_checks` 跑回归场景全集与发版冒烟，全部绑定候选包指纹：
1. 真机回归场景（`V1..`，判据 = 回归场景定义）：**先** `verify_register { project, release: "5.2.8", check: "V1", package_fingerprint: <候选包>, commit }`，再按 `gix-verify` 第 3 节驱动 Remote，跑完交登记号 + runId（见 `gix-verify` 第 4b 节）。不登记直接取会被拒；断言只能在场景定义之上加。
2. 发版冒烟（本机 L3）：报告路径 `smoke:V4:<路径>`。
3. `round_report { project, task: "5.2.8", sessionId, done, evidence: [...] }` 汇报，GIX 当场取证；`release_status` 看还剩什么。
回归场景定义本身要改（`scenario_upsert` / `scenario_retire`）：你调用只会出审批卡等人批，不会直接生效。

## 不要做

- 不要替人确认卡；不要自己判定「验证通过」——证据只交位置，GIX 自己取。
- 不要在等卡时开工写代码；方案没锁不要改实现。
- 不要拿旧提交 / 旧包上的结果当新版本的证据。
