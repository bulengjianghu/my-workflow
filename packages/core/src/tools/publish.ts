/**
 * 瘦身 S1（82 号方案）：只改 MCP 对智能体公布的入参定义，不改服务端校验。
 *
 * 工具的 zod（ToolDef.input）照旧是唯一的校验真源：HTTP 和 MCP 都用它校验，接受什么完全不变。
 * 这里只在生成 MCP `tools/list` 的 JSON Schema 之后做减法：
 * - terse：一个子树里的说明全删（再由 describe 补回少数几条短说明）——长篇写法在技能里讲一遍；
 * - omit：删掉智能体不写的字段（如 GIX 写的 human / revisions）或重复的写法（如 criteria.run，顶层 run 同义）；
 *   所在对象若是严格对象（additionalProperties: false），一并放开，保证「公布的定义」不比服务端更严；
 * - loose：整块子结构换成宽松对象加一句说明（如 start_back 里嵌的检查项，结构同 checks_upsert）；
 * - describe：改 / 补一条说明（"" = 删）；
 * - add：加一个只在 MCP 层读的入参（如 card_get 的 detail；zod 本来就收下并丢掉多余的键）。
 *
 * 路径写法：属性名用「.」连，数组元素写「名[]」，如 `options[].checks.upsert`、`intent.structure.modules[].human`；
 * 空串 = 根。路径对不上直接抛错（启动和单测里就能发现定义改名后瘦身规则没跟上）。
 */

export interface SchemaSlim {
  terse?: readonly string[];
  omit?: readonly string[];
  loose?: Readonly<Record<string, string>>;
  describe?: Readonly<Record<string, string>>;
  /** 加一个只在 MCP 层读的入参（zod 本来就收下并丢掉多余的键；mcpResult 从原始入参读它）。键 = 新属性的路径 */
  add?: Readonly<Record<string, Node>>;
}

type Node = Record<string, unknown>;

/** 可选 / 可空的字段在 JSON Schema 里可能是 anyOf：取带结构的那一支 */
function structural(n: Node): Node {
  if (n.properties || n.items) return n;
  const alts = (n.anyOf ?? n.oneOf) as Node[] | undefined;
  const hit = alts?.find((a) => a && typeof a === "object" && (a.properties || a.items));
  return hit ?? n;
}

function parsePath(path: string): Array<{ key: string; item: boolean }> {
  if (!path) return [];
  return path.split(".").map((seg) => (seg.endsWith("[]") ? { key: seg.slice(0, -2), item: true } : { key: seg, item: false }));
}

/** 找到路径指向的节点（以及它的父对象、属性名）；对不上抛错 */
function locate(root: Node, path: string): { node: Node; parent: Node | null; key: string | null } {
  let node = root;
  let parent: Node | null = null;
  let key: string | null = null;
  for (const seg of parsePath(path)) {
    const obj = structural(node);
    const props = obj.properties as Record<string, Node> | undefined;
    if (!props || !(seg.key in props)) throw new Error(`MCP 瘦身规则路径对不上：${path}（找不到 ${seg.key}）`);
    parent = obj;
    key = seg.key;
    node = props[seg.key]!;
    if (seg.item) {
      const arr = structural(node);
      if (!arr.items || typeof arr.items !== "object") throw new Error(`MCP 瘦身规则路径对不上：${path}（${seg.key} 不是数组）`);
      parent = null;
      key = null;
      node = arr.items as Node;
    }
  }
  return { node, parent, key };
}

function stripDescriptions(n: unknown): void {
  if (Array.isArray(n)) return n.forEach(stripDescriptions);
  if (!n || typeof n !== "object") return;
  const o = n as Node;
  if (typeof o.description === "string") delete o.description;
  for (const v of Object.values(o)) stripDescriptions(v);
}

/** 按规则改公布的定义（原地改，返回同一个对象） */
export function slimSchema(js: Node, slim: SchemaSlim | undefined): Node {
  if (!slim) return js;
  for (const p of slim.terse ?? []) stripDescriptions(locate(js, p).node);
  for (const [p, text] of Object.entries(slim.loose ?? {})) {
    const { node } = locate(js, p);
    const isArray = structural(node).type === "array";
    for (const k of Object.keys(node)) delete node[k];
    Object.assign(node, isArray ? { type: "array", items: { type: "object" }, description: text } : { type: "object", description: text });
  }
  for (const p of slim.omit ?? []) {
    const { parent, key } = locate(js, p);
    if (!parent || !key) throw new Error(`MCP 瘦身规则 omit 只能删属性：${p}`);
    delete (parent.properties as Record<string, unknown>)[key];
    if (Array.isArray(parent.required)) {
      parent.required = (parent.required as string[]).filter((r) => r !== key);
      if (!(parent.required as string[]).length) delete parent.required;
    }
    // 公布的定义不能比服务端更严：删了字段的严格对象放开（服务端照旧按 zod 收这个字段）
    if (parent.additionalProperties === false) delete parent.additionalProperties;
  }
  for (const [p, schema] of Object.entries(slim.add ?? {})) {
    const at = p.lastIndexOf(".");
    const { node } = locate(js, at < 0 ? "" : p.slice(0, at));
    const obj = structural(node);
    const props = (obj.properties ??= {}) as Record<string, unknown>;
    const name = at < 0 ? p : p.slice(at + 1);
    if (name in props) throw new Error(`MCP 瘦身规则 add 的属性已存在：${p}`);
    props[name] = structuredClone(schema);
  }
  for (const [p, text] of Object.entries(slim.describe ?? {})) {
    const { node } = locate(js, p);
    if (text) node.description = text;
    else delete node.description;
  }
  return js;
}

/** 给路径加前缀（同一份规则用在不同工具的不同位置，如 intent 在 plan_submit 和 intake_draft 里） */
export function prefixSlim(prefix: string, slim: SchemaSlim): SchemaSlim {
  const j = (p: string) => (p ? `${prefix}.${p}` : prefix);
  const keys = (r?: Readonly<Record<string, string>>) => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [j(k), v])) : undefined);
  const adds = slim.add ? Object.fromEntries(Object.entries(slim.add).map(([k, v]) => [j(k), v])) : undefined;
  return { terse: slim.terse?.map(j), omit: slim.omit?.map(j), loose: keys(slim.loose), describe: keys(slim.describe), add: adds };
}

/** 合并几份规则 */
export function mergeSlim(...xs: Array<SchemaSlim | undefined>): SchemaSlim {
  const out: { terse: string[]; omit: string[]; loose: Record<string, string>; describe: Record<string, string>; add: Record<string, Node> } = { terse: [], omit: [], loose: {}, describe: {}, add: {} };
  for (const x of xs) {
    if (!x) continue;
    out.terse.push(...(x.terse ?? []));
    out.omit.push(...(x.omit ?? []));
    Object.assign(out.loose, x.loose ?? {});
    Object.assign(out.describe, x.describe ?? {});
    Object.assign(out.add, x.add ?? {});
  }
  return out;
}
