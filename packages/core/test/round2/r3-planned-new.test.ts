import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { parseSketchCheck } from "../../src/modules/evidence/sketch.ts";
import { archGateFactsOf, plannedNewBrief } from "../../src/modules/evidence/arch-gate.ts";
import { classifySketch, structureSummary } from "../../src/modules/task/release.ts";
import { sketchNudge } from "../../src/modules/gate/service.ts";
import { postMergeCheck, staleLeadText } from "../../src/modules/arch/post-merge.ts";
import type { ArchStaleRequest } from "../../src/ports/arch.ts";

/**
 * 第二轮 R3 GIX 一侧（85 号 §2 R3、Q5；接口见 20 号「第二轮补充」R3.2 / R3.3，desk-r2 定）：
 * - 约定新建、代码已落在父模块下的模块：架构台把 missing-module 降为 info 并带 plannedNew，gate / sketch-check 顶层给 plannedNewModules；
 *   GIX 放行门显示「约定新建，合入后说明书补」，不出偏离卡、不算结构对不上；
 * - 不是约定里的新模块（架构台照旧报 error）：照旧出偏离卡；
 * - 合入后自建说明书任务：把这些模块列为必须补上的项（arch stale 没判出过期也建）。
 * 用的是 20 号 R3.4 任务 B 的示例形状（假数据，架构台实测以 87 号为准）。
 */

const PN = { id: "flow.work.task.blockers", name: "挡门项推导", parent: "flow.work.task", files: ["packages/core/src/modules/task/blockers.ts"] };
const sketchJson = (o: { planned: boolean }) =>
  JSON.stringify({
    schemaVersion: 1, kind: "arch.sketch-check", project: "h5player", sketch: { id: "task-b" }, against: { ref: "worktree" }, parseIssues: [],
    deviations: o.planned
      ? [
          {
            key: `missing-module:${PN.id}`, code: "sketch.missing-module", severity: "info", title: "约定新建的「挡门项推导」已落在「任务」下，合入后说明书补上",
            target: { modules: [{ id: PN.id, name: "挡门项推导" }] }, anchor: `m:${PN.id}`, plannedNew: { parent: { id: PN.parent, name: "任务" }, files: PN.files },
          },
          {
            key: `missing-relation:rel.release.blockers`, code: "sketch.missing-relation", severity: "info", title: "约定里「放行汇总」要用「挡门项推导」：代码里已有依赖，描述还没跟上",
            target: { modules: [{ id: "flow.work.release", name: "放行汇总" }, { id: PN.id, name: "挡门项推导" }], relation: "rel.release.blockers" }, satisfiedBy: { code: 2 },
          },
        ]
      : [
          {
            key: `missing-module:${PN.id}`, code: "sketch.missing-module", severity: "error", title: "约定要有「挡门项推导」，现在没有",
            target: { modules: [{ id: PN.id, name: "挡门项推导" }] }, anchor: `m:${PN.id}`,
          },
        ],
    plannedNewModules: o.planned ? [PN] : [],
    counts: o.planned ? { error: 0, warning: 0, info: 2 } : { error: 1, warning: 0, info: 0 },
    consistent: o.planned,
  });
const GATE = JSON.stringify({ schemaVersion: 1, kind: "arch.gate", project: "h5player", ok: true, plannedUndescribed: [], plannedNewModules: [PN], counts: { violations: 0, plannedNewModules: 1 } });

describe("解析与归类（纯函数）", () => {
  it("sketch-check：plannedNew 进偏离的 planned_new、顶层 plannedNewModules 进 planned_new_modules；归类时不出差异、不算对不上", () => {
    const sc = parseSketchCheck(sketchJson({ planned: true }));
    expect(sc.error).toBeNull();
    expect(sc.deviations[0]!.planned_new).toEqual({ parent: { id: PN.parent, name: "任务" }, files: PN.files });
    expect(sc.deviations[1]!.planned_new).toBeUndefined();
    expect(sc.planned_new_modules).toEqual([PN]);
    // 约定新建的那条不出任何差异；代码已有依赖的那条 info 照旧进措辞桶（不是偏离卡）
    expect(classifySketch(sc).map((d) => `${d.key}:${d.cls}`)).toEqual(["sketch:missing-relation:rel.release.blockers:wording"]);
    expect(structureSummary(sc)).toMatchObject({ ok: true, open: 0, text: "结构和约定的草图一致" });
    expect(sketchNudge(sc)).toBeNull();
  });

  it("旧架构台（没降级、也没带 plannedNew）：照旧报偏离；不是约定里的新模块照旧报", () => {
    const sc = parseSketchCheck(sketchJson({ planned: false }));
    expect(sc.planned_new_modules).toBeUndefined();
    expect(classifySketch(sc).map((d) => `${d.key}:${d.cls}`)).toEqual([`sketch:missing-module:${PN.id}:substantive`]);
    expect(structureSummary(sc)).toMatchObject({ ok: false, open: 1 });
    expect(sketchNudge(sc)).toMatch(/草图对不上 1 处/);
    expect(plannedNewBrief(null, sc)).toBeNull();
  });

  it("gate stdout 的 plannedNewModules 进 facts.arch_gate；没有这一项的旧 gate 不出这个键；两处来源按 id 合并", () => {
    expect(archGateFactsOf([{ phase: "run", stdout: GATE }])).toEqual({ planned_undescribed: [], planned_new_modules: [PN] });
    expect(archGateFactsOf([{ phase: "run", stdout: JSON.stringify({ schemaVersion: 1, kind: "arch.gate", plannedUndescribed: [] }) }])).toEqual({ planned_undescribed: [] });
    const b = plannedNewBrief({ planned_undescribed: [], planned_new_modules: [PN], check: "C2", evidence_id: "e1" }, parseSketchCheck(sketchJson({ planned: true })));
    expect(b).toEqual({ n: 1, text: "约定新建的模块 1 个，合入后说明书补", items: [{ ...PN, parent_name: "任务" }], check: "C2", evidence_id: "e1" });
  });

  it("说明书任务的线索原话：约定新建的单列「必须补上」", () => {
    const t = staleLeadText("h5player", 7, "a".repeat(40), { count: 0, modules: [], base: null, head: null }, { n: 1, text: "", items: [{ ...PN, parent_name: "任务" }], check: null, evidence_id: null });
    expect(t).toMatch(/说明书要补约定新建的模块/);
    expect(t).toMatch(/必须补上的新模块（约定里新建的）：\n- 「挡门项推导」（flow\.work\.task\.blockers）：约定新建、代码已落在「任务」下（packages\/core\/src\/modules\/task\/blockers\.ts），描述里还没有/);
  });
});

/* ───────── 集成：执行机取证 → 放行门 → 合入后说明书任务 ───────── */

let env: TestEnv;
const GL = "web/h5player";
const SKETCH = "sketch:\n  id: task-b\n  mount: flow.work.task\n  modules:\n    - id: flow.work.task.blockers\n      name: 挡门项推导\n";
const ARCH_RUN = { commands: ["arch sketch-check > .gix/arch-sketch.json", "npm run -s arch -- gate --project h5player --json"], sketch_check: ".gix/arch-sketch.json", timeout_sec: 600 };
const staleWith = (count: number) => (req: ArchStaleRequest) => ({
  step: { command: "arch stale", exit_code: 0, timed_out: false, spawn_error: null, duration_ms: 1, stdout: "", stderr: "" },
  json: { schemaVersion: 1, kind: "arch.stale", project: req.archProject, base: req.base, head: req.head, count, modules: count ? [{ id: "flow.work.task", name: "任务", reasons: ["description"], explainers: [], paths: PN.files }] : [] },
  arch_desk_commit: "d".repeat(40),
  env_error: null,
});

beforeAll(async () => {
  env = await createTestEnv("round2_r3");
  await seedProject(env);
  await env.db.query(`update project set local_repo_path = '/repo/h5player' where key = 'h5player'`);
});
afterAll(() => env?.cleanup());

async function archTask(iid: number, mr: number, planned: boolean) {
  seedIssue(env, iid, { title: `挡门项 ${iid}` });
  const A = agent(`s${iid}`);
  await call(env, "task_open", { task: `#${iid}` });
  await call(env, "task_claim", { task: `#${iid}`, sessionId: `s${iid}` }, A);
  await call(env, "plan_submit", { task: `#${iid}`, phase: "start", intent: { statements: [{ part: "goal", text: "挡门项只算一次", source: { kind: "issue", ref: `#${iid}` } }], readiness: "ready", reason: "x", structure: { modules: [{ id: PN.id, name: "挡门项推导", change: "add" }], sketch: SKETCH } } }, A);
  await call(env, "plan_submit", { task: `#${iid}`, body: "正文", impact_paths: ["packages/**"], outcome: "挡门项只算一次", explain_html: minimalExplainHtml({ summary: "x" }) }, A);
  const up = await call(env, "checks_upsert", { task: `#${iid}`, checks: [{ name: "架构检查", category: "architecture", criteria: { text: "gate 绿" }, run: ARCH_RUN }] }, A);
  const code = up.data.checks.find((c: { category: string }) => c.category === "architecture").code as string;
  const head = String(iid % 10).repeat(40);
  env.deps.ports.gitlab.seedMr(GL, { iid: mr, sha: head, source_branch: `feat/${iid}`, target_branch: "main" });
  env.deps.ports.gitlab.seedMrChanges(GL, mr, PN.files);
  await call(env, "round_report", { task: `#${iid}`, sessionId: `s${iid}`, done: "做完", mr_iid: mr, head_sha: head }, A);
  const R = env.deps.ports.runner;
  R.reset();
  R.sketchCheckContent = sketchJson({ planned });
  R.script((cmd, phase) => (phase === "run" && cmd.includes(" gate ") ? { exit_code: 0, stdout: planned ? GATE : JSON.stringify({ schemaVersion: 1, kind: "arch.gate", plannedUndescribed: [] }) } : { exit_code: 0, stdout: "" }));
  const run = await call(env, "check_run", { project: "h5player", task: `#${iid}`, check: code, wait_seconds: 30 }, A);
  expect(run.data.status).toBe("done");
  const tid = (await env.db.query("select id from task where issue_iid = $1", [iid])).rows[0].id as string;
  return { A, code, head, tid, evidence: run.data.evidence_id as string };
}

describe("集成：约定新建的模块 vs 不是约定里的新模块", () => {
  it("约定新建：放行门不出结构偏离卡，给「约定新建，合入后说明书补」；门判不催偏离说明", async () => {
    const { A, code } = await archTask(81, 810, true);
    const v = (await call(env, "task_get", { task: "#81", detail: "full" }, HUMAN)).data;
    expect(v.brief.attention.cards.filter((c: { structure?: unknown[] }) => c.structure)).toEqual([]);
    expect(v.brief.structure).toMatchObject({ ok: true, open: 0 });
    expect(v.brief.planned_new_modules).toEqual({ n: 1, text: "约定新建的模块 1 个，合入后说明书补", items: [{ ...PN, parent_name: "任务" }], check: code, evidence_id: expect.any(String) });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 810, auto_fetch: false }, A);
    expect(JSON.stringify(g.data.attention ?? [])).not.toMatch(/missing-module/);
  });

  it("不是约定里的新模块（架构台照旧报 error）：照旧出结构偏离卡；没有 planned_new_modules 这个键", async () => {
    await archTask(82, 820, false);
    const v = (await call(env, "task_get", { task: "#82", detail: "full" }, HUMAN)).data;
    expect(v.brief.attention.cards.find((c: { structure?: unknown[] }) => c.structure)).toMatchObject({ what: "约定要有「挡门项推导」，现在没有" });
    expect(v.brief.structure).toMatchObject({ open: 1 });
    expect(v.brief).not.toHaveProperty("planned_new_modules");
  });

  it("合入后自建说明书任务：约定新建的模块列在最前、标「必须补上」；arch stale 没判出过期也建", async () => {
    env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
    try {
      const { tid } = await archTask(83, 830, true);
      env.deps.ports.arch.staleResult = staleWith(1);
      await postMergeCheck(env.deps, { projectId: (await env.db.query("select id from project where key = 'h5player'")).rows[0].id, mrIid: 830, taskId: tid, base: "a".repeat(40), head: "b".repeat(40) });
      const row = (await env.db.query("select status, result, new_task_id from post_merge_check where mr_iid = 830")).rows[0];
      expect(row.status).toBe("created");
      expect(row.result.planned_new_modules).toEqual([{ ...PN, parent_name: "任务" }]);
      const nt = (await env.db.query("select scope, title from task where id = $1", [row.new_task_id])).rows[0];
      expect(nt.scope.do[0]).toBe(`必须补上：新模块「挡门项推导」（${PN.id}，挂在「任务」下；文件 ${PN.files[0]}）的描述——约定里新建的`);
      expect(nt.scope.do[1]).toBe("更新「任务」的描述");
      expect(nt.title).toMatch(/^说明书过期：挡门项推导、任务/);

      // arch stale 判干净（父模块描述恰好没过期），约定新建的模块照样要补
      const { tid: t2 } = await archTask(84, 840, true);
      env.deps.ports.arch.staleResult = staleWith(0);
      await postMergeCheck(env.deps, { projectId: (await env.db.query("select id from project where key = 'h5player'")).rows[0].id, mrIid: 840, taskId: t2, base: "a".repeat(40), head: "c".repeat(40) });
      const r2 = (await env.db.query("select status, new_task_id from post_merge_check where mr_iid = 840")).rows[0];
      expect(r2.status).toBe("created");
      const n2 = (await env.db.query("select scope from task where id = $1", [r2.new_task_id])).rows[0];
      expect(n2.scope.do).toEqual([expect.stringMatching(/^必须补上：新模块「挡门项推导」/)]);

      // 不是约定新建（没有 plannedNew）且 arch stale 干净：照旧不建
      const { tid: t3 } = await archTask(85, 850, false);
      await postMergeCheck(env.deps, { projectId: (await env.db.query("select id from project where key = 'h5player'")).rows[0].id, mrIid: 850, taskId: t3, base: "a".repeat(40), head: "e".repeat(40) });
      expect((await env.db.query("select status from post_merge_check where mr_iid = 850")).rows[0].status).toBe("clean");
    } finally {
      delete env.deps.config.archDesk;
    }
  });
});
