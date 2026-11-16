# 能力：Remote 真机（iPhone / Android 浏览器）

真源（由 Remote 维护，GIX 只登记下发）：`apps/remote/docs/DEBUG-USAGE.md`（「AI 运行」「Agent 推荐闭环」「掉线与下一步」）、`apps/remote/docs/DEBUG.md`、`apps/remote/tools/debug-agent/README.md`；H5 真机执行器见 MR !347 分支 `qa/h5-device-tests` 的 `media-sdk-kits/tests/web-player/device/README.md`（未合入）。

## 什么时候用
检查项写明「真机」时才用：iPhone Safari / Android Chrome 上的时移、倍速、音画同步。本机无头 Chrome 能判的不要上真机。

## 怎么用（智能体直连，GIX 只收原始记录）
1. 先在 GIX 登记（`verify_register`，写明检查项、设备、场景），拿登记号。
2. 驱动 Remote：CLI `/Applications/Remote.app/Contents/Resources/mediactl --app remote-client --json call <method> --args '<json>'`（或 remote-mcp）。
   - `remote.app.debug.open` 选设备（多台只返回候选，按型号/系统点名，不要选第一台）→ 拿 `debugId`、`attachmentId`、`generation`。
   - `remote.app.debug.run.start`（带 `expect` 核对包身份；改后复测带 `baselineRunId`）→ `device.call open-url` 打开测试页 → `web.evaluate/events` 读页面结果 → `run.finish` 封存。
   - 掉线先读 `remote.app.debug.state` 的 `advice.next`（`unlock` / `reconnect-usb` / `ask-owner` 要人做）。
3. 跑完只把 登记号 + `debugId` + `runId` 交给 GIX（`verify_submit`），**不要转述结果**；GIX 用 `remote.app.debug.report.export` 拉原始报告判定。
4. H5 页面要 HTTPS：用 Remote 把本机测试源映射到手机（`qa/h5-device-tests` 执行器已实现）；iOS < 16.4 跑不了研发测试页（import map）。

## 注意
- 出声：Android 先把媒体音量调 0 并读回；iPhone 要人把音量按到最低；开跑前问用户。
- 锁屏、真后台、肉眼判画面需要人配合 → 归「人工」能力。
- 限速/断网（Chrome 调试接口注入）在真机上不可用：#110 的限速对照不能在 Remote 上做。
- 本机 GIX 侧 report.export 只用假 mediactl 测过，真实 Remote 导出**未实测**；首次使用把失败原样报给 GIX。
- 真机连接信息、设备序列号只存 Git 忽略目录，不写入仓库。
