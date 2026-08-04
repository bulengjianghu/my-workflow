# 当前最小可行版本模块逐项清单

> 文档状态：草稿，仅描述当前代码结构，不构成已批准规范。  
> 整理日期：2026-08-03。  
> 关联总览：[当前最小可行版本模块架构与执行流程分析](./当前MVP模块架构与执行流程分析.md)。

## 概念黑话说明（先读）

本文正文统一使用中文领域概念。反引号中的英文只表示必须与代码精确对应的类型、函数、字段或枚举值，不应把它当成另一套业务概念。

| 中文概念 | 代码或常见英文 | 简明含义 |
| --- | --- | --- |
| 最小可行版本 | `MVP` | 当前首版可交付范围，不表示临时原型 |
| 领域内核 | `Core` | 保存定义规则、调度算法和业务不变量的纯逻辑层 |
| 契约层 | `Contracts` | 定义跨模块数据形状并执行运行时校验的边界层 |
| 应用编排层 | `Application` | 把领域决定组织成幂等、可恢复用例的层 |
| 适配器层 | `Adapters` | 把能力接口落实到 CLI、Git、SQLite、进程和文件系统 |
| 桌面端 | `Desktop` | Electron 进程、IPC、界面和生产组合边界 |
| 界面进程 | `Renderer` | 只负责展示和发起受控用例的浏览器进程 |
| 预加载桥接 | `Preload` | 在界面进程和主进程之间暴露白名单接口 |
| 主进程 | `Main` | 管理窗口、IPC 和工具进程生命周期的 Electron 进程 |
| 工具进程 | `Utility Process` | 唯一可以写业务数据和运行工作区的进程 |
| 运行 | `Run` | 一个运行快照在指定项目基线上的完整执行过程 |
| 定义修订 | `DefinitionRevision` | 工作流定义校验后形成的不可变版本 |
| 运行快照 | `RunSnapshot` | 一次运行实际使用的定义、配置、输入和安全策略副本 |
| 节点激活 | `Activation` | 调度器对某个节点的一次逻辑访问 |
| 节点尝试 | `Attempt` | 节点激活中的一次实际模型或命令执行 |
| 节点结果 | `NodeOutcome` | 由进程事实和结构校验形成的机械执行结果 |
| 外部操作 | `Effect` | 调度决定要求执行、并以意图和结果分别留痕的外部动作 |
| 外部操作意图 | `EffectIntent` | 外部操作真正开始前保存的待执行记录 |
| 外部操作结果 | `EffectResult` | 外部操作完成后保存并与意图核对的事实 |
| 能力接口 | `Port` | 应用编排层声明、由外层实现的能力边界 |
| 适配器 | `Adapter` | 能力接口面向某项具体技术的实现 |
| 组合根 | `Composition Root` | 创建具体模块并完成依赖注入的唯一装配位置 |
| 提交提议 | `CommitProposal` | 模型提出的交付意图；模型本身无权提交 Git |
| 交付边界 | `Delivery` | 供门禁验证的明确 Git 边界或提交 |
| 门禁 | `Gate` | 在明确提交上运行的机器可判定验证规则 |
| 协作问题单 | `CollaborationIssue` | 当前节点请求历史节点协作时携带的结构化问题 |
| 协作帧 | `CollaborationFrame` | 绑定请求者、协作者、轮次和检查点的控制记录 |

以下名称保留原样：代码标识符、文件路径、协议枚举，以及 Git、SQLite、CLI、IPC、API、JSON、Zod、Electron、React、Markdown 等技术或产品专名。

本文按“对核心业务正确性和运行主链路的影响”排序。大模块使用 H1，小模块使用 H2。每个小模块依次说明包含文件、职责、对外能力与契约、交互模块与交互方式。

重要程度排序如下：

1. 领域内核：决定工作流是否合法、下一步是什么；
2. 契约层：定义所有跨边界事实能否进入系统；
3. 应用编排层：把领域决定组织成幂等、可恢复的业务流程；
4. 适配器层：把应用端口落到 Git、CLI、SQLite、进程和文件系统；
5. 桌面端：提供最终进程、安全、IPC、UI 和生产组合边界。

# 1. 领域内核：领域规则与调度状态机

领域内核是最重要的业务正确性边界。它只保存稳定规则和纯状态转移，不直接访问 Electron、React、Git、SQLite、CLI 或文件系统。

## 1.1 工作流内核：运行调度与状态转移

工作流内核以“下一步决策、事件状态转移”两个核心能力和“领域不变量校验”一个贯穿机制，保证运行严格线性、协作有界且状态可证明；完整职责、调用关系、状态转移图和当前实现待优化项见[工作流内核设计](../design/工作流内核设计.md)。

## 1.2 定义内核：定义规范化与校验

**包含文件**

- [`packages/core/src/definition/validation.ts`](../../packages/core/src/definition/validation.ts)
- [`packages/core/src/definition/canonical.ts`](../../packages/core/src/definition/canonical.ts)

**模块职责**

- 对定义进行 NFC 规范化和稳定键排序；
- 生成带领域隔离前缀的规范化 JSON/摘要；
- 校验模型节点/命令节点、严格线性拓扑和后继映射；
- 校验执行能力引用、历史协作者、轮次上限和决策策略；
- 校验项目相对写入范围、真实路径和符号链接边界；
- 拒绝未知字段、控制字段和凭据字段。

**对外能力与契约**

| 能力 | 契约 |
| --- | --- |
| `canonicalJson(value, version)` | 返回稳定序列化字符串 |
| `canonicalHash(value, version)` | 返回稳定 SHA-256 摘要 |
| `validateWriteScope(scope, context)` | 返回规范化路径或 `ValidationIssue[]` |
| `validateWorkflowDefinition(input, options)` | 返回规范化定义和摘要，或结构化校验问题 |
| `ExecutionCapabilityCatalog` | 领域内核查询执行引用是否存在的抽象能力 |
| `WriteScopeContext` | 项目根目录、真实路径等路径校验上下文 |

**交互模块与方式**

- 应用层定义用例/运行准备 → 定义内核：同步校验定义和摘要；
- 工具进程定义处理器 → 定义内核：默认生产组合中直接调用定义校验；
- 执行能力目录（`ExecutionCapabilityCatalog`）→ 定义内核：以接口对象提供能力查询；
- 定义内核 → 契约层：复用决策策略等结构校验；
- 定义内核 → `node:crypto`：只用于稳定摘要，不访问文件系统。

## 1.3 领域内核包入口

**包含文件**

- [`packages/core/src/index.ts`](../../packages/core/src/index.ts)

**模块职责**

- 统一导出定义内核与工作流内核的公共 API。

**对外能力与契约**

- 包消费者通过 `@my-workflow/core` 导入公开函数、类型和错误；
- 本文件不包含业务逻辑。

**交互模块与方式**

- 被应用编排层、适配器层和桌面端通过静态导入使用；
- 不反向依赖这些外层模块。

# 2. 契约层：跨模块运行时契约

契约层是所有模块共享的边界语言。它的优先级高于具体用例和技术实现，因为任何模型输出、IPC 载荷、持久化事实和外部执行结果都必须先满足契约。

## 2.1 运行时结构校验与传输类型

**包含文件**

- [`packages/contracts/src/schemas.ts`](../../packages/contracts/src/schemas.ts)

**模块职责**

- 定义跨包、跨进程、持久化和模型输出的 Zod 运行时结构校验；
- 从结构校验推导 TypeScript 类型；
- 统一结构版本、稳定 ID、SHA-256、完整 Git SHA、相对路径和载荷上限；
- 为旧版执行/门禁只读数据保留兼容联合类型。

**对外能力与契约**

| 契约组 | 主要公开结构 |
| --- | --- |
| 定义与运行 | `definitionRevisionSchema`、`runSnapshotSchema` |
| 模型结果 | `nodeOutcomeSchema`、`commitProposalSchema` |
| 协作 | `collaborationIssueSchema`、`collaborationAdmissionResultSchema` |
| 人工决策 | `humanDecisionPointSchema`、`humanDecisionResponseSchema` |
| 门禁 | `gateDefinitionSchema`、`gateResultSchema`、`gateCompletionFactSchema` |
| 工作区 | `workspaceBootstrapDefinitionSchema`、`workspaceBootstrapResultSchema` |
| 外部事实 | `processFactSchema`、`gitFactSchema` |
| 全局限制 | `CONTRACT_LIMITS` |

关键判别联合：

```text
NodeOutcome =
  completed
  | collaboration_requested
  | waiting_for_user
  | failed
  | cancelled
```

**交互模块与方式**

- 桌面端 → 契约层：解析 IPC 载荷；
- 应用编排层 → 契约层：解析模型结果、门禁、协作、决策和快照；
- 领域内核 → 契约层：复用领域输入的结构语义；
- 适配器层 → 契约层：生成通过结构校验的进程事实、Git 事实、门禁结果；
- 所有交互都是结构校验 `parse/safeParse` 或 TypeScript 类型导入。

## 2.2 契约层包入口

**包含文件**

- [`packages/contracts/src/index.ts`](../../packages/contracts/src/index.ts)

**模块职责**

- 统一重新导出 `schemas.ts` 的全部结构校验和类型。

**对外能力与契约**

- 消费者统一从 `@my-workflow/contracts` 导入；
- 不暴露服务、I/O 或状态。

**交互模块与方式**

- 被领域内核、应用编排层、适配器层、桌面端单向依赖；
- 契约层不依赖任何项目内上层包。

# 3. 应用编排层：用例、编排与恢复

应用编排层把领域内核的纯决定转化为持久化、可恢复、有权限边界的业务流程。它通过能力接口使用外部能力，不绑定具体适配器。

## 3.1 编排能力接口：应用端口

**包含文件**

- [`packages/application/src/orchestration/ports.ts`](../../packages/application/src/orchestration/ports.ts)

**模块职责**

- 定义应用编排层与外部执行、存储模块、租约和命令幂等之间的反向依赖接口；
- 定义编排器读取和提交的持久化事实形状。

**对外能力与契约**

| 能力接口 | 能力 |
| --- | --- |
| `ExecutionAdapter` | `probe(config)`，返回 CLI 能力 |
| `AdapterRegistry` | 按适配器类型获取执行适配器 |
| `RunOrchestrationStore` | `getRun`、`commitEffectTransition` |
| `RunEffectExecutor` | `execute({run, effect})` |
| `RunLeaseStore` | 获取、续租、释放带隔离令牌的运行租约 |
| `CommandClaimStore` | 占用、读取结果、完成幂等命令 |
| `StoredRunFacts` | 快照、状态、审计记录、外部操作、结果等持久化视图 |

**交互模块与方式**

- 应用服务 → 能力接口：只调用接口；
- 适配器层 → 能力接口：SQLite、CLI、进程、Git 实现接口；
- 桌面端组合 → 能力接口：构造具体实现并注入应用编排层。

## 3.2 运行事实归并器：事实归并

**包含文件**

- [`packages/application/src/orchestration/run-fact-reducer.ts`](../../packages/application/src/orchestration/run-fact-reducer.ts)

**模块职责**

- 将快照、当前状态、审计记录、外部操作意图/结果归并为 `ReducedRunView`；
- 从追加事实中恢复节点激活、节点尝试、交付、门禁、检查点、准入结果等领域视图；
- 为工作流内核提供唯一且稳定的输入投影。

**对外能力与契约**

- `reduceRunFacts(run: StoredRunFacts): ReducedRunView`；
- 输入必须来自持久化存储模块；输出是纯值，不执行写入。

**交互模块与方式**

- `RunOrchestrator → RunFactReducer`：每个推进步骤前同步归并；
- `RunFactReducer → Orchestration Ports`：消费 `StoredRunFacts` 类型；
- 运行事实归并器（`RunFactReducer`）→ 工作流内核：结果被转换为领域内核调度输入。

## 3.3 运行编排器：主调度循环

**包含文件**

- [`packages/application/src/orchestration/run-orchestrator.ts`](../../packages/application/src/orchestration/run-orchestrator.ts)

**模块职责**

- 读取并归并运行事实；
- 把终态节点结果转换为领域内核事件；
- 请求领域内核计算唯一调度决定（`SchedulingDecision`）；
- 区分纯内部状态转换和外部外部操作；
- 在外部 I/O 前持久化外部操作意图，在完成后校验并提交外部操作结果；
- 遇到结果不明的异常时将运行转为 `Interrupted`；
- 循环推进直到稳定、等待用户或终态。

**对外能力与契约**

| 能力 | 契约 |
| --- | --- |
| `createRunOrchestrator(dependencies)` | 注入存储模块、外部操作执行器和必要控制能力 |
| `advanceRun({runId})` | 最多推进一个确定性步骤或一个外部操作 |
| `runUntilStable({runId, maxSteps?})` | 循环推进，默认有最大步数保护 |

外部操作生命周期：

```text
调度决定
→ 记录外部操作意图和意图摘要
→ 外部操作执行器执行
→ 校验外部操作标识、类型、摘要和结构
→ 保存外部操作结果、语义审计记录和下一状态
```

**交互模块与方式**

- 运行命令服务/恢复服务 → 运行编排器：异步方法调用；
- 运行编排器 → 运行存储：事务化调用 `getRun/commitEffectTransition`；
- 运行编排器 ↔ 工作流内核：同步决策和事件应用；
- 运行编排器 → 外部操作执行器：传递带外部操作身份的异步命令并接收结果；
- 运行编排器 → 人工决策/运行控制模块：传递纯计划和领域事件。

## 3.4 生产外部操作执行器：生产外部操作分发

**包含文件**

- [`packages/application/src/orchestration/production-run-effect-executor.ts`](../../packages/application/src/orchestration/production-run-effect-executor.ts)

**模块职责**

- 根据外部操作类型分发具体能力；
- 模型节点/命令执行、产物写入、检查点、交付、门禁、准备和终结；
- 在调用适配器前后校验外部操作与冻结快照身份；
- 将外部结果投影为编排器可提交的结构化结果。

**对外能力与契约**

- `createProductionRunEffectExecutor(dependencies): RunEffectExecutor`；
- 输入：`{ run: StoredRunFacts, effect: StoredEffect }`；
- 输出：包含同一 `effectId/kind/intentHash` 的外部操作结果；
- 终结必须验证工作区、末次交付和必需门禁。

**交互模块与方式**

- 运行编排器 → 生产外部操作执行器：异步执行一个已持久化外部操作；
- 生产外部操作执行器 → 执行/工作区/运行控制模块：直接函数调用；
- 生产外部操作执行器 → 适配器能力接口：注入式异步调用；
- 不自行决定下一个节点，结果必须返回编排器/领域内核。

## 3.5 运行命令服务：运行命令门面

**包含文件**

- [`packages/application/src/orchestration/run-command-service.ts`](../../packages/application/src/orchestration/run-command-service.ts)

**模块职责**

- 对桌面端暴露运行级用例；
- 为所有变更命令生成规范化请求摘要；
- 占用/重放/等待/拒绝幂等命令；
- 校验工具进程归属；
- 获取、续租和释放带隔离令牌令牌/代次的运行租约；
- 组合运行准备、编排器、恢复、人工决策和取消。

**对外能力与契约**

- `prepareRun`；
- `startRun`；
- `cancelRun`；
- `submitHumanDecision`；
- `resumeInterruptedRuns`；
- `getRunOwnership`。

所有变更调用必须携带稳定 `commandId`；相同 commandId 只能对应相同请求摘要。

**交互模块与方式**

- 桌面端工具进程 → 运行命令服务：IPC 处理器转换后的异步用例调用；
- 运行命令服务 → 命令占用存储（`CommandClaimStore`）：命令占用/结果；
- 运行命令服务 → 运行租约存储（`RunLeaseStore`）：带隔离令牌的运行租约；
- 运行命令服务 → 运行准备/运行编排器/恢复服务：应用内直接调用。

## 3.6 RunRecoveryService：中断恢复

**包含文件**

- [`packages/application/src/orchestration/run-recovery-service.ts`](../../packages/application/src/orchestration/run-recovery-service.ts)

**模块职责**

- 列出可恢复运行；
- 对账持久化外部操作意图、外部操作结果和外部证明；
- 清理或终止孤儿进程树；
- 能证明结果时补齐状态，不能证明时转为 `Interrupted`；
- 在恢复完成后重新进入编排器。

**对外能力与契约**

- `createRunRecoveryService(dependencies)` 返回恢复服务；
- 依赖存储模块提供可恢复的运行/进程归属/外部操作事实；
- 恢复不得盲目重放未知外部副作用。

**交互模块与方式**

- 工具进程启动流程/运行命令服务 → 恢复服务：启动恢复或显式恢复；
- `RecoveryService → RunControl.reconcilePendingEffect`：纯对账计划；
- `RecoveryService → ManagedProcessController`：终止和验证进程树；
- `RecoveryService → RunOrchestrator`：恢复到可推进状态后继续运行。

## 3.7 运行准备：运行准备

**包含文件**

- [`packages/application/src/run/prepare-run.ts`](../../packages/application/src/run/prepare-run.ts)

**模块职责**

- 读取并交叉校验定义修订 ID/摘要/结构校验；
- 校验定义中的外部引用；
- 能力探测并冻结有效执行配置；
- 创建或恢复 `my-workflow/<runId>` 分支/Git 工作树；
- 冻结输入、上下文、门禁、定义和工作区身份；
- 创建运行快照、初始状态、首个节点激活/节点尝试和审计记录。

**对外能力与契约**

- `prepareRun(input, dependencies)`；
- 相同幂等请求返回同一运行；
- 输出已准备运行运行，尚未执行节点。

**交互模块与方式**

- 运行命令服务 → 运行准备：异步用例调用；
- 运行准备 → 定义存储接口：读取不可变修订；
- 运行准备 → `resolveExecutionConfigs`：能力探测并冻结配置；
- 运行准备 → 工作区能力接口：创建分支和 Git 工作树；
- 运行准备 → 运行存储：原子创建初始运行事实。

## 3.8 RunControl：重试、取消、外部操作对账与终结

**包含文件**

- [`packages/application/src/run/run-control.ts`](../../packages/application/src/run/run-control.ts)

**模块职责**

- 根据持久化证明对账待处理的外部操作；
- 规划重试和恢复工作区；
- 规划取消，并要求进程树终止证明；
- 校验终结前置条件并生成运行结果。

**对外能力与契约**

- `reconcilePendingEffect`；
- `planRetry`；
- `planCancellation`；
- `finalizeRun`。

终结禁止存在活动的节点激活、协作帧、待处理的外部操作、不干净工作区、缺失末次交付或未通过的必需门禁。

**交互模块与方式**

- `RunRecoveryService → reconcilePendingEffect`；
- 运行命令服务 → `planCancellation`；
- 生产外部操作执行器 → `finalizeRun`；
- 主要以纯输入/输出计划交互，不直接操作 OS。

## 3.9 人工决策：人工决策

**包含文件**

- [`packages/application/src/run/human-decision.ts`](../../packages/application/src/run/human-decision.ts)

**模块职责**

- 从开启事实创建稳定人工决策点；
- 冻结可选项和决策上下文；
- 校验用户响应只选择已冻结选项；
- 支持相同响应的幂等提交，拒绝冲突响应。

**对外能力与契约**

- `createHumanDecisionPoint(input)`；
- `resolveHumanDecision(input)`；
- 决策前必须已有检查点；
- 决策 ID 由规范化事实稳定生成。

**交互模块与方式**

- `RunOrchestrator → HumanDecision`：创建等待用户的决策点；
- 运行命令服务 → 人工决策模块：解析桌面端提交的响应；
- 人工决策模块 → 契约层/领域内核规范化能力：校验结构并生成稳定 ID。

## 3.10 执行配置与能力目录

**包含文件**

- [`packages/application/src/execution/resolve-execution-config.ts`](../../packages/application/src/execution/resolve-execution-config.ts)
- [`packages/application/src/execution/execution-capability-catalog.ts`](../../packages/application/src/execution/execution-capability-catalog.ts)

**模块职责**

- 校验 Codex/Claude 模型配置、工具权限配置和适配器选项；
- 调用适配器能力探测获取可执行文件/版本/认证/结构化输出/新建/续接/取消能力；
- 生成配置摘要并冻结有效执行配置；
- 将应用编排层的适配器注册表和配置目录投影为定义内核可消费的能力目录。

**对外能力与契约**

- `resolveExecutionConfigs(input)`；
- `createExecutionCapabilityCatalog(input)`；
- 只有能力探测成功且能力满足定义要求的配置才能进入运行快照。

**交互模块与方式**

- 运行准备 → `resolveExecutionConfigs`：异步解析和能力探测；
- `resolveExecutionConfigs` → 执行适配器的能力探测接口：端口调用；
- `createExecutionCapabilityCatalog` → 定义内核：同步接口适配。

## 3.11 模型节点尝试与结果归一化

**包含文件**

- [`packages/application/src/execution/execute-agent-attempt.ts`](../../packages/application/src/execution/execute-agent-attempt.ts)
- [`packages/application/src/execution/outcome-normalization.ts`](../../packages/application/src/execution/outcome-normalization.ts)

**模块职责**

- 按运行与执行者维度读取和保存 CLI 会话；
- 根据代次、身份、清单、游标和 HEAD 决定完整新建或续接增量；
- 构造适配器新建/续接执行规格；
- 消费进程监管器流事件并持久化必要事实；
- 按机器事实优先级归一化唯一节点结果。

**对外能力与契约**

- `executeAgentAttempt(input, dependencies)`；
- `normalizeAttemptOutcome(input)`；
- 进程启动失败、取消、超时、信号、非零退出优先于模型协议正文；
- 只接受恰好一个通过 `nodeOutcomeSchema` 的终态。

**交互模块与方式**

- 生产外部操作执行器 → `executeAgentAttempt`：执行模型节点外部操作；
- `executeAgentAttempt` → 提示词投影器/组装器：生成完整或增量提示词；
- `executeAgentAttempt` → CLI 适配器/进程监管器：新建、续接和事件流；
- `executeAgentAttempt` → 会话存储：CAS 保存会话；
- `executeAgentAttempt → normalizeAttemptOutcome`：纯结果归一化。

## 3.12 提示词组装与投影

**包含文件**

- [`packages/application/src/prompt/prompt-assembler.ts`](../../packages/application/src/prompt/prompt-assembler.ts)
- [`packages/application/src/prompt/project-run-prompt.ts`](../../packages/application/src/prompt/project-run-prompt.ts)

**模块职责**

- 以固定顺序组装八段提示词；
- 生成提示词摘要、上下文清单和基础身份；
- 根据会话事实选择完整或续接增量；
- 从运行快照、运行事实、前序输出/协作输入/决策输入上下文和真实 HEAD 投影执行提示词。

**对外能力与契约**

- `assemblePrompt(input): PromptPayload`；
- `selectSessionPrompt(input)`；
- `createRunPromptProjector(dependencies)`；
- 预览与真实执行必须使用相同投影规则。

**交互模块与方式**

- 执行模块 → 提示词模块：同步组装；
- 提示词投影器 → 运行存储/Git 只读能力接口：读取事实和当前 HEAD；
- 桌面端提示词预览 → 提示词模块：默认组合当前存在部分内联投影；
- 提示词模块 → 领域内核 `canonicalHash`：生成稳定身份。

## 3.13 工作区交付与门禁

**包含文件**

- [`packages/application/src/workspace/workspace-delivery.ts`](../../packages/application/src/workspace/workspace-delivery.ts)

**模块职责**

- 检查已暂存状态、节点激活起点、真实差异和写入范围；
- 要求提交提议预期路径精确匹配真实差异；
- 移除模型伪造的受保护提交尾注，并加入系统运行/节点激活/外部操作提交尾注；
- 有变更时创建系统提交，无变更时引用当前 HEAD；
- 对明确交付提交执行门禁并校验门禁结果身份。

**对外能力与契约**

- `deliverWorkspaceBoundary(command, dependencies)`；
- `executeGate(command, dependencies)`；
- 模型只提交 `CommitProposal`，不能暂存、提交、修改 HEAD 或创建 Git 工作树；
- 门禁必须绑定完整 SHA、节点激活、门禁和外部操作身份。

**交互模块与方式**

- 生产外部操作执行器/协作返场模块 → 工作区交付模块；
- 工作区交付模块 → Git 工作区能力接口：检查并创建边界；
- `executeGate` → 门禁执行能力接口：执行门禁；
- 结果作为 Git 事实/门禁结果返回编排器持久化。

## 3.14 工作区准备与双基线门禁

**包含文件**

- [`packages/application/src/workspace/workspace-bootstrap.ts`](../../packages/application/src/workspace/workspace-bootstrap.ts)
- [`packages/application/src/workspace/dual-baseline-gate.ts`](../../packages/application/src/workspace/dual-baseline-gate.ts)

**模块职责**

- 校验准备定义/配置/Git 工作树摘要后执行冻结初始化命令；
- 在隔离验证 Git 工作树中验证干净的节点激活起点和工作中交付提交；
- 结构化记录失败的测试标识列表、跳过项和证据产物；
- 持续检查运行 HEAD 漂移。

**对外能力与契约**

- `executeWorkspaceBootstrap(command, dependencies)`；
- `executeDualBaselineGate(command, dependencies)`；
- 准备命令必须使用显式可执行文件/参数/工作目录/环境变量和 `shell:false`；
- 双基线验证返回通过结构校验的门禁结果。

**交互模块与方式**

- 设计交互：生产外部操作执行器 → 工作区准备/双基线门禁 → 命令、Git、门禁能力接口；
- 当前默认桌面端组合未注入这两个执行器，因此只在模块级和测试资产中被调用。

## 3.15 协作

**包含文件**

- [`packages/application/src/collaboration/collaboration-hard-check.ts`](../../packages/application/src/collaboration/collaboration-hard-check.ts)
- [`packages/application/src/collaboration/collaboration-admission.ts`](../../packages/application/src/collaboration/collaboration-admission.ts)
- [`packages/application/src/collaboration/collaboration-return.ts`](../../packages/application/src/collaboration/collaboration-return.ts)

**模块职责**

- 校验协作请求者、历史目标、冻结授权、轮次和协作问题单；
- 检查 HEAD、已暂存、外部修改、敏感内容、真实差异和写入范围；
- 在检查点后执行可选只读角色审核；
- 组合协作者交付/门禁和请求者新节点激活返场。

**对外能力与契约**

- `orchestrateCollaborationHardCheck(command, dependencies)`；
- `orchestrateCollaborationAdmission(command, dependencies)`；
- `orchestrateCollaborationReturn(command, dependencies)`；
- 协作者必须是已完成历史目标；协作不可嵌套；审核失败或不确定进入 `waiting_for_user`。

**交互模块与方式**

- 运行编排器/外部操作执行器 → 协作硬性检查/准入模块：执行协作外部操作；
- 协作模块 → 工作区/Git/角色复核能力接口：检查、检查点、审核；
- 协作返场模块 → 工作区交付/门禁模块：独立组合；
- 当前生产返场主链路由归并器/编排器/外部操作执行器完成，未直接调用独立返场。

## 3.16 定义修订用例

**包含文件**

- [`packages/application/src/definition/create-definition-revision.ts`](../../packages/application/src/definition/create-definition-revision.ts)

**模块职责**

- 定义 `DefinitionRevisionRepository` 能力接口；
- 调用定义内核校验和规范化；
- 以修订 ID 和内容摘要幂等保存不可变定义；
- 拒绝同一 ID 对应不同内容。

**对外能力与契约**

- `createDefinitionRevision(input, dependencies)`；
- `DefinitionRevisionRepository.createAtomically/getById/getByHash`。

**交互模块与方式**

- 设计交互：桌面端/应用层调用方 → `createDefinitionRevision` → 定义内核和定义存储接口；
- 当前默认工具进程的定义创建存在内联组合，未统一调用该应用编排层用例。

## 3.17 复核与 Markdown 导出

**包含文件**

- [`packages/application/src/review/run-detail.ts`](../../packages/application/src/review/run-detail.ts)
- [`packages/application/src/review/markdown-export.ts`](../../packages/application/src/review/markdown-export.ts)

**模块职责**

- 从同一运行存储读取并排序运行审计；
- 标记机器/模型/人工/派生来源；
- 校验产物、进程、会话和提交归属；
- 将同一 DTO 渲染为 Markdown；
- 导出前再次脱敏和敏感内容扫描。

**对外能力与契约**

- `queryRunDetail(runId, dependencies)`；
- `exportRunMarkdown(input, dependencies)`；
- 复核只读，不创建第二事实源；
- Markdown 只能通过受控存储模块原子写入 `report.md`，不暴露内部真实路径。

**交互模块与方式**

- 桌面端工具进程 → 复核模块：`run:get-detail`、`run:export-markdown`；
- 复核模块 → 运行存储/产物/Git 只读能力接口：只读查询；
- Markdown 导出模块 → `AtomicMarkdownExportStore`：原子写入导出文件。

## 3.18 应用编排层包入口

**包含文件**

- [`packages/application/src/index.ts`](../../packages/application/src/index.ts)

**模块职责**

- 统一重新导出 24 个应用编排层业务文件。

**对外能力与契约**

- 桌面端和适配器层可从 `@my-workflow/application` 导入能力接口、工厂函数、用例和类型；
- 本文件不包含运行逻辑。

**交互模块与方式**

- 被桌面端组合和适配器层静态导入；
- 不能导入适配器层或桌面端。

# 4. 适配器层：技术能力实现

适配器层实现应用编排层能力接口，并把外部世界转换成结构化机器事实。静态依赖方向是适配器层指向应用编排层/领域内核/契约层，而运行时由桌面端将适配器实例注入应用编排层。

## 4.1 SQLite 存储

**包含文件**

- [`packages/adapters/src/store/sqlite-run-store.ts`](../../packages/adapters/src/store/sqlite-run-store.ts)
- [`packages/adapters/src/store/sqlite-definition-revision-store.ts`](../../packages/adapters/src/store/sqlite-definition-revision-store.ts)

**模块职责**

- 初始化 SQLite、WAL、外键和带校验和的迁移；
- 保存不可变定义修订；
- 保存运行、快照、状态、审计记录、命令、执行者会话、外部操作、结果、租约、归属和进程事实；
- 使用版本 CAS 保证状态、审计记录和外部操作在同一事务中推进；
- 提供命令幂等性、会话 CAS 和租约隔离令牌。

**对外能力与契约**

`SqliteDefinitionRevisionStore`：

- `initialize`、`createAtomically`、`getById`、`getByHash`、`close`。

`SqliteRunStore`：

- `createRun`、`transition`、`getRun`、`commitEffectTransition`；
- 进程新建/取消/归属；
- 决策上下文与解析结果；
- 命令占用、结果、完成和失败记录；
- 会话保存与读取；
- 租约获取/续租/释放；
- 可恢复运行列表、运行归属、完整性检查和关闭。

**交互模块与方式**

- 应用服务 → SQLite 存储：通过多个存储能力接口异步调用；
- SQLite 存储 → `better-sqlite3`：把同步数据库事务封装为 Promise 契约；
- 桌面端运行时 → 存储模块：初始化数据库路径并负责关闭。

## 4.2 原子文件存储

**包含文件**

- [`packages/adapters/src/store/atomic-artifact-store.ts`](../../packages/adapters/src/store/atomic-artifact-store.ts)
- [`packages/adapters/src/store/atomic-markdown-export-store.ts`](../../packages/adapters/src/store/atomic-markdown-export-store.ts)

**模块职责**

- 以仅所有者可访问的目录保存日志、证据和导出；
- 校验安全路径片段、真实路径、符号链接、摘要和大小；
- 使用临时文件、`fsync`、重命名或硬链接实现原子发布。

**对外能力与契约**

- `AtomicArtifactStore.write/read/getMetadata`；
- `AtomicMarkdownExportStore.writeAtomically`；
- 返回受控引用和元数据，不把任意绝对路径作为业务契约。

**交互模块与方式**

- 进程/门禁/复核模块 → 产物存储：写入和读取证据；
- Markdown 导出模块 → Markdown 存储：写 `report.md`；
- 存储模块 → 文件系统：受路径和权限约束的异步 I/O。

## 4.3 进程监管器与受管进程

**包含文件**

- [`packages/adapters/src/process/process-supervisor.ts`](../../packages/adapters/src/process/process-supervisor.ts)
- [`packages/adapters/src/process/managed-process-controller.ts`](../../packages/adapters/src/process/managed-process-controller.ts)

**模块职责**

- 统一管道和 Claude PTY 进程；
- 处理 UTF-8 数据块、事件解析、输出限制、缓冲限制和背压；
- 处理超时、中止信号和取消；
- 以独立进程组启动并执行 `SIGTERM → SIGKILL`；
- 检查子孙进程是否全部退出；
- 持久化活动的进程归属。

**对外能力与契约**

- `superviseProcess(spec, callbacks)`；
- `terminateDetachedProcessTree(input)`；
- `createManagedProcessController(dependencies)`；
- 输出结构化进程结果、进程事实和流事件。

**交互模块与方式**

- CLI/命令/门禁适配器 → 进程监管器：传入 `shell:false` 进程执行规格和解析器；
- 受管进程控制器（`ManagedProcessController`）→ 进程控制存储：记录 pid、pgid 和外部操作归属；
- 运行命令服务/恢复服务 → 受管进程控制器：取消或清理进程树；
- 进程监管器 → 操作系统：子进程、PTY 和信号。

## 4.4 Git 工作区适配器

**包含文件**

- [`packages/adapters/src/git/git-workspace-adapter.ts`](../../packages/adapters/src/git/git-workspace-adapter.ts)

**模块职责**

- 为每个运行创建或恢复唯一分支/Git 工作树；
- 读取 HEAD、已暂存文件、已跟踪/未跟踪文件、重命名和真实差异；
- 校验节点激活起点、父提交、写入范围、路径和受保护提交尾注；
- 创建检查点/交付边界；
- 提交后再次校验，不一致时回到预期父提交；
- 无变化时不创建空提交。

**对外能力与契约**

- `GitWorkspaceAdapter.createRunWorkspace`；
- `inspect`；
- `createBoundary`；
- `createCommit` 及相关 Git 读取和工作区恢复能力；
- 输出完整提交 SHA 和结构化 Git 事实。

**交互模块与方式**

- 运行准备 → Git 工作区适配器：创建 Git 工作树；
- 工作区交付/协作/门禁 → Git 工作区适配器：检查、创建边界和读取；
- 复核模块 → Git 只读能力：验证提交归属；
- Git 工作区适配器 → Git CLI：固定参数的无 shell 子进程。

## 4.5 Codex CLI 适配器与结构化结果通道

**包含文件**

- [`packages/adapters/src/codex/codex-cli-adapter.ts`](../../packages/adapters/src/codex/codex-cli-adapter.ts)
- [`packages/adapters/src/codex/file-structured-outcome-channel.ts`](../../packages/adapters/src/codex/file-structured-outcome-channel.ts)

**模块职责**

- 能力探测 Codex 可执行文件/版本/认证/能力；
- 构建新建/续接执行规格；
- 解析 JSONL 事件；
- 投影节点结果的 JSON 传输结构校验；
- 创建权限为 0600 的临时结果文件，读取一次后删除。

**对外能力与契约**

- `createCodexCliAdapter` 返回 `ExecutionAdapter`；
- `NODE_OUTCOME_WIRE_JSON_SCHEMA`、`NODE_OUTCOME_WIRE_JSON`；
- `projectNodeOutcomeWire`；
- `FileStructuredOutcomeChannel.prepare/readOne/discard`。

**交互模块与方式**

- `resolveExecutionConfigs` → Codex 适配器能力探测；
- `executeAgentAttempt` → Codex 适配器的新建、续接和解析器；
- Codex 适配器 → 进程监管器：管道 + JSONL 执行规格；
- `FileStructuredOutcomeChannel` → 文件系统：受控临时文件；
- 结果经契约层校验后返回应用编排层。

## 4.6 Claude CLI 适配器

**包含文件**

- [`packages/adapters/src/claude/claude-cli-adapter.ts`](../../packages/adapters/src/claude/claude-cli-adapter.ts)

**模块职责**

- 能力探测 Claude 可执行文件/版本/认证/能力；
- 构建新建/续接参数；
- 使用 `node-pty`、`stream-json` 和 JSON 结构校验；
- 将 Claude 特有事件归一化为通用执行事件。

**对外能力与契约**

- `createClaudeCliAdapter` 返回 `ExecutionAdapter`；
- 对应用编排层暴露与 Codex 相同的能力探测/新建/续接/解析器抽象，不泄漏 Claude 特有协议。

**交互模块与方式**

- `resolveExecutionConfigs` → Claude 适配器能力探测；
- `executeAgentAttempt` → Claude 适配器；
- Claude 适配器 → 进程监管器/`node-pty`；
- 结果经统一节点结果归一化进入应用编排层。

## 4.7 门禁进程适配器

**包含文件**

- [`packages/adapters/src/gate/process-gate-execution-adapter.ts`](../../packages/adapters/src/gate/process-gate-execution-adapter.ts)

**模块职责**

- 为目标提交创建隔离验证 Git 工作树；
- 执行冻结门禁命令；
- 采集退出状态、标准输出/标准错误、失败测试、跳过项和产物；
- 检查执行前后的目标提交与运行 HEAD 漂移；
- 清理验证 Git 工作树。

**对外能力与契约**

- `ProcessGateExecutionAdapter.execute(input)`；
- 返回通过结构校验的门禁结果/证据；
- 门禁身份必须绑定完整提交 SHA。

**交互模块与方式**

- 工作区门禁执行/外部操作执行器 → 门禁适配器；
- 门禁适配器 → Git、进程、产物能力接口；
- 结果返回编排器持久化。

## 4.8 命令进程适配器

**包含文件**

- [`packages/adapters/src/command/process-command-execution-adapter.ts`](../../packages/adapters/src/command/process-command-execution-adapter.ts)

**模块职责**

- 执行工作流中的命令节点；
- 将工作目录限制在运行 Git 工作树的项目相对目录；
- 校验真实路径，避免符号链接逃逸；
- 只传递环境变量允许列表；
- 使用 `shell:false` 并限制输出大小。

**对外能力与契约**

- `ProcessCommandExecutionAdapter.execute(input)`；
- `createProcessCommandExecutionAdapter(options)`；
- 返回结构化进程事实和输出事实，不返回未经校验的任意 shell 结果。

**交互模块与方式**

- 生产外部操作执行器 → 命令适配器；
- 命令适配器 → 进程监管器/操作系统；
- 执行结果回到应用编排层结果/事实流程。

## 4.9 适配器层包入口与类型支持

**包含文件**

- [`packages/adapters/src/index.ts`](../../packages/adapters/src/index.ts)
- [`packages/adapters/src/better-sqlite3.d.ts`](../../packages/adapters/src/better-sqlite3.d.ts)

**模块职责**

- `index.ts` 统一重新导出 12 个适配器实现文件；
- `better-sqlite3.d.ts` 为原生驱动补充项目所需类型。

**对外能力与契约**

- 桌面端组合从 `@my-workflow/adapters` 获取具体实现；
- `.d.ts` 只参与编译，不提供运行时能力。

**交互模块与方式**

- 桌面端 → 适配器层包入口：静态导入并实例化；
- 适配器层 → 应用编排层/领域内核/契约层：实现端口、使用领域和数据类型。

# 5. 桌面端：进程、安全、IPC、UI 与生产组合

桌面端是最外层交付模块。它不重新定义业务规则，而是决定业务代码运行在哪个进程、谁有写权限、哪些能力暴露给 UI，以及生产环境使用哪些适配器。

## 5.1 工具进程生产组合

**包含文件**

- [`apps/desktop/src/utility/runtime-dependencies.ts`](../../apps/desktop/src/utility/runtime-dependencies.ts)
- [`apps/desktop/src/utility/execution-profile-catalog.ts`](../../apps/desktop/src/utility/execution-profile-catalog.ts)

**模块职责**

- 创建 `runtime.sqlite`、运行工作区、验证工作区、结构化结果、运行文件和产物目录；
- 初始化定义存储、运行存储以及 Git、进程、Codex、Claude、命令、门禁适配器；
- 构造提示词、执行、工作区、复核、恢复、外部操作执行器、编排器和运行命令服务；
- 创建后台运行启动器和桌面端控制操作执行器；
- 启动时恢复可恢复运行；
- 按冻结快照为外部操作重建适配器，避免读取可变 UI 状态；
- 在执行配置引用与冻结的适配器类型之间映射。

**对外能力与契约**

- `createRuntimeDependencies(input): DesktopUtilityCompositionDependencies`；
- `resolvePromptPreviewTarget`；
- `createBackgroundRunStarter`；
- `createDesktopControlEffectExecution`；
- `createExecutionProfileCatalog`、`adapterKindFromFrozenConfig`。

**交互模块与方式**

- 工具进程运行时 → 运行时依赖组合：启动时一次性异步创建组合；
- 运行时依赖组合 → 应用层工厂函数：通过构造函数完成依赖注入；
- 运行时依赖组合 → 适配器层：实例化具体技术能力；
- 运行时依赖组合 → 文件系统/进程环境：解析受控运行目录和所有者 ID。

## 5.2 工具进程 IPC 组合

**包含文件**

- [`apps/desktop/src/utility/composition.ts`](../../apps/desktop/src/utility/composition.ts)

**模块职责**

- 为 10 个通道定义 Zod 载荷结构校验；
- 映射通道到定义、运行、提示词、复核用例；
- 为运行变更操作校验工具进程归属；
- 注入结构版本、幂等键和所有者上下文；
- 对返回值做敏感键剥离。

**对外能力与契约**

- `DesktopUtilityCompositionDependencies`；
- `createDesktopUtilityComposition(dependencies)`；
- 只接受白名单通道和通过结构校验的载荷。

10 个通道：

```text
definition:validate
definition:create-revision
definition:get-revision
run:prepare
prompt:preview
run:start
run:cancel
run:submit-human-decision
run:get-detail
run:export-markdown
```

**交互模块与方式**

- 工具进程请求处理器 → 桌面端工具进程组合：按通道分发载荷；
- 桌面端工具进程组合 → 应用用例/内联定义与提示词处理器：异步函数调用；
- 桌面端工具进程组合 → 运行归属检查：变更操作前置校验。

## 5.3 工具进程运行时与请求入口

**包含文件**

- [`apps/desktop/src/utility/runtime.ts`](../../apps/desktop/src/utility/runtime.ts)
- [`apps/desktop/src/utility/index.ts`](../../apps/desktop/src/utility/index.ts)

**模块职责**

- `runtime.ts` 加载生产依赖或测试夹具依赖、启动恢复并绑定进程消息；
- `index.ts` 校验工具进程请求消息封装、通道白名单和请求 ID；
- 将成功结果或结构化错误回传主进程；
- 处理关闭和传输健康状态。

**对外能力与契约**

- `createUtilityRequestHandler(composition)`；
- 进程消息的请求/响应/错误封装；
- 工具进程只处理 `DESKTOP_CHANNELS` 集合中的请求。

**交互模块与方式**

- 主进程工具传输模块 → 工具进程运行时：进程/`MessagePort` 消息；
- 工具进程运行时 → 运行时依赖组合：构造生产依赖；
- 工具进程运行时 → 桌面端工具进程组合：分发请求；
- 工具进程运行时 → 主进程：关联同一请求 ID 返回结果。

## 5.4 工具进程测试夹具与打包运行时冒烟验证

**包含文件**

- [`apps/desktop/src/utility/runtime-fixture-dependencies.ts`](../../apps/desktop/src/utility/runtime-fixture-dependencies.ts)
- [`apps/desktop/src/utility/package-runtime-smoke.ts`](../../apps/desktop/src/utility/package-runtime-smoke.ts)

**模块职责**

- 为桌面端 E2E 提供不依赖真实业务外部环境的测试夹具组合；
- 验证打包后的原生依赖、运行时依赖、数据库和工具进程能力能够实际加载。

**对外能力与契约**

- `createFixtureRuntimeDependencies(input)`；
- `runPackagedRuntimeSmoke(input)`；
- 仅供测试、打包门禁和运行验证，不是用户业务 API。

**交互模块与方式**

- 运行时依赖组合 → 测试夹具依赖：测试模式下动态加载；
- 打包/冒烟测试 → 打包运行时冒烟验证：直接执行并读取结构化结果。

## 5.5 Electron 主进程与工具进程传输

**包含文件**

- [`apps/desktop/src/main/index.ts`](../../apps/desktop/src/main/index.ts)
- [`apps/desktop/src/main/utility-transport.ts`](../../apps/desktop/src/main/utility-transport.ts)
- [`apps/desktop/src/main/desktop-lifecycle.ts`](../../apps/desktop/src/main/desktop-lifecycle.ts)

**模块职责**

- 创建隔离 BrowserWindow；
- 注册 `ipcMain` 处理器并验证 `event.sender.id`；
- 启动工具进程/传输；
- 使用请求 ID 关联异步请求/响应/错误；
- 监控工具进程健康状态，窗口关闭时释放传输；
- 工具进程异常时使未完成请求失败，而不是静默丢失。

**对外能力与契约**

- `DESKTOP_CHANNELS`：唯一 IPC 通道白名单；
- `createUtilityTransport(input)`：请求、关闭、健康状态；
- `createDesktopLifecycle(dependencies)`：窗口与工具进程生命周期；
- BrowserWindow 固定 `contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`。

**交互模块与方式**

- 预加载桥接 → `ipcMain` 处理器：`ipcRenderer.invoke(channel, payload)`；
- 主进程 → 工具进程传输模块：转发已通过发送方校验的请求；
- 工具进程传输模块 ↔ 工具进程运行时：异步消息封装；
- 主进程不直接调用存储模块、Git 或业务用例。

## 5.6 预加载桥接接口

**包含文件**

- [`apps/desktop/src/preload/index.ts`](../../apps/desktop/src/preload/index.ts)

**模块职责**

- 使用 `contextBridge.exposeInMainWorld` 暴露最小桌面端接口；
- 将方法名固定映射到 10 个 IPC 通道；
- 不暴露通用 `send/invoke`、Node、文件系统或进程能力。

**对外能力与契约**

`window.myWorkflow`：

- `validateDefinition`；
- `createDefinitionRevision`；
- `getDefinitionRevision`；
- `prepareRun`；
- `previewPrompt`；
- `startRun`；
- `cancelRun`；
- `submitHumanDecision`；
- `getRunDetail`；
- `exportRunMarkdown`。

**交互模块与方式**

- 界面进程 → 预加载桥接：调用冻结的 `window.myWorkflow` 方法；
- 预加载桥接 → 主进程：调用 `ipcRenderer.invoke`；
- 预加载桥接不直接访问应用编排层或适配器层。

## 5.7 界面模型与状态

**包含文件**

- [`apps/desktop/src/renderer/desktop-model.ts`](../../apps/desktop/src/renderer/desktop-model.ts)
- [`apps/desktop/src/renderer/desktop-state.ts`](../../apps/desktop/src/renderer/desktop-state.ts)

**模块职责**

- `desktop-model.ts` 管理工作流编辑模型和运行控制器；
- `desktop-state.ts` 管理定义校验、修订、运行准备、提示词、运行、人工决策、详情和导出的异步界面状态；
- 将 API 成功/失败投影为可渲染状态；
- 不把界面状态当作权威运行事实。

**对外能力与契约**

- `createWorkflowEditorModel(input)`；
- `createRunController(api)`；
- `createDesktopRendererState(api)`；
- 输入是受限 `DesktopApi`，输出是界面状态和操作。

**交互模块与方式**

- 桌面端视图 → 界面状态/模型：同步操作和订阅；
- 界面状态 → 预加载桥接桌面接口：异步方法调用；
- 不访问 Node、Git、SQLite 或任意文件路径。

## 5.8 界面视图与入口

**包含文件**

- [`apps/desktop/src/renderer/desktop-view.tsx`](../../apps/desktop/src/renderer/desktop-view.tsx)
- [`apps/desktop/src/renderer/index.tsx`](../../apps/desktop/src/renderer/index.tsx)
- [`apps/desktop/src/renderer/index.html`](../../apps/desktop/src/renderer/index.html)
- [`apps/desktop/src/renderer/styles.css`](../../apps/desktop/src/renderer/styles.css)

**模块职责**

- 提供结构化工作流编辑、执行配置、准备/启动/取消、人工决策和运行详情界面；
- `index.tsx` 声明窗口桥接类型、构造界面状态/模型并挂载 React；
- `index.html` 提供宿主页；
- `styles.css` 提供纯展示样式。

**对外能力与契约**

- `DesktopApp` React 组件；
- `createPrepareIdempotencyKey(revisionId)`；
- UI 只通过界面状态和 `window.myWorkflow` 间接触发业务能力。

**交互模块与方式**

- 用户 → 桌面端视图：表单和按钮事件；
- 桌面端视图 → 界面状态/模型：操作调用；
- `index.tsx → React DOM`：应用挂载；
- CSS/HTML 不参与业务决策。

## 5.9 真实 Electron 端到端驱动器

**包含文件**

- [`apps/desktop/src/main/e2e-driver.ts`](../../apps/desktop/src/main/e2e-driver.ts)

**模块职责**

- 启动并驱动真实 Electron 场景；
- 验证 BrowserWindow 安全配置、预加载桥接、IPC、提示词预览和 UI 路径；
- 生成结构化 E2E 证据。

**对外能力与契约**

- `runRealElectronScenario`；
- `driveRealElectronScenario`；
- `writeRealElectronEvidence`；
- 仅供测试和验收，不属于运行时用户 API。

**交互模块与方式**

- 桌面端端到端测试 → 端到端驱动器：测试入口；
- 端到端驱动器 → Electron/BrowserWindow/IPC：真实应用驱动；
- 证据写入受控测试输出。

## 5.10 桌面端类型支持

**包含文件**

- [`apps/desktop/src/better-sqlite3.d.ts`](../../apps/desktop/src/better-sqlite3.d.ts)
- [`apps/desktop/src/forge-env.d.ts`](../../apps/desktop/src/forge-env.d.ts)

**模块职责**

- 补充 better-sqlite3 和 Electron Forge 构建环境类型。

**对外能力与契约**

- 只参与 TypeScript 编译；不产生运行时代码。

**交互模块与方式**

- 被桌面端 TypeScript 编译环境自动加载；
- 不与业务模块发生运行时交互。

# 6. 模块交互总表

| 调用方 | 被调用模块 | 交互方式 | 主要契约 |
| --- | --- | --- | --- |
| 界面进程 | 预加载桥接 | `window.myWorkflow` 异步 API | 10 个桌面用例 |
| 预加载桥接 | 主进程 | `ipcRenderer.invoke` | 通道 + 载荷 |
| 主进程 | 工具进程 | 请求 ID 消息传输 | 响应/错误/健康状态消息封装 |
| 工具进程组合 | 应用编排层 | 异步函数调用 | 已校验载荷 + 运行归属 |
| 运行命令服务 | 存储模块 | 命令/租约能力接口 | 请求摘要、隔离令牌令牌 |
| 运行编排器 | 工作流内核 | 同步纯函数 | 归并运行视图、调度决定、领域事件 |
| 运行编排器 | 外部操作执行器 | 持久化异步命令/结果 | effectId、类型、intentHash |
| 应用编排层 | 适配器层 | 通过构造函数注入的能力接口 | 存储模块/执行/Git/门禁/进程 |
| 适配器层 | 外部资源 | SQLite、子进程、PTY、文件系统 | 进程事实、Git 事实、门禁结果 |
| 复核 | 运行事实 | 只读端口 | 带来源标记运行详情 DTO |

# 7. 文件覆盖核对

本清单覆盖当前以下生产源码范围：

```text
packages/contracts/src
packages/core/src
packages/application/src
packages/adapters/src
apps/desktop/src
```

共 65 个文件，包括：

- 契约层：2；
- 领域内核：4；
- 应用编排层：25；
- 适配器层：14；
- 桌面端：20。
