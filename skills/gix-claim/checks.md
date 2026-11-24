# gix-claim · 检查项：`checks_upsert`

建检查项初版（开始档案之前）、或要增改检查项时读这里。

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
- **检查项是开始时和人的约定**：新增随便加；删除、放宽判据（降低要求、减少场景或次数、`when` 从合入前挪到合入后）要在方案档案正文里写原因，并作为一条 `deviations`（`covers: ["check:C3"]`）交（`plan.md`）。GIX 拿开工约定（最近一次确认或授权的那版）的基线对照，在放行门首层标出删改（只提示，不挡门）。删除、放宽属于「① 验收删了或改松了」，先按 `back.md` 发 `start_back`，人授权后 GIX 按选项改检查项；只加不减不用回来。
- 类别：`unit` 自动测试 / `local_smoke` 本机冒烟 / `iphone` / `android` / `manual` 人工看 / `regression` 回归场景（带 `scenario_ref`）/ `architecture` 架构检查（有架构描述的项目，见下文「架构检查」）。
- **真机、本机冒烟、回归场景一律 `required_level: "sealed"`**（只认 Remote / 冒烟报告的原始记录）；`when` 默认 `pre_merge`，合入后验收的写 `post_merge`。
- **判断条件拆成情形 `criteria.cases[]`**（建项时就把「哪种结局被哪个用例证明」写清）：每条 `{ situation: 情形（人话）, expect: 期望, test: 用例名 }`；用例名写法同判据 tests（`<测试文件> › <用例名>`，也认裸用例名）。GIX 建项时就去代码里找用例名，找不到不算对上、只提醒（返回 `cases_unmatched`，先写判据后补测试的正常路径不拦）。
- **可取证预检（建项当场）**：返回 `probes[]` 逐条说这条的证据从哪来（本机替跑 / CI / 真机 / 冒烟报告 / 人确认）、能不能取到；`status: "block"` = 取不到（本地托管没 CI 的单测没登记 run、项目没登记真机能力等），当场把 `hint` 里怎么办做掉；真取不到就是「① 验收要改」，按 `back.md` 办；`"warn"` = 能取但要留意。取不到的项靠后补，门判时还是会挡。
- `needs_red_first: true` 的项：GIX 要先看到这条测试**在断言上红过**（推测试 → CI 红 → `evidence_fetch` 取到，GIX 锁测试指纹），再看到修复后绿。之后改测试文件不拦，审阅页会标「测试首次失败后被改过」。
- 规则不要求、你也觉得不用验的改动（如只改文档）可以零检查项；写清原因（图解「怎么证明的」那一行）。

## 执行命令（本机 runner）

单测 / 本机冒烟项在 CI 上跑不到（MR 流水线不跑这组测试、CI 挂了、本地托管项目没有 CI），或冒烟脚本本来就是本机跑的，就给检查项登记 `run`，之后由 GIX 自己在本机跑、自己出证据（怎么跑见 `evidence.md`）：

```jsonc
{ "code": "C1", "name": "播放器单测全过", "category": "unit", "criteria": { "text": "web 播放器单测全部通过" },
  "run": { "setup": ["pnpm install --frozen-lockfile --offline"],          // 准备：装依赖 / 构建；失败 = 环境异常
           "commands": ["pnpm --filter <包> test -- --run"],              // 仓库根执行；退出码全 0 = 通过
           "timeout_sec": 900,                                             // 每条命令超时（超时 = 未通过）
           "tap": "out/tests.tap",                                         // 可选：TAP 逐用例报告（node --test / vitest --reporter=tap 的输出重定向成的文件，如 `pnpm test -- --reporter=tap > out/tests.tap`）；junit 同理。跑完 GIX 按它给每条情形单独的通过 / 失败（证据 case_results）
           "shell_init": "source ~/.nvm/nvm.sh && nvm use 22 >/dev/null",  // 可选：每步前先执行
           "requires": { "bins": ["pnpm"] },                               // 可选：前提（缺 = 环境异常）
           "link": ["<被 git 忽略的缓存目录>"],                            // 可选：从本机工作目录软链进临时工作区
           "test_files": ["<测试文件>"],                                    // 可选：记哈希
           "side_effects": ["会出声"] } }                                  // 有副作用才写：项目已常驻授权就直接跑，否则 GIX 出发问卡等人
```

- 命令按项目真实的跑法写（看 `capabilities` 的指南和仓库脚本），不要为 GIX 改测试脚本或输出格式。临时工作区是 MR 头提交的干净检出，**没有** `node_modules`、构建产物：用 `setup` 现装 / 现建；现建太慢的被忽略缓存（如构建目录）才用 `link`（会记进证据，审阅页看得到）。
- 只用于 `unit` / `local_smoke` / `architecture`。`run` 存进判据：改命令 = 改检查项，旧证据不再算；增改都进审阅页过程时间线。改检查项时不带 `run` = 去掉命令。

## 架构检查（有架构描述的项目）

项目在架构台有描述（`model/<项目>/`，如 gix3）时，登记一条 `category: "architecture"` 的检查项：相对目标分支不新增违反架构规矩的依赖、环度不升、不新增没描述的依赖、人拥有的文件都已登记。试点期只在负责人点名的任务上登记。命令是架构台的 `arch gate`，**必须带 `run`**（证据只有本机替跑一条来源，不带 `run` 预检报 `block`）：

```jsonc
{ "name": "架构检查：不新增违反架构规矩的依赖、环和没描述的依赖", "category": "architecture",
  "criteria": { "text": "相对目标分支，不新增违规、环度不升、不新增未描述依赖、人拥有的文件都已登记" },
  "run": { "setup": ["ARCH_SOURCE_ROOT_GIX3=\"$PWD\" npm --prefix \"$ARCH_DESK\" run -s arch -- gate --project gix3 --base \"$GIX_TARGET_REF\" --schema 1 --preflight"],
           "commands": [
             "mkdir -p .gix && if [ -n \"$GIX_SKETCH\" ]; then ARCH_SOURCE_ROOT_GIX3=\"$PWD\" npm --prefix \"$ARCH_DESK\" run -s arch -- sketch-check --project gix3 --sketch \"$GIX_SKETCH\" --base \"$GIX_TARGET_REF\" --schema 1 --json > .gix/arch-sketch.json || echo \"草图没核成（只影响结构偏离提示）\" >&2; fi",
             "ARCH_SOURCE_ROOT_GIX3=\"$PWD\" npm --prefix \"$ARCH_DESK\" run -s arch -- gate --project gix3 --base \"$GIX_TARGET_REF\" ${GIX_SKETCH:+--sketch \"$GIX_SKETCH\"} --schema 1 --json --tap .gix/arch-gate.tap"],
           "requires": { "bins": ["git", "npm"], "env": ["ARCH_DESK"] },
           "tap": ".gix/arch-gate.tap", "sketch_check": ".gix/arch-sketch.json", "timeout_sec": 600 } }
```

- **目标分支用 `"$GIX_TARGET_REF"`**：执行机按合入请求注入（本地托管 = 本机分支名，如 `fusion/main`；GitLab = `origin/<目标分支>`），另注入 `$GIX_TARGET_SHA`（目标分支在本机仓库里的提交，解析不到时不给）；两者都记进证据。不要手写分支名。
- **草图核对**（第一条命令）：开始档案里有草图（`intent.structure.sketch`）时执行机把它写成临时文件、注入 `$GIX_SKETCH`；`arch sketch-check --sketch` 只提示不判红绿，所以没核成也不让命令失败（`|| echo …`）。带 `--base "$GIX_TARGET_REF"` 时还会列出**约定外**的连线（代码相对目标分支新加、约定草图没写的模块依赖，键 `unplanned:<从>><到>`），放行门照样出结构偏离卡，说法是「代码里多了约定没写的连线：要么补进约定，要么撤掉」。`run.sketch_check` 指向它的输出，GIX 读回存进证据，放行门据此列结构偏离卡（只提示、不拦合入）。没有草图时这一条什么也不做。
- **gate 带约定草图**（第二条命令的 `${GIX_SKETCH:+--sketch "$GIX_SKETCH"}`：有草图才传，没有草图时这一段展开成空）：约定草图里确认过的新连线，描述里还没有时**不算「没描述的依赖」、不判红**，gate 的 JSON 单独列成 `plannedUndescribed`；GIX 存进证据，放行门只给一条提示「约定内的新连线，描述待跟上 N 条」。描述不用你去架构台补：合入后架构台判这些模块描述过期，GIX 自建「更新说明书」任务接上。约定外的新连线（草图里也没有）照旧算「没描述」、判红。执行机用 `bash -c` 跑命令，这样写没问题；**自己在 zsh 终端里试跑时这段不分词**（架构台收不到 `--sketch`，按没有草图判红），要试就用 `bash -c '…'`。
- `--project` 与 `ARCH_SOURCE_ROOT_<项目>`（项目 ID 转大写、非字母数字换 `_`）按项目换。`--schema 1` 必写（钉契约版本）；架构台装在执行机的 `$ARCH_DESK`，命令里不写死路径：它由 GIX 实例的 `config.yaml` 里 `runner.env.ARCH_DESK` 给（部署时由人配，见 `deploy/gix3.sh` 说明）；没配时 `requires.env` 报「缺环境变量 ARCH_DESK」= 环境异常（GIX 那边的事），不是你的红。执行机还会记下 `$ARCH_DESK` 检出的提交（证据 `env_refs`），你不用记。
- **预检放 `setup`**：环境不对（源码根不是 git 工作树、取不到 base、描述加载失败）落成环境异常，不算红。`commands` 里退出码 0 = 通过、非 0 = 未通过（1 = 有新增，2 = 没跑成也按红，人看 stderr）。
- 守卫型：不写 `needs_red_first`（改前改后都应绿）；`required_level` 不写（替跑证据带 `run` 即算数）。跑法同上面的执行命令：`check_run`，结果只认 GIX 自己跑出的证据。
- 红了先看 TAP 里每条违规附的原则原文（审阅页的证据里，失败用例下面就显示这句）：是代码该改，还是规矩该变；规矩要变不归你定，在对话里问人。
