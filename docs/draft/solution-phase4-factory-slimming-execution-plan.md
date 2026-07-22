# Solution 阶段 4：Factory 瘦身执行计划

> 上游阶段：
> [solution-phase3b-domain-selector-migration-execution-plan.md](solution-phase3b-domain-selector-migration-execution-plan.md)
>
> 总计划：[solution-implementation-plan.md](solution-implementation-plan.md)
>
> 架构依据：[h5-arch-refactor.md](../arch/h5-arch-refactor.md) §4.3、§7.1–§7.2；
> [solution-design.md](../design/solution-design.md) §4.3、§7.2；
> [domain-model-design.md](../design/domain-model-design.md) §4.3、§6、§7.2

## 1. 目标与完成边界

本阶段在不改变对外播放行为、方案选择结果、MU 拓扑、插件清单和策略算法的前提下，收回
Factory 当前持有的三类非 Factory 职责：

```text
Model 创建与切换       → ModelRegistry
插件实例生命周期       → PluginSolution
节点、段及头尾账本     → PipelineController
Factory                → 仅保留段内 MU 创建、段内连接描述、控制器/策略的阶段性兼容产出
```

阶段完成后必须满足：

1. 3 个 Load、6 个 Play Factory 不再 `new` 或赋值 `streamModel/playModel`；VCS2 内部也不再
   创建并覆写第二个 play Model。
2. `PluginSolution` 按“销毁旧段 → Registry 切 Model → 创建新段”的固定顺序编排。
3. Factory 不持有、挂载或清理插件；Solution 是插件实例和插件 Controller 副作用的唯一所有者。
4. Pipeline 的段账本是 MU 节点的唯一事实源；Factory 不再持有 `this.mus`，Solution 不再通过
   Factory 查询段头尾。
5. 现有 10 个具体 Factory 的 MU 顺序、条件分支、策略类型和插件清单保持不变。
6. 相关 L1、全量 L1、build 与 L2 P0 全绿，且测试与实现由不同模型完成。

### 1.1 当前基线中的已完成项

总计划 T4.4 仍写有“删除 `handleAddMus`”，但该方法及 AddMu 粘合已在阶段 2 删除。阶段 4
不得恢复或重新迁移这条路径。T4.4 的实际工作是：

- 以静态扫描保证 `handleAddMus` / `CommandKey.AddMu` 不回流；
- 删除 `BaseFactory` / `ProcessFactory` 剩余的 `this.mus` 本地账本；
- 将 clear、diff 当前节点和段头尾全部切到 `PipelineController.getSegmentNodes()`。

### 1.2 明确不做

1. 不提前实现阶段 5 的 `solutionRegistry/loadRegistry/FragmentSpec`。
2. 不提前删除 `onCreatePlugins` 系列兼容描述入口；其 FragmentSpec 化仍归 T5.2/T5.7。
3. 不提前删除 `StageStrategy`、不改策略构造参数或播放效果算法；这些归阶段 6。
4. 不修改 SolutionSelector、Context 三元组副作用、状态机规则、MU 实现或 Pipeline 事务语义。
5. 不把 framework Model 或 VCS2 Model 搬包，不做 Model 充血化、字段私有化或事件化。
6. 不新增 E2E 目录；真实链路只使用仓库现有 Playwright L2 冒烟。
7. 不以本阶段名义更新行为快照。若行为快照变化，先判定为回归；确属计划内所有权日志变化时，
   必须由测试模型另行裁决，不能由实现模型更新。

## 2. 准入门禁

以下条件必须全部满足，任一不满足则阶段 4 不开始：

1. 阶段 3B 完成定义满足，Domain selector 已是 Application 的稳定决策入口。
2. `yarn test:all`、`yarn build`、`yarn test:smoke` 在阶段 4 基线有可复核的全绿记录。
3. 阶段 2 的 Pipeline 事务、段标签、状态追齐、external 锚点和 AddMu 删除门禁全绿。
4. `ModelRegistry` 的稳定 view、watch 重挂、creator 失败回滚和缺失 creator 测试全绿。
5. `pluginSolution.ts` 无未解释快照变化；工作区中与本阶段无关的修改不得带入任一 PR。
6. 负责人确认本阶段是跨板块变更：方案组装切换、Load/协议、WCS/Wasm、MSE、FHLS、VCS、
   Video 各板块均有 reviewer。

建议在两个 PR 描述中共同记录基线 commit SHA 和以下命令结果：

```bash
yarn test:framework
yarn test:player
yarn test:all
yarn build
yarn test:smoke
```

## 3. 双模型、双 PR 交付协议

```text
阶段 3B 绿色基线
  └─ PR-Test（模型 A；只改测试资产；GREEN 特征基线 + 目标 RED）
       └─ PR-Impl（模型 B；只改生产代码；不得改测试；使目标 RED 转 GREEN）
```

### 3.1 强制规则

- 模型 A 以总计划、架构文档、公开契约和场景规格为断言依据，不修改生产实现。为给存量
  Factory 补特征测试，可以只读生产实现以提取当前可观察结果和分支输入，但不得把待删除的
  私有字段、直接赋值、调用位置或所有权副作用固化为长期 GREEN 契约。
- 模型 B 从 PR-Test 的最终 commit 开始，只修改生产代码；不得修改、删除、跳过、放宽或更新
  测试、fixture、mock、snapshot、coverage 配置和冒烟规格。
- 模型 A 与模型 B 必须是不同大模型；同一模型不得以新会话或新 prompt 充当另一角色。
- PR-Test 可以包含由目标结构尚未实现导致的预期 RED，但既有测试必须保持原结果；不得用
  `skip/todo/only`、弱断言或放宽 timeout 制造“可合入”。
- PR-Test 不单独发布。PR-Impl 必须以 PR-Test 为父分支或 commit 基线，两个 PR 按 Test → Impl
  顺序 review，并在同一合入窗口完成。
- 模型 B 认为测试错误时必须停止实现，提交具体反例给模型 A；测试修订仍只能进入 PR-Test。
- commit trailer 分别使用 `Test-By: <test-model-id>` 与 `Impl-By: <impl-model-id>`。

### 3.2 两 PR 与 T4.4 独立 PR 规则的冲突处理

总计划要求 T4.4 使用独立 PR，而本阶段执行要求明确限定为两个 PR。两者无法同时字面满足，
本计划采用以下显式例外：

- 不创建第三个 PR；
- T4.4 必须是 PR-Impl 的最后一个独立 commit；
- 该 commit 只删除旧账本和迁移其直接读取点，可单独 revert；
- commit 前后各跑一次相关 L1，commit 后增加零残留扫描和全量 L1/L2；
- reviewer 必须可以仅按该 commit 审查“切换已完成后删除旧路径”的安全性。

该例外只适用于阶段 4，不改变其他阶段的“切换与删除分离”规则。

### 3.3 文件所有权

PR-Test 允许修改：

- `packages/player/tests/**`；
- `packages/framework/tests/**`；
- 仅为测试接入所需的 Vitest 测试配置；
- 若发现新的外部行为缺口，先改 `tests/smoke/scenarios/solution-pipeline.md`，再改对应 spec；
  预计本阶段复用 S1–S4，不主动新增场景。

PR-Test 禁止修改：

- `packages/*/src/**`、所有生产 package 依赖和生产构建脚本；
- 生产 tsconfig、PlayerConfig、公开入口实现；
- 本执行计划、架构蓝图和非测试文档。

PR-Impl 允许修改：

- `packages/player/src/plugins/solution/pluginSolution.ts`；
- `packages/player/src/plugins/solution/factory/**`；
- `packages/player/src/mus/render/vcs2/factory.ts`、`muVcsRender2.ts` 及最小必要的 VCS2 Model 接线文件；
- `packages/player/src/index.ts` 及一个最小的 Model creator 映射文件；
- `packages/framework/src/common/modelRegistry.ts`、`context.ts`、`index.ts` 及最小必要类型；
- `packages/domain/src/ports.ts` 仅在现有 Registry 切换契约确实无法表达时修改。默认方案不扩展
  Domain port，而通过 Framework 内部 bootstrap seam 注入 creators。

PR-Impl 禁止修改所有测试资产、测试配置、snapshot、冒烟文档/spec，以及阶段 5–8 的生产区域。

## 4. 冻结的现行为矩阵

PR-Test 必须先将下表固化为表驱动测试。表中“插件”分为策略插件、Solution 插件和全局插件；
BasePlayFactory 的公共插件也必须计入最终清单。

| Factory | Model | MU 键序（条件分支保持） | 策略 | 插件要点 |
|---|---|---|---|---|
| FlvLoad | BaseStreamModel | HttpLoader → FlvDemuxer → DemuxedBuffer | PluginFlvLoadStrategy | StatisticFlv；全局 NetworkReconnect |
| Mp4Load | Mp4StreamModel | Mp4Loader → Mp4Demuxer → DemuxedBuffer | PluginMp4LoadStrategy | StatisticMp4 |
| HlsLoad | HlsModel | HlsHttpLoader → TsDemuxer → DemuxedBuffer | Vod=HlsLoad；Live=LiveHlsLoad | StatisticMp4 |
| Process | 无 | `Decryptor/VodDecryptor? → PtsCorrector? → NaluTypeFilter → FrameInfoCorrector` | 无 | 无 |
| WcsPlay | FrameModel | ProcessedBuffer → VideoDecoder → WasmAudioDecoder? → VideoFrameRender → AudioRender? → DecodedBuffer | Vod=VodFrame；Live=LiveFrame | 公共 Network/VodNetwork；自适应、Snapshot、NoSleep、SystemLoad 分支不变 |
| WasmPlay | FrameModel | ProcessedBuffer → WasmVideoDecoder → WasmAudioDecoder? → VideoYuvRender → AudioRender? → DecodedBuffer | VodWasm/VodFrame/LiveFrame 原分支 | 与 Wcs 同类插件分支，清单与顺序保持 |
| MsePlay | MseModel | ProcessedBuffer → Mp4Remuxer → MseVodRender/MseRender | VodMse/MseBuffer | 公共 Network；Vod/Live 自适应分支；Live NoSleep |
| FhlsPlay | FhlsModel | Vod/Live FhlsDemuxedBuffer → FhlsRemuxer → Vod/Live FhlsRemuxedBuffer → FhlsRender | VodFhls/FhlsBuffer | 公共 Network；Live 自适应、VideoRuntimeMonitor、NoSleep |
| VcsPlay | VCS2 VcsModel | ProcessedBuffer → Mp4FrameRemuxer → VcsRender → WasmAudioDecoder? → AudioRender? → DecodedBuffer? | LiveVcs/BasePlay | 公共 Network；VcsRuntimeMonitor |
| VideoPlay | VideoModelBase | VideoRender | VideoPlayStrategy | 仅 BasePlay 公共 Network/VodNetwork |

附加冻结项：

1. `noAudio=true` 时所有可选音频节点和音频边同时消失，头尾与主视频链仍正确。
2. AudioRenderKey 按模块加载时 `Feature.AudioContext.prototype.audioWorklet` 选择
   WorkletAudioRender 或 ScriptProcessorAudioRender；测试使用模块 mock，不依赖真实浏览器。
3. Wcs/Wasm 的 Live/Vod frame buffer 初值保持现值和设置时机。
4. playMode-only 变化时，Wcs/Wasm 不重建 play 段且保留当前 play Model 代际；Mse/Fhls 因现有
   规则重建 play 段，并创建同 solution 的全新 play Model。新实例字段必须等价于当前 Factory
   `reset old → new Model` 后的初值，不能只更新 Registry playMode slot 后复用旧实例。
5. 每个 MU 的 `MuType`、plugin wrapper config、段标签和段内边保持不变，不能只断言 key 集合。
6. ProcessFactory 的 no-change、增、删、Live/Vod decrypt key 互换及事务失败语义沿用阶段 2 基线。

## 5. PR-Test：模型 A 执行计划

### T4.0a 具体 Factory 装配特征测试（当前实现应 GREEN）

新增表驱动规格，逐个实例化 10 个具体 Factory，使用 recording `muFactory`、Pipeline 和
PluginController 替身记录：

1. 完整 MU config 顺序、段标签和目标边；
2. Live/Vod、`noAudio`、BufferMode Auto/非 Auto、needsDecryption/needsCorrectPts 全分支；
3. 策略构造类型和控制器定向 dispatch 的 key/payload；
4. 经 Solution 级入口观察到的最终默认插件、方案插件、全局插件名称、顺序和作用域；
5. 经 Solution/Registry 稳定 view 观察到的最终 Model 类型、判别值和字段初值；
6. BaseFactory create/clear/destroy 后的最终段图和资源结果，以及 BasePlayFactory 的 Live/Vod
   最终公共插件清单。

GREEN 特征测试只冻结所有权迁移前后都不变的**可观察终态**。以下内容只可记录在 PR-Test
说明中作为旧实现参照，或写入目标 RED 规格断言其不再发生，不得成为长期 GREEN 断言：

- Model `reset/new/adopt` 的具体调用位置和直接 Context 赋值；
- Factory 直接调用 `usePlugin/useSolutionPlugin/removePlugin`；
- `plugins/globalPlugins/strategyPlugin/this.mus` 等待删除私有字段；
- Factory getter、内部方法调用次数或 PluginController 依赖形态。

同一条 GREEN 用例在 PR-Impl 后必须无需修改继续为 GREEN；如果所有权迁移会必然改变其断言，
该断言不属于 T4.0a，应改写为终态断言或归入 T4.0b–T4.0e 的目标 RED。

建议文件：

- `packages/player/tests/unit/factoryComposition.spec.ts`；
- `packages/player/tests/support/recordingMuFactory.ts`；
- 对现有 `MockContext/ActionLog/RecordingPipeline/RecordingPluginController` 做最小增量。

不要为每个 Factory 复制一套 mock；使用一个显式 case 表，新增 Factory 未登记时测试失败。

### T4.0b ModelRegistry 接入与切换顺序（目标结构预期 RED）

新增 Solution 集成规格，统一动作日志至少能表达：

```text
segment.destroy(load|play)
model.replaceStream(loadMode) / model.changePlayMode(playMode) / model.replacePlay(solution)
factory.construct(stage)
segment.create(stage)
pipeline.updatePipeline
plugin.mount/remove
```

覆盖：

1. 初始 Init：creator 注入完成后才能首次 replace；随后先选择结果，再切 stream/play Model，
   再创建对应段。断言 `creators ready < first replace < first segment create`，每类 Model 只创建一次。
2. loadMode 变化：旧 load 段 Destroy 完成后才 replaceStream，随后才构造新 LoadFactory/MU。
3. solution 变化：旧 play 段 Destroy 完成后才 replacePlayback，随后才构造新 PlayFactory/MU。
4. 仅 playMode 变化：
   - Wcs/Wasm：只调用 `changePlayMode`，不重建 play 段、不调用 playback creator，当前 play
     Model 代际和字段状态保持；
   - Mse/Fhls：先销毁旧 play 段，调用 `changePlayMode` 同步 slot，再调用
     `replacePlaybackModel(currentSolution)` 创建同 solution 的新一代 Model，最后创建新 play 段；
     新 Model 类型、关键字段初值和稳定 view 转发结果等价于当前 `reset old → new Model` 行为。
5. process-only 变化：不切 stream/play Model。
6. Stop 后重播、Reset、Destroy 不额外创建 Model，除非现有流程确实重建相应段。
7. creator 抛错或 Registry rebind 失败时，不创建新段、不挂新插件，错误进入既有 ErrorBase 出口。
8. 稳定 `streamModel/playModel` view 身份在多次方案切换后不变，watch 已转移到新实例。

顺序断言使用相对索引和精确事件，不使用只检查“包含”的宽松断言。

### T4.0c VCS2 单一 Model 所有权（目标结构预期 RED）

覆盖 Vcs 方案的特殊链路：

1. Vcs creator 产出的是 `packages/player/src/mus/render/vcs2/model/vcsModel.ts` 实例；
2. Registry replace 只发生一次；
3. `VcsFactory.build()` 消费当前 Model 创建 controller/player/fragments，不再 `new` 或赋值 playModel；
4. 三个 FragmentModel 及环形前后关系保持不变；
5. 重建 Vcs 段时旧段先销毁，下一代 VcsModel 才出现；旧 view 引用仍转发新一代。

### T4.0d 插件所有权迁移规格（目标结构预期 RED）

以最终 PluginController 可观察结果为契约，不把新的私有字段名写入断言：

1. Factory 返回候选清单时不调用 `usePlugin/useSolutionPlugin/removePlugin`。
2. Solution 按原顺序挂载策略、默认、方案和全局插件；同名替换语义不变。
3. Switch 清除旧 load/play 插件后才挂新插件；ProcessFactory 不参与插件管理。
4. Stop/Error 只重建 solution-scoped 策略/插件，段和 global plugin 生命周期保持原行为。
5. Video 特例只移除 load strategy，不误删 load global plugin。
6. Destroy 最终清空 Solution 拥有的插件，不重复 destroy/remove。
7. Factory 源文件静态扫描禁止插件数组字段、PluginController 字段和直接挂载/移除调用。

### T4.0e Pipeline 唯一账本与头尾规格（目标结构预期 RED）

1. `RecordingPipeline` 补齐 `getSegmentNodes/getNode` 的真实顺序语义。
2. Init、空/非空 process、`noAudio` 和动态 diff 后，用 Pipeline 段查询得到正确头尾和跨段边。
3. Process diff 从 Pipeline 当前 process 节点计算；事务 Err 后 Pipeline 段顺序和头尾不变。
4. Factory clear 只销毁自身段，external 节点和其他段不受影响。
5. 静态扫描禁止 `BaseFactory/ProcessFactory` 声明或读取 `this.mus`，禁止 Solution 调用
   `factory.getHeadMu/getTailMu`。
6. 保留现有 `factorySegmentScan` 与 `factoryLifecycleEntryScan` 的意图；若 API 迁移导致文本扫描
   需要调整，由模型 A 在 PR-Test 中先完成，模型 B 不得修改。

### T4.0f PR-Test 的 RED 清单与验收

PR 描述必须逐条列出：测试 ID、当前失败文本、为什么是目标 RED、对应 T4.x。预期分类：

| 分类 | 在旧实现上的期望 |
|---|---|
| 10 Factory 行为特征矩阵 | GREEN |
| Registry creator 自身契约 | GREEN |
| Solution 切换 Model 的所有权和顺序 | RED |
| VCS2 单一 Model | RED |
| Solution 插件唯一所有权 | RED |
| Pipeline 唯一账本 / `this.mus` 零残留 | RED |

PR-Test 完成标准：除登记的目标 RED 外，既有 L1 全绿；生产代码 diff 为零；无 skip/todo/only；
快照未被实现细节驱动地改写。

## 6. PR-Impl：模型 B 执行计划

实现 PR 按 T4.1 → T4.2 → T4.3 → T4.4 串行推进。每一小步先跑对应定向测试；某一步 FAIL
不得继续下一步。实现模型始终只通过修改生产代码使 PR-Test 转绿。

### T4.1 Model 创建收口

#### T4.1a 最小 creator bootstrap seam

1. 在 Player bootstrap 建立 loadMode/solution 到 Model creator 的唯一映射：
   - Flv/Mp4/Hls → BaseStreamModel/Mp4StreamModel/HlsModel；
   - Wcs/Wasm/Mse/Fhls/Video → 对应现有 Framework Model；
   - Vcs → VCS2 `model/vcsModel.ts`，不再使用先建 Framework VcsModel、MU Init 后再覆盖的双实例路径。
2. creator 由 Player 注入 Framework ModelRegistry；Framework 不得 import Player 或 VCS2 文件。
3. seam 属于 bootstrap 内部能力，不写入公开 `PlayerConfig`，不改变用户构造参数。
4. Registry 仍是唯一调用 creator 的位置；PluginSolution 只调用现有
   `replaceStreamModel/changePlayMode/replacePlaybackModel` 契约。
5. 若必须增加 Framework 内部配置方法，只暴露 creator 配置，不暴露 current 可写入口；
   Domain port 默认不变。
6. creator 配置必须在 Context bootstrap 完成时、任何 Plugin apply/Init/replace 之前同步就绪；可以
   作为 `Framework.getContext` 的内部 bootstrap 参数传入，或在其返回后立即同步配置。未配置或
   漏配的首次 replace 必须由既有 missing-creator 错误快速失败，禁止延迟到建段中途。

#### T4.1b 编排切换

1. 删除 9 个具体 Factory `init()` 中的 Model reset/new/Context 赋值。
2. 在 `resetLoadPipeline` 固定：完成旧 load 段销毁 → `replaceStreamModel(loadMode)` → 构造
   Factory → 创建新段。
3. 在 `resetPlayPipeline` 固定：完成旧 play 段销毁 → `replacePlaybackModel(solution)` → 构造
   Factory → 创建新段。
4. playMode 变化先同步调用 `changePlayMode`：Wcs/Wasm 不重建段、不得 replace Model；Mse/Fhls
   沿用现规则进入 `resetPlayPipeline`，并在旧段销毁后调用
   `replacePlaybackModel(currentSolution)` 创建新一代 Model，不能复用仅改 slot 的旧实例。
5. 每次 `replaceStreamModel/replacePlaybackModel` 保持旧 Model `reset` 语义恰好一次；其执行责任
   收进 Registry 切换机制，不由 Factory/Solution 直接调用具体 Model。未发生 replace 的
   Wcs/Wasm playMode-only 路径不得额外 reset。
6. 初始装配没有旧段时跳过销毁，但 Model 切换仍先于任何读取新 Model 的 Factory/MU/策略。
7. VCS2 `VcsFactory.build()` 改为消费 Registry 当前 VCS2 Model，只创建 controller/view/fragment
   runtime，不再创建或 adopt play Model。
8. 任一 Model 切换失败时停止后续 Factory、Pipeline 和插件步骤，沿用现有错误处理，不吞错。

T4.1 后必须跑：Framework Registry L1、Factory composition、Solution 顺序、VCS2、现有
PluginSolution/decision/transaction/catch-up 全集。

### T4.2 插件管理抽回 PluginSolution

1. `BaseFactory` 移除 `plugins/globalPlugins/strategyPlugin` 可变字段和 PluginController 依赖。
2. Factory 的兼容装配入口只返回新生成的策略/插件候选或创建描述，不挂载、不持有、不清理。
3. `PluginSolution` 分别持有 load/play 的 strategy、solution plugins 和 global plugins；Process 无插件槽。
4. 由 Solution 调用 PluginController：
   - strategy/default/solution plugin → `useSolutionPlugin`；
   - global plugin → `usePlugin`；
   - clear/remove 的名称、顺序、重复调用语义与 T4.0 基线一致。
5. Stop/Error 只重建 solution-scoped 集合；Switch、Reset、Destroy 沿用现有生命周期边界。
6. `Factory.destroy()` 只负责段节点，不再清插件；Solution 在既有调用点显式清插件。
7. 暂时保留具体 Factory 的插件清单描述逻辑，禁止借机引入 FragmentSpec 或移动插件文件。

T4.2 后必须跑：Factory composition、插件所有权、PluginSolution 全部 L1；不得靠更新 snapshot 转绿。

### T4.3 头尾查询切换

1. `PluginSolution.connectStage()` 统一读取：

```text
loadNodes    = pipeline.getSegmentNodes('load')
processNodes = pipeline.getSegmentNodes('process')
playNodes    = pipeline.getSegmentNodes('play')
loadTail     = loadNodes.at(-1)
processHead  = processNodes[0]
processTail  = processNodes.at(-1)
playHead     = playNodes[0]
```

2. 保持空 process 时 load→play，非空时 load→process→play 的目标边完全一致。
3. 缺失必需 loadTail/playHead 时不使用非空断言掩盖；返回既有 Pipeline Error 出口，不提交半图。
4. ProcessFactory 的增删对照同时断言 spec 期望与 Pipeline 实际段节点，避免只看一侧。
5. external 段永远不作为 load/process/play 的头尾，但继续由 Pipeline 事务重锚定。
6. 此步不删除 Factory 旧 getter；只完成调用切换并以静态扫描证明调用点清零，为 T4.4 铺路。

### T4.4 删除 Factory 旧账本（PR-Impl 最后一个独立 commit）

1. 为 BaseFactory 引入显式只读 `segment: 'load'|'process'|'play'` 身份或等价机制；不得根据类名猜段。
2. `createPipeline` 使用局部新建节点数组，仍逐个执行现有 catch-up，然后只返回本次创建结果。
3. `clearPipeline/destroy` 从 `getSegmentNodes(segment)` 获取当前节点，保持 Destroy 后 remove 的顺序。
4. `updatePipeline/diff` 的 current/retained/remove 全部来自 Pipeline 段查询；ProcessFactory 不持有副本。
5. 删除 `protected mus`、`getHeadMu/getTailMu` 及 ProcessFactory override。
6. 零残留扫描必须为空：

```bash
rg -n "handleAddMus|this\.mus|protected mus|getHeadMu|getTailMu" \
  packages/player/src/plugins/solution/factory \
  packages/player/src/plugins/solution/pluginSolution.ts
```

7. 同时确认没有恢复 AddMu：

```bash
rg -n "CommandKey\.AddMu|EventKey\.MuCreated|handleAddMus" packages/*/src
```

8. 删除 commit 前后各跑 ProcessFactory、BaseFactory、PluginSolution transaction/catch-up L1；删除后再跑
   `yarn test:player`。该 commit 不允许夹带格式化、重命名或其他清理。

## 7. 生产改动与单测一一映射

任何生产 diff 必须能在 PR 描述中映射到下表至少一项；无法映射即停止并先退回模型 A补测试。

| 生产改动 | 必须直接失败的 L1 |
|---|---|
| creator 映射或 bootstrap 注入 | 每个 LoadMode/SolutionType creator 精确一次；缺失/抛错负向 |
| Registry replace 生命周期调整 | 稳定 view/watch、旧 reset 一次、失败不继续装配 |
| playMode-only 分流 | Wcs/Wasm 保留代际；Mse/Fhls 新代际及初值等价 |
| 9 个 Factory 删除 Model new | 静态零写点 + Factory Model 类型等价矩阵 |
| VCS2 删除内部 Model new | VCS2 单实例、fragment 环、重建代际测试 |
| Solution 重排 reset 顺序 | load/play/playMode/process-only 相对顺序表 |
| BaseFactory 删除插件状态/Controller | Factory 零副作用扫描 + 最终插件清单/作用域 |
| Solution 持有插件 | Switch/Stop/Error/Video/Destroy 正负生命周期 |
| connectStage 改段查询 | process 空/非空、缺头尾负向、事务 Err 无半图 |
| Process diff 改读 Pipeline | 增删/互换/no-change/Err 后段账本不变 |
| 删除 `this.mus`/getter | 零残留扫描 + clear/destroy 只影响本段 |

“被现有大快照间接覆盖”不能替代上表的直接单测。

## 8. 验证顺序与停止规则

任一级 FAIL 即停止，修复后该级全量重跑，不做增量豁免：

1. 新增 Factory composition 与 ownership 定向 L1；
2. `yarn test:framework`；
3. `yarn test:player`；
4. 静态零残留、依赖方向和 test/production 文件所有权扫描；
5. `yarn test:all`；
6. `yarn build`；
7. `yarn test:smoke` 全量 P0。

L2 重点查看已有场景：

- S1：Live FLV + MSE 基础链、stop/destroy；
- S2：process 空/非空及 Mse→Wasm；
- S3/S3E：播放中 process 增删、解密节点增删；
- S4：方案切换后复播、切换中 seek、Stop 后重播、负向拒绝无半图。

本阶段触及运行时数据链路，`yarn test:smoke` 是必跑门禁，人工或浏览器探索不能替代脚本结果。
若探索发现新问题，必须先更新 `tests/smoke/scenarios/solution-pipeline.md` 的新 S 编号和四要素，
再由测试模型落对应 spec；实现模型不得顺手补冒烟。

## 9. Review 与证据要求

### PR-Test reviewer

- [ ] 生产代码 diff 为零，测试模型 ID 与后续实现模型不同。
- [ ] 10 个具体 Factory、2 个抽象基类、VCS2 特例均有直接规格。
- [ ] MU 断言包含 config、顺序、段和边，不只是 key 集合。
- [ ] 插件断言包含类型、顺序、global/solution scope 和清理时机。
- [ ] T4.0a GREEN 只断言迁移前后稳定终态，不锁 Model 直接赋值、Factory 插件副作用或私有字段。
- [ ] Model 顺序断言覆盖 load、solution、playMode-only、process-only 和失败路径。
- [ ] playMode-only 明确区分 Wcs/Wasm 保留 Model 代际与 Mse/Fhls 创建新代际。
- [ ] GREEN/RED 清单逐项可复现，无 skip/todo/only、弱断言或无解释 snapshot 更新。
- [ ] 既有 L1 除登记的目标 RED 外无回归。

### PR-Impl reviewer

- [ ] tests/fixture/mock/snapshot/coverage/smoke diff 为零。
- [ ] Framework 不 import Player/VCS2，creator seam 未进入公开 PlayerConfig。
- [ ] creators 在首次 Plugin apply/replace 前同步注入，漏配路径快速失败且未开始建段。
- [ ] Factory 和 VCS2 的 10 个 Model 写点清零，Vcs 最终使用 VCS2 Model。
- [ ] “旧段销毁 → Model 切换 → 新段创建”在 Init/Switch/updateNextStage 中一致。
- [ ] playMode-only 下 Wcs/Wasm 不换 Model；Mse/Fhls 重建同 solution 的全新 Model 且初值等价。
- [ ] Factory 不持有 PluginController 或插件实例，不直接 mount/remove。
- [ ] 插件清单、顺序、作用域和 Stop/Video 特例无变化。
- [ ] Pipeline 是唯一节点账本；Solution 头尾、Factory clear、Process diff 都从段查询读取。
- [ ] T4.4 是最后一个独立、可 revert commit，零残留扫描为空。
- [ ] 未提前引入 FragmentSpec、registry 化、StageStrategy 删除或 Context 收口。
- [ ] L1、build、L2 P0 全绿，快照无未解释变化。

### 跨板块 reviewer

- [ ] 方案组装切换：BaseFactory、ProcessFactory、PluginSolution。
- [ ] Load/协议：Flv/Mp4/Hls Factory 与 stream Model creator。
- [ ] WCS/Wasm、MSE、FHLS、VCS、Video：各自 Factory 的 MU/策略/插件矩阵。
- [ ] VCS：VCS2 Model 单实例和 fragment runtime。
- [ ] 系统架构：Registry creator 注入方向和 Pipeline 单一账本。

## 10. 回滚策略

1. PR-Test 可独立保留作为规格，不因实现回滚删除或弱化。
2. PR-Impl 内按 T4.1/T4.2/T4.3/T4.4 分 commit；优先从后向前 revert。
3. T4.4 可单独 revert 恢复本地账本，但不得恢复 `handleAddMus/AddMu`。
4. T4.3 回滚后可短期恢复 Factory getter 调用，但 Pipeline 段账本仍保持有效。
5. T4.2 回滚时插件所有权整体回到旧 Factory，禁止形成 Factory/Solution 双持有。
6. T4.1 回滚时 9+1 个 Model 写点整体恢复，禁止保留一半 Registry、一半直接赋值。
7. 发生真实媒体回归时整体回退对应实现 commit，不修改测试基线来接受差异。
8. 回滚后从受影响级别开始重跑完整门禁，并在 PR 记录失败场景、回滚 commit 和结果。

## 11. 完成定义

阶段 4 只有同时满足以下条件才完成：

1. 10 个具体 Factory 的 MU、策略、插件、Model 行为矩阵有直接 L1 规格。
2. 9 个 Factory Model new/赋值点和 1 个 VCS2 内部写点全部清零。
3. Registry creators 由 Player bootstrap 单向注入；Framework 不反向依赖 Player。
4. PluginSolution 在所有重建路径遵守“销毁旧段 → 切 Model → 创建新段”。
5. playMode-only 时 Wcs/Wasm 保留 Model 代际，Mse/Fhls 创建同 solution 的全新 Model，关键
   初值与当前重建行为等价。
6. Factory 不持有或管理插件；Solution 是插件实例生命周期唯一所有者。
7. Solution、BaseFactory、ProcessFactory 的节点读取全部来自 Pipeline 段账本。
8. `this.mus/getHeadMu/getTailMu/handleAddMus/AddMu` 生产残留为零。
9. 方案选择、MU 图、插件清单、策略类型、错误对象、Hook 和播放效果无行为变化。
10. PR-Test/PR-Impl 文件所有权、模型隔离和审计 trailer 合规。
11. `yarn test:all`、`yarn build`、`yarn test:smoke` 全绿。
12. 阶段 5 可以直接在无 Factory 本地账本、Solution 持有插件的基线上翻译 FragmentSpec，
    不需再次迁移 Model 或节点所有权。
