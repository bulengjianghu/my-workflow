import type { Queryable } from "../../db/pool.ts";

/**
 * 草图核对结果（融合 W2 G7；契约 X4 §4.2 `arch sketch-check --sketch <文件> --json`）：
 * 执行机跑架构检查时，检查项 run.sketch_check 指向的那份 JSON 由 runner 读回，这里压成存进证据 facts.sketch_check 的样子；
 * 放行门、判门提醒从证据里读（GIX 不自己算结构）。只认 schemaVersion 1；不认识的字段忽略，不认识的 code 按 warning 显示 message。
 */

export interface SketchModule {
  id: string;
  name: string;
}
export interface SketchDeviation {
  /** 稳定键 `<种类>:<实体 ID>`；GIX 里写作 `sketch:<键>` */
  key: string;
  code: string;
  severity: "error" | "warning" | "info";
  /** 人话一句（只用模块 name） */
  title: string;
  /** 架构台原文（含 ID，只放出处） */
  message: string | null;
  anchor: string | null;
  modules: SketchModule[];
  relation: string | null;
  /** 已认可时的理由 */
  accepted: string | null;
  /** 第二轮 R3：约定新建、代码已落在父模块下（架构台把 missing-module 降为 info 时带）；没有不出这个键 */
  planned_new?: { parent: SketchModule; files: string[] };
}
export interface SketchFacts {
  kind: "arch.sketch-check";
  schema: number;
  tool: string | null;
  project: string | null;
  sketch: { id: string | null; sha1: string | null; file: string | null } | null;
  against: { ref: string | null; commit: string | null } | null;
  counts: { error: number; warning: number; info: number };
  consistent: boolean | null;
  parse_issues: Array<{ message: string; at: string | null }>;
  deviations: SketchDeviation[];
  /** 第二轮 R3：约定新建、代码已落在父模块下的模块（20 号 R3.2；旧证据、没给 --base 时没有） */
  planned_new_modules?: Array<{ id: string; name: string; parent: string; files: string[] }>;
  /** 读不懂 / 没跑成：有值时其余字段不可信 */
  error: string | null;
}

const SEV = new Set(["error", "warning", "info"]);
const str = (v: unknown, max = 2000): string | null => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const empty = (error: string): SketchFacts => ({
  kind: "arch.sketch-check", schema: 1, tool: null, project: null, sketch: null, against: null, counts: { error: 0, warning: 0, info: 0 }, consistent: null, parse_issues: [], deviations: [], error,
});

/** 第二轮 R3（20 号 R3.2）：顶层 plannedNewModules `[{ id, name, parent, files[] }]`；缺 id / parent 的丢掉 */
function newModules(v: unknown[]): Array<{ id: string; name: string; parent: string; files: string[] }> {
  return v.slice(0, 200).flatMap((x) => {
    const e = obj(x);
    const id = e && str(e.id, 200);
    const parent = e && (str(e.parent, 200) ?? str(obj(e.parent)?.id, 200));
    if (!e || !id || !parent) return [];
    return [{ id, name: str(e.name, 200) ?? id, parent, files: (Array.isArray(e.files) ? e.files : []).filter((f): f is string => typeof f === "string" && !!f).slice(0, 100) }];
  });
}

/** 解析 sketch-check 的 JSON 原文；读不懂、版本不对、架构台报 error 时返回带 error 的结果（不抛） */
export function parseSketchCheck(raw: string | null | undefined): SketchFacts {
  if (!raw || !raw.trim()) return empty("草图核对没有输出（文件为空或不存在）");
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    return empty(`草图核对的输出不是 JSON：${(e as Error).message.slice(0, 200)}`);
  }
  const o = obj(j);
  if (!o) return empty("草图核对的输出不是 JSON 对象");
  if (o.schemaVersion !== 1) return empty(`草图核对的输出版本是 ${String(o.schemaVersion)}，GIX 只认 1`);
  if (o.kind !== undefined && o.kind !== "arch.sketch-check") return empty(`草图核对的输出 kind 是 ${String(o.kind)}，要 arch.sketch-check`);
  const err = obj(o.error);
  if (err) return empty(`架构台没核成：${str(err.message) ?? str(err.code) ?? "（没说原因）"}`);
  const sk = obj(o.sketch);
  const ag = obj(o.against);
  const cs = obj(o.counts);
  const deviations: SketchDeviation[] = (Array.isArray(o.deviations) ? o.deviations : []).slice(0, 200).flatMap((d0): SketchDeviation[] => {
    const d = obj(d0);
    const key = d && str(d.key, 400);
    if (!d || !key) return [];
    const tg = obj(d.target);
    const mods = (Array.isArray(tg?.modules) ? (tg!.modules as unknown[]) : []).flatMap((m0) => {
      const m = obj(m0);
      const id = m && str(m.id, 200);
      return id ? [{ id, name: str(m!.name, 200) ?? id }] : [];
    });
    const sev = typeof d.severity === "string" && SEV.has(d.severity) ? (d.severity as SketchDeviation["severity"]) : "warning";
    const message = str(d.message);
    const pn = obj(d.plannedNew);
    const pp = pn ? obj(pn.parent) : null;
    const pid = pp ? str(pp.id, 200) : pn ? str(pn.parent, 200) : null;
    return [{
      key, code: str(d.code, 100) ?? "sketch.unknown", severity: sev, title: str(d.title, 1000) ?? message ?? key, message, anchor: str(d.anchor, 200), modules: mods,
      relation: str(tg?.relation, 200), accepted: str(obj(d.accepted)?.reason, 1000),
      ...(pn && pid ? { planned_new: { parent: { id: pid, name: (pp && str(pp.name, 200)) || pid }, files: (Array.isArray(pn.files) ? pn.files : []).filter((f): f is string => typeof f === "string").slice(0, 100) } } : {}),
    }];
  });
  return {
    kind: "arch.sketch-check", schema: 1, tool: str(o.tool, 100), project: str(o.project, 200),
    sketch: sk ? { id: str(sk.id, 200), sha1: str(sk.sha1, 64), file: str(sk.file, 500) } : null,
    against: ag ? { ref: str(ag.ref, 200), commit: str(ag.commit, 64) } : null,
    counts: { error: num(cs?.error), warning: num(cs?.warning), info: num(cs?.info) },
    consistent: typeof o.consistent === "boolean" ? o.consistent : null,
    parse_issues: (Array.isArray(o.parseIssues) ? o.parseIssues : []).slice(0, 50).flatMap((p0) => {
      const p = obj(p0);
      const m = p && str(p.message, 1000);
      return m ? [{ message: m, at: str(p!.at, 200) }] : [];
    }),
    deviations,
    ...(Array.isArray(o.plannedNewModules) && o.plannedNewModules.length ? { planned_new_modules: newModules(o.plannedNewModules) } : {}),
    error: null,
  };
}

/**
 * 某任务在某提交上的草图核对结果：取架构检查（category=architecture）在该提交上最近一份带 facts.sketch_check 的证据。
 * 没给提交（还没有合入请求）或没有这样的证据：null。
 */
export async function sketchCheckOf(q: Queryable, taskId: string, head: string | null | undefined): Promise<(SketchFacts & { evidence_id: string; check: string; at: string }) | null> {
  if (!head) return null;
  const r = await q.query<{ id: string; code: string; sc: SketchFacts; fetched_at: Date | string }>(
    `select e.id, c.code, e.facts->'sketch_check' as sc, e.fetched_at
       from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and c.category = 'architecture' and c.status = 'active' and e.commit_sha = $2 and e.facts ? 'sketch_check'
      order by e.fetched_at desc limit 1`,
    [taskId, head],
  );
  const row = r.rows[0];
  if (!row || !row.sc) return null;
  return { ...row.sc, evidence_id: row.id, check: row.code, at: new Date(row.fetched_at).toISOString() };
}
