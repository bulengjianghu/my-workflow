import type { Queryable } from "../../db/pool.ts";
import type { ReviewerKind } from "../../ports/reviewer.ts";

/**
 * gix#10023：交叉审核收敛。
 * - 意见分四档（严重 / 高 / 中 / 低）；「高 / 严重」挡门（开始门方向 q1），修复引起的回归也挡；没标签的旧意见按「高」算（s17）。
 * - 每次审完 GIX 判能不能停：这一次没有挡门档意见、也没有回归 → 收敛，结果明说「不必再审」；
 *   剩下没结论的轻意见默认录成线索、这一轮不修（方向 q2）。
 * - 没收敛时，同一文件同一类的挡门意见连续两次出现 → 判为设计问题，门上出一条归人的缺项。
 */

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_LABEL: Record<Severity, string> = { critical: "严重", high: "高", medium: "中", low: "低" };
/** 挡门档：开始门方向 q1「只有高 / 严重才挡」 */
export const BLOCKING: ReadonlySet<Severity> = new Set<Severity>(["critical", "high"]);

export interface TaggedFinding {
  id: string;
  text: string;
  conclusion: string;
  severity: Severity | null;
  category: string | null;
  regression: boolean | null;
  file: string | null;
}

/** 判停时的档：没标签按「高」算（最保守） */
export const effectiveSeverity = (f: Pick<TaggedFinding, "severity">): Severity => f.severity ?? "high";
export const isBlocking = (f: Pick<TaggedFinding, "severity" | "regression">): boolean => BLOCKING.has(effectiveSeverity(f)) || f.regression === true;

export interface Converge {
  converged: boolean;
  /** 这一次挡门的意见（id） */
  blocking: string[];
  /** 这一次没到挡门档的意见（id） */
  light: string[];
  /** 收敛时自动录成线索的轻意见：{ finding, lead } */
  leads: Array<{ finding: string; lead: string }>;
  /** 没收敛时，和上一次重复出现的「文件 · 类别」 */
  repeat: Array<{ file: string; category: string }>;
}

const key = (f: Pick<TaggedFinding, "file" | "category">): string | null =>
  f.file && f.category ? `${f.file.trim().toLowerCase()}\u0000${f.category.trim().toLowerCase()}` : null;

/** 一次审核记下的意见 */
export async function findingsOfRun(q: Queryable, taskId: string, runId: string): Promise<TaggedFinding[]> {
  const r = await q.query<TaggedFinding>(
    `select f.id, f.text, f.conclusion, f.severity, f.category, f.regression, f.file from review_finding f join review_batch b on b.id = f.batch
      where b.task_id = $1 and b.review_run_id = $2 order by f.created_at`,
    [taskId, runId],
  );
  return r.rows;
}

/** 判停（纯函数）：本次意见 + 上一次审成的意见 */
export function judge(now: TaggedFinding[], prev: TaggedFinding[] | null): Omit<Converge, "leads"> {
  const blocking = now.filter(isBlocking);
  const light = now.filter((f) => !isBlocking(f));
  const converged = blocking.length === 0;
  let repeat: Converge["repeat"] = [];
  if (!converged && prev) {
    const before = new Set(prev.filter(isBlocking).map(key).filter((k): k is string => !!k));
    const seen = new Set<string>();
    for (const f of blocking) {
      const k = key(f);
      if (k && before.has(k) && !seen.has(k)) {
        seen.add(k);
        repeat.push({ file: f.file!.trim(), category: f.category!.trim() });
      }
    }
  }
  return { converged, blocking: blocking.map((f) => f.id), light: light.map((f) => f.id), repeat };
}

/** 一句人话：给 review_run 结果和放行门用 */
export function convergeText(c: Converge | null, kind: "round" | "recheck"): string | null {
  if (!c) return null;
  const what = kind === "recheck" ? "收尾复核" : "这一轮";
  if (c.converged)
    return `${what}已收敛：没有「高 / 严重」意见、也没有修复引起的回归，不必再审` + (c.leads.length ? `；剩下 ${c.leads.length} 条轻意见已录成线索（${c.leads.map((x) => x.lead).join("、")}），这一轮不修` : "");
  return (
    `${what}没收敛：${c.blocking.length} 条挡门意见要修` +
    (c.repeat.length ? `；同一处同一类问题连续两次出现（${c.repeat.map((x) => `${x.file} · ${x.category}`).join("；")}），可能是设计问题，请人决定` : "")
  );
}

/**
 * 审核者起不来时的真实原因（s16 / L-71）：codex 用 JSON 事件输出，失败事件里的 error.message 才是原因
 * （如额度用完）；取不到再退回错误输出的最后几行。env = 环境问题（额度 / 身份 / 配置），换审核者或补额度能解决。
 */
export function failReasonOf(stdout: string, stderr: string): { text: string; env: boolean } | null {
  let msg: string | null = null;
  for (const line of stdout.split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try {
      const j = JSON.parse(s) as { type?: string; msg?: { type?: string; message?: string }; error?: { message?: string } | string; message?: string };
      const t = j.type ?? j.msg?.type ?? "";
      if (t === "turn.failed" || t === "error" || t === "stream_error") {
        const m = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message ?? j.msg?.message);
        if (m) msg = m;
      }
    } catch {
      /* 不是 JSON 事件，跳过 */
    }
  }
  const text = msg ?? (stderr.trim() ? stderr.trim().split("\n").slice(-3).join(" / ") : null);
  if (!text) return null;
  const env = /credit|quota|rate.?limit|usage limit|insufficient|billing|unauthori[sz]ed|forbidden|401|403|log ?in|api key|not supported|config|额度|余额|未登录|密钥/i.test(text);
  return { text, env };
}

const KIND_LABEL: Record<string, string> = {
  quota: "额度用完",
  auth: "身份核对没过",
  config: "配置缺失或不支持",
};

/** 环境问题再细分一类，给门上一句人话 */
export function envKindOf(text: string): string | null {
  if (/credit|quota|rate.?limit|usage limit|insufficient|billing|额度|余额/i.test(text)) return KIND_LABEL.quota!;
  if (/unauthori[sz]ed|forbidden|401|403|log ?in|api key|未登录|密钥/i.test(text)) return KIND_LABEL.auth!;
  if (/not supported|config/i.test(text)) return KIND_LABEL.config!;
  return null;
}

/** 能换的审核者：本机配了的种类，去掉执行者（可能的）种类和刚失败的那一种 */
export function alternativesOf(all: ReviewerKind[], failed: ReviewerKind, executor: Array<ReviewerKind | null>): ReviewerKind[] {
  return all.filter((k) => k !== failed && !executor.includes(k));
}
