// 场景规格：scenarios/solution-pipeline.md S3 / S3E — 播放中 processChange（P0）
import { test, expect } from '@playwright/test';
import { ConsoleCollector } from '../helpers/console-collector';
import {
  openDemo,
  click,
  media,
  probeMediaUrl,
  waitFirstFrame,
  expectPictureAdvancing,
  expectState,
  switchSolution,
  switchToVod,
  playAndEnsureSolution,
} from '../helpers/demo';
import { dumpGraph, expectGraphValid, segmentKeys, hasNode } from '../helpers/graph';

test('S3 播放中 processChange：PtsCorrector 动态增删', async ({ page }) => {
  const con = new ConsoleCollector(page);
  await openDemo(page, { live: true });
  test.skip(!(await probeMediaUrl(page, media.liveFlv)), `liveFlv 流不可达：${media.liveFlv}`);

  await playAndEnsureSolution(page, 'Mse');
  expect(await hasNode(page, 'PtsCorrector'), 'S3 前置：Mse 播放中应有 PtsCorrector').toBe(true);

  // 播放中切 Wasm（processChange 删 PtsCorrector）
  await switchSolution(page, 'Wasm');
  await expectState(page, 'Inited');

  // 断言 1：PtsCorrector 消失，链路重新闭合无孤边
  expect(await hasNode(page, 'PtsCorrector')).toBe(false);
  const afterRemove = await dumpGraph(page);
  expectGraphValid(afterRemove, 'S3 删 PtsCorrector 后');

  // 断言 2（Destroy 补偿）退化为结构证据：节点不在任何段账本、不在 muMap。
  // 观测缺口：当前实现的 MU 生命周期动作（Init/Destroy 追齐）不打任何日志
  // （mediaUnit.ts 高频 action 日志被注释），PtsCorrector 也无 worker 可查——
  // Destroy 动作派发由单测（PR-Test T2.3）独家背书，冒烟只能验结果态。
  expect(afterRemove.muMapKeys, 'S3：PtsCorrector 应从 muMap 移除').not.toContain('PtsCorrector');

  // 断言 3（D2 回归防线）：切换后 Inited，手动 play 10 秒内恢复出画且持续推进
  await click.play(page);
  await waitFirstFrame(page, 10_000);
  await expectPictureAdvancing(page);

  // 切回 Mse（processChange 增 PtsCorrector）
  await switchSolution(page, 'Mse');
  await expectState(page, 'Inited');

  // 断言 4：PtsCorrector 重新出现在 process 段，手动 play 后恢复出画
  expect(await hasNode(page, 'PtsCorrector')).toBe(true);
  const afterAdd = await dumpGraph(page);
  expectGraphValid(afterAdd, 'S3 增 PtsCorrector 后');
  expect(segmentKeys(afterAdd, 'process')).toContain('PtsCorrector');
  await click.play(page);
  await waitFirstFrame(page, 10_000);
  await expectPictureAdvancing(page);

  // 断言 5：全程无未处理错误
  expect(con.sdkErrors(), 'S3：全程不应有 Error/Fatal 级输出').toEqual([]);
});

test('S3E 播放中 Decrypt 增删（加密流自动挂载）', async ({ page }) => {
  // needsDecryption 必须走 Auto（openDemo 已固定注入）：config 不显式配置时，
  // 加载策略在流会话边界从流探测 encryptionVersion，processChange 自动挂/摘
  // VodDecryptor（pluginBaseLoadStrategy.parseChangeOptions → processFactory.diff）。
  // 显式 true/false 都会绕开这条自动路径。
  // 驱动器只用 demo 已验证的动作：demo 的 switchToVod 在 Vod 模式下直接 return，
  // 无法做 vod↔vod 换流，所以增删两个方向分别用 直播→加密点播（增）与
  // 加密点播→直播（删）两次流会话切换承载。
  //
  // 方案走 Auto（本环境选 Mse）：曾有缺口——Mp4+Mse 下 NaluTypeFilter 不过滤
  // SEI，密文 SEI 直通 Chromium 解码器触发 PIPELINE_ERROR_DECODE。已修复
  // （needsDecryption=true 时 Mp4+Mse 过滤 type 6，见 muNaluTypeFilter 单测），
  // 本用例即该修复在真实加密流上的回归防线。
  const con = new ConsoleCollector(page);
  test.skip(!media.vodMp4Encrypted, 'decrypt 真实数据流未覆盖：vodMp4Encrypted 为空，待加密流源加入 media.config.json 后启用');
  await openDemo(page, { live: true, vodUrl: media.vodMp4Encrypted });
  test.skip(!(await probeMediaUrl(page, media.liveFlv)), `liveFlv 流不可达：${media.liveFlv}`);
  test.skip(!(await probeMediaUrl(page, media.vodMp4Encrypted)), `vodMp4Encrypted 流不可达：${media.vodMp4Encrypted}`);

  // 基线：明文直播链，无任何 decrypt 节点
  await click.play(page);
  await waitFirstFrame(page, 10_000);
  expect(await hasNode(page, 'Decryptor'), 'S3E 基线：明文直播不应有 Decryptor').toBe(false);
  expect(await hasNode(page, 'VodDecryptor'), 'S3E 基线：明文直播不应有 VodDecryptor').toBe(false);
  expectGraphValid(await dumpGraph(page), 'S3E 明文基线');

  // 播放中切加密点播流（增）：运行时探测到 encryptionVersion → 自动挂 VodDecryptor。
  // demo 的 switchToVod 在时长事件后必定自动补 play（logic 的 waitSeek 链），
  // 这里不得再手动 play——Playing 态下重复 Play 会触发状态机 UnhandledRejection。
  await switchToVod(page, media.vodMp4Encrypted);
  await page.check('#activeVodUrl');
  // 远端加密流 + 全量并发跑时,switchToVod 的时长事件→自动 play 链偶发超过 15s,放宽到 30s
  await expectState(page, 'Playing', 30_000);
  await waitFirstFrame(page, 15_000);

  // 断言 1：VodDecryptor 自动出现在 process 段，链路闭合无孤边
  expect(await hasNode(page, 'VodDecryptor'), 'S3E：加密流应自动挂载 VodDecryptor').toBe(true);
  const withDecrypt = await dumpGraph(page);
  expectGraphValid(withDecrypt, 'S3E 加密流播放中');
  expect(segmentKeys(withDecrypt, 'process'), 'S3E：VodDecryptor 应在 process 段').toContain('VodDecryptor');

  // 断言 2：解密后画面持续推进（解密真实生效的机器可判定形式；
  // 花屏基线比对需人工基线，暂以"出画且推进 + 无错误"为代理证据）
  await expectPictureAdvancing(page);

  // 播放中切回明文直播（删）：新流会话无 encryptionVersion → 自动摘除。
  // 不走 demo 的 switchToLive（其在 switch 未完成时立即补发 play，Playing 态下
  // 触发状态机 can not find match transition 的 UnhandledRejection），
  // 直接发 switch 动作，按基线"切换后停在 Inited，手动 play"驱动。
  await page.evaluate(
    (url) => (self as any).presenter.sendAction('switch', { url, playMode: 'Live' }),
    media.liveFlv,
  );
  await page.check('#activeLiveUrl');
  await expectState(page, 'Inited');
  await click.play(page);
  await waitFirstFrame(page, 15_000);

  // 断言 3（Destroy 补偿，同 S3 退化为结构证据）：节点不在图中、不在 muMap
  expect(await hasNode(page, 'VodDecryptor'), 'S3E：明文流应自动摘除 VodDecryptor').toBe(false);
  const afterRemove = await dumpGraph(page);
  expectGraphValid(afterRemove, 'S3E 摘除 VodDecryptor 后');
  expect(afterRemove.muMapKeys, 'S3E：VodDecryptor 应从 muMap 移除').not.toContain('VodDecryptor');
  await expectPictureAdvancing(page);

  // 断言 4：全程无未处理错误
  expect(con.sdkErrors(), 'S3E：全程不应有 Error/Fatal 级输出').toEqual([]);
});
