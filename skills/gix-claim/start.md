# gix-claim · 开始：写开始档案（领取后）

主流程第 3 节走到「要写开始档案」时读这里。**任务模型怎么写（条文、来源、四个条件、该不该问人、题目结构、三句人话、代价）只在 `intake-model.md` 讲**，先读它；本文件只讲领取后才有的：什么时候交、改结构的任务怎么写结构约定、怎么提交、人回答之后。

## 什么时候做

- `start_contract` 为 null：按下面 1–3 节做（查 → 写任务模型 → 先建检查项初版 → 提交）。
- 约定已在（立项卡确认过、或立项直接建的）：**不用再交开始档案**。立项带了检查项草案的，检查项和基线都已建好；没带的，第一次 `checks_upsert` 时 GIX 自动把当时的检查项拍进基线（返回 `baseline_auto`），约定的确认状态不变；人没在卡上看到过的那几条（`baseline_auto.unseen`）放行门会标「开工前你没看到」，所以有明确验收的，立项时就带检查项草案。已确认的约定（`confirmed`）不要改写陈述，要改先请人撤销确认（见文末）或回开始门（`back.md`）。

## 1. 查

读 issue 原文、线索原文（任务包里只给了标题和结论一句时，用 `task_get detail=full`、`lead_get` 取全文）、相关代码、命中的规则（`package.rules`）、已有发问和回答（`package.asks`）。缺陷尽量找到现象对应的代码。

## 2. 写任务模型

按 `intake-model.md` 先判档（第 0 节，小档只写那一节），再写条文、标来源、判 `readiness`；有取舍先按它第 4 节判断该不该问人，要问的写成方向题 `direction`。领取后 `done` 每条对应一个检查项初版并写上编号。

## 改结构的任务：写结构约定 `intent.structure`（融合 W3，有架构描述的项目）

项目在架构台有描述（`model/<项目>/`，如 gix3），而且这次要**改结构**——新增 / 撤掉模块、新增 / 撤掉模块之间的连线、动对外接口、改分层——时写；不改结构的任务**不写**，开始门就没有任何变化。

```jsonc
"structure": {
  "modules": [                                            // 落点：这次动到的模块
    { "id": "core.gate",  "name": "门的判定" },            // change 缺省 touch：只是落点，不成条文
    { "id": "core.cache", "name": "证据缓存", "change": "add", "text": "新增「证据缓存」模块，门先查它" } ],  // add / change / remove 各成一条结构条文
  "links": [                                              // 约定要加 / 撤的连线，每条成一条结构条文
    { "id": "rel.gate.cache", "from": "core.gate", "to": "core.cache", "kind": "queries" } ],
  "sketch": "sketch:\n  id: task-gix3-10031\n  mount: core\n  …"  // 架构台草图原文（架构台 docs/04 §3.10）
}
```

- **结构条文**：GIX 按 `modules`（change≠touch）和 `links` 派生，编号 `a1..`，出处 `design · sketch#<实体>`，跟在任务模型条文后面进开始门卡的「架构落点」一块；人可以逐条 ✓ ✕、就地改写。`text` 不写时 GIX 只用模块的人话名生成一句（「「门的判定」要连到「证据缓存」」），写了就用你的。`part` 缺省 `how`。不要再在 `statements` 里重复写同一件结构改动。
- **先定位**：要动的文件先一次交给架构台批量定位，拿到落点模块、跨没跨层、动没动对外入口、影响面，`modules` 照它写：
  `ARCH_SOURCE_ROOT_GIX3="$PWD" npm --prefix "$ARCH_DESK" run -s arch -- locate --batch --project gix3 <文件…> [--json]`（MCP 同名工具 `locate_paths`；契约 X9 §9.1）。
- **草图**：先用架构台写好、`arch sketch validate --sketch <文件>` 过一遍（退出码 1 = 草图有格式错误，先改；挂载点怎么选见架构台 04 §3.10「外部草图」），原文放进 `sketch`。人确认时草图随约定存进那一版开始档案；执行机跑架构检查时拿它核对（`checks.md`）。`modules` / `links` 要和草图对得上（`design` 出处指的 ID 在草图里找不到时 `intent_lint` 会提示）。
- **图例**（第三轮）：GIX 收到开始档案 / 方案档案时自己调架构台 `arch summary`，在卡和放行门的落点图下面逐模块列「一句话、在哪一层、架构台 ↗」，你不用写。新建的模块架构台里还没有：在草图里给它写 `summary:`（一句它干什么），`modules[].text` 写放在这个父模块下的理由，图例照抄。
- **落点图**：把架构台对这份草图出的落点图（`arch sketch validate --sketch <文件> --svg --schema 1 --json` 的 `slice.svg`，同一次调用还给出 `structuralHard`；或 `arch slice --sketch <文件> --schema 1 --json` 的 `svg`。约定要加的画成目标态样式，不是虚线）**原样内联进任务图解**，写法同 `explain.md`「有架构描述的项目」。开始门不另画图。
- **结构上难撤回的**：照架构台的判定（`arch sketch validate … --json` 或 `arch diff … --sketch` 的 `structuralHard`：新增或变方向的跨层依赖、动了对外入口、头一回有代码的模块）写进 `cost.hard_arch`，`text` 照抄；开始门标「架构台判」。按路径判得出的（表结构、对外接口文件、技能分发）照旧写 `hard`。
- **人改写了结构条文**：确认后 GIX 把人的话回写进约定里的 `structure`（`human`、`revisions`），**草图原文不动**，开工约定页标「草图还是改之前的」。你按人的改写更新草图，再交一版 `phase: "start"`：`statements` 和 `structure.modules` / `links` 照抄约定里的（含人改写后的 `text`），只换 `sketch`；条文没变，约定仍是「你确认过的」，执行机从此用新草图。改写让结构和原约定方向不一样了（不只是措辞），先在对话里问清再改。

**先建检查项初版，再提交**：`done` 对应的检查项先用 `checks_upsert` 建好（`checks.md`）。GIX 在提交开始档案时给**当时的**检查项（编号、名字、类别、判据、`when`、来源、证据级别）拍一份基线；人确认后以确认那一版为准，放行门按它标出之后的增删改。

## 3. 提交开始档案：`plan_submit`（`phase: "start"`）

```jsonc
{ "project": "h5player", "task": "h5player#312", "sessionId": "<sessionId>", "phase": "start",
  "intent": { "line": "…", "worth": "…", "cost": { "size": "约 1 天；只动回前台那一处", "hard": [] },
    "statements": [ { "part": "now", "text": "…", "source": { "kind": "issue", "ref": "…" } },
                    { "part": "done", "text": "C1：iPhone 真机切后台 20 秒再回来，2 秒内画面继续动 ×5", "source": { "kind": "inferred" } },
                    { "part": "how", "text": "判断「卡住」用画面或声音超过 1 秒没动", "source": { "kind": "agent", "why": "…" }, "gist": "停 1 秒就算卡住" } ],
    "readiness": "needs_alignment", "reason": "issue 没写怎么算修好，也没说回来以后播哪里",
    "plain": { "problem": "…", "impact": "…", "change": "…" } },
  "direction": { "id": "dir", "text": "切后台回来，跳到最新画面，还是接着从停住的地方播？", "situation": "…",
    "options": [ { "id": "A", "label": "跳到最新画面", "short": "≤ 40 字：好处；代价", "effect": "…", "pros": "…", "cons": "…", "verify": "…", "verify_category": "iphone" }, { "id": "B", "…": "…" } ],
    "wrong_cost": "…", "suggestion": { "option": "A", "reason": "…" } },   // 可选：方向题，结构同 intake-model.md 第 5 节
  "explain_path": "/tmp/h5player-312-start.html" }                      // 可选：任务图解（explain.md）；body / impact_paths / summary 开始档案可省
```

- 和方案档案共用一套版本号，只追加。返回 `version`、`readiness`、`checks_baseline`（基线里的检查项编号）、`start_card`、`hint`、`intent_lint`（`problems[].detail` 说怎么补），带图解时还有 `explain_url`、`explain_lint`。`hint` 不空就按它改再交一版。
- **`ready`**：交完就开工，不打扰人，也不出卡。开工约定标「开工时智能体的理解，你没确认过」，放行门会把它和验收一并摆给人。审法按 GIX 预填的（`review.md`）。
- **`needs_alignment`**：GIX 自动出**开始门卡**（`start_card`），不要再发 `ask_human`。人在卡上逐条标对错（删掉 / 改成）、选方向，然后确认、按修订确认或退回重写。人在对话里就按 `gix-decide` 当场摆卡；人不在就按主流程第 3 节「出卡后等人」后台等。等的时候可以做不受影响的事（读代码、搭测试骨架），不要按推断改方向性的东西。

## 人回答之后

- **人确认后不用你再交开始档案**：GIX 已追加一版人确认的开始档案和一条确认记录，人确认过的推断来源改成「人确认」，人改写的按人的原话，选定方向的「怎么验」以 `dir:<题号>` 进约定，并按 `verify_category`（不填按 manual）建了检查项、进了基线。重新 `task_get` 读 `start_contract` 照着做；要细化那条检查项的判据可以 `checks_upsert`，放行门会标出相对约定改了什么。
- **人退回重写**（卡状态 `revise`，`updates` 里看得到；人的理由在 `answers._reason`，逐条修订在 `answers._revisions`）：按人的原话改任务模型，再交一版 `phase: "start"`，GIX 出新卡并只露出相对旧卡改了什么，旧卡作废。理由以「【要图】」开头的，重交时补任务图解（`explain.md`）。
- **人要改已确认的约定**：先撤销确认。人在界面上点「撤销确认」，或在对话里明说要撤销时你调 `start_revoke { task, via: "chat", humanQuote: "<人的原话>", reason? }`；GIX 按撤销前的条文出一张新开始门卡（预填原方向），人改完再确认。不要自己改写已确认的约定。
