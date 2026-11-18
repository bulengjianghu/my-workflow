import type { Queryable } from "../../db/pool.ts";
import { taskRef } from "../task/repo.ts";

/**
 * 线索查重 / 攒批的文字相似度（gix#10011，K-20「先用简单的文字相似度在服务端算候选，判断交给智能体」）。
 * 去掉空白和标点后按字二元组（英文数字连写算一个词）算两种分：Dice（整体像不像）和包含度（短的那段有多少落在长的里）。
 * 只给候选、不下结论；门槛偏宽，宁可多列几条让智能体看。
 */

/** Dice ≥ 这个算相似 */
export const DICE_MIN = 0.3;
/** 包含度 ≥ 这个、且短的一段至少 MIN_GRAMS 个二元组，也算相似（短线索 vs 长线索 / 任务范围） */
export const CONTAIN_MIN = 0.6;
export const MIN_GRAMS = 8;
export const TOP_N = 5;
/** 至少共有这么多个二元组才算（防极短文字误报：「原文一」和「原文二」只共一个「原文」，Dice 却有 0.5） */
export const MIN_SHARED = 3;

function tokens(s: string): string[] {
  const out: string[] = [];
  for (const m of s.toLowerCase().matchAll(/[a-z0-9_]+|[㐀-鿿]/g)) out.push(m[0]);
  return out;
}

export function grams(s: string): Set<string> {
  const t = tokens(s);
  const g = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) g.add(`${t[i]}|${t[i + 1]}`);
  if (t.length === 1) g.add(t[0]!);
  return g;
}

export function similarity(a: Set<string>, b: Set<string>): { dice: number; contain: number; hit: boolean; score: number } {
  if (!a.size || !b.size) return { dice: 0, contain: 0, hit: false, score: 0 };
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  const dice = (2 * n) / (a.size + b.size);
  const small = Math.min(a.size, b.size);
  const contain = n / small;
  const hit = n >= MIN_SHARED && (dice >= DICE_MIN || (small >= MIN_GRAMS && contain >= CONTAIN_MIN));
  return { dice, contain, hit, score: Math.round(Math.max(dice, contain * 0.8) * 100) / 100 };
}

const cut = (s: string, n = 120) => {
  const x = s.replace(/\s+/g, " ").trim();
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};

export interface SimilarLead {
  code: string;
  kind: string;
  text: string;
  conclusion: string | null;
  score: number;
  why: string;
}
export interface SimilarTask {
  ref: string;
  title: string;
  score: number;
  why: string;
}

/** 本项目待立项线索里和这段文字相似的（exclude：不比的线索编号） */
export async function similarLeads(q: Queryable, projectId: string, text: string, o: { exclude?: string[]; paths?: string[] } = {}): Promise<SimilarLead[]> {
  const me = grams(text);
  const pathKeys = (o.paths ?? []).map((p) => p.replace(/[*{].*$/, "").replace(/\/+$/, "")).filter((p) => p.length >= 4);
  const r = await q.query<{ code: string; kind: string; text: string; conclusion: string | null }>(
    `select code, kind, text, conclusion from lead l where project_id = $1 and status = 'pending' and not (code = any($2))
       and not exists (select 1 from card c where c.project_id = l.project_id and c.type = 'intake' and c.status in ('pending','revise') and c.payload->'draft'->'lead_codes' ? l.code)
     order by no desc`,
    [projectId, o.exclude ?? []],
  );
  const out: SimilarLead[] = [];
  for (const l of r.rows) {
    const s = similarity(me, grams(`${l.text}\n${l.conclusion ?? ""}`));
    const path = pathKeys.find((p) => `${l.text}\n${l.conclusion ?? ""}`.includes(p));
    if (!s.hit && !path) continue;
    out.push({ code: l.code, kind: l.kind, text: cut(l.text), conclusion: l.conclusion ? cut(l.conclusion) : null, score: s.score, why: path && !s.hit ? `提到同一块代码 ${path}` : `文字相似 ${s.score}` });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, TOP_N);
}

/** 本项目进行中的任务里和这段文字相似的（标题 + 一句话 + 范围「做什么」） */
export async function similarTasks(q: Queryable, projectId: string, projectKey: string, text: string): Promise<SimilarTask[]> {
  const me = grams(text);
  const r = await q.query<{ code: string; title: string; summary: string | null; scope: { do?: string[] } | null }>(
    "select code, title, summary, scope from task where project_id = $1 and status = 'open' order by updated_at desc",
    [projectId],
  );
  const out: SimilarTask[] = [];
  for (const t of r.rows) {
    const s = similarity(me, grams([t.title, t.summary ?? "", ...(t.scope?.do ?? [])].join("\n")));
    if (s.hit) out.push({ ref: taskRef(projectKey, t), title: t.title, score: s.score, why: `文字相似 ${s.score}` });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, TOP_N);
}
