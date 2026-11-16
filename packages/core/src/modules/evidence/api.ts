/**
 * W2 对外（server / 主会话接线）用到的函数。core 的 index.ts 以 `w2` 命名空间导出本文件。
 * - setW2Hooks：接 W1 的「测试有改动」出卡（onTestChanged）与规则缺项（missingByRule）
 * - fetchAfterReport：W1 的 round_report 汇报后调，按汇报里的证据位置去取
 * - scanBypass：定时任务（W3 jobs/）每天调的绕过核对
 */
export { setW2Hooks, resetW2Hooks, w2Hooks, preMergeMissingByRule, type W2Hooks, type TestChangedInfo, type MissingRuleItem } from "./hooks.ts";
export { fetchAfterReport, parseEvidenceRef } from "./service.ts";
export { scanBypass, gateCheck, NOTE_PREFIX } from "../gate/service.ts";
export { buildHashOf, sha256Hex, stableHash } from "./hash.ts";
export { judgeRemote, judgeRemoteRun, REMOTE_REPORT_SCHEMA, REMOTE_RUN_SCHEMA } from "./judge-remote.ts";
export { judgeL3, L3_SCHEMA } from "./judge-l3.ts";
export { parseJunit, classifyFailure } from "./junit.ts";
/** 检查项行（库里原样）→ 判据哈希；证据只在 criteria_hash 等于它时算数（F1-4），测试夹具直插证据时用 */
export { criteriaHashOfRow } from "./service.ts";
