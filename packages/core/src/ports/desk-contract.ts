/**
 * 和架构台对齐的调法，集中在这一处（融合 W4 补丁 fx-g6；59 号裁决）。
 * 架构台那一侧（fx-a8）定稿的字段名 / 命令签名和这里不一样时，只改这个文件：
 * - 执行机跑的架构台命令（`npm --prefix "$ARCH_DESK" run -s arch -- <args>` 的 args）：own / baseline / review / stale / sketch archive；
 * - X6 `after` 认哪些动作；
 * - X3 `arch gate --json` 里「约定内、描述待跟上」的新依赖（C-1(a)）的字段名和形状；
 * - X11 `source.design` 怎么换成 `sketch archive` 要的设计名（C-6 / C-8）。
 * 检查项里的 gate 命令写在技能 `skills/gix-claim/checks.md`（人和智能体照抄），不在这里。
 */

/** X6 `after`：人同意后执行机按序跑的命令（57 号 C-1 加 review） */
export const ARCH_AFTER = ["own", "baseline", "review"] as const;
export type ArchAfter = (typeof ARCH_AFTER)[number];

/** 执行机调架构台的命令参数（不含 `npm --prefix "$ARCH_DESK" run -s arch --`） */
export const ARCH_CLI = {
  /** X6 确认归属：只登记卡上的文件（相对描述目录，逗号分隔） */
  own: (project: string, files: string[]): string[] => ["own", "--project", project, ...(files.length ? ["--files", files.join(",")] : [])],
  /** X6 接受新基线 */
  baseline: (project: string): string[] => ["baseline", "--project", project],
  /** X6 描述复核（57 号 C-1）：按当前描述算 hash 写进 reviewed.yaml，口径同 desk.review.confirm */
  review: (project: string, modules: string[]): string[] => ["review", "--project", project, "--modules", modules.join(",")],
  /** X10 合入后过期检查（只读） */
  stale: (project: string, base: string, head: string): string[] => ["stale", "--project", project, "--base", base, "--head", head, "--schema", "1", "--json"],
  /** X10「合入后尝试归档」（C-8）：三关都过才执行；项目也可由设计推出，这里照样带上 */
  sketchArchive: (project: string, design: string): string[] => ["sketch", "archive", design, "--project", project],
  /** 第三轮 S2：模块一句话（只读）——20 号契约「第三轮补充」S2.1：`arch summary --project <id> --ids <a,b> [--sketch <文件>] --schema 1 --json` */
  summary: (project: string, ids: string[], sketchFile?: string | null): string[] => ["summary", "--project", project, "--ids", ids.join(","), ...(sketchFile ? ["--sketch", sketchFile] : []), "--schema", "1", "--json"],
};

/**
 * 第三轮 S2：`arch summary` 的返回（20 号契约「第三轮补充」S2.2）：`{ home, modules: [{ id, found, planned, name, summary, stratum: { id, name, parent }, parent: { id, name }, deepLink, anchor }], unknown }`。
 * 也认裸数组、字符串形式的 stratum / parent（契约定稿前的假设写法）。found: false 的项丢掉（图例只显示 GIX 自己知道的名字、不出链接）；没有 id 的丢掉。
 * deepLink / home 是不含根地址的路径（`/#/p/<项目>?level=…&sel=m:<模块>`），GIX 拼 archDesk.url。
 */
export interface ArchModuleSummary {
  id: string;
  name: string;
  summary: string | null;
  /** 最外一层的名字（stratum.name） */
  stratum: string | null;
  parent: string | null;
  parent_name: string | null;
  /** 约定新建（来自 --sketch，描述里还没有） */
  planned: boolean;
  deep_link: string | null;
}
export function parseArchSummary(json: unknown): { modules: ArchModuleSummary[]; home: string | null } | null {
  const obj = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  const arr = Array.isArray(json) ? json : obj && Array.isArray(obj.modules) ? (obj.modules as unknown[]) : null;
  if (!arr) return null;
  const str = (v: unknown, n = 400) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const ref = (v: unknown) => (str(v, 200) ? { id: str(v, 200), name: null } : v && typeof v === "object" ? { id: str((v as { id?: unknown }).id, 200), name: str((v as { name?: unknown }).name, 200) } : { id: null, name: null });
  const out: ArchModuleSummary[] = [];
  for (const x of arr) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = str(o.id, 200);
    if (!id || o.found === false) continue;
    const st = ref(o.stratum), pa = ref(o.parent);
    out.push({ id, name: str(o.name, 200) ?? id, summary: str(o.summary), stratum: st.name ?? st.id, parent: pa.id, parent_name: pa.name, planned: o.planned === true, deep_link: str(o.deepLink ?? o.deep_link, 2000) });
  }
  return { modules: out, home: obj ? str(obj.home, 2000) : null };
}

/** X6 一个 after 动作对应的命令参数 */
export function afterArgs(a: ArchAfter, req: { archProject: string; files: Array<{ path: string }>; modules?: string[] }): string[] {
  if (a === "own") return ARCH_CLI.own(req.archProject, req.files.map((f) => f.path));
  if (a === "baseline") return ARCH_CLI.baseline(req.archProject);
  return ARCH_CLI.review(req.archProject, req.modules ?? []);
}

/** X3（C-1(a)）：gate JSON 里约定草图覆盖到、描述里还没有的新依赖；不判红，放行门只提示 */
export const PLANNED_UNDESCRIBED_FIELD = "plannedUndescribed";
export interface PlannedUndescribed {
  /** 模块 ID */
  from: string;
  to: string;
  /** 模块人话名（没有时同 ID） */
  from_name: string;
  to_name: string;
  /** 架构台的稳定键、差异图锚点 `d:<从>-><到>`、约定草图里覆盖它的关系（有就带） */
  key: string | null;
  anchor: string | null;
  relation: string | null;
}

const modOf = (v: unknown): { id: string; name: string } | null => {
  if (typeof v === "string" && v.trim()) return { id: v.slice(0, 200), name: v.slice(0, 200) };
  if (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string") {
    const m = v as { id: string; name?: unknown };
    return { id: m.id.slice(0, 200), name: typeof m.name === "string" && m.name ? m.name.slice(0, 200) : m.id.slice(0, 200) };
  }
  return null;
};
const optStr = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);

/**
 * 从 `arch gate --json` 的输出里取约定内、描述待跟上的新依赖。
 * fx-a8 的实现（branchGate.ts GateUndescribed）：`from` / `to` 是 `{ id, name }`，另有 key、anchor；也认 `from` / `to` 直接写模块 ID 的写法。
 * 不是 arch.gate 的 JSON 返回 null（不认识）；是 gate 但没有这个字段返回 []。
 */
export function parsePlannedUndescribed(raw: string | null | undefined): PlannedUndescribed[] | null {
  if (!raw || !raw.trim()) return null;
  let j: unknown;
  try {
    j = JSON.parse(raw.trim());
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (o.kind !== "arch.gate") return null;
  const list = o[PLANNED_UNDESCRIBED_FIELD];
  if (!Array.isArray(list)) return [];
  return list.slice(0, 500).flatMap((x): PlannedUndescribed[] => {
    if (!x || typeof x !== "object") return [];
    const e = x as Record<string, unknown>;
    const from = modOf(e.from);
    const to = modOf(e.to);
    if (!from || !to) return [];
    return [{ from: from.id, to: to.id, from_name: from.name, to_name: to.name, key: optStr(e.key), anchor: optStr(e.anchor), relation: optStr(e.relation) }];
  });
}

/** 放行门上的提示（只提示，不拦） */
export const plannedUndescribedText = (n: number) => `约定内的新连线，描述待跟上 ${n} 条`;

/**
 * 第二轮 R3（20 号「第二轮补充」R3.2，desk-r2 定）：约定草图里新建、描述里还没有、代码已落在父模块下的模块。
 * `arch gate` / `arch turn-check` / `arch sketch-check` 顶层的 `plannedNewModules`：`[{ id, name, parent, files[] }]`，按 id 排序；
 * 只提示，不判红。GIX 放行门显示「约定新建，合入后说明书补」，不出偏离卡；合入后自建说明书任务把它们列为必补项。
 */
export const PLANNED_NEW_MODULES_FIELD = "plannedNewModules";
export interface PlannedNewModule {
  /** 草图里的模块 ID */
  id: string;
  /** 草图里的模块名（没给同 ID） */
  name: string;
  /** 描述里的父模块 ID */
  parent: string;
  /** 落在父模块下、分给它的新文件 */
  files: string[];
}

/** 读一份 plannedNewModules 数组（不是数组 / 缺 id 或 parent 的项丢掉；不认识的字段忽略） */
export function parsePlannedNewModules(v: unknown): PlannedNewModule[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 200).flatMap((x): PlannedNewModule[] => {
    if (!x || typeof x !== "object") return [];
    const e = x as Record<string, unknown>;
    const id = optStr(e.id);
    const parent = optStr(e.parent) ?? modOf(e.parent)?.id ?? null;
    if (!id || !parent) return [];
    const files = Array.isArray(e.files) ? e.files.filter((f): f is string => typeof f === "string" && !!f).slice(0, 100).map((f) => f.slice(0, 500)) : [];
    return [{ id, name: optStr(e.name) ?? id, parent, files }];
  });
}

/** 放行门上的说法 */
export const plannedNewModulesText = (n: number) => `约定新建的模块 ${n} 个，合入后说明书补`;

/** 合并口径的两处来源（结构类型：证据里存的 facts.arch_gate / facts.sketch_check 的那几个字段） */
export interface PlannedNewGate { planned_new_modules?: PlannedNewModule[]; evidence_id?: string; check?: string }
export interface PlannedNewSketch {
  error: string | null;
  planned_new_modules?: PlannedNewModule[];
  deviations: Array<{ key: string; modules: Array<{ id: string; name: string }>; planned_new?: { parent: { id: string; name: string }; files: string[] } }>;
  evidence_id?: string;
  check?: string;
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
export function plannedNewBrief(ag: PlannedNewGate | null | undefined, sc: PlannedNewSketch | null | undefined): PlannedNewBrief | null {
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


/**
 * X11 `source.design`（C-6：`<设计>@<版本>` / `<设计>@sketch` / `intent:<草图 ID>`）→ `sketch archive` 要的设计名。
 * `intent:` 指的是持久草图，不是设计，返回 null（不归档）。
 */
export function designNameOf(sourceDesign: string | null | undefined): string | null {
  const s = (sourceDesign ?? "").trim();
  if (!s || s.startsWith("intent:")) return null;
  const name = s.split("@")[0]!.trim();
  return name || null;
}

/**
 * 65 号 C-1：说明书类任务（合入后自建 created_via = post_merge；R3 / R4 立项、改动落在描述仓库的任务）的完成证据，
 * 是描述分支上提交说明里单独一行 `GIX-Task: <任务号>`（任务号写 `项目#iid`）。智能体照技能 gix-claim 在提交里写这一行。
 */
export const taskTrailer = (task: string): string => `GIX-Task: ${task}`;
/** 提交说明里有没有这一行（整行相等，去掉首尾空白；`h5player#8` 不会认成 `h5player#81`） */
export function hasTaskTrailer(message: string, task: string): boolean {
  const want = taskTrailer(task);
  return message.split(/\r?\n/).some((l) => l.trim() === want);
}
/** 执行机自己做的提交（说明书卡落盘带 GIX-Card、归档带 GIX-Design）：扫描时不算智能体的收尾提交 */
export function isRunnerCommit(message: string): boolean {
  return message.split(/\r?\n/).some((l) => /^\s*GIX-(Card|Design):/.test(l));
}
