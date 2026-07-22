# AGENTS.md

## 1. 工程入口

本文件适用于整个仓库。开始工作前先判断所处阶段并读取对应权威文档；草稿、自然语言完成声明和当前实现行为都不是已批准规范。

权威顺序：

```text
用户当前指令
→ docs/system 生效制度
→ docs/prd 已确认需求
→ docs/arch 已批准架构
→ docs/design 已批准专项设计
→ 已批准计划
→ docs/draft 样本
```

统一语言见 [`CONTEXT.md`](./CONTEXT.md)。引入或改变领域术语时同步维护它。

## 2. 文档地图

| 目录 | 责任 | 当前状态 |
| --- | --- | --- |
| `docs/system/` | 强制开发流程、TDD 和质量门禁 | 生效 |
| `docs/prd/` | 产品目标、首版范围、非目标和验收 | 已确认 |
| `docs/arch/` | 系统边界、依赖、技术决策和模块责任 | Approved |
| `docs/design/` | 调度算法、状态机、CLI 契约和适配细节 | Approved |
| `docs/plan/` | 已批准设计的落地任务、依赖、文件范围、测试和门禁 | Approved |
| `docs/draft/` | 真实多模型记录和需求来源 | 不生效 |

阅读顺序：

1. [总系统 PRD](./docs/prd/总系统产品需求文档.md)
2. 与任务对应的专题 PRD
3. [总系统架构](./docs/arch/总系统架构设计.md)及对应专题架构
4. 涉及调度或 CLI 时读取 `docs/design/` 对应专项设计
5. 开发任务额外读取 [工程开发总纲](./docs/system/工程开发总纲.md)

## 3. 当前产品与首版边界

my-workflow 是本地优先的个人 AI 工作流执行器。首版只完成：

```text
结构化工作流定义
→ 不可变定义修订与运行快照
→ 串行多模型执行
→ 单历史目标多轮返场
→ 门禁、检查点和本地 Git 交付
→ 只读运行详情与 Markdown
```

首版不包含：可视化画布、分支/并行/动态节点、多个历史协作目标、独立报告投影、改进建议、后继运行、外部修改接纳、自动 push/PR/merge/release。

## 4. 强制工程流程

```text
需求 → 设计 → 计划 → 测试开发 → 实现开发 → 审核合并
```

- 使用 `RED → GREEN → REFACTOR`；
- 测试与实现职责隔离；实现阶段不得修改、删除、跳过或放宽测试和覆盖率配置；
- 核心领域层 statements、branches、functions、lines 单元测试覆盖率均为 100%；
- 必需门禁失败即停止，不用局部通过或自然语言替代；
- 未获用户明确授权不得 commit、push、创建 PR 或合并；
- 不采用原型驱动流程；外部能力不确定性通过正式测试资产和可重复验证证据消除。

## 5. 架构不变量

- 依赖方向：`desktop/adapters/infrastructure → application → core → contracts`；
- Core 不依赖 Electron、React、具体 CLI、Git、Playwright、SQLite 或文件 API；
- Renderer 无 Node、Git、数据库和任意文件访问；Utility Process 是业务与 worktree 唯一写者；
- 运行只消费冻结的定义修订和 RunSnapshot；
- 当前节点只沿严格线性顺序前进，协作期间不变；同时最多一个活动激活和一个协作帧；
- 首版每个请求节点最多授权一个已完成历史目标，协作者不能嵌套请求；
- retry 创建新 Attempt，协作目标和当前节点返场创建新 Activation；
- 同一执行者返场优先续接自己的 CLI 会话；
- 新会话发送完整八段提示词，resume 按游标发送增量并重复角色、写入范围、当前任务、工作区和结果协议；
- CollaborationIssue 必须结构化；NodeOutcome 由进程事实和 schema 校验形成；
- 协作目标激活前执行硬性写入检查、非交付检查点和可选只读角色审核；审核不属于线性节点且不能替代机器检查；
- 必需门禁绑定明确 commit；非 HEAD 使用受管验证 worktree；
- 每个 Run 使用一个本地分支和 worktree；协作/决策前记录检查点；检查点或交付边界仅在有变化时创建提交，无变化时引用当前 HEAD；
- 写入范围来自用户确认并冻结的项目相对 allowlist，默认拒绝；计划正文和模型声明不能扩大权限；
- 模型可提出结构化提交意图，但不得 stage、commit、改变 HEAD 或创建 worktree；系统校验真实 diff 并拥有最终提交和受保护元数据；
- 外部修改、越界写入、敏感内容或未知 effect 阻止推进；
- 运行详情只读运行记录，不创建第二事实源；
- 凭据不进入提示词、日志、运行记录或导出；外部命令默认 `shell:false`。

## 6. 文档维护

- 产品范围变化先改 PRD，再改 arch/design；
- 跨系统边界和关键技术决策写入 `docs/arch/`；算法、状态机和适配契约写入 `docs/design/`；
- `CONTEXT.md` 只保存简短领域定义，不写实现规则；
- 目录职责、权威文档或 Agent 必知约束变化时同步本文件；
- 需求、设计和计划存在改变实现方向的冲突时，停止并请求确认。
