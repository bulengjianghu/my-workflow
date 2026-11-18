# GIX 合入门接入 GitLab CI（过渡方案）

GIX 服务端暂不部署（11-16 拍板 4），CI runner 连不到跑在开发机上的 GIX。过渡做法：

1. 智能体对合入请求跑 `gate_check`（之后取证、交新方案时 GIX 会自动重判）。
2. GIX 判完给合入请求的**头提交**写提交状态 `gix/gate`：`success`（门绿）/ `failed`（还不能合，描述里写缺几项）/ `pending`（判定中）；链接指向合入审阅页。描述末尾带这次判定的身份标记（见下「只认这次的判定」）。同时在合入请求上写一条 GIX 备注（结果 + 缺项清单 + 审阅页链接），之后每次重判都改这一条。
3. 项目 CI 里的 `gix-gate` job 读这个提交状态，**是这条流水线的判定**且 `success` 才通过。
4. 人看审阅页，在 GitLab 点合入。智能体不合入。

放行权在人，强制在 GitLab，判定在 GIX。

## 文件

| 文件 | 拷到项目里的位置 | 作用 |
|---|---|---|
| `gix-gate.gitlab-ci.yml` | `.gitlab/gix-gate.yml` | 一个 job `gix-gate`，只在合入请求流水线里跑（`stage: .post`，镜像 `node:22-bookworm`） |
| `gix-gate.mjs` | `.gitlab/gix-gate.mjs` | 查头提交上 GIX 对**这条流水线**的 `gix/gate`：success 退出 0；failed / canceled 退出 1；pending / 还没有这次的判定就每 20 秒查一次，600 秒还没结果退出 1。只用 Node 内置 `fetch`，不装依赖 |

项目 `.gitlab-ci.yml` 加：

```yaml
include:
  - local: .gitlab/gix-gate.yml
```

不用改 `stages`：`gix-gate` 在 GitLab 内置的 `.post` 阶段，总在流水线所有阶段之后才跑（`.post` 不用写进 `stages`）。合并结果流水线里脚本查的是 `CI_MERGE_REQUEST_SOURCE_BRANCH_SHA`（合入请求源分支的头提交，GIX 判的就是它），不是 GitLab 临时生成的合并提交。

### 只认这次的判定（身份标记）

`gix/gate` 挂在源头提交上、按名字取。同一个源头提交上可能有别的判定：目标分支前进后新的合并结果流水线（受测的临时合并提交变了）、流水线重跑（新流水线号）、另一个合入请求用了同一个源头提交。为了不读到别人的绿灯，GIX 写状态时在描述末尾加一段身份标记：

```
GIX 门：通过（版本 c3d4c36f），等人看审阅页后在 GitLab 合入 [gix mr=12 pipeline=3456 tested=0123456789ab]
```

- `mr`：判的合入请求号；`pipeline`：GIX 这次判的流水线号；`tested`：那条流水线实际受测提交的前 12 位（合并结果流水线是临时合并提交）。GIX 那次没选出流水线时写 `-`。
- 描述总长不超过 GitLab 的 255 字符上限：标记永远完整，超长时截前面的人可读文字。
- `gix-gate.mjs` 在合入请求流水线里（有 `CI_MERGE_REQUEST_IID`）只认终态状态里 `mr` = `CI_MERGE_REQUEST_IID`、`pipeline` = `CI_PIPELINE_ID`、`tested` 是 `CI_COMMIT_SHA` 前缀的那条；别的流水线 / 别的合入请求 / 没有标记（旧版 GIX 写的）一律当「还没有这次的判定」继续等，超时失败。最新一条是 `pending` / `running` 时不管是谁的都先等（GIX 正在判）。
- 不在合入请求流水线里跑（模板不会这样，只有手动接入时）：没有 MR 身份可核，认最新一条。
- 升级后第一次：提交上已有的旧状态没有标记，job 会等；让智能体对合入请求重跑一次 `gate_check`，GIX 按新格式重写即可。

### 为什么必须是终末阶段

GIX 判门时读头提交的整条流水线，要等其余作业都跑完（只排除 `gix-gate` 自己和 `allow_failure` 作业；必需的手动作业没点算阻塞，等人）。如果把 `gix-gate` 放进中间阶段（或加 `needs: []` 让它提前跑），后续阶段的作业会等 `gix-gate` 通过，`gix-gate` 等 GIX，GIX 又等这些后续作业——循环等待，门作业超时失败，重试也一样。所以：

- 不要把 yml 里的 `stage` 改成别的阶段，不要加 `needs`；
- 别的作业不要 `needs: [gix-gate]`（`.post` 里别的作业和 `gix-gate` 同时跑、互不依赖，没问题）；
- 前面阶段有作业失败时 `.post` 里的 `gix-gate` 不会跑（流水线本来就是失败的）；
- GitLab 规定流水线里只剩 `.pre` / `.post` 作业时整条流水线不建：如果项目其它作业都不在合入请求流水线里跑，`gix-gate` 也不会出现，此时门照样判（头提交没有流水线不算缺项），只是没有 job 强制。

## 令牌：用项目变量里的只读令牌（不用 CI_JOB_TOKEN）

`CI_JOB_TOKEN` 只能调 GitLab 允许的少数接口，**读提交状态（`GET /projects/:id/repository/commits/:sha/statuses`）不在其中**，所以用一个只读令牌：

- 建：项目访问令牌（设置 → 访问令牌；需要 Maintainer）或某人的个人访问令牌，**范围只勾 `read_api`**，角色 **Reporter** 就够（要能读这个项目的提交状态）。设个过期时间。
- 放：项目 设置 → CI/CD → 变量，键 `GIX_GATE_TOKEN`，勾 **Masked**，**不要勾 Protected**（合入请求流水线跑在没受保护的源分支上，受保护变量拿不到）。加变量需要 Maintainer。
- 风险：没受保护的变量能被有推送权限的人在自己的流水线里读到，所以只给 `read_api`，不要用能写的令牌。

可选变量：`GIX_GATE_STATUS_NAME`（默认 `gix/gate`）、`GIX_GATE_TIMEOUT_SECONDS`（默认 600）、`GIX_GATE_POLL_SECONDS`（默认 20），在 yml 的 `variables` 里改。

## GIX 一侧要什么权限

GIX 用开发机上的 GitLab 令牌（`glab` 登录的那个，或 `~/.gix3/config.yaml` 的 `gitlab.token`）写：

- 提交状态：`POST /projects/:id/statuses/:sha`——**Developer** 就能写（media-platform 里用户是 Developer，够用）。
- 合入请求备注：`POST/PUT /projects/:id/merge_requests/:iid/notes`——Developer 够用。

写失败（外网 403、令牌过期）不改判定：`gate_check` 返回和 `task_get` 的 `gate.gitlab` 里带错误，事件 `gate.gitlab_failed`；网络好了再跑一次 `gate_check` 就会补写。审阅页链接前缀默认是服务地址 `http://127.0.0.1:7331`，可在 `~/.gix3/config.yaml` 写 `reviewBaseUrl` 改。

## 需要 Maintainer 做的事

以 media-platform 为例（`release/*` 受保护、合入只能 Maintainer，用户是 Developer）：

1. **合入 CI 改动**：把上面两个文件 + `.gitlab-ci.yml` 的 `include` 作为一个合入请求提上去，请 Maintainer 合入（Developer 改不了受保护分支）。
2. **加 `GIX_GATE_TOKEN` 变量**（以及建项目访问令牌，如果不用个人令牌）。
3. **（可选）打开「流水线必须成功」**（设置 → 合并请求 → 合并检查 → Pipelines must succeed）。不开的话 `gix-gate` 失败只是红灯，Maintainer 仍能点合入；开了会影响全仓库所有合入请求（包括不走 GIX 的），要和项目负责人商量。

不改 CI 也能先用：GIX 照样写提交状态和备注，提交状态会出现在合入请求的流水线 / 提交页上（`failed` 也会让那条流水线显示失败），只是没有 job 强制。

## 常见情况

- **门后来变绿了，job 还是红的**：job 在其余阶段都跑完后开始，最多等 600 秒。GIX 重判变绿后，在流水线里点 `gix-gate` 的「重试」即可（或推新提交，GIX 会对新头提交重判）。
- **推了新提交**：新头提交上还没有 `gix/gate`，job 会等；让智能体重跑 `gate_check`。
- **job 一直说「GIX 还没判这条流水线」**：提交上有 `gix/gate`，但判的是别的流水线（目标分支前进后的新合并结果流水线、重跑出来的新流水线）或别的合入请求。GIX 判门时按合入请求当前的流水线判；等这条流水线其余作业跑完后让智能体重跑 `gate_check`，再点 job 的「重试」。
- **人绕过门合入了**：GIX 每天的绕过核对会发现「已合入的合入请求没有对应头提交的通过记录」，出绕过卡给人处理。
