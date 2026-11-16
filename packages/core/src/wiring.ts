import type { CoreConfig } from "./context.ts";
import { makeTestChangedHook } from "./modules/card/create.ts";
import { preMergeMissingByRule, setW2Hooks } from "./modules/evidence/hooks.ts";

/**
 * W1 + W2 接线（W3，决策 W3-D1）：服务启动（createApp）与测试夹具（createTestEnv）都调一次。
 * - onTestChanged：W2 发现已锁测试指纹变了 → W1 出 / 并入「测试有改动」验证卡（同一写事务）。
 * - missingByRule：W2 合入门用 W1 正式的守下限（hooks.ts 默认已是它，这里显式再接一次）。
 * cfg 按引用传：测试里改 deps.config.publicUrl 后图解链接跟着变。
 */
export function installHooks(cfg: Pick<CoreConfig, "publicUrl">): void {
  setW2Hooks({ onTestChanged: makeTestChangedHook(cfg), missingByRule: preMergeMissingByRule });
}
