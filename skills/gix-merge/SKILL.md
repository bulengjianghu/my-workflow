---
name: gix-merge
description: 合入 GIX 任务的合入请求——只能走这里：先过 GIX 合入门（gate_check），过了才用 glab 按门判时的头提交合入。用户说「合入 / 合并 !n / merge 这个 MR / 把 B-n 合进去」时使用；不经这个技能不要合入任何 GIX 任务的合入请求。
version: 3.0.4
---

# gix-merge：先过合入门，再按头提交合入

不经合入门直接合，GIX 每天的绕过核对会出「绕过卡」给人处理。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**
**每个调用都带 `project`**（项目 key，如 `h5player`）。

## 0. 先看任务：`task_get { project, task }`

看 `mrs`（登记过的合入请求）和 `gates.pre_merge`（合入前关口：`summary` 汇总、`checks` 各检查项六状态与缺什么）。
**还没有登记的 MR（`mrs` 为空），或在外网 / GitLab 不通（`gate_check` 报 `port_error`）时，合入门判不了**——`gate_check` 必须带已登记的 MR 号，还要去 GitLab 取头提交和改动。这时：
1. 把 `gates.pre_merge.checks` 逐条列给人：检查项 · 状态 · 缺什么（如「不知道 MR 头提交：先汇报 MR」「没有被测包指纹：先 verify_register」）。
2. 补一句：这张表只看检查项，**管不到**规则缺项（按 MR 实际改动算）、档位、未结论审核意见、测试指纹冲突、依赖——这些要等合入门判。
3. 说明下一步：切内网（或等 GitLab 恢复）→ push、建 MR → `gix-report` 汇报带 `mr_iid` → 再回这里 `gate_check`。**不要编 MR 号去试。**
有登记的 MR 且 GitLab 通 → 第 1 步。

## 1. 判：`gate_check`

```jsonc
{ "project": "h5player", "mr_iid": 307 }
// task 只做核对（给了必须等于 MR 登记的任务）；package_fingerprint 不要给——GIX 只认 verify_register 里 commit = MR 头提交的包
```
前提：MR 要先经 `gix-report` 汇报（`round_report` 带 `mr_iid`）登记到任务；没登记返回 `mr_not_reported`，**不能**靠给 `task` 绕过。
GIX 会取 MR 当前头提交，先按各轮汇报里的证据位置去取证、取头提交的 CI（判据改过的按新判据重取），再判：
- 任务在实现 / 审核与验证格、没有待确认的立项 / 方案 / 验证 / 方案与验证卡、有已锁定的验证设计、至少一个合入前检查项（极小档除外）；
- 全部合入前检查项（真机 / 冒烟按绑头提交的包判）；
- 规则缺项（按 **MR 实际改动的文件** ∪ 方案影响范围算；GitLab 取不到改动 = 环境异常，不放行）；
- 档位：MR 实际改动命中的规则档位高于任务档位 → 缺项 `tier`；升档后验证设计还是极小档时自动锁的 → 缺项 `verify_design`（state `auto_locked`）；
- 未结论审核意见、测试指纹冲突、依赖是否已合入（只认依赖的合入请求真合入）。

## 2. 不过（`data.result = "fail"`）

把 `data.missing` 逐条列给人：`kind`（stage 阶段 / card 待确认卡 / verify_design / no_checks / tier 档位 / env 环境 / check 检查项 / rule 规则 / review_finding 意见 / dependency 依赖）· `ref` · `state` · `hint`（补证据指引）。然后：
- 等卡（card）：按 `gix-decide` 请人确认那张卡；阶段不对（stage）/ 没锁验证设计 / 没检查项：回 `gix-claim` 按 handoff 补；环境（env）：切内网或等 GitLab 恢复后重判。
- 档位（tier）：领返工轮，`plan_submit` 把 hint 里的改动路径写进 `impact_paths`——GIX 自动升档并出方案 / 方案与验证卡，按 `gix-decide` 请人确认；之后再报 `verify_design`（`auto_locked`）就重交 `verify_submit`（沿用检查项编号）等人确认验证卡。
- 缺证据 / 证据不完整：按 hint 补（CI 没跑完就等；真机走 `gix-verify`；冒烟报告交路径），补完重新 `gate_check`。
- 冲突（测试有改动）：等人确认「测试有改动」验证卡 → `gix-decide`。
- 审核意见未结论：处理后在下一次汇报的 `review_findings` 里带结论，或直接 `review_finding_conclude`（见 `gix-report`）。
- 依赖没合入：先合依赖。
**不过就不合，不要找别的办法合。** 要返工就 `领取 GIX 任务 <编号>`（审核与验证格可领返工轮）。

## 3. 过了（`data.result = "pass"`）才合入

用返回的 `head_sha`（门判时的头提交），一字不改：
```bash
NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me glab mr merge <mr_iid> --sha <head_sha> --yes
```
- 不在项目仓库目录里时加 `-R <GitLab 项目路径>`。
- `--sha` 保证只合门判过的那个提交：报「SHA 不匹配」= 门判后又有人推了提交 → 回第 1 步重新 `gate_check`。
- glab 报 403 / Cloudflare：在外网，请人切内网后重试（`gix3 doctor` 可查 GitLab 可达性）。
- 流水线还在跑时 glab 默认设成「流水线成功后自动合并」，照实告诉人。

合入后告诉人：合了哪个提交、MR 上 GIX 的备注「GIX 通过 · 版本 <短指纹>」。
- 门判通过**不推进任务阶段**；GIX 在途对账同步到 MR 真合入后才把任务推到「合入」，合入后验收项全部通过再到「完成」。
- 还有合入后验收的检查项时，提醒人后面要补这些证据（`task_get` 看下一步）。
- 合入失败（冲突、流水线失败）：任务还在审核与验证格，可 `领取 GIX 任务 <编号>` 领返工轮。

## 失败码

- `mr_not_reported`：MR 还没登记到任务 → 先 `gix-report` 汇报（带 `mr_iid`），再 `gate_check`。
- `bad_input`「MR 登记在 …」/「包指纹不是绑在头提交上的包」：别给 `task` / `package_fingerprint`。
- `bad_stage`：任务已完成 / 不做 / 先放着，不能合。
- `bad_input`「不是待合入」：MR 已合 / 已关。
- `port_error`：GitLab 连不上 → 内网 / 令牌问题，`gix3 doctor`。
