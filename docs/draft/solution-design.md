# Solution 拆分设计方案（solution-design）

> 上位蓝图：[h5-arch-refactor.md](../arch/h5-arch-refactor.md)（§2.3 应用层、§4.3 Solution、§4.5 Bootstrap）
> 范围：PluginSolution "上帝插件" → App.Solution 独立单元：主类契约、装配注册表、三段 Factory、编排片段（Fragment）、装配与切换流程
> 前置依赖：[domain-model-design.md](domain-model-design.md)（Model 领域化，仅 M1–M2 前置，顺序约定见 §7.1）
> 正交事项：保密方案私仓物理拆分（规划中，方案文档尚未落地），唯一交汇点是 §4.1 注册表

---

## 目录

1. [背景与目标](#1-背景与目标)
2. [总体设计](#2-总体设计)
3. [Solution 主类](#3-solution-主类)
4. [装配注册表与三段 Factory](#4-装配注册表与三段-factory)
5. [装配与切换流程](#5-装配与切换流程)
6. [编排片段（Fragment）](#6-编排片段fragment)
7. [迁移路径](#7-迁移路径)
8. [非核心事项（简述）](#8-非核心事项简述)

---

## 1. 背景与目标

### 1.1 v5.x 现状问题（对照实际代码）

`pluginSolution.ts`（537 行）以一个普通插件的身份，实际掌管全局装配。八类问题：

| # | 问题 | 现状证据 |
|---|---|---|
| S1 | **身份错位**：全局装配逻辑继承 PluginBase，与业务插件同级注册，却掌管其他插件与流水线的生死 | `pluginSolution.ts:40`；`postDestroy` 内销毁 PluginController / PipelineController |
| S2 | **依赖具体实现**：`getController(ControllerKey.X) as XxxController` 强转拿具体控制器类，编译期依赖 framework 实现 | `pluginSolution.ts` 内 14 处强转 |
| S3 | **装配硬编码**：`switch (loadMode / solution) → new XxxFactory`，新增方案必改 core | `initLoadPipelineFactory` / `initPlayPipelineFactory`（`pluginSolution.ts:90-135`） |
| S4 | **决策与装配混杂**：`checkUrl` 一个方法做 URL 推断、能力校验、状态写入、触发装配四件事 | `pluginSolution.ts:348-394` |
| S5 | **状态写通道经 Context 上帝对象**：`context.updateSolution / updatePlayMode / updateLoadMode` 是 Context 的业务方法 | `framework/src/common/context.ts:168/196/227` |
| S6 | **策略反向依赖**：`factory.createStrategy(this)` 把 PluginSolution 作为 `StageStrategy` 注入策略插件；策略经 `stageStrategy.updateNextStage()` / `getPlayStrategy()` 回调方案层 | `pluginBaseLoadStrategy.ts:99/138`、`strategy.types.ts:83-91` |
| S7 | **Factory 越权**：BaseFactory 既建 MU 段，又建插件（`createPlugins / createGlobalPlugins`），还直接 `new` Model 覆写 `context.playModel` | `baseFactory.ts:146-204`；`wcsPlayFactory.ts:17` 等 6 处 |
| S8 | **接线非原子**：`connectStage` 4 次 disconnect + 2 次 connect 顺序执行，存在中间态 | `pluginSolution.ts:328-346` |

### 1.2 目标

把 PluginSolution 剥离为**应用层一等公民 Solution**（蓝图 P4），四件事收敛上述债务：

| 目标 | 治理 |
|---|---|
| **独立成单元**——不再继承 PluginBase，Hook 直接注册到状态机契约，Bootstrap 创建与注入 | S1 |
| **契约化依赖**——只依赖 Share.Contracts / Domain.Ports 接口，编译期对 Framework 零依赖 | S2、S5 |
| **装配 / 决策 / 编排分离**——当前先把决策收敛为应用层纯函数 / 策略服务，装配收敛到注册表 + 三段 Factory，Solution 只做编排；迁往 Domain.Services 作为后续重构项 | S3、S4、S7、S8 |
| **策略族去反向依赖**——播放效果决策暂留应用层策略插件 / Fragment，先由 Solution 显式连线并删除 `StageStrategy` 接口；领域化后置 | S6 |

---

## 2. 总体设计

### 2.1 模块结构与分工

```
                       Application / solution
    ┌────────────────────────────────────────────────────────┐
    │                  solution.ts（主类）                     │
    │    命令 Hook 编排 · assemble / switchTo / disassemble    │
    └──────┬───────────┬───────────┬───────────────┬─────────┘
       查表 │      建/拆段 │     挂载/连线 │          决策 │
           ▼           ▼           ▼               ▼
    registry.ts    factory/     fragments/     application services
    装配注册表       三段工厂      编排片段    ──▶  selectSolution
    Solution/Load   只管 MU 段：  订阅事件+Hook 决策 bufferPolicy
    Descriptor      建/拆/diff/   驱动段控制器      sendDecodePolicy
    （私仓方案填     头尾/段控制器  （§6）           seekStrategy…
      同一张表）                                   （先在应用层，Vitest 直测）

    ────────────── 依赖边界：编译期零 Framework 依赖 ──────────────
           │ 经契约注入                  │ Model 声明 / 领域事件
           ▼                           ▼
    Share.Contracts              Domain.Ports
    IStateMachine · IPipeline    IModelRegistry（单一事实源）
    IMuFactory · IPluginCtrl     DomainEventBus
    IEventEmitter
           ▲ 实现
    Framework / Infra（状态机、Pipeline、控制器、具体 MU）
```

一句话分工：**Solution 决定"装什么、何时装"，Registry 回答"有哪些可装"，Factory 负责"怎么装一段"，"该装哪个"的决策先归应用层纯函数 / 策略服务，装好之后的持续驾驶归 Fragment**。插件中的 seek、水位、丢帧、自适应缓冲等播放效果决策当前留在应用层；迁移到领域层只作为后续跟进重构项。五者均不做数据加工——数据加工在 MU，帧数据在 MU 间零间接直推（蓝图 §3.1），本文全部机制都在低频的控制面。

### 2.2 职责去向总表（覆盖 PluginSolution 全部 537 行）

| 现职责 | 现位置 | 去向 |
|---|---|---|
| 命令 Hook 编排（pre / post） | `preCommandHook / postCommandHook` | **Solution 主类**——直接注册到 `IStateMachine`（§3.2） |
| URL 推断 loadMode / playMode | `checkUrl` 内 `Url.getLoadMode/getPlayMode` | **Share.Utils**（无状态工具） |
| 方案选型 + 能力校验 | `solutionSelector.checkSolution` + `context.updateSolution` throw | **Application.Solution.selectSolution** 纯函数（§5.1）；后续可评估迁 Domain.Services |
| 三元组状态写入 | `context.updateXxx` 写 `context.data` | **Domain 持有**，Solution 独占写权，data 只读投影（§3.3） |
| 三段 Factory 创建 | `switch` 硬编码 `new` | **装配注册表**（descriptor 驱动，§4.1） |
| 段的建 / 拆 / diff | Factory（保留资产） | **三段 Factory 瘦身保留**（§4.3） |
| Model 创建 | Factory 内 `new FrameModel(context)` 等 9 处（6 处 playModel + 3 处 streamModel） | **`IModelRegistry.switchStreamModel / switchPlayModel`**，Solution 装配前统一声明 |
| 段间接线 | `connectStage` 手工序列 | **`IPipeline.updatePipeline(diff)` 原子接线**（§4.4） |
| 新增 MU 状态追齐 | `baseFactory.handleAddMus` 直接 dispatch | **下沉 PipelineController**（Infra 横切，§4.4） |
| 方案随附插件生命周期 | Factory `createPlugins / clearPlugins` | **Solution 按 `descriptor.fragments` 统一挂载**（§4.2、§6.3） |
| 跨方案全局插件（NoSleep 等） | 各 PlayFactory 复制粘贴 `new`（`wasmPlayFactory.ts:256` 等 4 处，留有 todo 注释） | **Bootstrap 一次性挂载**（player 生命周期，判据见 §6.1） |
| StateMachineMode 切换 | `updateStateMachineMode` | Solution（经 `IStateMachine` 契约） |
| `StageStrategy` 反向接口 | `updateNextStage / getLoad(Play)Strategy` | **删除**——片段上报事实，Solution 决策装配（§6.3） |
| Attach / Detach、SetVolume、MuCreated→AddMu | 各杂项 Hook | **移出 Solution**：归 PlayerIndex / Bootstrap / Infra（§8） |

---

## 3. Solution 主类

### 3.1 契约依赖（Bootstrap 构造注入）

```typescript
// packages/application/src/solution/solution.ts
export interface SolutionDeps {
  // Share.Contracts —— 编译期零 Framework 依赖
  stateMachine: IStateMachine;     // Hook 注册 / updateStateMachineMode / 发命令
  pipeline: IPipeline;             // DAG 原子接线（updatePipeline）
  muFactory: IMuFactory;           // 按 MuKey 建 MU（App 不 import 具体 MU 类）
  pluginCtrl: IPluginController;   // 编排片段挂载 / 卸载（消费 Application.PluginBase / IPlugin）
  events: IEventEmitter;           // 应用事件订阅
  // Domain.Ports + Application Services
  registry: IModelRegistry;        // switchStreamModel / switchPlayModel + 稳定视图
  domainBus: DomainEventBus;       // 领域事件订阅
  services: SolutionServices;      // 应用层 selectSolution / 策略 helper；领域化后置
  // Share.Context
  context: PlayerContext;          // config 快照 + data 只读视图
}

export class Solution {
  constructor(private readonly deps: SolutionDeps) {}

  attachHooks(): void;             // Bootstrap 调用：注册 pre / postCommandHook
  dispose(): void;                 // 注销 Hook、释放订阅

  // 装配三动作 —— 仅由命令 Hook 内部触发，不对外暴露
  private assemble(decision: SolutionDecision): Promise<Result<void, ErrorBase>>;
  private switchTo(decision: SolutionDecision): Promise<Result<void, ErrorBase>>;
  private disassemble(): Promise<void>;
}
```

对比 v5.x 的关键差异：**没有 `getController`、没有 `getContext().updateXxx`、没有对具体 Factory / MU / Model 类的 import**。Bootstrap（蓝图 §4.5 步骤 ⑤）是唯一知道实现的地方。

配套边界调整：`PluginBase` 从 Framework 迁到 Application，成为 Plugins / Fragments 共同基类；Framework 侧只实现 `IPluginController` 并消费 `IPlugin` 契约。因此 `application/solution` 可以引用 `PluginBase`，但它不再是 Framework 具体类。

### 3.2 命令 → 行为映射（编排骨架）

Hook 时机与返回语义沿用 v5.x 的 pre / post 分层，本轮拆分不改 `CommandHook` 契约，不新增结构化 abort，也不把 Switch 从 post hook 迁到 pre hook。命令 Hook 只作为 Solution 接入状态机的编排入口；失败处理、命令回执与 hook 中止语义都由阶段 0 快照锁住，保持现状。

| 命令 | 时机 | Solution 行为 |
|---|---|---|
| Init | pre | 首次决策 + `assemble`（Model 声明 → 三段建 → 原子接线 → 片段挂载） |
| Load / Play | pre | `selectSolution` 重决策：有变化 → `switchTo`；无变化 → 转发 `load / play` 给当前 Play 片段句柄 |
| Switch | post | 沿用 v5.x 时机：决策 → `switchTo` |
| Stop / Error | post | `resetFragments`——卸载并重挂编排片段（段与图保留），为下次播放准备干净状态 |
| Reset | post | `disassemble` + 触发内部 Init 命令重新 `assemble` |
| Destroy | post | `disassemble`（段销毁、片段卸载）+ `dispose` |

决策失败（能力不支持、playMode 冲突等）的错误上报与命令后续行为保持 v5.x 现状；本文只要求决策逻辑集中到 `selectSolution`，不把错误流优化作为 Solution 拆分的前置条件。

### 3.3 三元组的归属：Domain 持有数据，Solution 独占写权

`loadMode / playMode / solution` 三元组归**领域模型**持有，Solution 不自持副本。理由：其中两个本就是 Domain 判别联合的标签——PlayModel 的判别标签是 `solution`，StreamModel 家族的判别维度是 `loadMode`。若 Solution 再存一份，即同一事实的第二份存储，必然存在"标签说 Mse、实例是 FrameModel"的不一致窗口。**单一事实源就是 ModelRegistry 的 current 指针表**。

| 状态 | 归属 | 读取 | 变更通知 |
|---|---|---|---|
| `solution` | play 聚合判别标签（已有，不新增字段） | `getView('play').solution` | `PlayModelSwitched`（已有） |
| `loadMode` | stream 聚合判别标签（已有） | `getView('stream').loadMode` | `StreamModelSwitched`（已有） |
| `playMode` | StreamModel 字段——直播 / 点播是**流的性质**；切换时随决策注入，原地变更走语义方法 | `getView('stream').playMode` | `PlayModeChanged`（DomainEvent 清单新增，需在 domain-model-design.md §5.2 登记） |

三条配套规则：

- **写权独占于 Solution**：只有 Solution 在命令流边界经 `registry.switchXxx` / 语义方法触发变更；Model 不感知"为什么切"（**策略在 App，机制在 Domain**）。`context.updateSolution / updatePlayMode / updateLoadMode` 三个业务方法删除（Context 骨架化，蓝图 §2.5）；playMode 变化伴随的 `updateStateMachineMode` 也由 Solution 驱动。
- **读是纯投影**：`context.data` 中的三元组是对 registry views 的投影——不是第二存储。由此确立普适规则：**data 只读视图 = models 投影**；`url / volume / isAttached` 等 data 杂项最终按同一判据找归宿（如 url 归 StreamModel），超出本文范围但规则一致。
- **过程态例外**：`SolutionDecision.changes` 这类"决策与执行之间"的瞬时值是 Solution 内部局部变量，不进 Model——进 Model 的只是决策的**结果**。

`context.updateXxx` 删除前必须把副作用逐项迁走，避免把"上帝方法"删成行为缺口：

| 现副作用 | 新归属 | 触发时机 |
|---|---|---|
| 显式配置冲突校验（固定 playMode / solution 不允许切换） | 应用层 `selectSolution` 返回 `Err(ConfigError)`；后续可迁 Domain.Services | 对应命令 Hook（沿用 v5.x 时机） |
| `SolutionChange` / `PlayModeChange` / `PlayerDataChange` | `DomainEvent` + EventAdapter 白名单映射 | `registry.switchXxx` 或 StreamModel 语义方法成功后 |
| 默认 buffer 配置随 playMode / loadMode 更新 | 应用层配置策略 / 现有插件决策计算，StreamModel 语义方法落值；后续可提纯为 BufferPolicy | 三元组变更后、片段读取前 |
| `SolutionSelector.updateLimitOptions` 能力限制刷新 | `selectSolution(input.capabilities + current)` 每次值传入，不保留可变 selector 状态 | 每次决策 |
| 日志 `Switch xxx to yyy` | Solution / ModelRegistry 统一打 Track 日志 | switch 成功后 |

---

## 4. 装配注册表与三段 Factory

### 4.1 装配注册表：描述表替代 switch

```typescript
// packages/application/src/solution/registry.ts
export interface SolutionDescriptor {
  solution: SolutionType;
  createPlayFactory: (deps: FactoryDeps) => StageFactory;
  fragments: FragmentSpec[];                 // 该方案随附的编排片段清单（§4.2、§6）
  requiresLoadStage: boolean;                // Video 方案 = false（特例数据化）
  reusePipelineOnPlayModeChange: boolean;    // MSE / Fhls = false（v5.x todo 数据化）
}

export const solutionRegistry: Map<SolutionType, SolutionDescriptor>;
export const loadRegistry: Map<LoadMode, (deps: FactoryDeps) => StageFactory>;
```

- `initLoadPipelineFactory / initPlayPipelineFactory` 的两个 `switch` 消失，Solution 只查表；
- v5.x 散落在 if 里的特例（Video 无 Load 段、MSE/Fhls 流水线不可复用）收敛为 descriptor 字段——新增方案 / 改特例只动数据不动 Solution；
- 该注册表与私仓物理拆分方案（规划中）的 `playRegistry` 是**同一挂载点**：默认方案由 `autoRegister` 填表，私仓方案 IIFE 加载后填同一张表。

### 4.2 FragmentSpec：片段清单的结构（草案，待评审）

`fragments` 是数组，因为**一个方案挂的从来不是一个策略插件，而是一组各司其职的协作插件**——v5.x `createPlugins` 实际拼装"方案默认插件 + 主策略 + 附加插件（含条件挂载）+ 全局插件"四路来源（如 Wasm 点播至少挂 `PluginVodWasmStrategy + PluginSystemLoad + PluginVodSelfAdaptiveBuffer`）。数组把这堆散落在 12 个 Factory 子类 override + if 里的命令式拼装，收敛为每方案一张可审阅的清单。注意收敛的只是**方案随附**的插件——v5.x 混在同一堆里、实际与方案无关的全局插件（如 `PluginNoSleep`）不进清单，升为 Bootstrap 挂载（判据见 §6.1）：

```typescript
// packages/application/src/solution/registry.ts（草案）
export interface FragmentSpec {
  key: FragmentKey;                            // 稳定标识（挂载 / resetFragments / 日志定位）
  stage: 'load' | 'play' | 'none';             // 归属段；requiresLoadStage=false 时 load 片段自动跳过
  playModes?: PlayMode[];                      // 适用 playMode（缺省全部）——直播 / 点播片段之分
  when?: (config: PlayerConfig) => boolean;    // 条件挂载（v5.x if 逻辑数据化，如 bufferMode=Auto 才挂自适应缓冲）
  needs?: FragmentKey[];                       // 横向依赖：决定实例化顺序与句柄注入（§6.3）
  create: (deps: FragmentDeps) => PluginBase;  // Application.PluginBase；依赖显式注入，不持方案层引用
}

export interface FragmentDeps {
  controller: SegmentController | null;        // 本段段控制器（stage='none' 时为 null）
  handles: Partial<Record<FragmentKey, FragmentHandle>>;  // needs 声明的片段句柄（如 VodLoadHandle）
  services: SolutionServices;                  // 应用层决策函数 / 策略服务；领域化后置
  events: IEventEmitter;
  domainBus: DomainEventBus;
  context: PlayerContext;
}
```

Solution 装配时按 `needs` 拓扑序遍历清单：过滤（stage / playModes / when）→ `create(deps)` 实例化 → 经 `IPluginController` 挂载。`resetFragments` 即对同一清单再走一遍。本结构是对方案接入方的公开契约（§8 文档同步），字段变更需登记。

`PluginBase` 位于 Application，提供事件订阅、Hook 注册、命令发送、只读 ModelView 获取等应用层能力；Framework 的 `PluginController` 只通过 `IPlugin.apply(api) / destroy()` 契约管理插件实例。由此 Fragment 可以继承 `PluginBase` 而不引入 Framework 编译期依赖。

### 4.3 三段 Factory 瘦身：只管 MU 段

`LoadFactory / ProcessFactory / PlayFactory` 与 `updatePipeline + diff` 增量替换机制是 v5.x 最有价值的资产（蓝图 §4.3），**保留骨架、剥除越权**：

```typescript
// packages/application/src/solution/factory/stageFactory.ts
export abstract class StageFactory {
  constructor(protected deps: FactoryDeps) {}  // { pipeline: IPipeline; muFactory: IMuFactory; context }

  protected abstract muSpecs(options: StageOptions): MuSpec[];  // 声明式：本段要哪些 MU

  createSegment(options: StageOptions): Promise<void>;   // muFactory.create + pipeline.append
  updateSegment(options: StageOptions): Promise<boolean>; // diff 增量（保留资产）
  destroySegment(): Promise<void>;
  head(): MuKey | null;
  tail(): MuKey | null;

  abstract createController(): SegmentController;  // 段控制器（FrameController 等，供片段驱动本段）
}
```

相对 v5.x BaseFactory 的四处剥除：

| 剥除项 | 去向 | 治理点 |
|---|---|---|
| `createPlugins / createSolutionPlugins / createGlobalPlugins` 及插件持有 | Solution 按 `descriptor.fragments` 挂载（§4.2） | S7 |
| `this.context.playModel = new XxxModel(context)` | 旧段销毁后、新段创建前调 `registry.switchPlayModel(solution)`（domain-model-design.md §6） | S7 / M2 |
| `handleAddMus` 内按播放器状态 dispatch 追齐 | 下沉 PipelineController（§4.4） | 应用层不可 dispatch |
| `this.mus` 实例列表（`getTailMu()` 等） | **实例所有权归 PipelineController**：节点带段归属标签（load / process / play / external），Factory 按标签向 pipeline 查询本段成员 | 单一事实源（与 §3.3 三元组同判据） |

剥除 `this.mus` 后 Factory 趋于**无状态**：只回答"本段目标形态"（`muSpecs(options)`），diff = 目标 spec 列表 vs 向 pipeline 查得的当前段成员，三个 Segment 方法全部翻译成 `IPipeline` 调用，全程以 `MuKey` 寻址（`head() / tail()` 签名即证）——application 层自始至终不持 MU 实例引用，与"App 不 import 具体 MU 类"（§3.1）同一条边界。v5.x 的 `Factory.mus` 与 Pipeline 节点表是同一事实的两份存储；且动态插入（§4.4 `useMediaPlugin`）不经 Factory，若 Factory 自持清单，动态节点在其账本上不存在，下次 diff 必然误删或绕接——**只有 PipelineController 能看到全部节点，它是唯一有资格的账本**。

### 4.4 原子接线与状态追齐下沉

**原子接线（治 S8）**：`connectStage` 的 disconnect×4 + connect×2 手工序列，替换为一次 `pipeline.updatePipeline(diff)`——Solution 计算目标接线（load 尾 → process 头 → process 尾 → play 头，process 为空则直连），差量交给 Pipeline 控制器在**同一同步帧内**完成。竞态保护复用三道闸：**命令串行 + `getMuNextStatus !== Running` 数据门禁 + 同步帧完成**，与 Model 切换的保护同源（domain-model-design.md §6.2）。

`IPipeline.updatePipeline` 是事务式图变更契约，不是 `append / disconnect / connect` 的薄封装：

```typescript
export interface PipelineDiff {
  removeNodes?: MuKey[];
  addNodes?: Array<{ key: MuKey; spec: MuSpec; segment: SegmentKind }>;
  edges: Array<{ from: MuKey; to: MuKey }>;  // 目标边集合，而非增量边
  externalAnchors?: Array<{ key: MuKey; position: SemanticPosition }>;
}

export interface IPipeline {
  updatePipeline(diff: PipelineDiff): Promise<Result<PipelineUpdateReport, ErrorBase>>;
  getSegmentNodes(segment: SegmentKind): MuKey[];
  getNode(key: MuKey): IMediaUnit | null;
}
```

事务语义：

1. **先校验后提交**：所有 `MuKey`、段归属、外部锚点、边合法性一次性校验；失败时图不变；
2. **单帧提交**：提交阶段同步替换目标边集合，期间不暴露半断半连图；
3. **失败回滚**：新增 MU 初始化 / 状态追齐失败时移除新增节点并恢复旧边；
4. **外部节点重锚定**：`external` 节点不参与段 diff 删除，只按 `SemanticPosition` 重新接入目标边；
5. **提交后追齐**：新增节点接入图后由 PipelineController 按 StateModel 视图补发 Init / Load / Play / Pause，追齐失败返回 `Err` 并回滚。

**状态追齐下沉**：蓝图规定 `IPipeline` 不暴露 dispatch（应用层不能绕过命令流派生命周期动作，边界见 §6.4），因此 v5.x `handleAddMus` 里"新 MU 按当前播放器状态补发 Init / Load / Play / Pause"的逻辑**下沉为 PipelineController 的图管理横切工作**——`append / updatePipeline` 时读 StateModel 视图自动对新增节点追齐。`useMediaPlugin` 动态插入 MU 走同一条路径，`MuCreated → sendCommand(AddMu)` 的插件侧粘合代码与 **`CommandKey.AddMu` 命令及其转移规则一并删除**；动态节点段归属标为 `external`（§4.3），段重建时按语义位置（AfterDecode / BeforeRender，蓝图 §5）重新锚定，不被段 diff 误删。

删除 AddMu 命令的两个配套条件：

- **subStates 登记同步下沉**：v5.x AddMu 转移规则做两件事——补发动作 + 把新 MU 追加进 StateModel `subStates`（`transitionRule/default.ts:197`）。`subStates` 是数据门禁 `getMuNextStatus`（`stateModel.ts:42`）的数据源，**只下沉补发不下沉登记，新 MU 的数据会被门禁永久丢弃**。因此 PipelineController 在节点接入图时经 StateModel 语义方法登记（v5.x 已有 `addMu/removeMu` 雏形，`stateModel.ts:47/53`），节点移除时对称摘除。
- **分级规则的具名例外**：追齐补发的是 lifecycle 类动作，是 §6.4 "lifecycle 只能由命令流生成"的**唯一具名例外**——它是 PipelineController（Infra 内部、dispatch 的所有者）的图管理横切，不经应用层，不破坏"应用层不可派 lifecycle"的边界。

---

## 5. 装配与切换流程

### 5.1 决策纯函数（Application.Solution Services）

v5.x `checkUrl` 四合一逻辑拆出纯函数决策（治 S4），能力矩阵校验合并进决策（`updateSolution` 的 throw 消失）：

```typescript
// packages/application/src/solution/services/solutionSelector.ts —— 纯函数，Vitest 直接单测
export interface SolutionSelectInput {
  url?: string;
  config: { playMode?: PlayMode; solution?: SolutionType };            // 用户显式配置
  current: { loadMode?: LoadMode; playMode?: PlayMode; solution?: SolutionType };  // 从 stream / play 视图取值切片传入（§3.3）
  capabilities: SolutionCapabilities;                                   // Infra 探测后值传入
  registered: SolutionType[];                                           // 已注册方案集合——Solution 从 solutionRegistry 键集取值传入（Domain 不查 App 注册表）
}
export interface SolutionDecision {
  loadMode: LoadMode; playMode: PlayMode; solution: SolutionType;
  changes: { loadMode: boolean; playMode: boolean; solution: boolean; process: boolean };
}
export function selectSolution(input: SolutionSelectInput): Result<SolutionDecision, ErrorBase>;
```

v5.x 分散在 `checkUrl / postSwitch / initSolution` 三处的"URL 推断 → playMode 冲突检查 → 能力降级 → 变化标记"收敛到这一个函数；Hook 时机保持现状，Solution 侧只剩"拿决策 → 执行装配"。决策**只在 `capabilities ∩ registered` 交集内选型**——按需加载 / 私仓方案 IIFE 未加载时该方案不在候选集，避免决策出查表必 miss 的方案；交集为空即决策失败，错误处理沿用当前调用点语义。配套暴露 `getAvailableSolutions(capabilities, registered)` 查询接口（蓝图 §5 治理点）。本阶段先放应用层，保持对注册表、能力探测和播放器配置语义的贴近；迁移到 Domain.Services 作为后续跟进项，需等输入输出契约稳定后再做。

### 5.2 主动切换时序（Load / Switch 命令携新 URL）

```
StateMachine              Solution                App Services / Registry / Factory
    │                        │                              │
    │ commandHook(沿用 v5.x 时机)                            │
    ├───────────────────────▶│                              │
    │                        │ selectSolution(input) ──────▶│ Application Service
    │                        │◀─ Result<SolutionDecision> ──┤
    │                        │                              │
    │  ①决策失败              │                              │
    │◀─ 现有错误处理语义 ─────┤ （行为由快照锁定）              │
    │                        │                              │
    │  ②无变化                │                              │
    │      转发 load(url) 给当前 Play 片段句柄                  │
    │                        │                              │
    │  ③changes 有变化 → switchTo(decision)：                 │
    │                        │                              │
    │                        │ (1) freeze + unmount old     │
    │                        │     fragments ──────────────▶│ PluginCtrl
    │                        │     （停止事件订阅与数据面驾驶）
    │                        │                              │
    │                        │ (2) 查 solutionRegistry /    │
    │                        │     loadRegistry 取 descriptor
    │                        │                              │
    │                        │ (3) 旧段 destroySegment ─────▶│ 三段 Factory
    │                        │     ★仍在旧 Model 指针下执行   │ （旧 MU destroy/reset
    │                        │                              │  不会误写新 Model）
    │                        │                              │
    │                        │ (4) switchStreamModel /      │
    │                        │     switchPlayModel ────────▶│ ModelRegistry
    │                        │     dispose 旧→new 新→视图即刻生效
    │                        │     发 Stream/PlayModelSwitched
    │                        │     （三元组随判别标签自动更新，data 投影一致）
    │                        │                              │
    │                        │ (5) 新段 createSegment ─────▶│ 三段 Factory
    │                        │                              │ （经 IMuFactory）
    │                        │                              │
    │                        │ (6) pipeline.updatePipeline  │
    │                        │     (diff) ─────────────────▶│ PipelineCtrl
    │                        │     ★原子接线（同一同步帧）      │ ★新增 MU 自动状态追齐
    │                        │                              │
    │                        │ (7) mount new fragments +    │
    │                        │     显式注入句柄（§6.3）        │ PluginCtrl
    │                        │                              │
    │◀─ (8) updateStateMachineMode(Default | VodDefault) ───┤
    │                        │                              │
    │ 命令后续（generateActions → dispatch → postHook）        │
    ▼                        ▼                              ▼
```

- **首次装配（Init）是同一流程的退化形态**：无旧段可拆，先 `switchStreamModel / switchPlayModel` 声明目标 Model，再按 Load → Process → Play 顺序建段后一次接线；
- **段重建粒度沿用 v5.x**：`changes.loadMode` 只重建 Load 段、`changes.solution` 只重建 Play 段、`changes.process` 走 Process 段 `updateSegment` diff——增量替换语义不变；
- playMode 未伴随 stream 切换的原地变更，走 StreamModel 语义方法同步（§3.3）。
- **生命周期硬约束**：旧段销毁必须发生在旧 Model 指针仍有效时；新段创建必须发生在新 Model 指针生效后。任何 `destroy/reset` 会访问 Model 的 MU，都依赖这条顺序避免清理旧资源时污染新聚合。

### 5.3 反向触发时序（中途解出 meta，动态插入解密 MU）

运行中发现流信息要求改变装配（典型：Demuxer 解出 meta 发现流加密，需在 Process 段插入 Decrypt MU）。v5.x 走 `stageStrategy.updateNextStage()` 反向回调；目标态**片段只上报事实，装配动作永远由 Solution 发起**（§6.3）：

```
Load 片段（Demuxer 侧）解出 meta：流是加密的
    │
    │  片段无权装配——只上报事实：
    │  写 StreamModel 语义方法 / 发应用事件（如 StreamInfoRevealed）
    ▼
Solution（订阅事实）
    │  重入 §5.2 流程：selectSolution 重决策
    │  → decision.changes.process = true
    ▼
ProcessFactory.updateSegment(diff)   —— 只插入 Decrypt MU，其余节点不动
pipeline.updatePipeline(diff)        —— 原子接线（同一同步帧）
PipelineController                   —— 自动对新 MU 状态追齐（§4.4），
                                        无需任何插件侧粘合代码
```

外部注入的解密模块经 `useMediaPlugin(plugin, 语义位置)` 进入，汇入同一条 `append / updatePipeline` 路径，追齐机制相同。

---

## 6. 编排片段（Fragment）

### 6.1 概念：方案随附的"运行时驾驶员"

Fragment 是 v5.x "策略插件"按装配归属收口后的应用层协作插件，**是一组各司其职的运行时驾驶员，不是一个巨型策略**（§4.2）。本轮先保持插件内播放效果决策在应用层，只去掉对 Solution 的反向依赖。边界三句话：

- **是什么**：挂载在播放器级 `IPluginController` 上、归属于某一段的 Application.PluginBase——享受事件 / Hook / 生命周期，依赖全部构造注入；
- **不是什么**：不挂在 MU 上（MU 不承载插件）、不出现在帧数据路径上（蓝图 §3.1：不给数据路径加拦截器）、不持有方案层引用；
- **干什么**：图接好之后的持续驾驶——订阅事件、读取 Model 视图快照、调用应用层策略服务或保留的插件内决策，经**段控制器**驱动本段 MU 做数据面机动。命令流管生命周期，Fragment 管状态内驾驶；**它只开车不修路，路（装配）归 Solution**。

并非所有插件都是 Fragment。插件挂载共三个入口，最终都经同一个 `IPluginController`，区别只在**谁挂、何时挂、跟谁陪葬**：

```
新插件来了，问两个问题：

Q1：需要段控制器 / 方案句柄，或需要随方案切换、Stop 重建吗？
    │
    ├─ 是 ──▶ ① descriptor.fragments（本章）
    │          Solution 装配时挂载，生命周期 = 一次装配
    │
    └─ 否 ──▶ Q2：播放器内置能力，还是外部业务扩展？
               │
               ├─ 内置 ──▶ ② Bootstrap 全局挂载（蓝图 §4.5）
               │            创建 player 时挂一次，生命周期 = player，
               │            方案切换不销毁重建
               │
               └─ 外部 ──▶ ③ PlayerIndex 对外 API
                            usePlugin（普通插件）/ useMediaPlugin（MU 节点，§4.4）
```

以 v5.x 被 Factory 复制粘贴的几个插件为例套判据：

| 插件 | 判定 | 入口 | 说明 |
|---|---|---|---|
| 屏幕常亮（`PluginNoSleep`） | 只订阅播放 / 暂停命令持有 wake lock，与方案无关 | ② Bootstrap | v5.x 被 4 个 PlayFactory 各 `new` 一遍（`todo 抽离公共父类`），且随方案切换被无谓重建 |
| 动态 buffer（`Plugin(Vod)SelfAdaptiveBuffer`） | 点播 / 直播两个片段、`bufferMode=Auto` 条件挂载、调节对象依赖方案 Model 与段 | ① fragments | 本轮保留水位决策在应用层插件 / Fragment 内，按 `playModes + when` 声明挂载；后续再评估提纯为 BufferPolicy |
| 系统负载（`PluginSystemLoad`） | 与方案无关，但仅帧类方案需要负载降级 | ① fragments | `stage: 'none'`，随需要它的方案清单声明 |

### 6.2 当前边界：先去反向依赖，暂缓两半拆分

v5.x `strategy/` + `vod/` 目录（直播 / 点播共 30 个文件）混着两种性质的代码：一类是 seek、水位、丢帧、自适应缓冲等播放效果决策；另一类是事件订阅、Hook、段控制器调用等编排胶水。原目标是按蓝图 §2.3 立刻拆成两半，但这会直接改写播放效果逻辑，影响面大且不易用单元测试完整覆盖。因此本轮收窄为：

| 内容 | 当前去向 | 后续跟进 |
|---|---|---|
| **播放效果决策**：送解码水位与时机（`wasmSendDecodeStrategy` / `wcsSendDecodeStrategy` 核心计算）、渲染调度（`sendRenderStrategy` / `liveSendRenderStrategy`）、Seek 目标选择（`frameBufferSeekStrategy` / `videoSeekStrategy`）、丢帧（`dropVideo/AudioStrategy`）、自适应缓冲（`selfAdaptiveBufferController`） | 继续留在应用层策略插件 / Fragment 内；只做依赖注入与反向依赖移除所需的最小改造 | 等 e2e 与录制用例充分后，再提纯为应用层策略服务或 Domain.Services；输入为 Model 视图快照 + 配置，输出结构化决策 |
| **编排胶水**：各 `pluginXxxStrategy` 的事件订阅、命令 Hook、`controller.load/play/seek` 调用、fillBuffer 触发 | 作为方案随附 Fragment 由 `FragmentSpec` 声明和挂载；可保留原目录逐步迁移 | 后续策略纯化时再按需要搬到 `solution/fragments/` |

因此本轮不要求清空 `strategy/` 目录，也不要求把所有策略文件改名为 `fragments/`。能低风险迁移的编排壳可以先进入 `solution/fragments/`；涉及播放效果数值的策略文件继续保留在应用层，直到后续策略纯化专题处理。Fragment 的 v5.x 前身也不限于 `strategy/ + vod/` 目录：散在 `plugins/` 根目录、被 Factory 拼进插件数组的编排壳（`pluginSystemLoad.ts`、`plugin(Vod)SelfAdaptiveBuffer.ts` 等，§6.1 判据表）同样按风险分批迁移。

当前判断口诀：**涉及播放效果数值的先不动；涉及依赖方向、装配归属、横向协作的先收口**。后续纯化时再按"算该不该、多少、何时的进 Services；剩下订阅了谁、驱动了谁的留片段"拆分。

### 6.3 片段连线：删除 StageStrategy 反向接口

v5.x 的反向依赖链 `Factory.createStrategy(this)` → 片段持有 PluginSolution（`StageStrategy`）→ 回调 `updateNextStage / getPlayStrategy`，替换为**Solution 单向连线**：

```typescript
// 片段构造：依赖全部显式注入，不再持有方案层引用
class VodFrameFragment extends PluginBase {
  constructor(
    private ctrl: FrameController,          // 段控制器（PlayFactory.createController 提供）
    private load: VodLoadHandle,            // Solution 连线时注入，替代 stageStrategy.getLoadStrategy()
    private services: SolutionServices,     // 应用层策略服务；可为空，具体决策也可暂留 Fragment 内
  ) { super(); }
}
```

三种依赖方向的处理：

- **横向依赖**（play 片段用 load 片段）：Solution 按 `FragmentSpec.needs` 实例化时**显式传入句柄**，依赖关系在装配清单一目了然；句柄接口（`VodLoadHandle` 等）声明于 `fragments/contracts.ts`；
- **反向触发**（运行中要求换段 / 改图）：改为**片段只上报事实**——写 StreamModel 语义方法或发应用事件，Solution 订阅后自行走 §5.3 流程。装配动作永远由 Solution 发起，片段无权触发装配；
- **正向供给**：段控制器接口（`FrameController / MseController / VodLoadController` 等）保留并移入 `fragments/contracts.ts`——Factory 对片段的供给，方向合法。`StageStrategy / LoadStageStrategy / PlayStageStrategy` 接口删除。

**跨段协作范例（seek 硬重拉）**——横向句柄该由谁实现的判例：

```
用户 seek(t)  ── sendCommandImmediate 白名单进命令流（控制面知情）
    ▼
Play 片段 VodFrameFragment
    │  调应用层 seek 策略（或保留的 Fragment 内决策）——三分支决策
    │   ①目标帧在解码后缓存 → ctrl.dropDecodedBuffer(…)  ┐ 本段机动：
    │   ②在解析后缓存      → ctrl.dropDemuxedBuffer(…)  ┘ 走 FrameController
    │   ③都不在 → 硬 seek：
    ▼
    load.startLoadFragment(t)      ← VodLoadHandle，Solution 装配时注入
    ▼
Load 片段 VodLoadFragment（v5.x pluginVodBaseLoadStrategy 后继）
    │  维护本侧编排状态：hasStartedLoadData、seek 后 fillBuffer 锁定、续拉判断…
    ▼
    ctrl.xxx(…)                     ← VodLoadController 驱动 Loader 从 t 重拉
```

`VodLoadHandle` 由 **Load 片段实现**而非直接暴露 Load 段控制器给 play 侧，两条理由：段控制器是 capability 式授权、muKeys 天然限定本段，交给 play 片段即允许越段裸操纵；且"从 t 重新加载"是 load 侧编排语义而非 MU 原语，绕过 Load 片段会使其编排状态失同步。分层原则：**play 片段说"意图"，load 片段翻译成本段"机动"**。

### 6.4 控制面与数据面：动作分级

蓝图两条规则（§3.2 "命令是唯一改变播放状态的通道"、§4.4 "IPipeline 不暴露 dispatch"）与 §2.3/§4.3 "Plugins 经 Dispatcher 给 MU 发 Action"并不冲突——**它们管的不是同一个平面**：

| 平面 | 内容 | 通道 | 判据 |
|---|---|---|---|
| **控制面** | 生命周期状态转移（Idle → Loading → Playing → …） | 命令流：唯一通道、串行、Hook 可见、可追溯 | 动作改变 PlayerStatus |
| **数据面** | 状态内机动：丢缓存 / 冲刷解码器 / 指定时间戳重拉 / 送解码节奏 | 片段经段控制器（受控通道） | 动作不改变 PlayerStatus |

**动机用例**：Seek 是反馈式编排——读水位 → 三分支决策 → 定向控制 → 逐帧判断是否到达目标，还要处理 seek 重入（`frameBufferSeekStrategy.ts:40-96`）。命令流"查规则表 → 一次性扇出"表达不了反馈环：塞进转移规则表让状态机背上数据面细节，逐微步排命令队列则拖死逐帧反馈。因此数据面机动**必须**绕过命令中转——与 Model 写协议"MU 高频语义方法直调"（domain-model-design.md §4.2）同为**具名的必要妥协**：高频 / 反馈路径绕过中转，但走受控通道。Seek 命令本身仍走 `sendCommandImmediate` 白名单进入（控制面知情），后续机动在数据面完成。

**边界的结构化保证**（两条硬约束，防止受控通道退化为后门）：

1. **动作分级**：`ActionKey` 在 Share.Contracts 定义处显式分两类——**lifecycle 类**（Init / Load / Play / Pause / Stop / Destroy）仅状态机 dispatcher 可派、只能由命令流生成；**data-plane 类**（DropBuffer / FlushDecoder / SendBuffer / Seek 机动等）段控制器与 `PluginBase.dispatch` 门面可派。dispatch 入口按分级校验，越级派发抛 `ErrorBase(IllegalActionDispatch)`。分级归属是每个 ActionKey 的必填元数据。
2. **段控制器优先，裸门面收窄**：片段控制 MU 一律走段控制器——capability 式授权：只暴露本段合法机动的**具名方法**，"能对谁做什么"编译期即受约束。`PluginBase.dispatch(action, muKeys?)` 仅作通用插件逃生舱保留，同受分级校验，新代码不推荐。

配套约束：数据面编排中对 Model 的裸字段写（如 `frameBufferSeekStrategy.ts:98` 的 `frameModel.lastVideoRenderPts = Infinity`）由写协议收口为语义方法（domain-model-design.md §4.2）。**动作分级管"对 MU 的操纵"，写协议管"对 Model 的写入"——两端受控，数据面通道才算闭合**。

---

## 7. 迁移路径

### 7.1 与 domain-model-design 的顺序约定（两文共同剧本）

- **仅 M1–M2 前置**（domain 包类型 + ModelRegistry 落地、getter 委托，行为保持，约一周）——Solution 重构的核心动作是重组 Model 切换时序，Registry 稳定视图让切换可被安全重组，否则僵尸引用 bug 会在重排中复活且难被装配测试捕获；
- **M3（Factory `new` 收口）并入本文步骤 4（Factory 瘦身）**——两文同一改动，一次做完；
- **充血化（M4–M5）整体后置**于本文全部步骤——策略去反向依赖期间保留 Model 裸字段读写，后置充血化统一收口。插件决策领域化另列后续专题，不阻塞本轮 Solution 拆分。

### 7.2 分步实施（每步可独立合入）

| 步 | 内容 | 备注 |
|---|---|---|
| 1 | **Contracts + Application.PluginBase 迁移**：先抽 `IPlugin / IPluginController / PluginApi` 等 shared contracts，再将 `PluginBase` 从 Framework 迁到 Application | 为 Fragment 继承 PluginBase 但不依赖 Framework 铺路 |
| 2 | **Pipeline 事务契约落地**：实现 `PipelineDiff / updatePipeline`、段归属、external 重锚定、状态追齐与失败回滚 | 先在现有 PluginSolution 下替换 `connectStage` 的接线机制 |
| 3 | **方案选型决策收敛**：`checkUrl / postSwitch / initSolution` 收敛为应用层 `selectSolution` 纯函数；PluginSolution 改为消费 `SolutionDecision`，Hook 时机保持现状 | 先放应用层 / 现 framework 过渡位置；迁 Domain.Services 作为后续评估项，纯重构行为不变 |
| 4 | **Factory 瘦身**：Model `new` 改 `registry.switchXxx`；插件管理抽回 PluginSolution；`handleAddMus` 追齐下沉 PipelineController | 含 domain-model-design M3；必须遵守"旧段销毁后、新 Model 切换前"时序 |
| 5 | **注册表化**：两个 `switch` 改查 `solutionRegistry / loadRegistry` + `FragmentSpec` 清单落地 | 与私仓拆分方案（规划中）的"注册化"步骤同一改动 |
| 6 | **策略去反向依赖**：删 `StageStrategy`，片段改构造注入 + 事实上报；插件内播放效果决策留在应用层，不做两半拆分 | Model 裸字段读写暂留（§7.1）；策略纯化 / 领域化后续跟进 |
| 7 | **主类剥离**：Solution 脱离"上帝插件"身份，`SolutionDeps` 契约注入，Bootstrap 创建并 `attachHooks`；删 `pluginSolution.ts` | Solution 可使用 Application.PluginBase 体系下的 Fragment，但自身不继承 PluginBase |
| 8 | **Context 副作用收口**：删除 `context.updateSolution / updatePlayMode / updateLoadMode`，按 §3.3 表迁移事件、buffer policy、能力限制、日志 | 删除前必须有行为对照测试 |
| 9 | **上闸**：dependency-cruiser 规则（`application/solution` 不得 import framework 实现与具体 MU 类）进 CI | 与 domain-model-design 步骤 6 合并执行；同步加入 `PipelineDiff / FragmentSpec` 契约快照测试 |

### 7.3 文件映射（v5.x → 目标）

| v5.x（`packages/player/src/plugins/solution/`） | 目标（`packages/application/src/solution/`） |
|---|---|
| `pluginSolution.ts`（537 行） | `solution.ts` + `registry.ts`（重写拆分） |
| `factory/xxxFactory.ts` × 12 | `factory/` 瘦身 StageFactory 家族 |
| `strategy/` + `vod/`（30 文件） | 本轮保留在应用层，先删除反向依赖；低风险编排壳可逐步迁 `fragments/`，策略纯化 / 领域化后续处理（§6.2） |
| `pluginSystemLoad.ts`、`plugin(Vod)SelfAdaptiveBuffer.ts` 等（`plugins/` 根目录，被 Factory 拼装） | 按判据进入 Bootstrap 或 fragments；涉及播放效果决策的部分先留应用层，后续再提纯；`pluginNoSleep.ts` 例外——升 Bootstrap 全局（§6.1 判据） |
| `strategy.types.ts` 的 `StageStrategy` | 删除；段控制器与句柄接口迁 `fragments/contracts.ts` |
| `solutionSelector`（实际位于 `framework/src/common/solutionSelector.ts`，持 Context 引用） | `application/solution/services/solutionSelector.ts`（去 Context 化重写；迁 Domain.Services 后续评估） |

---

## 8. 非核心事项（简述）

- **杂项 Hook 归属**：`postAttach / postDetach`（写 `isAttached` + 发事件）归 PlayerIndex 侧；初始化 `sendCommand(Init) + SetVolume(0)` 归 Bootstrap 收尾——均与方案装配无关，不进 Solution。
- **Video 方案特例**：v5.x 在 `updateNextStage` 里手工 `removePlugin` 摘除 Load 策略；目标态由 `requiresLoadStage: false` + `FragmentSpec.stage` 声明，装配时自然跳过，特例代码消失。
- **postStop 重挂片段语义保留**：Stop / Error 后卸载重挂片段（段与图不动），保证下次播放状态干净——v5.x 验证过的行为，仅换执行者（Factory → Solution）。
- **与私仓拆分的关系**：本文是架构分层拆分（横切职责），私仓拆分（规划中，文档尚未落地）是保密代码物理拆分（纵切仓库）；正交，唯一交汇 §4.1 注册表。建议本文步骤 5 先行，私仓方案后续按 descriptor 注册，无需二次改造。
- **测试策略**：Solution 主类对 `SolutionDeps` 全接口 mock，单测"命令 → 装配动作序列"（如 Load 变 URL 应产生 unmountFragments → destroySegment → switchModel → createSegment → updatePipeline → mountFragments 序列）；`selectSolution` 与可提纯的策略 helper 在应用层 Vitest 直测；播放效果策略保留 e2e / 行为快照回归，迁 Domain.Services 时再补领域层用例；段 Factory 的 diff 逻辑单独测。
- **性能**：切换是低频路径（命令级），不触碰每帧数据推送路径；注册表查询与决策纯函数开销相对 v5.x switch 无感。
- **文档同步**：`PipelineDiff`、`SolutionDescriptor / FragmentSpec` 字段、`SolutionServices` 清单与 `ActionKey` 动作分级表（§6.4）是对方案接入方的公开契约，变更需在本文登记并过 review。
