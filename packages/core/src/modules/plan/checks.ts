import { z } from "zod";
import { allocNo } from "../../db/numbering.ts";
import { Criteria, RunSpec } from "../../domain/entities.ts";
import { stableHash, stableJson } from "../evidence/hash.ts";
import { CheckCategory, RequiredLevel, RunWhen } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { CATEGORY_LABEL, compareMustHave, fromRuleOf, normScenario, type CheckLike } from "../rule/match.ts";
import { ruleHitsFor, taskPaths } from "../rule/service.ts";
import type { TaskRow } from "../task/repo.ts";

/**
 * 检查项（K1，X4）：智能体随时 checks_upsert 增改；项目规则命中的「必须有」由 GIX 自动补成「规则要求」检查项，智能体删不掉。
 * 来源 source：rule = 满足规则要求的（GIX 补的，或智能体写的恰好覆盖规则要求）；agent = 智能体自己加的。
 */

export const CheckInput = z.object({
  code: z.string().regex(/^C\d+$/).optional().describe("改已有检查项时填它的编号（C1..）；新检查项不填，GIX 分配"),
  name: z.string().min(1),
  category: CheckCategory.describe("七类：unit 单测 / local_smoke 本机冒烟 / iphone / android / manual 人工看 / regression 回归场景 / architecture 架构检查（有架构描述的项目，跑架构台 arch gate）"),
  scenario_ref: z.string().optional().describe("回归场景编号；category=regression 时必填"),
  when: RunWhen.default("pre_merge"),
  required_level: RequiredLevel.optional().describe("证据级别：independent 独立 / sealed 工具封存；不填按类别（真机 / 本机冒烟 / 回归场景 = sealed）"),
  criteria: Criteria.describe("判据：text 文字 + expect 机器可读期望（如 Remote expect）+ tests 单测名"),
  needs_red_first: z.boolean().default(false).describe("是否要求改前红"),
  test_draft: z.string().optional().describe("测试草稿（准备 / 操作 / 判断条件），可选"),
  run: RunSpec.optional().describe("执行命令（本机 runner，只用于 unit / local_smoke / architecture）：登记后用 check_run 让 GIX 在 MR 头提交上跑；不带 run 改检查项 = 去掉命令。见 gix-claim 的 checks.md"),
});
export type CheckInput = z.infer<typeof CheckInput>;

/** 本机 runner 只接这三类（R-D1；架构检查 FX-D3）：真机要设备、人工看要人、回归场景走 Remote / L3 */
const RUNNER_CATEGORIES = new Set(["unit", "local_smoke", "architecture"]);

/** 合并 run（顶层）与 criteria.run，校验类别；返回要存的判据 */
function criteriaWithRun(c: CheckInput): Record<string, unknown> {
  const crit = { ...(c.criteria as Record<string, unknown>) };
  if (c.run && crit.run && stableJson(c.run) !== stableJson(crit.run))
    throw new GixError("bad_input", `检查项「${c.name}」的 run 与 criteria.run 不一致`, "只在一处写执行命令（推荐顶层 run）");
  const run = c.run ?? (crit.run as CheckInput["run"]);
  if (run) {
    if (!RUNNER_CATEGORIES.has(c.category))
      throw new GixError("bad_input", `检查项「${c.name}」是 ${c.category}，不能登记执行命令`, "执行命令（本机 runner）只用于 unit 单测 / local_smoke 本机冒烟 / architecture 架构检查；真机走 Remote，人工看由人勾选");
    crit.run = run;
  } else delete crit.run;
  return crit;
}

const runHash = (run: unknown): string | null => (run ? stableHash(run).slice(0, 12) : null);

/** 不填 required_level 时按类别默认：工具出的证据（真机 / 本机冒烟 / 回归场景）要工具封存；架构检查按 independent（runner 证据带 run 即算数，R-D3；将来 CI 作业是独立证据） */
const SEALED_BY_DEFAULT = new Set(["iphone", "android", "local_smoke", "regression"]);
export const defaultLevel = (category: string) => (SEALED_BY_DEFAULT.has(category) ? "sealed" : "independent");

/** 分配检查项编号：跳过已占用的（迁移来 / 直插的检查项没走计数器） */
async function nextCheckCode(w: WriteScope, task: Pick<TaskRow, "id" | "project_id">): Promise<string> {
  for (;;) {
    const { code } = await allocNo(w.tx, task.project_id, "C", task.id);
    const used = await w.tx.query(`select 1 from "check" where task_id = $1 and code = $2 limit 1`, [task.id, code]);
    if (!used.rows[0]) return code;
  }
}

interface ActiveCheck {
  id: string;
  code: string;
  category: CheckLike["category"];
  scenario_ref: string | null;
  from_rule_id: string | null;
  source: "rule" | "agent";
}

async function activeChecks(w: WriteScope, taskId: string): Promise<ActiveCheck[]> {
  const r = await w.tx.query(
    `select c.id, c.code, c.category, s.code as scenario_ref, c.from_rule_id, c.source from "check" c left join regression_scenario s on s.id = c.scenario_id
      where c.task_id = $1 and c.status = 'active' order by c.code`,
    [taskId],
  );
  return r.rows as ActiveCheck[];
}

async function scenarioId(w: Pick<WriteScope, "tx">, projectId: string, ref: string | undefined | null): Promise<string | null> {
  if (!ref) return null;
  const r = await w.tx.query<{ id: string }>("select id from regression_scenario where project_id = $1 and code = $2 and status = 'active'", [projectId, normScenario(ref)]);
  if (!r.rows[0]) throw new GixError("bad_input", `回归场景 ↺${normScenario(ref)} 不存在`, "先 scenario_upsert 建回归场景，或改 scenario_ref");
  return r.rows[0].id;
}

/**
 * 规则下限：按任务路径（∪ 合入请求实际改动）命中的规则，缺的「必须有」自动补成检查项（source = rule）。
 * 返回补上的编号。必须在写事务里调。
 */
export async function ensureRuleChecks(w: WriteScope, task: Pick<TaskRow, "id" | "project_id" | "code">, changedPaths: readonly string[] = []): Promise<string[]> {
  const hits = await ruleHitsFor(w.tx, task.project_id, await taskPaths(w.tx, task.id, changedPaths));
  if (!hits.length) return [];
  const { missing } = compareMustHave(hits, await activeChecks(w, task.id));
  const added: string[] = [];
  for (const m of missing) {
    const rule = hits.find((h) => h.rule.id === m.rule_id)!.rule;
    const label = m.scenario ? `回归场景 ↺${m.scenario}` : CATEGORY_LABEL[m.category];
    const code = await nextCheckCode(w, task);
    await w.tx.query(
      `insert into "check"(task_id, code, name, category, scenario_id, run_when, required_level, criteria, from_rule_id, source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'rule')`,
      [task.id, code, `规则要求：${label}`, m.category, await scenarioId(w, task.project_id, m.scenario), m.run_when, defaultLevel(m.category),
        JSON.stringify({ text: `项目规则要求（改到 ${rule.paths.join(" ")}）：${rule.reason}` }), rule.id],
    );
    added.push(code);
    w.emit({ action: "check.rule_added", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, check: code, category: m.category, scenario: m.scenario, rule_id: rule.id } });
  }
  return added;
}

/** 卡上「怎么验收」一行用的类别名 */
export const CHECK_CATEGORY_LABEL: Record<string, string> = {
  unit: "单测", local_smoke: "本机冒烟", iphone: "iPhone 真机", android: "Android 真机", manual: "人工看", regression: "回归场景", architecture: "架构检查",
};

/**
 * 第二轮 R1：立项草稿带的检查项草案先核一遍（同 checks_upsert 的规则：执行命令只用于三类、两处 run 要一致、回归场景要存在），
 * 不合规的当场拒，免得人确认立项卡后建检查项才失败。草案不填 code（立项时还没有检查项）。
 */
export async function checkDraftChecks(tx: WriteScope["tx"], projectId: string, list: CheckInput[]): Promise<void> {
  for (const c of list) {
    if (c.code) throw new GixError("bad_input", `立项草稿的检查项「${c.name}」带了 code ${c.code}`, "立项时还没有检查项：不填 code，人确认后 GIX 按顺序编 C1..");
    criteriaWithRun(c);
    if (c.category === "regression" && !c.scenario_ref) throw new GixError("bad_input", `检查项「${c.name}」是回归场景，没给 scenario_ref`, "填回归场景编号");
    await scenarioId({ tx }, projectId, c.scenario_ref);
  }
}

/** 卡上「怎么验收」一行：编号（按草案顺序，建任务时就是这个号）、名字、类别、取证命令、判据 */
export function acceptRow(c: CheckInput, k: number) {
  const run = (c.run ?? (c.criteria as { run?: CheckInput["run"] }).run) ?? null;
  return {
    code: `C${k + 1}`,
    name: c.name,
    category: c.category,
    category_label: CHECK_CATEGORY_LABEL[c.category] ?? c.category,
    when: c.when ?? "pre_merge",
    criteria: (c.criteria as { text?: string }).text ?? null,
    run: run ? run.commands : null,
    scenario_ref: c.scenario_ref ?? null,
  };
}

export interface UpsertResult {
  added: string[];
  updated: string[];
  removed: string[];
  rule_added: string[];
}

/** checks_upsert：增 / 改 / 删（作废）检查项，之后补规则下限。 */
export async function upsertChecks(w: WriteScope, task: TaskRow, list: CheckInput[], remove: string[]): Promise<UpsertResult> {
  const out: UpsertResult = { added: [], updated: [], removed: [], rule_added: [] };
  const hits = await ruleHitsFor(w.tx, task.project_id, await taskPaths(w.tx, task.id));
  const cur = new Map((await activeChecks(w, task.id)).map((c) => [c.code, c]));
  for (const code0 of remove) {
    const code = code0.trim().toUpperCase();
    const c = cur.get(code);
    if (!c) throw new GixError("bad_input", `${task.code} 没有检查项 ${code}`, "用 task_get 看检查项编号");
    if (c.from_rule_id)
      throw new GixError("rule_required", `${code} 是项目规则要求的检查项，删不掉`, "规则要求是下限：可以改它的判据（checks_upsert 带 code），不能删；规则本身不对就提规则改动（rule_upsert，出审批卡）");
    await w.tx.query(`update "check" set status = 'void', updated_at = now() where id = $1`, [c.id]);
    cur.delete(code);
    out.removed.push(code);
  }
  const seen = new Set<string>();
  const runChanges: Array<{ check: string; check_id: string; from: string | null; to: string | null; run: unknown }> = [];
  for (const c of list) {
    const crit = criteriaWithRun(c);
    if (c.category === "regression" && !c.scenario_ref) throw new GixError("bad_input", `检查项「${c.name}」是回归场景，没给 scenario_ref`, "填回归场景编号");
    const sid = await scenarioId(w, task.project_id, c.scenario_ref);
    const scenarioRef = c.scenario_ref ? normScenario(c.scenario_ref) : null;
    const level = c.required_level ?? defaultLevel(c.category);
    if (c.code) {
      const ex = cur.get(c.code);
      if (!ex) throw new GixError("bad_input", `${task.code} 没有检查项 ${c.code}（或已删）`, "新检查项不要填 code，GIX 会分配");
      if (seen.has(c.code)) throw new GixError("bad_input", `检查项编号 ${c.code} 重复`, "每个检查项一次");
      seen.add(c.code);
      if (ex.from_rule_id && (ex.category !== c.category || (ex.scenario_ref ?? null) !== scenarioRef))
        throw new GixError("rule_required", `${c.code} 是项目规则要求的检查项，不能改类别 / 回归场景`, "只能改名字、判据、证据级别、测试草稿；要另加别的检查项就新增一条");
      const fromRule = ex.from_rule_id ?? fromRuleOf(hits, { category: c.category, scenario_ref: scenarioRef });
      const prevRun = (await w.tx.query(`select criteria->'run' as run from "check" where id = $1`, [ex.id])).rows[0]?.run ?? null;
      if (runHash(prevRun) !== runHash(crit.run)) runChanges.push({ check: c.code, check_id: ex.id, from: runHash(prevRun), to: runHash(crit.run), run: crit.run ?? null });
      await w.tx.query(
        `update "check" set name=$2, category=$3, scenario_id=$4, run_when=$5, required_level=$6, criteria=$7, needs_red_first=$8, test_draft=$9,
           from_rule_id=$10, source=$11, updated_at=now() where id = $1`,
        [ex.id, c.name, c.category, sid, c.when, level, JSON.stringify(crit), c.needs_red_first, c.test_draft ?? null, fromRule, fromRule ? "rule" : "agent"],
      );
      out.updated.push(c.code);
    } else {
      const fromRule = fromRuleOf(
        hits.filter((h) => !h.rule.must_have.every((m) => [...cur.values()].some((x) => x.category === m.category && (!m.scenario || x.scenario_ref === normScenario(m.scenario))))),
        { category: c.category, scenario_ref: scenarioRef },
      );
      const code = await nextCheckCode(w, task);
      const r = await w.tx.query(
        `insert into "check"(task_id, code, name, category, scenario_id, run_when, required_level, criteria, needs_red_first, test_draft, from_rule_id, source)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [task.id, code, c.name, c.category, sid, c.when, level, JSON.stringify(crit), c.needs_red_first, c.test_draft ?? null, fromRule, fromRule ? "rule" : "agent"],
      );
      if (crit.run) runChanges.push({ check: code, check_id: r.rows[0].id, from: null, to: runHash(crit.run), run: crit.run });
      cur.set(code, { id: r.rows[0].id, code, category: c.category, scenario_ref: scenarioRef, from_rule_id: fromRule, source: fromRule ? "rule" : "agent" });
      out.added.push(code);
    }
  }
  // R-D1：执行命令的增 / 改 / 去掉各记一条事件，进审阅页过程时间线（命令原文在 payload 里）
  for (const rc of runChanges)
    w.emit({ action: "check.run_set", projectId: task.project_id, subjectType: "check", subjectId: rc.check_id, payload: { task_id: task.id, task: task.code, check: rc.check, from: rc.from, to: rc.to, run: rc.run } });
  out.rule_added = await ensureRuleChecks(w, task);
  w.emit({ action: "checks.upsert", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, ...out } });
  return out;
}
