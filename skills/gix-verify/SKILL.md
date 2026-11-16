---
name: gix-verify
description: 在 Remote 上做真机验证（iPhone / Android 真机、回归场景），让 GIX 按 Remote 的原始记录判定。检查项是真机或回归场景类、缺陷要真机复现、或合入门报某真机项缺证据时使用。先登记，再自己驱动 Remote，跑完只把登记号、debugId、runId 交给 GIX，不要转述结果。
version: 3.0.4
---

# gix-verify：先登记 → 驱动 Remote → 把作业号交给 GIX

你自己驱动 Remote（选设备、装包、跑、看日志）；GIX 只做两件事：**事先登记要验什么**，**事后自己去取 Remote 封存的原始记录判定**。你说「验过了」不算数。
工具在 MCP 服务 `gix3`；返回 `{ ok, data, next }`，失败按 `hint` 办；**`next.text` 原样告诉人，`next.command` 单独一行贴出来。**
**每个调用都带 `project`**（项目 key，如 `h5player`）。
本技能讲 Remote 真机。**本机冒烟（L3，`local_smoke`）不走 Remote**：用 MR 头提交构建的包跑 `l3-collect.mjs` 出 `l3-report/v1` 报告，汇报写 `"smoke:<检查项>:<报告绝对路径>"`，不用登记——细节见 `gix-claim`「本机冒烟（L3）」。
Remote 命令行：`/Applications/Remote.app/Contents/Resources/mediactl`（下称 `mediactl`；每条命令带 `--app remote-client --json`，长操作加 `--timeout 400s`）。具体有哪些动作、参数先看 `mediactl --app remote-client describe`，或 Remote 里「复制给 AI」的说明。

## 1. 准备被测包，算包指纹

- **H5**：包指纹 = 交付 manifest 的 `buildHash`（64 位十六进制）= 交付产物按 path 排序、每行 `path:sha256`、换行连接后的 sha256（与 L3 报告 `sdk.artifacts[]` 算法相同）。测试页会打出 `gix-build <包指纹前 16 位> <目录>`。
- **原生 App**：包指纹 = 安装包文件的 sha256。
- 包必须由 MR 当前头提交构建（`commit` **必填**，写这个提交）。之后再推提交，要重新构建、重新登记、重新跑——GIX 合入门只认「登记里 commit = MR 头提交」的包，旧包上的证据判「证据不完整」。
- **一个包只由一个提交构建**：同一包指纹已经以别的提交登记过，再登记成另一个提交 → `bad_input`。新提交要构建出新包（新指纹）。
- **先登记、后跑**：Remote 运行的开始时间早于登记时间（容差 1 分钟）→ 证据不完整，要重跑。
- **一次运行只算一个登记**：交过给某个登记的 runId 不能再交给另一个登记（`evidence_fetch` 直接 `bad_input`）；两个检查项各跑各的。

## 2. 登记：`verify_register`

```jsonc
{ "project": "h5player", "task": "B-1", "check": "C3",
  "package_fingerprint": "<64 位包指纹>",
  "commit": "<构建这个包的提交 = MR 头提交>",
  "scenario": { "name": "切后台 20 秒回前台", "steps": ["play", "background 20s", "foreground", "expect playing"] },
  "assertions": [
    { "kind": "log", "contains": "gix-build <包指纹前 16 位>" },   // H5 包身份：必带
    { "kind": "log", "absent": "gix-build unknown" },               // H5 包身份：必带
    /* 再加检查项判据对应的断言，如 { "kind": "log", "contains": "foreground resume ok" } */
  ],
  "min_runs": 5 }
```
- 不给 `assertions` / `min_runs` 时 GIX 用检查项判据 `criteria.expect` 里的；**给了就必须包含判据里的全部断言（逐条原样，只许加）、`min_runs` 不低于判据**，否则 `bad_input`。判据本身要改走验证设计（`verify_submit`），不能在登记时改。
- **H5 包身份两条无论如何都要在**，否则证明不了跑的是登记的包。原生 App 改为 run.start 带 `package`（含 sha256）由 Remote 安装。
- 记下返回的登记号 `V-xxxxxxxx`。
- 失败码：`bad_input`（包指纹格式不对 → H5 给 64 位 buildHash；漏了 `commit`；断言少了判据里的 / 次数低于判据 → 按判据补齐；检查项编号不对 → `task_get` 看）、`not_found`（任务 / 检查项不存在）。
- 判据在登记之后改过（验证设计重新锁定）：旧登记取证会被拒，按新判据重新登记、重跑；旧判据下取的证据不再算数。

## 3. 在 Remote 上跑

- 设备照检查项 / 任务要求挑；没有合适的就等或换同样符合的，**不要放宽要求**。
- 每次运行 `mediactl --app remote-client --json call remote.app.debug.run.start ...`，**断言与登记的一条不少、一字不改**（GIX 会逐条核对，改了判「冲突」）。
- 每次都 `remote.app.debug.run.finish` 封存。中断、没封存、证据不完整的运行不算数。跑够 `min_runs` 次。
- 记下 `debugId`（调试连接号）和每次的 `runId`。
- 需要人配合（锁屏、切后台、出声）时 Remote 会通知现场的人；**会出声的测试先征得人同意**。

## 4. 把作业号交给 GIX（不转述结果）

二选一：
- 当场取：`evidence_fetch { project, task, source: "remote", registration: "V-…", run_ids: ["run-…", …], debug_id: "dbg-…" }`（拿不到 debugId 但已导出：给 `export_dir`）。
- 写进本轮汇报（`gix-report` 的 `evidence`）：`{ "source": "remote", "check": "C3", "registration": "V-…", "debug_id": "dbg-…", "run_ids": ["run-…"] }`；汇报后 GIX 马上去取（结果在汇报返回的 `auto_fetch`），合入门判之前也会再取一遍。

Remote 闭合报告只保留 7 天，别拖。

## 4b. 版本级检查（发版的回归场景，`领取 GIX 任务 5.2.8` 之后）

版本级检查 `V1..` 的判据 = 回归场景定义（`remote_scenario.assertions / min_runs`），证据绑**候选包**指纹。真机项同样先登记：
```jsonc
{ "project": "h5player", "release": "5.2.8", "check": "V1",
  "package_fingerprint": "<候选包指纹，必须等于 release_status 里的 candidate.fingerprint>",
  "commit": "<构建候选包的提交>",
  "assertions": [ /* 不给 = 回归场景定义里的；给了必须包含它们，只许加（再加 H5 包身份两条） */ ] }
```
- 不给 `task`，给 `release`；包指纹不是候选包 → `bad_input`（候选包换了先 `release_update`）。
- 跑完二选一：`release_check_fetch { project, version: "5.2.8", source: "remote", registration: "V-…", run_ids: [...], debug_id }`；或写进版本级检查轮的汇报 `evidence`：`{ "source": "remote", "registration": "V-…", "debug_id": "dbg-…", "run_ids": [...] }` / `"remote:V-…:dbg-…:run-1,run-2"`。
- `release_check_fetch` 不收 `assertions` / `min_runs`（判据只来自回归场景定义）；不给 `registration` 会被拒。
- 发版冒烟（本机 L3）不用登记：`release_check_fetch { project, version, check: "V4", source: "local_smoke", path }` 或 `"smoke:V4:<路径>"`。

## 5. 看判定：`check_status { project, task, check: "C3", package_fingerprint }`

六状态：通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突，带依据。把 GIX 的结论和 `next` 告诉人——**用 GIX 的原话，不要自己总结成「修好了」**。
- 证据不完整：看依据——包指纹对不上（包不是登记的那个 / 提交不是 MR 头提交 / 证据没声明构建提交，如 L3 报告缺 `sdk.sdkCommit`）、次数不够、没封存。补齐后重跑。
- 冲突：断言和登记的不一致，或测试有改动等人确认。不要删断言让它变绿。
- 环境异常：设备 / 网络问题，换设备重跑。

## 不要做

- 不要把结果抄进汇报当证据；不要拿旧提交、旧包的结果充新版本。
- 不要跳过 `run.finish`，不要改断言凑「通过」。
