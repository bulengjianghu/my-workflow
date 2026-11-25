import type { Queryable } from "../../db/pool.ts";
import { parsePlannedNewModules, parsePlannedUndescribed, plannedNewModulesText, plannedUndescribedText, type PlannedNewModule, type PlannedUndescribed } from "../../ports/desk-contract.ts";
import type { SketchFacts } from "./sketch.ts";

/**
 * 架构检查（arch gate --json）里 GIX 要读的那部分（融合 W4 补丁 C-1(a)；59 号裁决）：
 * 约定草图覆盖到、描述里还没有的新依赖（字段名见 ports/desk-contract.ts）。不判红；执行机跑完从 stdout 里取，存进证据 facts.arch_gate，
 * 放行门只给一条提示「约定内的新连线，描述待跟上 N 条」。描述怎么跟上：合入后 arch stale 判描述过期，G11 自建任务。
 */

export interface ArchGateFacts {
  planned_undescribed: PlannedUndescribed[];
  /** 第二轮 R3：约定新建、代码已落在父模块下的模块（旧证据没有这一项） */
  planned_new_modules?: PlannedNewModule[];
}

/** 执行机各步的 stdout 里，最后一条是 arch.gate JSON 的那步（gate 的 stdout 不重定向，契约 §0.3） */
export function archGateFactsOf(steps: Array<{ phase: string; stdout: string }>): ArchGateFacts | null {
  for (const s of [...steps].reverse()) {
    if (s.phase !== "run") continue;
    const p = parsePlannedUndescribed(s.stdout);
    if (p) {
      const pn = gateNewModules(s.stdout);
      return { planned_undescribed: p, ...(pn.length ? { planned_new_modules: pn } : {}) };
    }
  }
  return null;
}

/** gate JSON 顶层的 plannedNewModules（parsePlannedUndescribed 已认过是 arch.gate） */
function gateNewModules(raw: string): PlannedNewModule[] {
  try {
    return parsePlannedNewModules((JSON.parse(raw.trim()) as Record<string, unknown>).plannedNewModules);
  } catch {
    return [];
  }
}

/** 某任务在某提交上：取架构检查在该提交上最近一份带 facts.arch_gate 的证据 */
export async function archGateOf(q: Queryable, taskId: string, head: string | null | undefined): Promise<(ArchGateFacts & { evidence_id: string; check: string }) | null> {
  if (!head) return null;
  const r = await q.query<{ id: string; code: string; ag: ArchGateFacts }>(
    `select e.id, c.code, e.facts->'arch_gate' as ag
       from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and c.category = 'architecture' and c.status = 'active' and e.commit_sha = $2 and e.facts ? 'arch_gate'
      order by e.fetched_at desc limit 1`,
    [taskId, head],
  );
  const row = r.rows[0];
  if (!row?.ag) return null;
  return {
    planned_undescribed: Array.isArray(row.ag.planned_undescribed) ? row.ag.planned_undescribed : [],
    ...(Array.isArray(row.ag.planned_new_modules) && row.ag.planned_new_modules.length ? { planned_new_modules: row.ag.planned_new_modules } : {}),
    evidence_id: row.id, check: row.code,
  };
}

export interface PlannedUndescribedBrief {
  n: number;
  text: string;
  items: PlannedUndescribed[];
  check: string | null;
  evidence_id: string | null;
}

/** 放行门上的那一条提示；没有约定内待跟上的为 null */
export function plannedUndescribedBrief(ag: (ArchGateFacts & { evidence_id?: string; check?: string }) | null | undefined): PlannedUndescribedBrief | null {
  const items = ag?.planned_undescribed ?? [];
  if (!items.length) return null;
  return { n: items.length, text: plannedUndescribedText(items.length), items: items.slice(0, 50), check: ag?.check ?? null, evidence_id: ag?.evidence_id ?? null };
}

export interface PlannedNewBrief {
  n: number;
  text: string;
  /** parent_name：草图核对里带了父模块名就用，没有同 ID */
  items: Array<PlannedNewModule & { parent_name: string }>;
  check: string | null;
  evidence_id: string | null;
}

/**
 * 第二轮 R3：放行门上「约定新建，合入后说明书补」一条（只提示，不出偏离卡）。
 * 来源合并：gate JSON 的 plannedNewModules、草图核对顶层的 plannedNewModules、草图核对里降为 info 且带 plannedNew 的 missing-module；按 id 去重。
 * 没有为 null。
 */
export function plannedNewBrief(
  ag: (ArchGateFacts & { evidence_id?: string; check?: string }) | null | undefined,
  sc: (Pick<SketchFacts, "deviations" | "planned_new_modules" | "error"> & { evidence_id?: string; check?: string }) | null | undefined,
): PlannedNewBrief | null {
  const by = new Map<string, PlannedNewModule & { parent_name: string }>();
  const put = (m: PlannedNewModule, parentName?: string | null) => {
    const old = by.get(m.id);
    by.set(m.id, {
      id: m.id, name: m.name || old?.name || m.id, parent: m.parent || old?.parent || "",
      parent_name: parentName || old?.parent_name || m.parent,
      files: [...new Set([...(old?.files ?? []), ...m.files])].sort(),
    });
  };
  for (const m of ag?.planned_new_modules ?? []) put(m);
  if (sc && !sc.error) {
    for (const m of sc.planned_new_modules ?? []) put(m);
    for (const d of sc.deviations) {
      if (!d.planned_new) continue;
      const id = d.key.replace(/^missing-module:/, "");
      put({ id, name: d.modules.find((x) => x.id === id)?.name ?? d.modules[0]?.name ?? id, parent: d.planned_new.parent.id, files: d.planned_new.files }, d.planned_new.parent.name);
    }
  }
  if (!by.size) return null;
  const items = [...by.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { n: items.length, text: plannedNewModulesText(items.length), items: items.slice(0, 50), check: ag?.check ?? sc?.check ?? null, evidence_id: ag?.evidence_id ?? sc?.evidence_id ?? null };
}
