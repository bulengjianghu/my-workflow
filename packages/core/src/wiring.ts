import type { CoreConfig } from "./context.ts";
import { preMergeMissingByRule, setW2Hooks } from "./modules/evidence/hooks.ts";

/**
 * W2 接线（W3-D1）：服务启动（createApp）与测试夹具（createTestEnv）都调一次。
 * - missingByRule：W2 合入门用 W1 正式的守下限（hooks.ts 默认已是它，这里显式再接一次）。
 * K1：「测试有改动」不再出卡，onTestChanged 接线删掉。cfg 留着给以后的接线用。
 */
export function installHooks(_cfg: Pick<CoreConfig, "publicUrl">): void {
  setW2Hooks({ missingByRule: preMergeMissingByRule });
}
