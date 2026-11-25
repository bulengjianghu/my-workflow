/**
 * 瘦身 S3（82 号方案）：MCP 通道（调用方是智能体）返回的瘦身小工具。
 * 各工具的 mcpResult 只在 server 的 /mcp 路由里套用；HTTP（界面、CLI、架构台）拿到的一个字段都不变（负责人 D2）。
 */

export type Obj = Record<string, unknown>;

/** 截短一段文字（超出加「…」） */
export const cutText = (s: unknown, n: number): string | null => {
  if (typeof s !== "string") return null;
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

/** 只留这些键（值为 undefined 的不写） */
export function pickKeys(o: Obj, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

/** 去掉这些键 */
export function omitKeys(o: Obj, keys: readonly string[]): Obj {
  const out: Obj = { ...o };
  for (const k of keys) delete out[k];
  return out;
}

/** 摘要里都带这一句，告诉智能体全文怎么取 */
export const FULL_HINT = (tool: string) => `全文：${tool} 带 detail: "full"`;

/**
 * 开工约定的摘要（task_get 摘要模式用）：条文只给编号、类别和要点（gist，没有就截短原文），
 * 审法只留一句 review_text；出处、审法明细、确认历史、落点明细见 detail=full。
 */
export function contractBrief(c: unknown): Obj | null {
  if (!c || typeof c !== "object") return null;
  const k = c as Obj;
  const items = Array.isArray(k.items) ? (k.items as Obj[]) : [];
  const landing = k.landing as { modules?: Obj[]; links?: unknown[]; sketch_stale?: boolean } | null | undefined;
  const amended = Array.isArray(k.amended) ? k.amended : [];
  const direction = Array.isArray(k.direction) ? k.direction : [];
  return {
    ...pickKeys(k, ["status", "status_label", "card", "goal_line", "doc_version", "revised", "changed_after_confirm", "review_text", "explain_url"]),
    items: items.map((it) => ({ id: it.id, part: it.part, text: cutText(it.gist ?? it.text, 100), ...(it.origin && it.origin !== "you" ? { origin: it.origin } : {}) })),
    ...(direction.length ? { direction } : {}),
    ...(amended.length ? { amended } : {}),
    ...(k.plain ? { plain: k.plain } : {}),
    ...(landing
      ? {
          landing: {
            modules: (landing.modules ?? []).map((m) => (m.change && m.change !== "touch" ? `${m.name ?? m.id}（${m.change}）` : (m.name ?? m.id))),
            links: (landing.links ?? []).length,
            ...(landing.sketch_stale ? { sketch_stale: true } : {}),
          },
        }
      : {}),
  };
}
