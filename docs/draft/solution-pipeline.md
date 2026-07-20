# Solution Pipeline 域冒烟场景

> 方法论与执行方式：[docs/system/smoke-testing.md](../../../docs/system/smoke-testing.md)
> 首个服务对象：[solution-phase2-pipeline-transaction-execution-plan.md](../../../docs/plan/solution-phase2-pipeline-transaction-execution-plan.md) §9.2
> 阶段 3 服务对象：[solution-phase3-solution-selection-convergence-execution-plan.md](../../../docs/plan/solution-phase3-solution-selection-convergence-execution-plan.md) §10.4
> 阶段 3B 服务对象：[solution-phase3b-domain-selector-migration-execution-plan.md](../../../docs/plan/solution-phase3b-domain-selector-migration-execution-plan.md) §3、§10
> 本域 P0 集：S1–S8（S3E、S7 允许因加密流缺失 SKIP；S8.2 因 HLS 流缺失 SKIP-能力缺口）
> 修订记录：第 4 版——阶段 3B selector 迁入 Domain 后补入 S8（URL 语义推断单一事实来源
> 正向往返 + `.m3u8` 能力缺口登记）；第 3 版——阶段 3 选型决策收敛补入 S6（ConfigError
> 模板负向）与 S7（点播解密降级选型收敛）；第 2 版吸收第一轮执行（D1/D2/D3）后的句柄、
> 接口与语义修订；ID 不变。

## 本域观测句柄

页面 Console（或驱动器注入）建立图快照句柄。源码模式下 TS `private` 仅编译期
生效，运行时可直接访问；`ControllerKey.Pipeline` 值为字符串 `'Pipeline'`。
demo 暴露的全局对象是 `self.presenter`（presenter.js 末行）：

```js
const player = presenter.logic.player;                     // iframe 模式从 self.frames[0].presenter 取
const pipe = player.framework.getController('Pipeline');
const graph = () => {
  const dump = {};
  for (const seg of ['load', 'process', 'play', 'external']) {
    dump[seg] = pipe.getSegmentNodes(seg).map((mu) =>
      `${mu.key} -> [${mu.nextMus.map((n) => n.key).join(',')}]`);
  }
  return dump;
};
```

每个场景操作前后各取一次 `graph()` 作为结构证据；`pipe.getNode(key)` 判断节点
存在性，`mu.previousMus / mu.nextMus` 校验双向一致。

「画面持续推进」的机器可判定形式：间隔 ≥1s 取两次截图逐像素不同，或渲染节点
帧计数（如 renderFps）> 0。

## 通用前置（每次执行一次）

1. `useSource = true`，`yarn dev`，打开 `/basic/index.html`，日志级别设"调试"。
2. 按 [media.config.json](../media.config.json) 注入流地址并 reload。
3. 探测句柄有效：`graph()` 返回四段结构（未播放时可为空数组）。
4. 记录环境行：SDK commit、浏览器版本、系统、运行形态。

## 已知边界（执行时无需惊讶）

- demo 的 NetworkLimit 已按 `after-load` 语义锚点接回（曾于 commit 6393578
  移除旧签名调用）：启动即插入 external 段，`graph()` 常态含
  HttpLoader -> NetworkLimit -> Demuxer 链，冒烟断言不得假设 external 段为空。
  Buffering 状态缺少可控驱动器，追齐矩阵的 Buffering 行仅由单测背书，
  归属阶段 3；S5 一律用 Console 驱动。
- demo 的 needsDecryption 下拉走 `reloadWithCleanup()`（销毁重建），不触发播放中
  processChange；播放中 processChange 用方案切换驱动（S3）。
- **方案切换后不自动复播**：切换完成后 StateModel 停在 Inited，需手动 play
  才恢复出画。这是新旧实现一致的基线行为，切换类断言均以"手动 play 后恢复"
  为预期（S3/S4）。
- **正向切换必须 Auto 方案启动**（`localStorage.solution='Auto'`）：显式配置
  方案（如 'Mse'）时播放中切换会被 ConfigError（显式配置禁止切换）Fatal 拒绝
  ——那是 S4.4 负向路径，不是正向切换的驱动方式。
- **播放中切换的驱动器是顶部 `#currentSolution` 下拉**（`sendAction('switchSolution')`
  → `player.switch()`）；底部 `#solution` 下拉走 `reloadWithCleanup()` 销毁重建，
  测不到 B5 编排路径。
- demo 的 stop → play 会按顶部"直播流/点播流"单选钮重新选流：vod 播放中 stop
  后直接 play 会回到直播链。S4.3"重建后与首播形状一致"须保持点播单选选中再 play。
- `player.seek(t)` 的 t 单位是毫秒 pts（demo seek 按钮用 68000）。
- **stop 保留图节点**（StateModel 进 Stopped），只有 destroy 清空四段账本与
  muMap。"全空"断言只对 destroy 成立。
- 以下两项冒烟原理上测不到，由单测独家背书，本域不设场景：
  ① 追齐失败回滚 + Destroy 补偿（真实媒体无法可控注入动作失败，PR-Test T2.3
  注入失败规格覆盖）；② 同步提交无中间态的正向证据（`graph()` 是事后快照，
  单测受控观察点是唯一证据；冒烟只验证负向路径的结果态，见 S4.4）。

---

## S1 Live FLV + MSE 基础链路（P0）

- **前置**：方案选 `Mse`，直播地址为 `liveFlv`。
- **操作**：play → 等待首帧 → pause → resume → stop → destroy。
- **断言**：
  1. 10 秒内出首帧（远端流握手计入；本地/内网流可收紧到 3 秒）；
  2. 首帧后 `graph()`：load → process → play 链路完整，每条 `A -> [B]` 均能在 B 的
     previous 侧对上（双向一致）；process 段含 `NaluTypeFilter`、`FrameInfoCorrector`、
     `PtsCorrector`（Mse 下）；
  3. **段账本主路径生效**（D1 回归防线）：load/process/play 三段
     `getSegmentNodes` 均非空，段成员并集与 muMap 节点集一致、无游离节点；
  4. pause 画面停、resume 续播；
  5. stop 后节点保留（`graph()` 形状不变）、StateModel 为 Stopped；
     destroy 后 `graph()` 四段全空、muMap 为空；
  6. 全程 Console 无 ErrorBase / PipelineNotWorkError。
- **证据**：首帧截图、前后 `graph()`、Console 摘要。

## S2 process 段空与非空数据贯通（P0）

- **前置**：同 S1。
- **操作**：Mse 播放（process 非空基准）→ stop → 方案切 `Wasm` → play。
- **断言**：
  1. 两种方案下均正常出画；
  2. 每次 `graph()`：load 尾节点的 next 指向 process 头（process 为空时直连 play 头），
     process 尾指向 play 头，无孤立节点、无断边；
  3. Wasm 下 process 段不含 `PtsCorrector`（needsCorrectPts=false）。
- **证据**：两种方案的 `graph()` 对比。

## S3 播放中 processChange：PtsCorrector 动态增删（P0）

- **前置**：`Mse` 方案播放中（不 stop）。
- **操作**：
  1. 记录 `const pts = pipe.getNode('PtsCorrector')`（应存在）；
  2. 方案下拉切 `Wasm` → 手动 play；
  3. 稳定后再切回 `Mse` → 手动 play。
- **断言**：
  1. 切 Wasm 后：`pipe.getNode('PtsCorrector') === undefined`，`graph()` 链路重新闭合无孤边；
  2. **Destroy 补偿**：被删 PtsCorrector 收到 Destroy（调试日志/其内部 worker 在
     DevTools Threads 中已终止）；
  3. **切换后可恢复数据流**（D2 回归防线）：切换后 StateModel 为 Inited，手动
     play 后 10 秒内恢复出画且画面持续推进，无黑屏卡死；
  4. 切回 Mse 后：`PtsCorrector` 重新出现在 process 段，调试日志有其
     Init → SetVolume → Play 追齐序列，手动 play 后同样恢复出画；
  5. Console 无未处理错误。
- **证据**：三次 `graph()`（初始/删后/增后）、追齐日志摘录、切换后复播截图。

## S3E 播放中 Decrypt 增删（P0，加密流自动挂载）

- **状态**：已实现（`media.config.json` 的 `vodMp4Encrypted`，加密 MP4 点播流，
  moov udta 的 ©cmt 携带 `crypt_version`）。该项为空时 SKIP。
- **前置**：needsDecryption 必须 Auto（config 不显式配置）：加载策略在流会话
  边界从流探测 `encryptionVersion`，processChange 自动挂/摘 VodDecryptor；
  显式 true/false 都绕开自动路径。方案走 `Auto`（本环境选 Mse，兼作下方
  已修复缺口的回归防线）。
- **操作**：demo 的 needsDecryption 下拉走销毁重建测不到 processChange，
  改用两次流会话切换承载增删：明文直播 →（switchToVod）加密点播 = 自动挂载；
  加密点播 →（switch 到 Live）明文直播 = 自动摘除。断言同 S3（目标节点
  VodDecryptor），画面正确性以"出画且持续推进 + 无错误"为代理证据
  （花屏基线比对需人工基线，未自动化）。
- **已修复缺口（发现于 2026-07-16 首次接入加密流，同日修复）**：Mp4+Mse 下
  NaluTypeFilter 曾不过滤 SEI（`ignoreNaluTypes=[]`），而解密插件按设计只解
  slice nalu，仍是密文的 SEI 直通 Chromium 解码器触发 `PIPELINE_ERROR_DECODE`，
  重启 5 次后 Stopped。实测解密字节与离线 wasm 基准逐字节一致，同流在 Wasm
  方案与"Mse+丢 SEI"探针下均正常播放——缺口在 Mse 链的 SEI 处理，不在解密。
  **触发条件依赖解码器路径**（A/B 实证于 2026-07-16）：`PIPELINE_ERROR_DECODE:
  Failed to send video packet` 出自 Chromium FFmpeg 软解；无头冒烟（无 GPU，
  软解）下确定性复现（回退修复 2/2 失败），有头（macOS VideoToolbox 硬解）
  及线上真机（硬解为主）容忍密文 SEI、可正常播放。即：线上"能播"是硬解
  容忍掩盖了缺陷，软解用户（无 GPU/禁硬解/虚拟机等）仍会命中，修复仍必要；
  冒烟无头形态恰好是该缺陷的稳定观测点。
  修复：`needsDecryption=true` 时 Mp4+Mse 过滤 SEI(type 6)，明文直通不变
  （muNaluTypeFilter.ts，契约单测 muNaluTypeFilter.spec.ts）。本用例方案已
  改回 Auto，作为该缺口在真实加密流上的回归防线。

## S4 播放中方案切换与 Stop 后重播（P0）

- **前置**：`liveFlv` 播放中。
- **操作**：播放中切 `Wcs`（HTTPS 环境）→ 手动 play 确认复播 → 点播流（`vodMp4`）
  上播放中 seek → stop → 再 play。
- **断言**：
  1. 每次切换后手动 play 复播出画，`graph()` 无残留节点、无重复 key；
  2. seek 后播放位置正确且链路结构不变；
  3. stop → play 重建后 `graph()` 与首播形状一致；
  4. 故意切一个不可用方案时：走 ErrorBase 出口，`graph()` 保持完整旧图或完整新图，
     **无半接线中间态**。
- **证据**：各步 `graph()`、错误路径的 Console 记录。

## S5 external MU 插入、追齐与重锚（P0，Console 驱动）

- **前置**：`Mse` 方案播放中。用 Console 驱动，插件按真实 `MediaPlugin` 接口
  `{ key, interceptorAsync }` 构造：

```js
const probe = { key: 'SmokeProbe', interceptorAsync: async (data) => data };
await player.useMediaPlugin(probe, 'before-render');
```

- **操作与断言**：
  1. **Playing 插入**：`graph().external` 出现 SmokeProbe 且拼接在 render 前
     （`X -> SmokeProbe -> R`）；调试日志有 Init → SetVolume → Play 追齐；画面连续；
  2. **Paused 插入**：pause 后再插一个（key 取 `SmokeProbe2`，锚点仍用
     `'before-render'`——Mse 链无 decode 节点，`'after-decode'` 无锚点目标；
     after-decode 锚点的追齐在 Wasm 链下顺带验证，见 S5.3 重锚），追齐序列以
     Pause 结尾；
  3. **段重建后重锚**：resume 后执行一次 S3 的方案切换（切 Wasm），`graph()` 确认
     external 节点仍在且重新锚定到新图对应语义位置（before-render →
     VideoYuvRender 前）；
  4. **负向（D3 回归防线）**：`useMediaPlugin(probe3, { previous: 'HttpLoader' })`
     旧签名（非法锚点）必须返回 Err 且 `graph()` 零变化；**且插入失败不打断
     播放**：StateModel 保持原状态、画面持续推进，Console 仅有 Ignore 级
     `MediaPluginInsertError` 日志（`[Framework][Track]: Ignore error`），
     无 Fatal/Error 级输出；Mse 链下插 `'after-decode'`（无锚点目标）同样
     走 Ignore 降级、零变化、不打断；
  5. stop 后节点保留；destroy 后 `graph()` 四段全空、muMap 为空。
- **证据**：每步 `graph()`、追齐日志、负向用例的错误信息与状态/画面证据。

## S6 显式配置锁与请求冲突的决策拒绝（P0，负向，阶段 3）

阶段 3 把三条 PluginSolution 路径的选型收敛为 `selectSolution` 纯决策，四种 ConfigError
模板（阶段 3 计划 §4.3）前移到决策层但外部错误对象逐字不变。S4.4 已覆盖"持久 solution
锁拒绝切换"模板；本场景补齐其余三种模板在真实链路的出口。三条子场景与 S4.4 相同，
均走 Fatal → StateModel Error 的既有出口，旧图必须保持完整（无半接线中间态）。

错误 payload 的机器可判定形式：`Fatal error` 日志携带的 `error.toJson()` 对象
（code/module/message），由驱动器在页面内 tap `console.error` 捕获后逐字断言；
Console 文本序列化（`[object Object]`）不作为断言依据。

### S6.1 Load/Play URL 与持久 playMode 锁冲突

- **前置**：`playMode` 显式配置 `Live`，点播源激活（明文 `vodMp4`），方案 Auto。
  init 无 URL 时 loadMode 回落 Flv、Video 被禁，init 合法选中 Mse 并完成装配。
- **操作**：play（demo play 按钮发 load + play，URL 为激活的 vod 地址）。
- **断言**：
  1. Fatal ConfigError，module=`PluginSolution`，message 逐字：
     `The playMode is explicitly configured. can not play url. playMode: Live, url: <vodMp4>`；
  2. StateModel 流转 `Error`；
  3. `graph()` 与 init 后完全一致（错误短路，不触碰装配），双向一致、无断边。
- **证据**：错误 payload、前后 `graph()` 对比。

### S6.2 Switch 请求 playMode 与 URL 推断冲突

- **前置**：Auto 配置，`liveFlv` 播放中（Mse）。
- **操作**：Console `player.switch({ url: <vodMp4>, playMode: 'Live' })`
  （.mp4 推断 Vod，与请求 Live 冲突）。
- **断言**：
  1. Fatal ConfigError，module=`PluginSolution`，message 逐字：
     `Switch error, url: <vodMp4>, play mode: Live`；
  2. StateModel 流转 `Error`；
  3. `graph()` 与切换前逐项一致（旧图完整）。
- **证据**：错误 payload、前后 `graph()` 对比。

### S6.3 切换目标与持久 playMode 锁冲突

- **前置**：`playMode` 显式配置 `Live`，`liveFlv` 播放中（Mse）。
- **操作**：Console `player.switch({ url: <vodMp4>, playMode: 'Vod' })`
  （URL 推断与请求一致越过 S6.2 检查，命中持久锁模板）。
- **断言**：
  1. Fatal ConfigError，module=`Context`，message 逐字（调用点前缀 + Context 模板）：
     `Failed to switch, Can not switch playMode from Live to Vod, The playMode is explicitly configured.`；
  2. StateModel 流转 `Error`；
  3. `graph()` 与切换前逐项一致（旧图完整）。
- **证据**：错误 payload、前后 `graph()` 对比。

## S7 点播解密降级选型收敛（P0，阶段 3，依赖加密流；`vodMp4Encrypted` 为空或不可达时 SKIP）

点播加载策略在 Video 方案遇加密流/HLS 时调用同一 `selectSolution` 降级
（`pluginVodBaseLoadStrategy.parseChangeOptions`），阶段 3 将其从旧
`checkSolution` 换为纯决策入口，行为须与基线一致。

**已知边界**：Auto 配置下 selector 无 URL 时 playMode 回落 Live → Video 被禁，且播放中
"保持当前方案"优先于优先级重排，Auto 起播永远不会自然落在 Video 上；current=Video 的
唯一 demo 驱动方式是一次 request 切换（`player.switch({ solution: 'Video' })`，request 不等于
持久配置，不触发显式锁）。这是 S7.1 的驱动方式，不是绕过。

### S7.1 正向：Video 遇加密流自动降级并挂载解密

- **前置**：Auto 配置，明文 `vodMp4` 起播（Mse）→ Console
  `player.switch({ solution: 'Video' })` → 手动 play 出画（native `<video>` 渲染，
  process 段直连 VideoRender）。
- **操作**：把点播地址换成 `vodMp4Encrypted` → stop → play。
- **断言**：
  1. 加载策略从流探测 `encryptionVersion` 后自动降级：生效方案变为 `Mse`
     （solutionChange），`context.data.needsDecryption === true`；
  2. `graph()` 的 process 段含 `VodDecryptor`，链路双向一致、无断边；
  3. StateModel `Playing` 且画面持续推进（加密流经解密后正常出画）；
  4. 全程无 Error/Fatal 级输出（降级是静默正向路径）。
- **证据**：降级前后 `graph()` 与生效方案、Console 摘要。

### S7.2 负向：显式 Video 配置与解密降级冲突

- **前置**：`solution` 显式配置 `Video` + `playMode` 显式配置 `Vod`（使 init 合法选中
  Video——无 playMode 锁时 init 默认 Live 会直接拒绝 Video），点播源为 `vodMp4Encrypted`，
  needsDecryption 走 Auto（运行时流探测）。
- **操作**：play。
- **断言**：
  1. Fatal ConfigError，module=`Context`，message 逐字（decrypt 调用点前缀 + Context 模板）：
     `Failed to switch solution during decrypt: Can not switch solution from Video to Mse, the solution is explicitly configured.`；
  2. 生效方案保持 `Video`（不先装配再报错）；
  3. StateModel 流转 `Error`。
- **证据**：错误 payload、方案值、状态流转。

## S8 URL 语义推断单一事实来源（P0，正向，阶段 3B）

阶段 3B 把 `inferSourceModes` 迁入 Domain 并成为仓库唯一媒体模式推断事实来源：
`selectSolution` 与 Framework `Url.getLoadMode/getPlayMode` 均委托它（3B 计划 §3）。
迁移承诺零行为差异，本场景在真实链路直接断言推断的**效果值**（Context 的
loadMode/playMode），作为该单一事实来源的正向回归锚点；推断冲突的错误出口由
S6 覆盖，`.mp4 → .flv → .m3u8` 与 playMode 检查顺序不对称等纯语义矩阵由 Domain
单测独家背书（`packages/domain/tests/unit/solutionSelector.spec.ts` 冻结契约）。

推断效果值的机器可判定句柄：`player.context.data.loadMode / playMode / solution`
（枚举字符串 `'Mp4'/'Flv'/'Hls'`、`'Live'/'Vod'`）。

**已知边界（2026-07-17 探索确认）**：流会话切换（`switchToVod`/`switchToLive`，
demo Auto 下 payload 不带 playMode，仅 URL 驱动）与方案切换不同，**切换后自动
续播**，无需手动 play；断言按"切换后直接恢复出画"取。

### S8.1 正向：Auto 配置下仅凭 URL 往返推断 Live/Vod

- **前置**：Auto 配置（无显式 playMode/solution），直播源 `liveFlv` 激活。
- **操作**：
  1. play → 首帧后读 Context 与 `graph()`；
  2. Console `presenter.sendAction('switchToVod', { url: <vodMp4>, percent: 0 })`
     （payload 无 playMode，推断完全由 `.mp4` 驱动）；
  3. 稳定后 `sendAction('switchToLive', { url: <liveFlv> })` 切回。
- **断言**：
  1. 起播后 `context.data.loadMode === 'Flv'`、`playMode === 'Live'`（`.flv` 推断），
     load 段为 FLV 载入链（HttpLoader/FlvDemuxer）；
  2. 切点播后 `loadMode === 'Mp4'`、`playMode === 'Vod'`（`.mp4` 推断），load 段重建为
     Mp4 载入链（Mp4Loader/Mp4Demuxer），`graph()` 双向一致、无断边；自动续播，
     画面持续推进；
  3. 切回直播后恢复 `Flv`/`Live` 与 FLV 载入链，画面持续推进；
  4. 全程无 ErrorBase Fatal 输出（错误 payload tap 为空）。
- **证据**：三次 Context 快照与 `graph()`、进度戳、Console 摘要。

### S8.2 `.m3u8` → Hls 推断（SKIP-能力缺口）

- **状态**：SKIP-能力缺口。`media.config.json` 的 `hlsClear` 为空（无可用明文 HLS 流），
  `.m3u8 → LoadMode.Hls、playMode = undefined → 回落链` 的推断语义当前由 Domain 单测
  独家背书。`hlsClear` 补齐后须按 S8.1 同构定型本用例（起播/切换到 `.m3u8` 源并断言
  `loadMode === 'Hls'` 与 playMode 回落结果），不允许静默缺失。
