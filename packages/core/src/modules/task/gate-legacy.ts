/**
 * 旧规则下的门判（精简改造前写入 gate_decision.missing 的缺项）在任务视图里的归一（Codex r1 F11）。
 *
 * 精简改造 SL-P1-D8：缺项去掉 `explain`、`review_batch` 两种，`review_run` 的「改过之后还没审下一轮」改为只提示；
 * 每条缺项加 `who`。升级前存下的门判没有这些，原样读出会让智能体看到已取消的缺项、且不知道归谁补。
 * 这里只做视图层归一：过滤已取消的缺项，其余按种类补默认 `who`（与 gate/service.ts 的归属规则一致），
 * 并告诉调用方这是旧规则下的门判、应重跑 gate_check。不改库里的历史门判。
 */

export type GateWho = "agent" | "human" | "gix";

/** 已取消、不再是缺项的种类 */
const CANCELLED_KINDS = new Set(["explain", "review_batch"]);

export const LEGACY_GATE_NOTE = "这是旧规则下的门判，重跑 gate_check";

/** 与 gate/service.ts 的归属规则一致：环境问题归 gix；交叉审核没审成归人；其余智能体能补 */
export function defaultWho(m: Record<string, unknown>): GateWho {
  const kind = String(m.kind ?? "");
  const state = m.state === undefined || m.state === null ? null : String(m.state);
  if (kind === "env") return "gix";
  if (kind === "check" || kind === "pipeline") return state === "env_error" ? "gix" : "agent";
  if (kind === "review_run") {
    if (state === "running" || String(m.reason ?? "").includes("还在进行")) return "agent";
    return "human";
  }
  return "agent";
}

/** 旧版 review_run 缺项「第 n 轮提了意见，改过之后还没审下一轮」：现在只进 attention，不再是缺项 */
const isCancelledReviewRun = (m: Record<string, unknown>) =>
  m.kind === "review_run" && (m.state === undefined || m.state === null) && /还没审第\s*\d+\s*轮/.test(String(m.reason ?? ""));

export function normalizeGateMissing(raw: unknown): { missing: Array<Record<string, unknown> & { who: GateWho }>; legacy: boolean } {
  const list = (Array.isArray(raw) ? raw : []) as Array<Record<string, unknown>>;
  let legacy = false;
  const missing: Array<Record<string, unknown> & { who: GateWho }> = [];
  for (const m of list) {
    if (CANCELLED_KINDS.has(String(m.kind)) || isCancelledReviewRun(m)) {
      legacy = true;
      continue;
    }
    if (m.who === "agent" || m.who === "human" || m.who === "gix") missing.push(m as Record<string, unknown> & { who: GateWho });
    else {
      legacy = true;
      missing.push({ ...m, who: defaultWho(m) });
    }
  }
  return { missing, legacy };
}
