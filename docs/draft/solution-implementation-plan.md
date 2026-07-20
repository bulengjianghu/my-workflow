# Solution 拆分实施计划

> 设计依据：[solution-design.md](../design/solution-design.md)
> 前置依赖：[domain-model-design.md](../design/domain-model-design.md) 步骤 1–2
> 实施基线：v5.2.4，`packages/framework` + `packages/player`

## 1. 目标与范围

本计划将 Solution 从 `PluginSolution`“上帝插件”拆分为契约驱动、可测试、可注册扩展的应用层编排单元，并完成 Pipeline 事务化、Factory 瘦身、策略去反向依赖和 Context 副作用收口。

本轮交付包括：

- 建立 player 单测基建、测试替身和行为特征测试；
- 前置落地 domain 包骨架与 `ModelRegistry`，解决 Model 切换后的引用稳定性；
- 将 Solution 的决策、装配和编排职责拆开，并通过显式契约注入依赖；
- 将方案与 Fragment 装配注册表化，删除硬编码分支和反向依赖；
- 将架构边界、关键契约和测试纳入 CI。

以下内容不在本轮范围：

- Model 充血化、全面去 Context 和策略领域化；
- seek、水位、丢帧、自适应缓冲等播放效果算法重写；
- `player/framework` 包名与顶层目录重命名；待职责、依赖和旧入口全部收口后，以独立机械变更执行；
- 本仓内建设真实媒体链路 e2e 平台。真实播放回归由外部自动化平台引入本项目 SDK 产物执行。

除 T5.5 的 NoSleep 生命周期修复外，播放器对外行为保持不变。删除 `AddMu` 仅属于内部契约调整。

### 1.1 已确认的实施边界

本计划按以下边界执行，不在实施过程中扩展为新的架构或播放效果优化：

1. `ModelRegistry` 本轮只管理可切换的 stream/play Model，建立当前实例指针、稳定访问、watch 重挂，以及 `loadMode / solution` 对应的切换机制；不改写现有 Model，不做字段私有化、语义方法改造或充血化。state/pipeline/statistic 等其他 Model 继续由 Context 按现状持有和管理。
2. Pipeline 事务化以现有动作、顺序、状态追齐和播放结果为行为基准；事务接口属于内部结构重构，不引入新的播放策略或播放效果优化。
3. `useMediaPlugin` 当前没有客户使用，不为旧的动态 MU 插入结构增加兼容层；新实现按本计划的 external 节点与语义锚点契约执行。
4. 阶段 6 只消除 `StageStrategy` 反向依赖，保持现有事实来源、决策结果和策略算法，不扩展为新的领域服务或通用事实协议设计。
5. `loadMode / playMode / solution` 由 Registry 机制提供单一事实源；本轮不借此迁移或重写其他 Model。
6. Bootstrap 只承接现有创建、注入、Hook 注册和初始化职责，不在本计划内另行重构通用生命周期体系。
7. NoSleep 按 T5.5 既定方案实施，不作为其他阶段的前置设计议题。
8. 本轮先按逻辑职责使用现有包：`packages/player` 作为 Application，`packages/framework` 作为 Infrastructure；不提前新建 `packages/application`，也不在职责调整过程中重命名现有包。`share` 的逻辑契约边界先在 Framework 内建立，待 Pipeline/Command 等契约稳定后再物理抽包；全部调整完成后另立 package rename PR。
9. 阶段 3 已稳定的方案选择纯函数在阶段 3B 物理迁入 `packages/domain/src/services`；仅迁移方案选择、媒体 URL 到 `LoadMode/PlayMode` 的语义推断及其值对象契约，不借机迁移 Feature/Platform 探测、有效 URL 来源解析、装配行为或其他播放策略。

## 2. 执行模型

### 2.1 阶段依赖

```text
0A 测试基建与快照 → 0B domain 骨架 → 0C Registry 兼容层 → 1 Contracts 缝隙 / PluginBase 入口
                                                                   ├→ 2 Pipeline 事务 ─┐
                                                                   └→ 3 决策收敛 ──────┤
                                                                                       ↓
                                                        3A Share 物理抽取 → 3B Selector 领域迁移 → 4 Factory 瘦身
                                                                                       ↓
                                      5 注册表化 → 6 策略去反向依赖 → 7 主类剥离 → 8 Context 收口 → 9 上闸
```

阶段 2、3 可并行开发，但 T2.5 与 T3.3 都修改 `pluginSolution.ts`，必须串行合入；后合入者需 rebase 并重跑阶段 0A 快照。阶段 3A 等待阶段 2、3 完成，尤其以 T2.6 删除 `AddMu` 后 Command/Pipeline 契约稳定为入口条件。阶段 3B 必须等待阶段 3 全部门禁和阶段 3A 的 `Result/ErrorBase/ErrorCode` 物理抽取完成；阶段 4–9 在 3B 后按顺序执行。

### 2.2 工作量

| 阶段 | 交付主题 | 任务数 | AI 编程耗时 |
|---|---|---:|---:|
| 0 | 测试护栏、domain 骨架、Registry | 7 | 39h |
| 1 | Contracts 逻辑缝隙 + PluginBase 稳定入口 | 6 | 9h |
| 2 | Pipeline 事务契约 | 7 | 32h |
| 3 | 方案选型决策收敛 | 5 | 20h |
| 3A | Share 物理抽取 | 4 | 8h |
| 3B | Selector 领域服务物理迁移 | 6 | 14h |
| 4 | Factory 瘦身 | 5 | 28h |
| 5 | 注册表化 | 7 | 21h |
| 6 | 策略去反向依赖 | 5 | 27h |
| 7 | Solution 主类剥离 | 3 | 21h |
| 8 | Context 副作用收口 | 3 | 13h |
| 9 | 架构上闸 | 2 | 5h |
| **合计** | | **60** | **约 237h** |

耗时指 AI 结对编程下的编码、自测和迭代修正，不含人工 review 与合入等待。按每天 4h 有效开发时间估算约 56 个工作日；阶段 2、3 并行时约 50 个工作日。

### 2.3 通用交付规则

每个阶段均需满足：

1. **护栏先行**：阶段 1A（T1.0a–T1.0b）、T2.0、T3.0、T4.0、T5.2、T6.1、T8.0 必须在对应执行路径改动前合入；其中阶段 1A 由独立测试模型执行且生产代码 diff 必须为零，阶段 1B 的实现模型不得修改 tests/fixture/mock/snapshot。阶段 2、4、5、6、8 的护栏使用独立 PR。阶段 7 复用 T0.3 与 T6.2 的编排基线，两者全绿后方可执行 T7.1。
2. **切换与删除分离**：新执行路径切换和旧路径删除使用不同任务、不同 PR；删除任务位于阶段末尾。T5.1 是唯一例外，其静态映射由穷举对照测试覆盖，可在同一任务中替换并删除。
3. **快照变更可解释**：行为特征快照发生变化时，PR 必须逐项说明原因；不得无说明更新基线。
4. **构建与测试通过**：`yarn test:all`、`yarn build` 全绿。新增 domain/share 包必须纳入 workspace、构建顺序、tsconfig references 和包导出校验；本轮不新建 application 包，player 继续承担逻辑 Application 职责。
5. **高风险链路有真实验证**：外部自动化 case 未落地时，执行路径切换 PR 必须附人工冒烟记录；旧路径删除 PR 必须完成二次确认，详见第 5 节。

单元与模块集成测试主要证明编排序列、决策逻辑、事务语义和状态机行为，不能替代解码、渲染、seek 画面和 wake lock 等真实环境验证。

## 3. 分阶段实施

### 阶段 0：测试护栏与领域前置

**目标**：先建立可复用的测试基础，再落地 Solution 重构所需的 domain 骨架和 `ModelRegistry`。

player 当前没有实际单测，现有 Vitest 配置尚未形成有效测试基线。framework 下 6 个旧 JavaScript 测试引用了已删除的源码结构，已判定全部过时并退役删除，不迁移其断言。测试环境需显式加载 framework polyfill，并在 jsdom 初始化前处理 `Feature.AudioContext` 等模块加载期能力探测。`PluginSolution` 直接选择 10 个具体 Factory（3 个 load、6 个 play、1 个 process；另有 2 个抽象基类），因此编排测试通过 `vi.mock` 和统一 Recording 替身隔离依赖。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T0.1 单测基建 | 删除并退役 6 个过时 framework 测试；配置 Vitest projects、player jsdom/setup、测试目录、增量 coverage 策略及 `test:player/test:all`；先建立全绿测试基线，再增加新行为护栏；CI 增加独立测试 job | 4h |
| T0.2 测试替身库 | 提供 `MockPluginApi`、`MockContext`、Recording Pipeline/Plugin/StateMachine、`FakeFactory` 和统一动作日志；用少量真实控制器校准 hook、connect、plugin mount 记录语义 | 9h |
| T0.3 PluginSolution 特征测试 | 以约 16–18 个用例锁定 init、装配、接线、URL 决策、switch、stop/reset/destroy、attach/detach 及 Pipeline 复用分支 | 8h |
| T0.4 决策基线 | 锁定 `checkSolution` 能力降级矩阵和 URL 对 loadMode/playMode 的推断表 | 3h |
| T0.5 domain 包骨架 | 新建 `packages/domain`，迁移 Model 类型与 `solution/loadMode/playMode` 判别联合；接入 workspace 与构建链路，不改运行时行为 | 4h |
| T0.6 ModelRegistry 兼容层 | 仅为 stream/play Model 实现稳定 Proxy view、`switchXxx` 和 watch 重挂；Context 的 `streamModel/playModel` 读写委托 Registry，其他 Model 保持现状，并保持旧读写契约兼容至阶段 4 | 8h |
| T0.7 Registry 行为测试 | 覆盖 stream/play view 引用稳定性、切换时指针语义、watch 重挂及兼容读写一致性，并断言其他 Model 的持有与生命周期不变 | 3h |

按 0A（T0.1–T0.4）、0B（T0.5）、0C（T0.6–T0.7）拆为三个 PR。0A 必须先于所有运行时代码改动；0C 合入后 T0.3 快照应保持不变。

### 阶段 1：Contracts 逻辑缝隙 + PluginBase 稳定入口

**目标**：以最小改动让 Framework `PluginController` 依赖结构契约而非具体 `PluginBase`，并在 player 内建立稳定入口；本阶段不新建 share/application 包、不批量迁移插件、不移动 PluginBase 实现。

当前 `PluginApi` 直接返回具体 Context、Dispatcher 和 Controller，Context 又关联具体 Model、事件、命令、错误与 Track 类型；`PluginBase` 本身也依赖这一大组运行时/类型闭包。player 中大量文件直接消费 Framework 公共桶。此时物理新建 share 只能得到单接口空壳，或被迫大规模迁移类型和 import，均不符合“最小改动、护栏兜底”的实施原则。因此本阶段先建立**可直接抽走的逻辑契约目录**，物理抽包延后到阶段 3A。

阶段 1 分为两个串行子阶段，由两个模型按文件所有权开发：模型 A执行阶段 1A，只修改测试、fixture 和 mock，先在当前生产实现上建立全绿基线；模型 B从模型 A的 commit 开始执行阶段 1B，只修改生产实现，不得修改或更新测试与快照。模型 B完成后由模型 A做只读复验；如发现测试缺口，另开 test-only follow-up，不混入实现 PR。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T1.0a 模型 A：生命周期护栏 | 只修改测试；补齐 PluginBase apply/destroy、listener/hook 清理、错误包装、同名插件替换和 Controller 清理行为；测试必须在当前生产实现上全绿 | 2h |
| T1.0b 模型 A：边界基线 | 只修改测试/fixture；记录 player 从 Framework 导入 PluginBase 的遗留清单，实际集合只能是基线子集；确认 T0.3 零差异并交付绿色测试 commit | 1h |
| T1.1 模型 B：逻辑 contracts | 只修改生产代码；新建 `framework/src/common/contracts/plugin.ts`，定义零依赖泛型 `IPlugin<TApi>`；contracts 目录禁止 import Context、具体 Model、Controller 实现或其他 Framework 实现 | 1h |
| T1.2 模型 B：PluginController 契约化 | 以 `IPlugin<PluginApi>` 作为 Framework 侧绑定类型，Controller 的 map、solutionPlugins、`usePlugin/useSolutionPlugin` 仅消费结构契约；实现显式满足契约并由 build 验证 | 2h |
| T1.3a 模型 B：player PluginBase 入口 | 新建 `packages/player/src/pluginBase.ts`，直接转发现有 Framework PluginBase，保持构造器身份与运行时行为一致；不从 player 公共入口导出 | 1h |
| T1.3b 模型 B：核心继承根试迁与验收 | 只选择 `PluginSolution` 或 1–3 个策略基类切换到 player 入口；运行模型 A全部护栏、T0.3 和 build；tests/fixture/mock/snapshot diff 必须为零 | 2h |

完成后 Framework Controller 已与具体 PluginBase 解耦，player 获得可稳定替换的本地入口，遗留依赖只减不增。逻辑 contracts 必须保持可整目录迁移；当前 `PluginApi`、只读 ModelView、Framework 旧导出和完整插件 import 迁移明确后置。若模型 B遇到测试失败，只能修正实现；只有确认测试错误时才由模型 A另行修改测试。

### 阶段 2：Pipeline 事务契约

**目标**：以 `PipelineDiff/updatePipeline` 替换非原子接线，统一完成图校验、同步提交、状态追齐和失败回滚。

本阶段只重构图管理机制：新增节点收到的生命周期动作、动作顺序、StateModel 状态及正常播放结果必须与当前 `handleAddMus/connectStage` 路径一致，不调整播放策略。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T2.0 现行为护栏 | 锁定 StateModel MU 登记/移除门禁、`handleAddMus` 状态追齐矩阵和 `connectStage` 序列 | 3h |
| T2.1 updatePipeline | 定义 `PipelineDiff`（节点增删、目标边、external anchors），实现先校验、同步提交、失败回滚 | 8h |
| T2.2 节点段归属 | 节点标记 load/process/play/external，提供段查询；external 节点不参与段 diff，并按语义位置重锚定 | 4h |
| T2.3 状态追齐下沉 | PipelineController 接入新节点时补发 Init/Load/Play/Pause，并同步 StateModel subStates | 6h |
| T2.4 事务测试 | 覆盖非法 diff、无中间态、追齐失败回滚、external 重锚定、状态补发矩阵和段查询 | 5h |
| T2.5 接线路径切换 | 将 `connectStage` 手工 disconnect/connect 改为一次 `updatePipeline(diff)`；独立 PR 并附真实媒体冒烟记录 | 3h |
| T2.6 删除 AddMu | 独立 PR 删除 `CommandKey.AddMu`、payload、转移规则和 `MuCreated → AddMu` 粘合；全仓不得残留引用 | 3h |

### 阶段 3：方案选型决策收敛

**目标**：将 `checkUrl/postSwitch/initSolution` 中的选择逻辑收敛为无副作用的 `selectSolution`。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T3.0 决策护栏补齐 | 补齐显式 playMode 与 URL 推断冲突、初始选择等分支 | 2h |
| T3.1 `selectSolution` | 输入 URL、配置、当前值、能力和已注册方案，输出 `Result<SolutionDecision, ErrorBase>`；仅在 capabilities 与 registered 交集内选型 | 6h |
| T3.2 Selector 去 Context | 能力与限制改为逐次传值，移除 Context 引用及可变 selector 状态 | 4h |
| T3.3 PluginSolution 接入 | 三条决策路径统一为“选择 → 获取 decision → 执行装配”，保持 hook 和错误语义 | 4h |
| T3.4 决策矩阵测试 | 全分支覆盖 URL 推断、配置冲突、能力降级及无可用方案，并与 T0.4 逐项对照 | 4h |

纯函数分支覆盖率要求 100%，同一输入的决策结果和装配序列与旧基线一致。

### 阶段 3A：Share 物理抽取

**目标**：在 Plugin、Pipeline、Command 和 Solution 决策边界稳定后，将已验证的零依赖契约从 Framework 逻辑目录物理抽入 `packages/share`；旧调用方继续经 Framework 兼容 re-export，避免全仓 import 大迁移。

详细执行、候选契约准入裁决与双模型交付协议见 [solution-phase3a-share-extraction-execution-plan.md](solution-phase3a-share-extraction-execution-plan.md)。

Share 不是为了容纳“看起来通用”的类型，而是承载至少两个层共同依赖、且不引用 Domain 类型或任何实现的稳定契约。引用 `ModelKind/ModelViewMap/DomainEvent` 的接口继续归 Domain.Ports；当前返回具体 Context 的 `PluginApi` 在完成能力收窄前不得直接迁入 Share，也不得用 `any/unknown` 降级类型质量来满足抽包。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T3A.0 抽取门禁审计 | 确认 T2.6 已完成；本阶段只接纳已稳定且形成最小闭包的 `IPlugin`、`Result/ok/err`、`ErrorBase/errorWrapper` 与错误原语；`IStateMachine`、`IPipeline`、`Disposable` 等未成熟契约继续留在 Framework；逐项证明 Share 不 import Context、具体 Model、Framework 实现或 Domain 类型 | 1h |
| T3A.1 share 包骨架 | 新建 `packages/share`，接入 root build/clean、project references 和必要的 package dependencies；纯 type-only 包不增加 Vite runtime，若迁移运行时枚举则显式配置 external 与产物校验 | 2h |
| T3A.2 契约物理迁移 | 将通过门禁的 contracts 原样迁入 Share；其中 `Result/ErrorBase/ErrorCode` 是阶段 3B 的硬前置；Framework 改为消费 Share 契约并保留兼容 re-export；Player 与 Domain 在 3A 不提前迁移，Domain 到 3B 才建立 Share 依赖 | 3h |
| T3A.3 边界与兼容测试 | Share 独立 `tsc -b`；package dependencies 为空；禁止 import domain/framework/player；验证 Framework re-export 与 Share 为同一类型/运行时实例，并检查 Player 特征快照零差异 | 2h |

以下任一条件不满足时，T3A 不得通过扩大迁移范围强行开工：契约仍引用具体 Context/Model、Command/Pipeline 字段仍在高频变化、只有单一消费者、或必须大面积修改旧 player import。应将未成熟契约继续留在 Framework 适配层，后续逐项迁入。

### 阶段 3B：Selector 领域服务物理迁移

**目标**：把阶段 3 已验证的纯方案选择能力从 Framework 过渡位置等价迁入 `packages/domain/src/services`，使 Application 直接依赖 Domain 做决策，Framework 只保留环境能力适配与旧入口兼容转发。

详细执行与双模型交付协议见 [solution-phase3b-domain-selector-migration-execution-plan.md](solution-phase3b-domain-selector-migration-execution-plan.md)。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T3B.0 迁移护栏 | 模型 A把纯决策矩阵迁到 domain tests，并补 Framework re-export、Url 委托和依赖方向 RED；生产代码 diff 为零 | 2h |
| T3B.1 前置审计 | 确认阶段 3 全绿，Share 已提供 `Result/ErrorBase/ErrorCode`，Domain 不需引用 Framework/Player | 1h |
| T3B.2 Domain Service | 模型 B迁入 selector 类型、`inferSourceModes`、`getAvailableSolutions/selectSolution`，行为和错误对象逐项等价 | 3h |
| T3B.3 Framework 适配 | `getSolutionCapabilities` 留在 Framework；旧 selector 与 `Url.getLoadMode/getPlayMode` 改为兼容 re-export/委托，不保留第二套规则 | 3h |
| T3B.4 Application 直连 | 仅把阶段 3 已修改的 PluginSolution 与点播降级路径切为直接消费 Domain selector；有效 URL 回落链与 registered 来源留在 Application | 2h |
| T3B.5 边界与全量门禁 | Domain 独立 build/test/coverage；禁止 Domain import Framework/Player；L1、build、L2 全量通过 | 3h |

本阶段是物理迁移，不改变选择优先级、URL 命中语义、错误 code/module/message、Context 副作用、Factory/Pipeline 装配或对外播放行为。任何行为差异都退回阶段 3规格处理，不在迁移 PR 中更新基线。

### 阶段 4：Factory 瘦身

**目标**：Factory 只描述和创建 MU 段；Model 切换归 Registry，插件管理归 Solution，节点账本归 Pipeline。

详细执行、现行为矩阵、双模型双 PR 协议与 T4.4 例外处理见
[solution-phase4-factory-slimming-execution-plan.md](solution-phase4-factory-slimming-execution-plan.md)。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T4.0 Factory 装配护栏 | 对 10 个具体 Factory 锁定 muSpec 键序、插件清单、策略类型、Model 创建点和头尾 MU；同时覆盖 2 个抽象基类提供的公共拼装行为；浏览器 API 个案使用模块 mock | 8h |
| T4.1 Model 创建收口 | 将 9 处 Solution Factory Model 创建及 1 处 VCS2 内部 Model 创建统一改为 Registry 切换；强制顺序为“销毁旧段 → 切换 Model → 创建新段” | 8h |
| T4.2 插件管理抽回 | 将插件创建、持有和清理从 Factory 移到 PluginSolution，插件清单保持不变 | 6h |
| T4.3 头尾查询切换 | 头尾 MU 改由 Pipeline 段标签查询，并覆盖 spec 与实际图的增删改对照 | 4h |
| T4.4 删除旧账本 | 独立 PR 删除 `handleAddMus` 和 `this.mus`，Factory 收敛为无状态 spec/diff 生成器 | 2h |

Model 切换动作在序列快照中的位置必须明确断言；重点回归方案切换后复播、切换中 seek 和 Stop 后重播。

### 阶段 5：注册表化

**目标**：以 `solutionRegistry/loadRegistry` 和 `FragmentSpec` 清单替换方案、加载器与插件装配的硬编码分支。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T5.1 双注册表 | 定义 `SolutionDescriptor/loadRegistry` 与自动注册；穷举对照所有旧 switch 输入后直接替换映射 | 4h |
| T5.2 FragmentSpec 清单 | 将 10 个具体 Factory 的默认、主策略、条件和全局插件翻译为 `FragmentSpec[]`；先产出并与 T4.0 对照，不切换执行路径 | 6h |
| T5.3 挂载器切换 | 按拓扑序过滤、实例化并挂载 Fragment，切换到清单驱动 | 3h |
| T5.4 特例数据化 | 将 Video 无 load stage、MSE/Fhls 不复用 Pipeline 等特例收敛为 descriptor 字段 | 2h |
| T5.5 NoSleep 全局化 | 独立 PR 将 NoSleep 改为随 player 一次性挂载；切换方案时不得 remove/re-add，并在真实设备确认 wake lock 不闪断 | 3h |
| T5.6 假方案测试 | 仅新增 descriptor/FragmentSpec 即可完成注册、选择和装配，证明核心代码无需修改 | 2h |
| T5.7 删除旧拼装路径 | 独立 PR 删除 10 个具体 Factory 及公共基类中的 `onCreatePlugins` 系列旧拼装代码 | 1h |

T5.5 是本计划唯一对外行为变化：NoSleep 生命周期由“随方案”改为“随 player”。

### 阶段 6：策略去反向依赖

**目标**：策略不再持有或回调 Solution/StageStrategy；事实由策略上报，装配由 PluginSolution 决定，横向协作使用最小能力句柄。播放效果算法和策略位置保持不变。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T6.1 依赖盘点与护栏 | 盘点全部 StageStrategy 及反向回调引用；锁定“事实输入 → 决策 → 装配/切换”序列 | 4h |
| T6.2 编排端口化 | Context、Controller、Registry、Pipeline、Fragment 挂载器通过显式端口进入；测试 assemble/switchTo/disassemble 顺序、回滚和幂等 | 5h |
| T6.3 事实通道 | 策略上报 StreamInfo、能力变化或下一段诉求，PluginSolution 统一决策和装配；迁移适配器覆盖未切换调用方 | 8h |
| T6.4 横向句柄 | 由挂载器注入最小能力句柄；覆盖挂载前不可用、挂载后可用、卸载后失效 | 8h |
| T6.5 删除旧契约 | 独立 PR 删除 StageStrategy 类型、旧回调和迁移适配器；全仓不得残留 `StageStrategy` 引用 | 2h |

该阶段不迁移策略到 Domain.Services，不删除 `strategy/`，不改写 seek、水位、丢帧或缓冲算法。真实媒体重点回归 seek 分支与重入、直播丢帧、自适应缓冲和加密流动态插入 Decrypt MU。

事实通道和横向句柄只替换现有 `StageStrategy` 调用关系：事实来源、触发时机、调用结果和异常处理以 T6.1 记录的现行为准，不在本阶段抽象通用消息协议。

### 阶段 7：Solution 主类剥离

**目标**：Solution 不再继承 `PluginBase`，由 Bootstrap 创建并通过 `SolutionDeps` 注入契约依赖。

Bootstrap 仅搬迁当前 PlayerIndex、PluginSolution 中已有的创建、注入、Hook 注册、Init/SetVolume 和清理职责；不额外建设通用组件生命周期框架。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T7.1 Solution 主类 | 在现有 player 包中新建 `src/solution/solution.ts`，承接 attachHooks/dispose 和 assemble/switchTo/disassemble；`pluginSolution.ts` 收敛为无状态委托壳；将既有特征测试迁到主类 | 12h |
| T7.2 Bootstrap 切换 | Bootstrap 直接创建 Solution、注入依赖并挂 Hook；迁移全局插件和 Init/SetVolume 初始化收尾；独立 PR 并附全量播放冒烟 | 5h |
| T7.3 删除薄壳 | 独立 PR 删除 `pluginSolution.ts`，将 attach/detach 杂项 Hook 归 PlayerIndex；旧插件形态测试退役 | 4h |

完成后 `packages/player/src/solution` 作为逻辑 Application，不得 import framework 实现类、具体 MU 或具体 Model，只消费 Share.Contracts、Domain.Ports 和显式注入的 player 内部端口；14 处 Controller 强转归零。Solution 单测以完整 mock 的 `SolutionDeps` 验证命令到装配动作的顺序。

### 阶段 8：Context 副作用收口

**目标**：删除 `context.updateSolution/updatePlayMode/updateLoadMode`，由 Registry 机制持有三元组的单一事实源，`context.data` 仅提供只读投影；本阶段不迁移或重写其他 Model。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T8.0 副作用对照护栏 | 用真实 Context 和录制事件总线锁定事件名、payload、时序、配置冲突、默认 buffer、能力刷新和 Track 打点 | 4h |
| T8.1 副作用迁移 | 配置校验归 `selectSolution`；事件归 DomainEvent + EventAdapter；buffer 归配置策略；能力逐次传值；Track 在切换成功后统一打点 | 5h |
| T8.2 删除与投影 | 独立 PR 删除三个 update 方法，三元组改为 Registry view 的只读投影，并登记 `PlayModeChanged` DomainEvent | 4h |

对外事件名称、payload 和触发顺序必须与 v5.2.4 一致。

### 阶段 9：架构上闸

**目标**：将依赖方向和公共契约固化为 CI 规则。

| 任务 | 交付与验收 | 耗时 |
|---|---|---:|
| T9.1 依赖规则 | dependency-cruiser 禁止 `packages/player/src/solution` import framework 实现或具体 MU，禁止 share import domain/framework/player，禁止 domain import framework/player；加入 CI | 3h |
| T9.2 契约快照 | 固化 `PipelineDiff`、`SolutionDescriptor`、`FragmentSpec` 和 ActionKey 分级表；字段变化需同步更新设计记录 | 2h |

通过依赖规则测试或临时违规样例验证 CI 能阻断回退，违规代码不进入主干。

## 4. 与 Domain 领域化计划的边界

| 时点 | domain-model-design 对应工作 | 本计划处理方式 |
|---|---|---|
| 阶段 0B/0C | 步骤 1–2：建包、Registry | 作为唯一前置；稳定 Model view，保持旧调用行为 |
| 阶段 3A | Domain.Ports 与 Share.Contracts 分界 | 引用 `ModelKind/ModelViewMap/DomainEvent` 的端口留在 Domain；零领域类型依赖的跨层契约才进入 Share |
| 阶段 3B | Domain.Services.SolutionSelector | 将已纯化的方案选择和媒体 URL 语义推断迁入 Domain；环境探测与应用编排留在外层 |
| 阶段 4 | 步骤 3：Factory `new` 收口 | 与 Factory 瘦身一次完成 |
| 阶段 9 | 步骤 6：依赖上闸 | 两套边界规则共同进入 CI |
| 本计划完成后 | 步骤 4–5：充血化、去 Context | 另立专题；继续推进 seek、缓冲、丢帧等其余策略纯化，方案选择已在阶段 3B 完成领域化 |

## 5. 真实媒体验证与合入闸门

外部平台在独立测试项目中引入本项目 SDK 产物，执行真实浏览器和真实媒体链路回归。case 至少包含：稳定 `id`、输入与媒体特征、操作步骤、状态/事件断言、可解释的错误白名单，以及失败截图、console、SDK event、network 和状态轨迹等产物。

外部自动化 case 未落地前：

- 执行路径切换任务 T2.5、T4.1–T4.3、T5.3、T6.3–T6.4、T7.2 的 PR 必须附对应场景、环境和结果；
- 删除任务 T2.6、T4.4、T5.7、T6.5、T7.3、T8.2 必须独立 PR，并确认旧引用已清零、快照已迁移、对应冒烟或自动化报告已归档。阶段 1 不删除 Framework PluginBase 入口，遗留 import 的“只减不增”边界由模型 A在 T1.0b 建立。

| 优先场景 | 来源阶段 | 本仓护栏 | 外部验证重点 |
|---|---|---|---|
| Live FLV + Mse 播放/停止 | 0A | T0.3 编排快照 | P0 基线：首帧、Playing、Stopped、无非预期错误 |
| 动态插入 MU | 2 | T2.0/T2.4 追齐矩阵 | 播放中/首帧后插入及停止清理 |
| 播放中方案切换 | 2、4 | T0.3、T4.0 | 切换后复播、切换中 seek、Stop 后重播 |
| NoSleep 切换 | 5 | T5.5 编排断言 | 真实设备 wake lock 不闪断 |
| seek、丢帧、自适应缓冲 | 6 | 仅覆盖依赖与编排 | seek 三分支与重入、直播丢帧、缓冲档位 |
| 加密流动态插入 Decrypt MU | 6 | T6.3 事实通道测试 | 中途插入后的真实解密与播放 |
| 6 方案 × 3 loadMode | 7 | T7.1 Solution 序列快照 | 按 SDK 产物版本生成全矩阵报告 |
| 对外事件时序 | 8 | T8.0 事件总线对照 | `SolutionChange` 等事件顺序与 payload |

## 6. 关键风险与控制

| 风险 | 控制措施 |
|---|---|
| player 测试从零建设 | 阶段 0A 独立先行，未合入前不开始运行时重构 |
| mock 快照无法证明真实播放 | 编排测试与外部真实媒体矩阵分层验证；高风险切换执行第 5 节闸门 |
| 快照随结构重写频繁变化 | 基线按阶段演进，所有 diff 在 PR 中逐条解释 |
| Pipeline 事务或 Model 切换产生中间态/僵尸引用 | 事务四性测试；强制“销毁旧段 → 切换 Model → 创建新段”并断言动作顺序 |
| 阶段 2、3 同时修改 PluginSolution | 限制并行边界，T2.5/T3.3 串行合入并重跑基线 |
| Share 过早建包导致空壳或大迁移 | 阶段 1 只建零依赖逻辑 contracts；T3A 以 T2.6、稳定消费者数量和零实现依赖为门禁，旧调用方保留兼容 re-export |
| Selector 迁移造成 Domain 反向依赖或两套 URL 规则 | T3B 必须等待 Share 原语抽取；Domain 禁止 import Framework/Player；Framework 旧入口只委托 Domain，并以静态扫描阻止规则复制 |
| 同一模型同时改实现与测试导致护栏失真 | 阶段 1A/1B 串行交接并强制文件所有权；模型 A生产代码 diff 为零，模型 B tests/fixture/mock/snapshot diff 为零；失败测试按实现问题与测试问题分流 |
| 去反向依赖误改播放算法 | 阶段 6 仅改依赖通道，算法原位保留；关键效果走真实媒体回归 |
| Context 方法删除遗漏副作用 | T8.0 先锁定完整行为，逐项迁移后再删除旧入口 |
