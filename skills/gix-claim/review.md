# gix-claim · 交叉审核、审核意见、回答人的追问

建好合入请求、要审之前，有审核意见要下结论，或人在审阅页追问时读这里。

## 交叉审核：按开工约定里的审法审

**怎么审由人在开始门定**（gix#10016）：开始门卡上有一块「怎么审」——审不审、审几轮、每轮用哪种审核者、什么模型和推理强度、一段给审核者的提示。GIX 先预填：项目设了默认审法（人在规则页「默认审法」里配）就用项目默认，没设就用 GIX 按改动风险算的建议（只改文档 → 免审；有代码改动 → 标准：默认审核者两轮；碰到数据库表 / 接口定义 / 技能、约定里写了难撤回动作、或去掉测试后改动超过约 800 行 → 加强：两轮、第一轮最高推理强度），两者不一致时卡上都显示。人确认后，审法进开工约定（`start_contract.review`，一句话在 `review_text`），**人的选择压过你的判断**。

- **先看约定**：`start_contract.review`：`mode: "skip"` = 免审、人自己把关；`mode: "review"` = 要审，`rounds` 每轮一行（`reviewer` / `model` / `effort`，空 = 默认），`note` 是人给审核者的提示（任务包里没带 `note` 时用 `task_get` 看）；`by` 是谁配的（`human` 你配的 / `project` 项目默认 / `gix` GIX 建议）。`review` 为 null 的是这个功能之前的旧任务，按下面「旧任务」办。
- **约定定了免审**：不调 `review_run`（调了报 `review_skipped`，GIX 不拉起）。合入门不报审核缺项，放行门写「你在开始门选了免审、自己把关」。你自己做完检查就去 `gate_check`。
- **约定定了要审**：合入请求建好、自己的检查过了之后、`gate_check` 之前，调 `review_run { project, task, sessionId, wait_seconds: 50 }`（或让人跑 `gix3 review run <项目> <任务>`）。**不带 `reviewer`**：GIX 第 n 轮按约定第 n 行的审核者、模型、推理强度拉起（那一行没写审核者时按你是哪种模型选另一种），提示词自动拼上人写的提示和开工约定里的重点（难撤回动作、你定的取舍、选定的方向）。约定确认过、那一轮写了审核者时，你带别的 `reviewer` 会被拒；`review_skip` 也会被拒。审核者在合入请求头提交的临时副本里只读审核、只抓阻塞问题，自己记意见、交完成回执；你不拉起、不转述，也不用补审核者的原始输出。每次审核记下谁配的、第几轮、模型、推理强度，任务页和放行门看得到。
- **轮数是上限提示，停不停看收敛**（gix#10023）：审核者每条意见带严重度（严重 / 高 / 中 / 低）、类别、文件、是否本任务范围、是否修复引起的回归。每次审完 GIX 判停，结论在 `review_run` / `review_run_status` 返回的 `converged`、`converge_text` 和 `next` 里：
  - **收敛**（这一次没有「高 / 严重」、也没有修复引起的回归）：明说「不必再审」，**不要再调下一轮**；这一次没结论的中低意见 GIX 已自动录成线索、这一轮不修（`converge.leads`）。
  - **没收敛**：只修挡门的几条（中低的也要下结论：顺手修、不改或范围外），修完再调 `review_run`。第 2 轮起审核者只看上一次审过的提交 → 头提交这段改动（即你的修复）。人设 N 轮，超了只提示、不拦。
  - **同一文件同一类挡门意见连续两次出现**：GIX 判为设计问题，`next.waiting_on: "human"`，合入门上一条归人的缺项（`state: "repeat"`）。把情况告诉人：人要改做法你就回开始门（`back.md`）；人决定接着修会放行再审一轮（`review_allow`），缺项消失。不要自己接着往下审。
  - **收敛之后你又提交了修复**（哪怕一行）：合入门缺「修复还没复核」（`state: "recheck"`，归你）。再调一次 `review_run`，GIX 只拉起看这段修复的收尾复核（`kind: "recheck"`，不算轮数）；复核又出挡门意见就按普通一轮接着走。
- **要改审法**（多审 / 少审 / 免掉 / 换模型）：和改其他约定一样回开始门——`start_back`，在选项上带 `review: { mode, rounds, note }`，人授权后约定里的审法换成那份（`back.md`）。不要自己绕开约定里的审法。
- **旧任务**（`start_contract.review` 为 null）：照这个功能之前的规则——常规任务都审（`review_run`，GIX 按你是哪种模型选另一种，可带 `reviewer` 指定，不能和你同一种）；只改文档、注释、文案、配置说明、**没有代码改动**的很简单任务可以 `review_skip { task, sessionId, reason }` 免掉，理由写清改了哪些、没动哪些，放行门写「智能体判断任务很简单，免了」。
  - 返回 `running` 就用 `review_run_status { project, task, run: "RV-…", wait_seconds: 50 }` 等（MCP 上最多 50 秒，没审完就再调一次；审一轮常要几分钟，也可以后台跑 `gix3 call review_run_status …` 轮询）；`failed` / `aborted` 不算一轮，把 `error` 告诉人（按 `class` 办：`transient` 过一会再调，其余找人）。
  - **什么不算交叉审核**：你自己审、你起的子智能体审、同一会话里换个提示词审——都不算「换模型审核」。这类自查发现的问题直接改，不当审核意见记。
  - 有意见：按上面「停不停看收敛」办：逐条修、提交、下结论（见下）；GIX 会把之前的意见和你的结论带给下一次审核者。没收敛时修完的头提交在最近一次审核之后有改动，门只在 `attention` 里提示；收敛后再改就是缺项（要补收尾复核）。审了几轮还收不拢，按 `next` 交人定，不要无限循环，也不要绕过。
  - 审核者起不来（`failed`）：`error` 里是真实原因（codex 的失败事件，如「额度用完」），环境问题会写「换审核者或补额度」并列出能换的审核者；把这句原样告诉人，由人定换审核者（回开始门改审法）、补额度后重审，或 `review_waive`。
  - 合入门只在两种情形报 `review_run` 缺项：还在审（`who: "agent"`，等它审完）；最近一次没审成（`who: "human"`，人定修好环境重审，或人用 `review_waive` 决定这次不审）。
- **手动兜底**（服务拉不起审核者，或人要指定别的审核方式）：起审核会话号 `review-<任务号>-<年月日时分>` 写进提示词，再拉起另一种模型的审核者（Codex：`"${GIX3_HOME:-$HOME/.gix3}/bin/gix3-codex" exec -s read-only --json "<提示词>"`）。审核者每次调 gix3 都带 `sessionId: "<审核会话号>"`，新开一轮 `review_finding_add { project, task, text, by_kind: "model", by: "<模型名>", severity, category, file, reviewer_executor: "codex", prompt: "<提示词原文>", sessionId }`（标签手动兜底时不强制，没带的判停按「高」算），返回 `batch` 后同轮每条后续意见都调 `review_finding_add { project, task, by_kind: "model", by: "<模型名>", text, batch: "<第一条返回的 batch>", sessionId }`（`project`、`task`、`by_kind` 必填，少了报 `bad_input`；后续意见不再带 `reviewer_executor` / `prompt`）。手动拉起的审核者身份是自报的，任务页会标出来。本机 `~/.local/bin/codex` 太旧报「model is not supported when using Codex with a ChatGPT account」时，改用 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`。
- **每条意见都下结论**：执行者逐条 `review_finding_conclude { project, finding, conclusion: fixed（带 fix_commit）| wont_fix（带 detail 理由）| out_of_scope（带 lead，或不带由 GIX 自动录线索）}`。`fix_commit` 填推到合入请求分支上的真提交号（`git rev-parse HEAD`，不要占位串；并行发调用时先拿到提交号再下结论），GIX 核不到就拒。结论下错了，合入前可以再调一次改正（只能改一次）。`round_report.review_findings` 只收人提的意见，以及已有意见（原文一致）的结论；新的模型意见会被拒收。没结论的意见挡门。
- 报节点「换模型复审」，`note` 写谁审、几条、怎么处理的。
- 审核修过有分量的问题（并发、丢数据、权限、对外行为）：收尾的 `round_report` 带 `review_risk` 一句人话（什么类的问题、会造成什么、怎么收的），进审阅页顶部「能信吗」。审核过程不写进方案的 `outcome`。

## 回答人的追问：`question_reply`

人在审阅页看不懂某条主张，会在旁边写追问（编号 `Q-n`，可以锚在一条主张上：`anchor: { kind: "check" | "plan" | "intent" | "deviation" | "file", ref }`，如检查项 `C2`、方案版本 `2`）。去哪看：
- `updates { project, sessionId }` 的 `questions`：**你正领着的任务**上还没回答的追问，每条 `{ kind: "human_question", question: "Q-n", task, text, anchor, at, by }`，答了就不再出现；
- `updates` 的事件流里 `kind: "human_question"` 的条目：你领过 / 建过的任务上人发的追问（这一段结束后也看得到）；
- `task_get { project, task, detail: "full" }` 的 `feedback.questions`（带 `reply`）和 `deviations` 里 `kind: "human_question"`（还没回答的）；
- 后台跑着 `gix3 wait` 时，人追问也会把你叫醒。

看不懂缺的是解释，不信缺的是证据，按问的是哪种来答：
1. 先看锚点指的是哪条，读你当时交的材料和原始证据，弄清人卡在哪。
2. 回答：
   ```jsonc
   { "project": "media-platform", "task": "media-platform#104", "question": "Q-2", "sessionId": "<sessionId>",
     "text": "用人的语言直接回答问的那件事",
     "refs": ["<证据链接：证据 / 流水线 / 作业 / 代码位置 路径:行 / 图解地址>"] }   // 可选；不带时返回 hint 提醒。涉及「真的做到了吗」一定附原始证据
   ```
   只说证据能撑住的话；证据不够就直说不够，并说打算怎么补（补检查项、补证据），不要拿转述代替证据。
3. 追问暴露出材料本身没讲清：改图解（或方案正文）交新一版 `plan_submit`，在回答里说一句「图解已更新为 v<n>」。追问暴露出任务理解有偏差：按 `back.md` 回开始门。
4. 同一条可以再答一次补充，以最新一次为准（返回 `again: true`）。
5. `question_reply` 不要求你领着任务，这一段结束后也能答；建议在领着任务时答（顺手改图解、补证据都要领着）。
