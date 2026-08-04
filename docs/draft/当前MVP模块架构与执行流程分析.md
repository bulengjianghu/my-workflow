# 当前最小可行版本模块架构与执行流程分析

> 文档状态：草稿，仅记录当前实现分析，不构成已批准规范。  
> 分析基线：`2139331 feat: mvp实现`。  
> 分析日期：2026-08-03。  
> 事实优先级：生产组合根的真实接线与代码调用关系，高于计划、测试名称和自然语言完成声明。
> 逐文件模块目录：[当前最小可行版本模块逐项清单](./当前MVP模块逐项清单.md)。

## 概念黑话说明（先读）

本文优先使用项目统一的中文领域概念。反引号中的英文是代码标识符、字段或枚举值；Git、SQLite、CLI、IPC、API、JSON、Zod、Electron、React 和 Markdown 是技术或产品专名，因此保留原名。

| 中文概念 | 代码或常见英文 | 简明含义 |
| --- | --- | --- |
| 最小可行版本 | `MVP` | 当前首版可交付范围，不表示临时原型 |
| 领域内核 | `Core` | 定义规则、调度状态机和业务不变量所在的纯逻辑层 |
| 契约层 | `Contracts` | 统一跨模块数据结构并执行运行时校验的边界层 |
| 应用编排层 | `Application` | 把领域决定组织成幂等、可恢复用例的层 |
| 适配器层 | `Adapters` | Git、CLI、SQLite、进程和文件系统等具体能力实现 |
| 桌面端 | `Desktop` | Electron 进程、IPC、界面和生产组合边界 |
| 工具进程 | `Utility Process` | 业务数据和运行工作区的唯一写入者 |
| 运行 | `Run` | 一个运行快照在指定项目基线上的完整执行过程 |
| 定义修订 | `DefinitionRevision` | 工作流定义校验后形成的不可变版本 |
| 运行快照 | `RunSnapshot` | 某次运行冻结的定义、配置、输入和安全策略 |
| 节点激活 | `Activation` | 调度器对节点的一次逻辑访问 |
| 节点尝试 | `Attempt` | 节点激活中的一次实际执行 |
| 节点结果 | `NodeOutcome` | 由进程事实和结构校验形成的机械结果 |
| 外部操作 | `Effect` | 需要访问模型、Git、进程、文件或存储的可留痕动作 |
| 外部操作意图/结果 | `EffectIntent` / `EffectResult` | 外部操作执行前后的两份持久化记录 |
| 能力接口/适配器 | `Port` / `Adapter` | 应用层声明能力边界，外层提供具体实现 |
| 提交提议 | `CommitProposal` | 模型提出但不能自行执行的 Git 交付意图 |
| 交付边界/门禁 | `Delivery` / `Gate` | 供机器验证的明确 Git 边界及验证规则 |
| 协作问题单/协作帧 | `CollaborationIssue` / `CollaborationFrame` | 协作请求内容及其一次返场控制记录 |

## 1. 核心结论

### 1.1 一句话结论

当前最小可行版本是一个本地优先、严格线性、事实驱动的 AI 工作流执行器：桌面端工具进程作为唯一业务写者，通过应用编排层编排纯领域内核状态机，再经适配器层操作 CLI、Git、SQLite、文件系统和操作系统进程；所有推进均以冻结快照、持久化外部操作、机器事实和明确 Git 提交为依据。

### 1.2 最小可行版本边界

```mermaid
flowchart LR
    Definition["结构化工作流定义"]
    Revision["不可变定义修订"]
    Snapshot["冻结运行快照"]
    Execute["串行模型节点 / 命令执行"]
    Collaboration["可选：单历史目标多轮返场"]
    Delivery["检查点、门禁、本地 Git 交付"]
    Review["只读运行详情 / Markdown"]

    Definition --> Revision --> Snapshot --> Execute --> Collaboration --> Delivery --> Review
```

当前最小可行版本包含：

- 严格线性的模型节点/命令工作流；
- 不可变定义修订和运行快照；
- Codex、Claude 与本地命令串行执行；
- 一个已完成历史目标的多轮协作返场；
- 机器门禁、检查点和本地 Git 提交；
- 中断恢复、只读运行详情和 Markdown 导出。

当前最小可行版本不包含：

- 分支、并行、循环、动态节点；
- 同时授权多个历史协作目标；
- 接纳外部修改；
- 自动推送、创建拉取请求、合并或发布；
- 独立于运行记录的第二套报告事实源。

### 1.3 八项核心原则

| 原则 | 当前实现中的落点 |
| --- | --- |
| 依赖向内 | `desktop/adapters → application → core → contracts` |
| 决定与副作用分离 | 领域内核只计算决定，应用编排层编排，适配器层执行 I/O |
| 机器事实优先 | 退出码、信号、超时、Git HEAD、真实差异优先于模型声明 |
| 运行输入冻结 | 运行只消费不可变定义修订和运行快照 |
| 系统拥有交付权 | 模型只能提出提交提议，系统负责校验、暂存和提交 |
| 外部操作先记账后执行 | 外部操作前持久化意图，完成后持久化并核对结果 |
| 工具进程唯一写入 | 界面进程和主进程不直接修改业务数据或 Git 工作树 |
| 单一事实源 | 运行详情和 Markdown 都从同一运行记录投影 |

### 1.4 当前模块划分结论

```mermaid
flowchart TB
    Desktop["桌面端：交互、进程隔离、生产组合"]
    Adapters["适配器层：CLI / Git / SQLite / 进程 / 文件"]
    Application["应用编排层：用例、编排、端口、恢复"]
    Core["领域内核：定义规则、状态机、领域不变量"]
    Contracts["契约层：版本化结构校验与传输类型"]

    Desktop --> Adapters
    Desktop --> Application
    Adapters --> Application
    Adapters --> Core
    Application --> Core
    Desktop --> Contracts
    Adapters --> Contracts
    Application --> Contracts
    Core --> Contracts
```

模块不是独立部署的微服务。它们是同一桌面应用内的物理依赖边界：

- 契约层统一跨边界语言；
- 领域内核保存稳定且可穷举测试的业务规则；
- 应用编排层把业务决定编排成可恢复用例；
- 适配器层将端口翻译成具体技术操作；
- 桌面端建立最终进程、安全和部署边界。

### 1.5 当前实现需要优先关注的结论

1. 默认工具进程对定义校验/创建和提示词预览存在部分内联组合，没有统一经过应用编排层中相应的独立用例封装。
2. 工作区准备、双基线门禁、独立协作返场已有正式实现和测试，但未接入默认桌面端生产组合。
3. 默认协作返场由 `Workflow Core + RunOrchestrator + ProductionRunEffectExecutor` 完成，而不是独立协作返场。
4. 全量单测基线为 529/531；两个失败集中在生产组合的终结/门禁汇总路径。
5. 全量集成测试基线为 166/212；其中大量失败来自本机 `better-sqlite3` Node ABI 不匹配和受限环境无法执行 `ps`，不能全部归因于业务代码。

## 2. 系统全景与模块关系

### 2.1 运行时进程和模块图

图中实线表示默认生产链路；虚线表示已有实现、但默认桌面端组合尚未接入的能力。

```mermaid
flowchart TB
    subgraph Desktop["桌面端部署与进程边界"]
        Renderer["界面进程<br/>界面与只读状态"]
        Preload["预加载桥接<br/>10 个受控用例 API"]
        Main["Electron 主进程<br/>窗口、IPC、工具进程生命周期"]
        Utility["工具进程<br/>业务与 Git 工作树唯一写者"]

        Renderer --> Preload --> Main --> Utility
    end

    subgraph App["应用编排层用例与编排"]
        Facade["运行命令服务<br/>幂等、租约、命令门面"]
        Prepare["定义 / 运行准备"]
        Orchestrator["运行编排器<br/>意图 → 执行 → 结果"]
        EffectExecutor["生产外部操作执行器"]
        Execution["提示词 / 模型节点 / 命令执行"]
        Collaboration["协作 / 人工决策"]
        Workspace["工作区 / 交付 / 门禁"]
        Recovery["控制 / 恢复"]
        Review["运行详情 / Markdown"]
        Ports["应用能力接口<br/>存储模块 / 执行 / 工作区 / 门禁"]

        Facade --> Prepare
        Facade --> Orchestrator
        Facade --> Recovery
        Orchestrator --> EffectExecutor
        EffectExecutor --> Execution
        EffectExecutor --> Collaboration
        EffectExecutor --> Workspace
        Prepare --> Ports
        EffectExecutor --> Ports
        Recovery --> Ports
        Review --> Ports
    end

    subgraph Domain["纯领域层"]
        DefinitionCore["定义内核<br/>规范化、摘要、定义校验"]
        WorkflowCore["工作流内核<br/>不变量、调度、状态转移"]
    end

    subgraph Infra["适配器层"]
        CLI["Codex / Claude CLI"]
        Process["进程监管器"]
        Git["Git 工作区"]
        GateCommand["门禁 / 命令进程"]
        Stores["SQLite / 产物 / Markdown 存储"]
    end

    External["外部资源<br/>CLI、Git、OS 进程、SQLite、文件"]
    Contracts["契约层<br/>Zod 结构校验 + 传输类型"]

    Utility --> Facade
    Utility --> Prepare
    Utility --> Review
    Orchestrator <--> WorkflowCore
    Prepare --> DefinitionCore

    Infra -. "实现应用能力接口" .-> Ports
    Infra --> External

    Desktop -. "IPC 校验" .-> Contracts
    App -. "运行数据契约" .-> Contracts
    Domain -. "领域输入输出" .-> Contracts
    Infra -. "外部事实" .-> Contracts

    Optional["已实现、默认链路未接入<br/>工作区准备<br/>双基线门禁<br/>独立协作返场"]
    Optional -. "可选注入点" .-> EffectExecutor
```

### 2.2 数据所有权

| 数据 | 权威所有者 | 写入者 | 读取者 |
| --- | --- | --- | --- |
| 定义修订 | 定义存储 | 工具进程/应用编排层 | 运行准备、详情查询 |
| 运行快照 | 运行存储 | 运行准备 | 领域内核输入归并、提示词、外部操作执行器 |
| 当前运行状态 | 运行存储 | 运行编排器 | 运行命令服务、复核、恢复 |
| 审计记录/外部操作事实 | 运行存储 | 运行编排器/适配器层回传 | 归并器、恢复、复核 |
| CLI 会话/进程归属 | 运行存储 | 执行/进程控制器 | 续接、取消、恢复 |
| Git 分支/Git 工作树/提交 | Git | Git 工作区适配器 | 交付、门禁、复核 |
| 大日志与产物 | 运行文件/产物存储 | 适配器层 | 复核/Markdown |
| 运行结果 | 运行存储 | 终结 | 运行详情/Markdown |

数据所有权遵循两个约束：

1. 界面进程不持有权威业务状态；UI 状态只能作为投影。
2. 复核不创建独立报告数据库，只从既有运行事实构造 DTO。

## 3. 各模块职责、边界与对外契约

### 3.1 契约层

#### 职责

- 定义跨包、跨进程、模型输出和持久化数据的运行时结构；
- 使用 Zod 同时提供 TypeScript 类型和运行时校验；
- 统一结构版本、稳定 ID、SHA-256、Git SHA、相对路径和载荷上限；
- 为历史只读数据提供必要的兼容联合类型。

#### 核心契约

```mermaid
flowchart LR
    Definition["定义修订"]
    Snapshot["运行快照"]
    Outcome["节点结果"]
    Collaboration["协作问题单 / 准入结果"]
    Delivery["提交提议 / Git 事实"]
    Gate["GateDefinition / 门禁结果"]
    Process["进程事实"]
    Decision["人工决策"]

    Definition --> Snapshot
    Snapshot --> Outcome
    Outcome --> Collaboration
    Outcome --> Delivery
    Delivery --> Gate
    Process --> Outcome
    Decision --> Outcome
```

主要结构：

- `DefinitionRevision`：不可变工作流修订；
- `RunSnapshot`：运行开始时冻结的定义、输入、执行配置、上下文和门禁；
- `NodeOutcome`：`completed`、`collaboration_requested`、`waiting_for_user`、`failed`、`cancelled`；
- `CommitProposal`、`CollaborationIssue`；
- `GateResult`、`GateCompletion`；
- `ProcessFact`、`GitFact`；
- 人工决策、协作准入和工作区准备结果。

#### 边界

- 契约层只回答“数据形状是否合法”，不决定运行如何推进；
- 不包含 SQLite、Git、Electron 或具体 CLI 行为；
- 不允许凭据或不受控路径成为普通运行契约的一部分。

源码：[`packages/contracts/src/schemas.ts`](../../packages/contracts/src/schemas.ts)。

### 3.2 定义内核

#### 职责

- NFC 字符串规范化；
- Unicode 码点键排序；
- 生成规范化 JSON 和带领域前缀的稳定摘要；
- 校验节点、拓扑、能力引用、协作授权、决策策略和写入范围。

#### 对外契约

```text
validateWorkflowDefinition(input, context)
→ { normalizedDefinition, definitionHash }
  或 ValidationIssue[]
```

#### 关键不变量

- 只允许模型节点和命令节点；
- 节点顺序必须严格线性且完整覆盖；
- 后继映射必须与线性顺序一致；
- 协作者必须引用更早的历史节点；
- 协作轮次必须有明确上限；
- 写入范围必须是显式项目相对允许列表；
- 符号链接/真实路径验证不能让路径逃逸项目边界；
- 未知字段、控制字段和凭据字段被拒绝。

源码：[`definition/validation.ts`](../../packages/core/src/definition/validation.ts)、[`definition/canonical.ts`](../../packages/core/src/definition/canonical.ts)。

### 3.3 工作流内核

#### 职责

- 校验运行状态不变量；
- 根据当前事实计算唯一下一动作；
- 应用领域事件并产生新状态；
- 保持严格线性推进、单活动节点激活和单协作帧。

#### 对外契约

| API | 输入 | 输出 |
| --- | --- | --- |
| `assertWorkflowInvariants` | 当前领域状态 | 成功或 `WorkflowError` |
| `nextSchedulingDecision` | 快照、状态、节点激活、节点尝试、外部操作等归并事实 | 唯一 `SchedulingDecision` |
| `applyWorkflowEvent` | 当前状态和领域事件 | 新领域状态 |

#### 调度决定

```mermaid
flowchart TD
    Start["归并当前运行事实"] --> Pending{"存在待处理的外部操作?"}
    Pending -- 是 --> Await["await_effect"]
    Pending -- 否 --> Terminal{"终态或等待用户?"}
    Terminal -- 是 --> FinishWait["finish / wait_for_user"]
    Terminal -- 否 --> Retry{"存在获批重试?"}
    Retry -- 是 --> RestoreStart["恢复工作区 → start_attempt"]
    Retry -- 否 --> Frame{"存在协作帧?"}
    Frame -- 是 --> Collab["hard-check → 检查点 → optional 复核<br/>→ activate 协作者 → 交付/门禁 → 返场"]
    Frame -- 否 --> Outcome{"当前节点激活是否完成?"}
    Outcome -- 否 --> StartAttempt["start_attempt"]
    Outcome -- 是 --> Delivery["交付 → 门禁"]
    Delivery --> More{"存在直接后继?"}
    More -- 是 --> Advance["advance"]
    More -- 否 --> Finalize["终结"]
```

#### 关键边界

- 同时最多一个活动节点激活和一个协作帧；
- 当前节点只能进入直接后继；
- 协作者必须是已经完成的历史主线节点；
- 协作者不能嵌套请求协作；
- 重试必须创建新节点尝试，并经过批准和恢复工作区；
- 每个节点激活冻结自己的 `startHead`；
- 外部操作必须与当前唯一调度决定匹配；
- 外部操作明确失败进入 `Failed`，结果未知进入 `Interrupted`。

源码：[`run/workflow.ts`](../../packages/core/src/run/workflow.ts)。

### 3.4 应用编排层

应用编排层是用例和编排中心，但不依赖具体 SQLite、Git 或 CLI 实现。

| 子模块 | 职责 | 对外契约与边界 |
| --- | --- | --- |
| 定义 | 调用领域内核校验并原子保存不可变修订 | 输入原始定义，输出修订/摘要或校验问题 |
| 运行准备 | 解析修订、能力探测能力、创建 Git 工作树、冻结快照 | 输出可启动的运行，不执行节点 |
| 运行命令服务 | 幂等命令占用、归属、租约/隔离令牌、用例门面 | `prepareRun/startRun/cancelRun/submitHumanDecision/resumeInterruptedRuns` |
| 运行事实归并器 | 把快照、状态、审计记录、外部操作记录归并成领域内核输入 | 不执行外部副作用 |
| 运行编排器 | 调用领域内核、记录意图、执行外部操作、核对结果、提交状态 | `advanceRun/runUntilStable` |
| 生产外部操作执行器 | 分发模型节点、命令、交付、门禁、终结 | 输入带身份的外部操作，输出结构化外部操作结果 |
| 提示词/执行 | 八段提示词、新建/续接、流事件和终态归一化 | 输出唯一通过结构校验的节点结果 |
| 协作 | 硬性检查、准入、检查点、角色复核、返场 | 禁止嵌套协作和越权写入 |
| 工作区/门禁 | 真实差异、写入范围、系统提交、提交-绑定门禁 | 模型不能直接暂存/提交 |
| 控制/恢复 | 重试、取消、人工决策、外部操作对账和恢复 | 不可证明的外部结果进入“已中断”（`Interrupted`） |
| 复核 | 运行详情和 Markdown 投影 | 只读，不修改运行状态 |

#### 运行命令服务边界

所有变更命令使用规范化请求摘要和命令占用：

```mermaid
flowchart LR
    Request["commandId + 规范化 requestHash"]
    Claim{"claimCommand"}
    Execute["执行用例"]
    Complete["保存结果"]
    Replay["返回既有结果"]
    Wait["等待正在执行的相同命令"]
    Reject["拒绝相同 commandId 的不同请求"]

    Request --> Claim
    Claim -- 新命令 --> Execute --> Complete
    Claim -- 已完成且 hash 相同 --> Replay
    Claim -- 执行中且 hash 相同 --> Wait
    Claim -- hash 不同 --> Reject
```

启动运行时还必须：

- 校验工具进程归属；
- 获取带隔离令牌令牌和代次的租约；
- 执行期间续租；
- 完成或异常后释放租约。

#### 编排器的外部操作协议

```mermaid
sequenceDiagram
    participant O as 运行编排器
    participant S as 运行存储
    participant E as 外部操作执行器
    participant A as 适配器

    O->>S: 原子写外部操作意图已记录 + pendingEffect + intentHash
    S-->>O: 持久化意图
    O->>E: execute(外部操作)
    E->>A: 执行 CLI / Git / 门禁 / 文件
    A-->>E: 进程事实 / Git 事实 / 门禁结果
    E-->>O: 外部操作结果
    O->>O: 校验 effectId、类型、intentHash 和结构校验
    O->>S: 原子写外部操作结果 + semantic 审计记录 + 新状态
```

这一协议解决的是“外部操作可能已经发生，但进程在结果落库前崩溃”的不确定性。恢复会根据持久化意图、结果证明和外部事实对账，不能证明成功时不会盲目重放，而是进入“已中断”（`Interrupted`）。

源码：[`orchestration/ports.ts`](../../packages/application/src/orchestration/ports.ts)、[`run-command-service.ts`](../../packages/application/src/orchestration/run-command-service.ts)、[`run-orchestrator.ts`](../../packages/application/src/orchestration/run-orchestrator.ts)、[`production-run-effect-executor.ts`](../../packages/application/src/orchestration/production-run-effect-executor.ts)。

### 3.5 执行与提示词

#### 执行配置冻结

`resolveExecutionConfigs` 会：

1. 校验 Codex/Claude 模型配置和工具权限配置；
2. 能力探测可执行文件、版本、认证、结构化输出、新建/续接、取消等能力；
3. 生成配置摘要；
4. 把有效能力和版本冻结进运行快照。

运行中的外部操作根据快照重建适配器，不依赖可变 UI 配置。

#### 八段提示词

```mermaid
flowchart LR
    P1["1. 执行器"] --> P2["2. Node"]
    P2 --> P3["3. 运行输入"]
    P3 --> P4["4. Context"]
    P4 --> P5["5. Predecessor output"]
    P5 --> P6["6. 协作 / 决策输入"]
    P6 --> P7["7. 工作区"]
    P7 --> P8["8. 结果协议"]
```

新会话发送完整八段提示；续接只发送增量，但必须重复角色、写入范围、当前任务、工作区和结果协议。

续接需要同时满足：

- 会话代次一致；
- 基础身份和上下文清单一致；
- 记录游标可证明连续；
- 当前 HEAD 与会话记录一致，或具有可证明的祖先推进关系。

#### 结果归一化

`normalizeAttemptOutcome` 的优先级是：

```text
spawn failure / cancellation / timeout / signal / non-zero exit
→ structured protocol result
→ body/schema validation
```

因此模型不能用一个 `completed` JSON 覆盖真实的进程失败。

源码：[`resolve-execution-config.ts`](../../packages/application/src/execution/resolve-execution-config.ts)、[`execute-agent-attempt.ts`](../../packages/application/src/execution/execute-agent-attempt.ts)、[`prompt-assembler.ts`](../../packages/application/src/prompt/prompt-assembler.ts)。

### 3.6 协作

#### 协作返场流程

```mermaid
sequenceDiagram
    participant R as 当前请求节点
    participant O as 编排器/领域内核
    participant W as 工作区
    participant V as Optional Role 复核
    participant C as 历史协作者
    participant G as 门禁

    R-->>O: collaboration_requested(issue, target)
    O->>W: 硬性检查
    W-->>O: HEAD、已暂存、差异、writeScope、敏感内容事实
    O->>W: 创建非交付检查点
    opt 配置只读角色审核
        O->>V: 复核 frozen 上下文
        V-->>O: admitted / rejected / uncertain
    end
    O->>C: 激活已完成历史目标的新节点激活
    C-->>O: completed
    O->>W: 协作交付
    O->>G: 对协作提交执行门禁
    G-->>O: 门禁结果
    O->>R: 创建新的请求者节点激活并携带结构化返场上下文
```

#### 硬性检查内容

- 请求者必须是当前主线节点；
- 目标必须属于冻结授权，并且已经在历史主线完成；
- 协作轮次未超过上限；
- 协作问题单结构完整；
- HEAD 与冻结事实一致；
- 不存在已暂存修改；
- 不存在未登记外部修改；
- 没有敏感内容命中；
- 真实差异在写入范围内且确有协作需要。

角色审核失败或不确定不会被自然语言忽略，而是转换为 `waiting_for_user`。

源码：[`collaboration-hard-check.ts`](../../packages/application/src/collaboration/collaboration-hard-check.ts)、[`collaboration-admission.ts`](../../packages/application/src/collaboration/collaboration-admission.ts)。

### 3.7 工作区、交付与门禁

#### 系统交付边界

```mermaid
flowchart TD
    Proposal["模型提交提议"] --> Inspect["读取真实 Git 差异"]
    Inspect --> Head{"HEAD 等于节点激活起点?"}
    Head -- 否 --> Block1["阻止推进"]
    Head -- 是 --> Staged{"存在已暂存变更?"}
    Staged -- 是 --> Block2["阻止推进"]
    Staged -- 否 --> Scope{"所有真实路径均在 writeScope?"}
    Scope -- 否 --> Block3["阻止推进"]
    Scope -- 是 --> Exact{"预期路径精确等于真实差异?"}
    Exact -- 否 --> Block4["阻止推进"]
    Exact -- 是 --> Changed{"存在变更?"}
    Changed -- 否 --> Reference["引用当前 HEAD，不创建空提交"]
    Changed -- 是 --> Commit["系统暂存 + 提交 + 受保护提交尾注"]
```

模型不能：

- 暂存文件；
- 创建提交；
- 修改 HEAD；
- 创建 Git 工作树；
- 伪造受保护运行/节点激活/外部操作提交尾注。

门禁必须绑定完整提交 SHA，并同时绑定运行、节点激活、门禁、定义/外部操作身份。必需门禁失败即停止推进。

双基线门禁模块能够在隔离验证 Git 工作树中分别验证：

- 节点激活 `startHead` 的干净基线基线；
- 交付提交的工作中基线基线；
- 精确失败的测试标识列表、跳过项和证据产物；
- 运行期间的 HEAD 漂移。

但该双基线执行器当前未注入默认桌面端生产组合。

源码：[`workspace-delivery.ts`](../../packages/application/src/workspace/workspace-delivery.ts)、[`dual-baseline-gate.ts`](../../packages/application/src/workspace/dual-baseline-gate.ts)、[`git-workspace-adapter.ts`](../../packages/adapters/src/git/git-workspace-adapter.ts)。

### 3.8 适配器层

| 适配器 | 职责 | 关键边界 |
| --- | --- | --- |
| Codex CLI | 能力探测、新建/续接执行规格、JSONL 解析、结构化结果通道 | 临时文件 0600、读取后删除、行和缓冲上限 |
| Claude CLI | 能力探测、PTY、`stream-json`、JSON 结构校验、新建/续接 | PTY 事件归一化，不向上暴露 Claude 特有细节 |
| 进程监管器 | 管道/PTY、UTF-8 数据块、超时、中止信号、进程树终止 | `SIGTERM → SIGKILL`，必须证明无存活子孙 |
| 受管进程控制器 | 持久化进程归属、按运行/外部操作取消 | 恢复可重建控制事实 |
| Git 工作区 | 分支/Git 工作树、检查、边界提交 | 提交前后校验 HEAD、父提交、范围、提交尾注 |
| 门禁进程 | 验证 Git 工作树、命令运行、证据 | 结果绑定明确提交 |
| 命令进程 | 执行冻结命令 | Git 工作树内工作目录、环境变量允许列表、`shell:false` |
| SQLite 定义存储 | 原子保存不可变修订 | 不允许相同 ID 对应不同内容 |
| SQLite 运行存储 | 运行、审计记录、外部操作、会话、租约、归属 | WAL、FK、迁移校验和、版本 CAS |
| 产物/Markdown 存储 | 安全路径与原子文件写入 | 真实路径、符号链接、摘要、大小、落盘同步和原子重命名 |

适配器层只提供技术事实，不决定下一节点、协作准入和是否可以终结。

### 3.9 桌面端

#### 进程边界

```mermaid
flowchart LR
    Renderer["界面进程<br/>无 Node/Git/DB/File 权限"]
    Preload["预加载桥接<br/>白名单 API"]
    Main["主进程<br/>发送方 guard + lifecycle"]
    Utility["工具进程<br/>结构校验 + 归属 + business writer"]

    Renderer --> Preload --> Main --> Utility
```

#### 预加载桥接对外 API

当前只暴露 10 个用例：

| 类别 | API |
| --- | --- |
| 定义 | `validateDefinition`、`createDefinitionRevision`、`getDefinitionRevision` |
| 运行 | `prepareRun`、`startRun`、`cancelRun`、`submitHumanDecision`、`getRunDetail`、`exportRunMarkdown` |
| 提示词 | `previewPrompt` |

#### 安全边界

- BrowserWindow 使用 `contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`；
- 主进程校验 `event.sender.id`；
- 工具进程再校验发送方、通道白名单、Zod 载荷和运行归属；
- 工具进程返回前剥离敏感键；
- 界面进程不接触真实资源路径、CLI 会话凭据或数据库连接。

源码：[`main/index.ts`](../../apps/desktop/src/main/index.ts)、[`preload/index.ts`](../../apps/desktop/src/preload/index.ts)、[`utility/composition.ts`](../../apps/desktop/src/utility/composition.ts)、[`utility/runtime-dependencies.ts`](../../apps/desktop/src/utility/runtime-dependencies.ts)。

## 4. 核心业务执行时序

### 4.1 主流程

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as 界面进程 / 预加载桥接
    participant Utility as 主进程 / 工具进程
    participant Command as 运行命令服务
    participant Store as 运行存储
    participant Orch as 运行编排器
    participant Core as 工作流内核
    participant Effects as 外部操作执行器
    participant Adapter as CLI / Git / 门禁适配器层
    participant OS as CLI / Git / OS / 文件

    User->>UI: 创建定义、输入和启动参数
    UI->>Utility: 校验/创建修订
    Utility->>Utility: 契约层 + 定义内核校验
    Utility->>Store: 原子保存定义修订

    User->>UI: Prepare 运行
    UI->>Utility: prepareRun
    Utility->>Command: prepareRun(commandId, requestHash)
    Command->>Adapter: 能力探测 CLI / 创建分支与 Git 工作树
    Adapter->>OS: 查询 CLI 能力和 Git 状态
    OS-->>Adapter: 能力、HEAD、Git 工作树事实
    Command->>Store: 保存运行快照、首个节点激活/节点尝试
    Store-->>UI: prepared 运行

    User->>UI: Start 运行
    UI->>Utility: startRun
    Utility->>Command: 校验归属，获取带隔离令牌的运行租约

    loop runUntilStable
        Command->>Orch: advanceRun(runId)
        Orch->>Store: 读取快照/状态/审计记录/外部操作
        Orch->>Core: 根据归并事实计算下一调度决定
        Core-->>Orch: 唯一调度决定

        alt 纯内部状态转移
            Orch->>Store: 原子提交状态与审计
        else 外部副作用
            Orch->>Store: 先写外部操作意图 + intentHash
            Orch->>Effects: execute(外部操作)
            Effects->>Adapter: 模型节点 / 命令 / Git / 门禁
            Adapter->>OS: 执行实际操作
            OS-->>Adapter: 进程事实 / Git 事实 / 门禁结果
            Adapter-->>Effects: 结构化结果
            Effects-->>Orch: 外部操作结果
            Orch->>Store: 校验身份并原子提交结果 + 状态
        end

        alt collaboration_requested
            Orch->>Effects: 硬性检查 → 检查点 → optional 复核
            Orch->>Core: 激活历史协作者
            Note over Core,Effects: 协作者运行 → 协作交付 → 门禁
            Orch->>Core: 为请求者创建新节点激活并返场
        else completed
            Orch->>Effects: 交付
            Effects->>Adapter: 校验差异/writeScope 并创建或引用提交
            Orch->>Effects: 对该提交执行必需门禁
            Orch->>Core: 推进或终结
        else waiting_for_user
            Orch->>Store: 保存检查点和冻结选项
            UI-->>User: 请求人工决策
        end
    end

    Orch->>Effects: 终结
    Effects->>Adapter: 验证工作区、末次交付和必需门禁
    Orch->>Store: 保存运行结果
    Command-->>Utility: 释放租约
    Utility-->>UI: 运行详情 / Markdown
```

### 4.2 分阶段说明

| 阶段 | 主导模块 | 主要输入 | 输出/事实 |
| --- | --- | --- | --- |
| 定义 | 工具进程、契约层、定义内核 | 用户工作流定义 | 定义修订 + 摘要 |
| 准备 | 运行准备、执行配置、Git 适配器 | 修订、运行输入、项目 | 运行快照、Git 工作树、首个节点尝试 |
| 启动 | 运行命令服务 | 新建命令 | 归属、租约、隔离令牌令牌 |
| 调度 | 归并器、工作流内核 | 持久化运行事实 | 调度决定 |
| 执行 | 编排器、外部操作执行器、CLI/命令适配器 | 外部操作意图 | 进程事实、节点结果 |
| 交付 | 工作区、Git 适配器 | 提交提议、真实差异 | 交付提交或当前 HEAD 引用 |
| 门禁 | 门禁适配器 | 明确交付提交 | 门禁结果/证据 |
| 协作 | 协作、工作区、领域内核 | 协作问题单 | 协作者交付、新请求者节点激活 |
| 终结 | 终结、运行存储 | 最后交付和门禁事实 | 运行结果 |
| 复核 | 复核、Markdown 存储 | 同一运行事实 | 运行详情、report.md |

### 4.3 中断和恢复

```mermaid
flowchart TD
    Crash["进程中断或工具进程重启"] --> Pending{"存在待处理的外部操作意图?"}
    Pending -- 否 --> ResumeState["从已提交 state 继续调度"]
    Pending -- 是 --> Proof{"存在持久化结果或外部完成证明?"}
    Proof -- 是 --> Reconcile["补记/核对外部操作结果后继续"]
    Proof -- 否 --> Process{"存在受管进程树?"}
    Process -- 是 --> Terminate["终止并证明无存活子孙"]
    Process -- 否 --> Unknown["结果无法证明"]
    Terminate --> Unknown
    Unknown --> Interrupted["运行 → Interrupted，等待显式恢复决策"]
```

恢复策略不以“重试应该没问题”为依据，而以可验证外部事实为依据。这样可以避免重复提交、重复执行命令或重复调用模型。

## 5. 分层结构及划分依据

### 5.1 分层图

```mermaid
flowchart TB
    L5["桌面端 / 交付 Layer<br/>Electron、IPC、UI、组合根"]
    L4["适配器层 / Infrastructure Layer<br/>SQLite、Git、CLI、进程、Filesystem"]
    L3["应用编排层 Layer<br/>用例、编排、端口、幂等、恢复"]
    L2["领域内核 Domain Layer<br/>定义规则、调度状态机、领域不变量"]
    L1["契约层<br/>版本化结构校验与跨边界类型"]

    L5 --> L4
    L5 --> L3
    L4 --> L3
    L4 --> L2
    L3 --> L2
    L5 --> L1
    L4 --> L1
    L3 --> L1
    L2 --> L1
```

### 5.2 每层允许和禁止的职责

| 层 | 允许 | 禁止 |
| --- | --- | --- |
| 契约层 | 结构校验、类型、版本兼容、载荷限制 | 业务调度、I/O、技术实现 |
| 领域内核 | 纯规则、状态机、不变量、稳定摘要 | Electron、React、SQLite、Git、CLI、文件 API |
| 应用编排层 | 用例、端口、编排、幂等、恢复策略 | 直接绑定具体数据库或 CLI |
| 适配器层 | 端口实现、外部事实采集、技术安全边界 | 决定节点推进、协作准入和终结规则 |
| 桌面端 | IPC、进程部署、权限隔离、组合 | 界面进程直接访问业务资源；主进程直接成为业务写者 |

### 5.3 划分原则和依据

#### 稳定性原则

领域规则比具体 CLI、Git 命令、数据库驱动和 Electron API 更稳定。因此稳定规则位于依赖方向内侧，易变技术位于外侧。

#### 可测试性原则

领域内核无 I/O，调度决定可以用完整输入穷举。应用编排层通过端口注入外部能力，编排测试可以使用伪存储和伪外部操作执行器。真实 CLI 和 Git 行为由集成测试及冒烟验证检查。

#### 权限原则

分层同时对应权限递增：

```text
Renderer：展示与调用白名单用例
→ Main：进程和 IPC 管理
→ Utility：业务写入授权
→ 适配器层：受约束的 Git、CLI 和文件系统能力
```

#### 事实原则

领域层不直接相信外部字符串。适配器先生成结构化 `ProcessFact/GitFact/GateResult`，应用编排层校验并持久化，领域内核再基于这些事实决定下一步。

#### 一致性原则

应用编排层的外部操作协议、SQLite 版本 CAS、命令幂等性、租约隔离令牌和不可变快照共同保证：

- 重复命令不会重复产生副作用；
- 旧工具进程不能越过新租约继续写入；
- 崩溃前后的运行事实可以对账；
- UI 修改不会改变正在执行的运行。

#### 物理分层与业务内聚原则

物理包负责依赖治理；应用编排层内部的执行、协作、工作区、复核等目录负责业务能力内聚。它们不是需要独立部署、独立数据库或网络 API 的服务。

依赖守卫：[`dependency-cruiser.config.mjs`](../../dependency-cruiser.config.mjs)。

## 6. 当前默认生产接线

| 能力 | 默认桌面端接线 | 说明 |
| --- | --- | --- |
| 定义校验/创建 | 部分内联 | 工具进程直接组合领域内核/存储模块，没有统一走应用编排层独立用例 |
| 运行准备 | 已接入 | 包括修订/摘要校验、配置能力探测、Git 工作树、快照 |
| 模型节点/命令执行 | 已接入 | Codex、Claude、命令进入生产外部操作执行器 |
| 提示词预览 | 部分内联 | 默认工具进程未直接调用独立 `createRunPromptProjector` |
| 协作硬性检查/准入 | 已接入 | 主编排链路使用 |
| 协作返场 | 已接入主编排 | 由归并器、编排器和外部操作执行器完成；独立模块未接入 |
| 工作区交付 | 已接入 | 检查真实差异、范围、HEAD 和提交提议 |
| 普通门禁 | 已接入 | 进程门禁适配器 |
| 工作区准备 | 未接入默认组合 | 有正式模块和测试资产 |
| 双基线门禁 | 未接入默认组合 | 默认运行时未注入执行器 |
| 终结 | 已接入但存在测试红点 | 门禁结果聚合和失败路径仍需修正 |
| 运行详情/Markdown | 已接入 | 只读同一运行存储 |

## 7. 验证证据与已知问题

### 7.1 已通过

| 验证 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm check:boundaries` | 通过；217 个模块、416 条依赖，负向测试夹具被正确拒绝 |
| `pnpm test:coverage` | 通过；240 项测试，领域内核的语句、分支、函数和代码行覆盖率均为 100% |
| 聚焦编排器/归并器/运行命令服务 | 24/24 通过 |
| 聚焦主线/协作/命令集成测试 | 15/15 通过 |

### 7.2 当前红点

全量单元测试为 529/531，两个失败均位于 `production-run-composition` 终结路径：

1. 门禁结果未正确汇总到终结；
2. 必需门禁失败路径读取了不存在的交付 `head`，导致抛出非预期异常。

这两个问题说明生产组合的最终门禁汇总边界尚未完全闭合。

### 7.3 环境受限的验证

全量集成测试为 166/212。主要环境因素包括：

- 已编译 `better-sqlite3` 的 `NODE_MODULE_VERSION` 为 143，而当前 Node 需要 115；
- 受限环境中 `ps` 出现 `spawn EPERM`，部分进程树验证发生超时；
- 另有一个模型续接结果不匹配，需要独立判断。

因此不能把全部 46 个失败统一登记为业务实现缺陷，也不能把该门禁描述成已通过。

## 8. 关键源码索引

### 必读

- [`packages/contracts/src/schemas.ts`](../../packages/contracts/src/schemas.ts)：跨边界运行时契约；
- [`packages/core/src/definition/validation.ts`](../../packages/core/src/definition/validation.ts)：定义和写入范围校验；
- [`packages/core/src/run/workflow.ts`](../../packages/core/src/run/workflow.ts)：调度状态机；
- [`packages/application/src/orchestration/run-orchestrator.ts`](../../packages/application/src/orchestration/run-orchestrator.ts)：外部操作编排主循环；
- [`packages/application/src/orchestration/production-run-effect-executor.ts`](../../packages/application/src/orchestration/production-run-effect-executor.ts)：生产外部操作分发；
- [`apps/desktop/src/utility/runtime-dependencies.ts`](../../apps/desktop/src/utility/runtime-dependencies.ts)：默认生产接线事实。

### 建议阅读

- [`packages/application/src/run/prepare-run.ts`](../../packages/application/src/run/prepare-run.ts)；
- [`packages/application/src/orchestration/ports.ts`](../../packages/application/src/orchestration/ports.ts)；
- [`packages/application/src/execution/execute-agent-attempt.ts`](../../packages/application/src/execution/execute-agent-attempt.ts)；
- [`packages/application/src/collaboration/collaboration-hard-check.ts`](../../packages/application/src/collaboration/collaboration-hard-check.ts)；
- [`packages/application/src/workspace/workspace-delivery.ts`](../../packages/application/src/workspace/workspace-delivery.ts)；
- [`packages/adapters/src/git/git-workspace-adapter.ts`](../../packages/adapters/src/git/git-workspace-adapter.ts)；
- [`packages/adapters/src/process/process-supervisor.ts`](../../packages/adapters/src/process/process-supervisor.ts)；
- [`apps/desktop/src/utility/composition.ts`](../../apps/desktop/src/utility/composition.ts)。

### 权威背景文档

- [`docs/prd/总系统产品需求文档.md`](../prd/总系统产品需求文档.md)；
- [`docs/arch/总系统架构设计.md`](../arch/总系统架构设计.md)；
- [`docs/arch/执行系统架构设计.md`](../arch/执行系统架构设计.md)；
- [`docs/arch/编排系统架构设计.md`](../arch/编排系统架构设计.md)；
- [`docs/system/工程开发总纲.md`](../system/工程开发总纲.md)。
