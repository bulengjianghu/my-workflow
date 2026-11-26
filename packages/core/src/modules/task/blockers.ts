/** 只取推导要用的字段（和 release-state.ts 的 GateLite / CheckLite 结构兼容；不反向 import，免得两个模块互相依赖） */
export interface BlockerGate {
  state: string;
  head_sha: string | null;
  judged_head_sha: string | null;
  new_commits?: boolean;
  target_moved?: { branch: string; from: string; to: string } | null;
  merge_check?: { state: string; target_branch: string; files?: string[] } | null;
  missing: Array<{ kind: string; ref?: string | null; state?: string | null; reason?: string | null; who?: string | null }>;
  stale?: boolean;
}
export interface BlockerCheck {
  code: string;
  when: string;
  state: string;
  head_run: { status: string } | null;
}

/**
 * 挡门项推导（gix#10026，L-69 / L-67）：哪些项挡着合入、各归谁、对的是哪一版、要做什么——只在这里算一次。
 * 放行汇总（看板挡门那件、要不要你处理、进不进「等你」、首屏一句话、「能信吗」的谁来处理）和下一步「等谁」都只读这份清单，不再各自推导。
 *
 * 规矩：
 *   - 门判是事实来源：缺项本身和缺项上的 who 照抄门判（不改门怎么判）；
 *   - 门判比实时状态旧时以实时状态为准：已过 / 已作废 / 不是合入前的检查项不再挡门；已判没过的人工项归智能体修；这一版正在跑的归 GIX；
 *   - 门判后审核已免（或后一轮审完了），门里那条「审核没审成」改成「待重判」、归智能体；
 *   - 每个挡门项只归一方（human / agent / gix），同一 kind + ref 只出现一次。
 * 纯函数，不读库。
 */

export type BlockerWho = "human" | "agent" | "gix";

export interface Blocker {
  /** 门判缺项的 kind（check / pipeline / review_run / review_finding / rule / dependency / env / merge），或推导出的 conflict / legacy / stale / running / unjudged / rejudge */
  kind: string;
  /** 缺项编号（检查项 Cn、审核 RV-…、依赖 项目#号……）；推导出的整体状态为 null */
  ref: string | null;
  who: BlockerWho;
  /** 缺项状态（fail / missing / running / failed / env_error……）；没有为 null */
  state: string | null;
  /** 这一项对的是哪个头提交（门判的头提交；门判比这一版旧、按实时状态说的写这一版） */
  headSha: string | null;
  /** 要做的动作，一句人话 */
  action: string;
}

export interface BlockerFacts {
  gate: BlockerGate;
  /** 检查项实时状态；null = 调用方拿不到（下一步那边），检查类缺项照抄门判不过滤 */
  checks: BlockerCheck[] | null;
  /** 审核实时状态：最近一次审核的状态（running / done / failed / aborted / waived）；没有为 null */
  review?: { last: string | null } | null;
}

const ORDER = ["conflict", "legacy", "stale", "unjudged", "merge", "pipeline", "running", "check", "rule", "review_finding", "review_run", "rejudge", "dependency", "env"];
const rank = (k: string) => {
  const i = ORDER.indexOf(k);
  return i < 0 ? ORDER.length : i;
};

const ACTION: Record<string, string> = {
  pipeline: "看流水线、修代码或测试，推新提交",
  rule: "按项目规则补检查项",
  review_finding: "给审核意见下结论",
  dependency: "等依赖合入",
  env: "环境恢复后重跑判门",
  merge: "稍后重跑判门",
};

const whoOfMissing = (w: string | null | undefined): BlockerWho => (w === "human" || w === "gix" ? w : "agent");

export function deriveBlockers(f: BlockerFacts): Blocker[] {
  const g = f.gate;
  const head = g.head_sha ?? null;
  const judged = g.judged_head_sha ?? head;
  if (g.state === "pass" && !g.stale) return [];
  if (g.state === "merged") return [];
  const out: Blocker[] = [];
  const push = (b: Blocker) => {
    if (!out.some((x) => x.kind === b.kind && x.ref === b.ref)) out.push(b);
  };
  const mc = g.merge_check;
  if (mc?.state === "conflict" || g.missing.some((m) => m.kind === "merge" && m.state === "conflict"))
    push({ kind: "conflict", ref: mc?.target_branch ?? null, who: "agent", state: "conflict", headSha: head, action: `同步 ${mc?.target_branch ?? "主干"}、解冲突后重跑判门` });
  if (g.stale) {
    push({ kind: "legacy", ref: null, who: "agent", state: "legacy", headSha: judged, action: "按新规则重跑判门" });
    return sort(out);
  }
  if (g.state === "stale") {
    if (g.target_moved && !g.new_commits) push({ kind: "stale", ref: g.target_moved.branch, who: "agent", state: "target_moved", headSha: head, action: "同步目标分支后重跑判门" });
    else push({ kind: "running", ref: null, who: "gix", state: "running", headSha: head, action: "等 GIX 跑完这一版的检查" });
    return sort(out);
  }
  if (g.state === "unjudged") {
    push({ kind: "unjudged", ref: null, who: "agent", state: "unjudged", headSha: head, action: "判门" });
    return sort(out);
  }
  const last = f.review?.last ?? null;
  let dropped = 0;
  for (const m of g.missing) {
    if (m.kind === "merge" && m.state === "conflict") continue;
    if (m.kind === "check") {
      if (f.checks) {
        const c = m.ref ? f.checks.find((x) => x.code === m.ref) : undefined;
        // 门判比这一版旧：已过、已作废、不是合入前的不再挡门
        if (!c || c.when !== "pre_merge" || c.state === "pass") {
          dropped++;
          continue;
        }
        if (c.head_run?.status === "running") {
          push({ kind: "check", ref: c.code, who: "gix", state: "running", headSha: head, action: `等 GIX 跑完 ${c.code}` });
          continue;
        }
        // 已有人判没过的归智能体修，不再叫你勾
        const who: BlockerWho = c.state === "fail" ? "agent" : whoOfMissing(m.who);
        push({ kind: "check", ref: c.code, who, state: c.state === "fail" ? "fail" : (m.state ?? c.state), headSha: head, action: checkAction(who, c.code, c.state) });
        continue;
      }
      const who = whoOfMissing(m.who);
      push({ kind: "check", ref: m.ref ?? null, who, state: m.state ?? null, headSha: judged, action: checkAction(who, m.ref ?? "检查项", m.state ?? "") });
      continue;
    }
    if (m.kind === "review_run") {
      // 门判后审核已免 / 后一轮审完：门里那条不再要人定，改成待重判、归智能体
      // gix#10023（审核 RV-03d4c8ef 第 3 条）：只有「没审成」那条在之后审完 / 豁免时才转重判；收尾复核、重复问题是审完之后的有效缺项，照原样归属
      if ((last === "waived" || last === "done") && (m.state === "failed" || m.state === "aborted")) {
        push({ kind: "rejudge", ref: m.ref ?? null, who: "agent", state: last, headSha: head, action: last === "waived" ? "审核已免，重跑判门" : "审核已审完，重跑判门" });
        continue;
      }
      const who = whoOfMissing(m.who);
      push({ kind: "review_run", ref: m.ref ?? null, who, state: m.state ?? null, headSha: judged, action: m.state === "running" ? "等交叉审核审完" : m.state === "recheck" ? (who === "human" ? "定：确认免审，或回开始门改成要审" : "补一次只看修复的收尾复核") : m.state === "repeat" ? "定：回开始门，还是接着修（放行再审一轮）" : who === "human" ? "定：修好环境重审，或决定这次不审" : "处理审核" });
      continue;
    }
    const who = whoOfMissing(m.who);
    push({ kind: m.kind, ref: m.ref ?? null, who, state: m.state ?? null, headSha: judged, action: ACTION[m.kind] ?? (who === "human" ? "要人定" : "处理缺项") });
  }
  // 门判里的缺项按这一版都已不挡了（门判是旧的）：等重判
  if (!out.length && (dropped || g.missing.length)) push({ kind: "unjudged", ref: null, who: "agent", state: "unjudged", headSha: head, action: "重新判门" });
  return sort(out);
}

function checkAction(who: BlockerWho, code: string, state: string): string {
  if (who === "human") return `看过并勾选 ${code}`;
  if (who === "gix") return state === "env_error" ? `${code} 环境异常，等 GIX 那边恢复` : `等 GIX 取到 ${code} 的结果`;
  return state === "fail" ? `修好 ${code}` : `补跑 ${code}`;
}

/** 稳定排序：按挡在前面的顺序，同类保持门判里的顺序 */
function sort(xs: Blocker[]): Blocker[] {
  return xs.map((b, i) => ({ b, i })).sort((a, z) => rank(a.b.kind) - rank(z.b.kind) || a.i - z.i).map((x) => x.b);
}

/** 清单里要你动手的（进「等你」、首屏说要你处理，都按它） */
export const humanBlockers = (bs: Blocker[]) => bs.filter((b) => b.who === "human");
/** 清单里某个检查项归谁（不在清单里为 null） */
export const checkWho = (bs: Blocker[], code: string): BlockerWho | null => bs.find((b) => b.kind === "check" && b.ref === code)?.who ?? null;

/**
 * 下一步「等谁」（next.ts）：有智能体能补的先等智能体；没有就看有没有要人做的；只剩 GIX 那边的等证据 / 环境。
 * 清单为空（门判没缺项却没过）也按智能体处理。
 */
export function waitingOnOf(bs: Blocker[]): "agent" | "human" | "evidence" {
  if (!bs.length || bs.some((b) => b.who === "agent")) return "agent";
  if (bs.some((b) => b.who === "human")) return "human";
  return "evidence";
}
