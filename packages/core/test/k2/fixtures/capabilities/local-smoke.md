# 能力：本机单测与冒烟（Web 播放器）

真源：`media-test/probes/web-player/player-smoke.mjs` 文件头注释、`docs/development/11-web-player-live-timeshift.md` 11.3（时移场景表）、`docs/development/15-*`（冒烟约定 Q2/Q3）、`apps/web-player-demo/deploy/ci/build.sh`（CI 同款安装）。

## 环境（一次）
- Node **≥22**（本机 `~/.nvm/versions/node/v22.23.4`；Node 20 会因 `fs.globSync` 报错），pnpm 10.26.2，NO_PROXY 含 gitlab.iptco.me（私有包 `@lsst` 在公司 GitLab）。
- 安装 + 构建（与 CI 一致，热缓存 ~15 s）：
  `pnpm workspace:setup -- --profile=platform --package=@lsst/media-player --package=@lsst/media-provider-wasm-playback --package=@lsst/media-provider-element-playback --package=@lsst/media-quality`
  `pnpm --filter @lsst/media-test --filter web-player-demo install --frozen-lockfile --ignore-scripts`
- 解码模块 `media-wasm/.build/media-player-wasm-baseline/`：本机无 emsdk。`media-wasm/native/**` 没改时，从最近一次 `web-player:wasm` 作业产物取（`glab api projects/356/jobs/<id>/artifacts`），解压后 `touch` 一下（单测按 mtime 判新旧）。改了 native 就必须本机装 emsdk 5.0.7 重编或靠 CI。
- 改了 TS 源后重跑 setup（或对应包 `pnpm build`）再测：冒烟和多数单测读 `dist/`。

## 单测（按改动挑，不要跑全量）
| 改到 | 命令（仓库根） | 耗时 |
| -- | -- | -- |
| `media-web/.../hls/loader.ts` | `node --test media-web/tests/hls-loader.test.mjs` | ~4 s |
| `media-player/src/session.ts / kernel.ts` | `node --test media-sdk-kits/tests/kernel.test.mjs media-sdk-kits/tests/session-contract.test.mjs` | ~1 s |
| `media-wasm-core/src/stream-input*.ts`、`live/pipeline.ts` | `node --test media-wasm/tests/stream-input.test.mjs media-wasm/tests/media-player-timeshift.test.mjs media-wasm/tests/live-pipeline-session.test.mjs` | 视文件 |
| media-wasm 播放器全组 | `pnpm -C media-wasm test:player`（832 条，~7.5 min） | 长 |
- 已知基线红（与 Web 播放器无关，profile 没构建那些包）：`pnpm -C media-web test` 10 个文件、`pnpm -C media-sdk-kits test` 15 个文件 ERR_MODULE_NOT_FOUND，`media-wasm test` 的 ffmpeg-provider。别当回归。

## 冒烟（无头 Chrome，**会出声**：先征得用户同意或确认已静音）
`node media-test/probes/web-player/player-smoke.mjs --headless --scenario=timeshift-seek-back-wasm,timeshift-seek-back-mse,timeshift-seek-back-native-sw,timeshift-wallclock-wasm,timeshift-wallclock-native-sw`
- `--fast` 是改动门禁（~3.5 min，时移只含 live-over-wasm）；全量（不带参数，168 场 ~30 min）只在收口时、经用户同意跑。
- 需要本机 Google Chrome + ffmpeg；另起本机测试源，场景之间互不依赖。
- 结果：退出码 0/非 0；失败时证据在 `MEDIA_TEST_REPORT_DIR` 或 `.build/media-test/<时间>-web-player-smoke/`（`report.json` schemaVersion 1 + 每场截图/控制台/页面结果），**成功不写报告**——把命令、退出码、终端摘要存到证据目录交给 GIX。
- 证据存 Git 忽略目录，路径交 GIX；不要把本机路径、账号写进仓库文档。
