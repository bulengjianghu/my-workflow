import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { COVER_RE, DeviationDecl } from "../../src/modules/plan/brief.ts";
import { Intent } from "../../src/modules/plan/start.ts";
import { parseSketchCheck } from "../../src/modules/evidence/sketch.ts";
import { attentionFor, classifySketch, deviationNudge, structureSummary } from "../../src/modules/task/release.ts";
import { adviceOf, envErrorReason, releaseStateOf, trustStateOf } from "../../src/modules/task/release-state.ts";
import { sketchNudge } from "../../src/modules/gate/service.ts";
import { archLinkOf, SKETCH_YAML_MAX_URL } from "../../src/modules/plan/arch-link.ts";
import { parseTap } from "../../src/modules/evidence/tap.ts";

/**
 * 融合 W2 T2.2：结构偏离 G7（covers 的 sketch:<键>、classifySketch、草图核对证据 → 放行门「和约定对照」）、深链 G9（契约 X5），
 * 以及 W1 收尾：TAP 的 message（G-3）、环境异常的说法（G-1）、$GIX_TARGET_REF 注入（G-8）、$ARCH_DESK 提交（G-6）、head_source（G-4）。
 */

/** 契约 X4 §4.4 的示例输出（加一条已认可的 info） */
const SKETCH_JSON = JSON.stringify({
  schemaVersion: 1,
  kind: "arch.sketch-check",
  tool: "arch 0094/1",
  project: "h5player",
  generatedAt: "2026-11-24T09:00:00Z",
  sketch: { id: "task-gix-10031", mount: "core", file: ".gix/sketch.yaml", sha1: "3f1e000000000000000000000000000000000000" },
  against: { ref: "worktree", commit: "1b2c3d4000000000000000000000000000000000" },
  parseIssues: [],
  deviations: [
    {
      key: "missing-relation:rel.gate.evidence",
      code: "sketch.missing-relation",
      severity: "warning",
      title: "约定里「门的判定」要向「证据」查询，代码里没有这条交互",
      message: "草图的关系 rel.gate.evidence（core.gate → core.evidence，queries）在版本里没有",
      target: { modules: [{ id: "core.gate", name: "门的判定" }, { id: "core.evidence", name: "证据" }], relation: "rel.gate.evidence" },
      anchor: "m:core.gate",
      rules: ["X4"],
      someFutureField: true,
    },
    {
      key: "extra-child:core.ui",
      code: "sketch.extra-child",
      severity: "info",
      title: "页面多了一个子模块（已认可）",
      message: "core.ui 多了子模块",
      target: { modules: [{ id: "core.ui", name: "页面" }] },
      anchor: "m:core.ui",
      accepted: { reason: "拆分是顺手做的" },
    },
  ],
  counts: { error: 0, warning: 1, info: 1 },
  consistent: false,
});

describe("草图核对结果的解析与归类（契约 X4）", () => {
  it("parseSketchCheck 读契约示例；忽略不认识的字段；读不懂 / 版本不对 / 架构台报错给 error 不抛", () => {
    const sc = parseSketchCheck(SKETCH_JSON);
    expect(sc.error).toBeNull();
    expect(sc.counts).toEqual({ error: 0, warning: 1, info: 1 });
    expect(sc.deviations[0]).toMatchObject({ key: "missing-relation:rel.gate.evidence", severity: "warning", anchor: "m:core.gate", relation: "rel.gate.evidence", modules: [{ id: "core.gate", name: "门的判定" }, { id: "core.evidence", name: "证据" }] });
    expect(sc.deviations[1]).toMatchObject({ severity: "info", accepted: "拆分是顺手做的" });
    expect(parseSketchCheck("not json").error).toMatch(/不是 JSON/);
    expect(parseSketchCheck(JSON.stringify({ schemaVersion: 2, kind: "arch.sketch-check" })).error).toMatch(/只认 1/);
    expect(parseSketchCheck(JSON.stringify({ schemaVersion: 1, kind: "arch.sketch-check", error: { code: "sketch_parse", message: "草图解析不了" } })).error).toMatch(/草图解析不了/);
    expect(parseSketchCheck(null).error).toMatch(/没有输出/);
    // 不认识的 severity 按 warning
    expect(parseSketchCheck(JSON.stringify({ schemaVersion: 1, deviations: [{ key: "x:y", severity: "fatal", message: "m" }] })).deviations[0]).toMatchObject({ severity: "warning", title: "m" });
  });

  it("COVER_RE 收 sketch:<键>（键里有 . : # >）；DeviationDecl 能写", () => {
    for (const k of ["sketch:missing-relation:rel.gate.ui", "sketch:missing-implementer:if.store.read#core.store", "sketch:contradiction:core", "sketch:x:d:a->b"]) expect(COVER_RE.test(k)).toBe(true);
    expect(COVER_RE.test("sketch:")).toBe(false);
    expect(DeviationDecl.safeParse({ what: "w", agreed: "a", actual: "b", why: "y", anchor: "m:core.gate", covers: ["sketch:missing-relation:rel.gate.evidence"] }).success).toBe(true);
  });

  it("classifySketch：warning / error → 实质、key = sketch:<键>、带锚点；info → 措辞；没核成不出差异", () => {
    const items = classifySketch({ ...parseSketchCheck(SKETCH_JSON), evidence_id: "e1", check: "C1" });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ key: "sketch:missing-relation:rel.gate.evidence", cls: "substantive", anchor: "m:core.gate", label: "结构和约定对不上" });
    expect(items[0]!.sketch).toMatchObject({ check: "C1", evidence_id: "e1", severity: "warning" });
    expect(items[1]).toMatchObject({ key: "sketch:extra-child:core.ui", cls: "wording", label: "结构偏差已认可" });
    expect(classifySketch(parseSketchCheck("x"))).toEqual([]);
    expect(classifySketch(null)).toEqual([]);
  });

  it("attentionFor：结构偏离成「和约定对照」里的 GIX 卡（锚点、出处），智能体说明 covers 了就并进说明卡；提醒智能体补说明", () => {
    const sketch = { ...parseSketchCheck(SKETCH_JSON), evidence_id: "e1", check: "C1" };
    const base = { intentHistory: [], checksDiff: null, outside: [], sketch };
    const a = attentionFor({ ...base, plan: { deviations: [], impact_paths: [] } });
    expect(a.cards).toHaveLength(1);
    expect(a.cards[0]).toMatchObject({ type: "gix", group: "dev", anchor: "m:core.gate", explained: false, auto: true, gix: [{ key: "sketch:missing-relation:rel.gate.evidence" }] });
    expect(a.cards[0]!.structure![0]).toMatchObject({ code: "sketch.missing-relation", check: "C1" });
    expect(a.wording.map((w) => w.key)).toEqual(["sketch:extra-child:core.ui"]);
    expect(deviationNudge({ outcome: "x", deviations: [] }, a.cards)).toMatch(/sketch:missing-relation:rel\.gate\.evidence/);

    const decl = DeviationDecl.parse({ what: "门不直接查证据，改走缓存", agreed: "门查证据", actual: "门查缓存", why: "快", worst: "缓存过期", back_cost: "半天", verify: { claim: "x", refs: ["check:C1"] }, covers: ["sketch:missing-relation:rel.gate.evidence"] });
    const b = attentionFor({ ...base, plan: { deviations: [decl], impact_paths: [] } });
    expect(b.cards).toHaveLength(1);
    // 智能体没写锚点时取差异图里的那个
    expect(b.cards[0]).toMatchObject({ type: "agent", explained: true, anchor: "m:core.gate", gix: [{ key: "sketch:missing-relation:rel.gate.evidence" }] });
    expect(b.cards[0]!.structure).toHaveLength(1);
  });

  it("结构偏离只提示：门通过时结论仍是「可以合」，偏离计进「和约定不一样」", () => {
    const sketch = { ...parseSketchCheck(SKETCH_JSON), evidence_id: "e1", check: "C1" };
    const att = attentionFor({ plan: { deviations: [], impact_paths: [] }, intentHistory: [], checksDiff: null, outside: [], sketch });
    const rs = releaseStateOf({
      status: "in_progress", mr: { iid: 5, state: "opened" },
      gate: { state: "pass", mr_iid: 5, head_sha: "a".repeat(40), judged_head_sha: "a".repeat(40), missing: [] },
      cards: att.cards, checks: [{ code: "C1", name: "架构检查", when: "pre_merge", state: "pass", head_run: null }], checksSummary: { passed: 1, total: 1 }, regressions: [],
      review: { state: "skipped", text: "免审", rounds: 0, findings: 0, open: 0 } as never, rejects: [], agent: "a", now: null, title: "t",
    });
    expect(rs).toMatchObject({ k: "ok", main: "可以合", can_merge: true });
    expect(rs.sub).toMatch(/1 处和约定不一样/);
    expect(structureSummary(sketch)).toMatchObject({ ok: false, open: 1, text: "结构有 1 处和约定的草图对不上（只提示，不拦合入）" });
    expect(structureSummary(parseSketchCheck("x")).text).toMatch(/草图核对没出结果.*不影响合不合/);
  });
});

describe("深链（契约 X5，W2 裁决 D1 / D2 / D4）", () => {
  const cfg = { url: "http://localhost:5720/", projects: { gix: "gix3" } };
  const back = "http://127.0.0.1:7331/ui/#/tasks/gix-10031";
  it("hash 路由、参数在 # 之后；任务号整段编码、sel 原样、sketch 整段编码、不带 v、带 back", () => {
    const u = archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#10031", head: "1b2c3d4000000000000000000000000000000000", base: "9ad323f000000000000000000000000000000000", modules: ["core.gate", "ui.release", "core.gate"], sel: "d:core.gate->ui.release", sketchRef: "gix#10031/plan/3", back });
    expect(u).toBe(
      "http://localhost:5720/#/p/gix3/t/gix%2310031?head=1b2c3d4000000000000000000000000000000000&base=9ad323f000000000000000000000000000000000&m=core.gate,ui.release&sel=d:core.gate-%3Eui.release&sketch=gix%2310031%2Fplan%2F3&from=gix&back=http%3A%2F%2F127.0.0.1%3A7331%2Fui%2F%23%2Ftasks%2Fgix-10031",
    );
    expect(u).not.toMatch(/[?&]v=/);
    // 架构台按 URL 的 hash 解析：# 之后的查询参数解得回原值
    const hash = new URL(u!).hash;
    const qs = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
    expect(hash.slice(0, hash.indexOf("?"))).toBe("#/p/gix3/t/gix%2310031");
    expect(qs.get("back")).toBe(back);
    expect(qs.get("sketch")).toBe("gix#10031/plan/3");
  });
  it("base 取不到就省略；back 不是 http(s) 就不带；根地址写成 …/# 也认", () => {
    expect(archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#1", head: "a" })).toBe("http://localhost:5720/#/p/gix3/t/gix%231?head=a&from=gix");
    expect(archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#1", head: "a", base: null, back: "javascript:alert(1)" })).toBe("http://localhost:5720/#/p/gix3/t/gix%231?head=a&from=gix");
    expect(archLinkOf({ ...cfg, url: "http://localhost:5720/#/" }, { projectKey: "gix", taskRef: "gix#1", head: "a" })).toBe("http://localhost:5720/#/p/gix3/t/gix%231?head=a&from=gix");
  });
  it("C-1 (a)：X7 接通前额外带 sketchYaml（编码后的草图原文），架构台解得回原文；拼上后超过 SKETCH_YAML_MAX_URL 就不拼", () => {
    const yaml = "sketch:\n  id: t-1\n  mount: core # 注释 & ?=#\n";
    const u = archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#1", head: "a", sketchRef: "gix#1/plan/2", sketchYaml: yaml, back })!;
    const hash = new URL(u).hash;
    const qs = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
    expect(qs.get("sketchYaml")).toBe(yaml);
    expect(qs.get("sketch")).toBe("gix#1/plan/2");
    expect(qs.get("back")).toBe(back);
    expect(SKETCH_YAML_MAX_URL).toBe(8000);
    const big = `sketch:\n${"  # 很长的草图\n".repeat(400)}`;
    const v = archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#1", head: "a", sketchRef: "gix#1/plan/2", sketchYaml: big, back })!;
    expect(v).not.toContain("sketchYaml=");
    expect(v.length).toBeLessThan(SKETCH_YAML_MAX_URL);
    expect(new URLSearchParams(new URL(v).hash.split("?")[1]).get("sketch")).toBe("gix#1/plan/2");
  });
  it("没配架构台、项目没对应、没有头提交：不出深链", () => {
    expect(archLinkOf(undefined, { projectKey: "gix", taskRef: "gix#1", head: "a" })).toBeNull();
    expect(archLinkOf(cfg, { projectKey: "other", taskRef: "x#1", head: "a" })).toBeNull();
    expect(archLinkOf(cfg, { projectKey: "gix", taskRef: "gix#1", head: null })).toBeNull();
  });
});

describe("W1 收尾：TAP 的 message、环境异常的说法", () => {
  it("parseTap 读契约 X3 §3.7 的 TAP：失败用例带 message（单引号 YAML 去引号、'' 还原）", () => {
    const tap = [
      "TAP version 13",
      "1..2",
      "# Subtest: 违反架构规矩",
      "    not ok 1 - 门的判定 → 页面：「核心」不可依赖「页面」",
      "      ---",
      "      message: '原则：它只做判定、不碰界面吗？（层「核心」的判定，''判定''不画界面）'",
      "      ...",
      "    1..1",
      "not ok 1 - 违反架构规矩",
      "# Subtest: 环",
      "    ok 1 - 没有新增的环",
      "    1..1",
      "ok 2 - 环",
    ].join("\n");
    const cs = parseTap(tap);
    const bad = cs.find((c) => c.status === "failed")!;
    expect(bad.name).toBe("违反架构规矩 > 门的判定 → 页面：「核心」不可依赖「页面」");
    expect(bad.failure!.message).toBe("原则：它只做判定、不碰界面吗？（层「核心」的判定，'判定'不画界面）");
  });

  it("环境异常单独一种说法：「C2 环境异常（GIX 那边的事）：<原因第一句>」，任务页「要你判断的」和门的一句话都用它", () => {
    const missing = [{ kind: "check", ref: "C2", state: "env_error", who: "gix", reason: "准备步骤退出码 2：ARCH_SOURCE_ROOT_GIX3=\"$PWD\" npm --prefix \"$ARCH_DESK\" run -s arch -- gate --preflight（缺环境变量 ARCH_DESK：架构台装在哪\n第二行）" }];
    expect(envErrorReason(missing, { code: "C2", state: "env_error" })).toBe("预检没过：缺环境变量 ARCH_DESK：架构台装在哪");
    expect(envErrorReason([{ kind: "check", ref: "C2", state: "env_error", reason: "前提不满足：缺环境变量 ARCH_DESK。别的" }], { code: "C2", state: "env_error" })).toBe("前提不满足：缺环境变量 ARCH_DESK");
    expect(envErrorReason([], { code: "C2", state: "missing" })).toBeUndefined();

    const checks = [{ code: "C2", name: "架构检查", when: "pre_merge", state: "env_error", head_run: null }];
    const gate = { state: "fail", mr_iid: 5, head_sha: "a".repeat(40), judged_head_sha: "a".repeat(40), missing };
    const rs = releaseStateOf({
      status: "in_progress", mr: { iid: 5, state: "opened" }, gate, cards: [], checks, checksSummary: { passed: 0, total: 1 }, regressions: [],
      review: { state: "skipped", text: "免审", rounds: 0, findings: 0, open: 0 } as never, rejects: [], agent: "a", now: null, title: "t",
    });
    expect(rs.headline).toMatch(/^不能合 · C2 环境异常（GIX 那边的事）：预检没过：缺环境变量 ARCH_DESK/);
    expect(rs.headline).not.toMatch(/在等 GIX 取到结果/);
    expect(rs.sub).toMatch(/C2 环境异常（GIX 那边的事）/);
    const tr = trustStateOf({ merged: false, checks, checksFact: { passed: 0, total: 1, tone: "bad" }, review: { state: "skipped", text: "免审", rounds: 0, findings: 0, open: 0 } as never, agent: "a", missing });
    const iss = tr.issues.find((x) => x.kind === "checks")!;
    expect(iss.text).toMatch(/C2 环境异常（GIX 那边的事）：预检没过/);
    expect(iss.text).not.toMatch(/没结果/);
    expect(iss.who).not.toMatch(/在等 GIX 取到结果/);
  });
});

/* ───────── 集成：开始档案存草图 → 执行机拿到草图与目标分支 → 证据存草图核对 → 放行门列结构偏离 + 深链 ───────── */

let env: TestEnv;
const GL = "web/h5player";
const ARCH_RUN = {
  setup: ['ARCH_SOURCE_ROOT_H5PLAYER="$PWD" npm --prefix "$ARCH_DESK" run -s arch -- gate --project h5player --base "$GIX_TARGET_REF" --schema 1 --preflight'],
  commands: [
    'mkdir -p .gix && if [ -n "$GIX_SKETCH" ]; then ARCH_SOURCE_ROOT_H5PLAYER="$PWD" npm --prefix "$ARCH_DESK" run -s arch -- sketch-check --project h5player --sketch "$GIX_SKETCH" --schema 1 --json > .gix/arch-sketch.json || true; fi',
    'ARCH_SOURCE_ROOT_H5PLAYER="$PWD" npm --prefix "$ARCH_DESK" run -s arch -- gate --project h5player --base "$GIX_TARGET_REF" --schema 1 --json --tap .gix/arch-gate.tap',
  ],
  requires: { bins: ["git", "npm"], env: ["ARCH_DESK"] },
  tap: ".gix/arch-gate.tap",
  sketch_check: ".gix/arch-sketch.json",
  timeout_sec: 600,
};
const SKETCH = "sketch:\n  id: task-h5player-51\n  mount: core\n  relations:\n    - id: rel.gate.evidence\n      from: core.gate\n      to: core.evidence\n";

beforeAll(async () => {
  env = await createTestEnv("release_structure");
  await seedProject(env);
  await env.db.query(`update project set local_repo_path = '/repo/h5player' where key = 'h5player'`);
});
afterAll(() => env?.cleanup());

describe("集成：结构偏离出现在放行门「和约定对照」、深链、执行机注入", () => {
  it("草图存进开始档案（不被 zod 剥掉）、执行机拿到 $GIX_SKETCH 与 $GIX_TARGET_REF，证据带草图核对 / 目标分支 / $ARCH_DESK 提交 / message，task_get 出结构偏离卡和深链", async () => {
    // zod：structure.sketch 留着；W3 起 modules 是对象（落点），旧的字符串写法不收
    expect(Intent.parse({ statements: [{ part: "goal", text: "g", source: { kind: "issue" } }], readiness: "ready", reason: "r", structure: { sketch: SKETCH } }).structure).toEqual({ sketch: SKETCH });
    expect(Intent.safeParse({ statements: [{ part: "goal", text: "g", source: { kind: "issue" } }], readiness: "ready", reason: "r", structure: { sketch: SKETCH, modules: ["x"] } }).success).toBe(false);

    seedIssue(env, 51, { title: "门查证据" });
    const A = agent("s51");
    await call(env, "task_open", { task: "#51" });
    await call(env, "task_claim", { task: "#51", sessionId: "s51" }, A);
    await call(env, "plan_submit", {
      task: "#51", phase: "start",
      intent: { statements: [{ part: "goal", text: "门直接向证据查询", source: { kind: "issue", ref: "#51" } }, { part: "done", text: "C1：架构检查通过", source: { kind: "issue", ref: "#51" } }], readiness: "ready", reason: "x", structure: { sketch: SKETCH } },
    }, A);
    const sd = await env.db.query(`select version, intent->'structure'->>'sketch' as s from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 51 and p.phase = 'start'`);
    expect(sd.rows[0].s).toBe(SKETCH);

    await call(env, "plan_submit", { task: "#51", body: "正文", impact_paths: ["src/**"], outcome: "门的判定改走缓存", explain_html: minimalExplainHtml({ summary: "x" }).replace('<div class="wrap">', '<div class="wrap"><g data-anchor="m:core.gate">门的判定</g>') }, A);
    const up = await call(env, "checks_upsert", { task: "#51", checks: [{ name: "架构检查", category: "architecture", criteria: { text: "不新增违规" }, run: ARCH_RUN }] }, A);
    const code = up.data.checks.find((c: { category: string }) => c.category === "architecture").code as string;

    const head = "b".repeat(40);
    env.deps.ports.gitlab.seedMr(GL, { iid: 510, sha: head, source_branch: "feat/51", target_branch: "release/1.0" });
    env.deps.ports.gitlab.seedMrChanges(GL, 510, ["src/gate.ts"]);
    await call(env, "round_report", { task: "#51", sessionId: "s51", done: "做完", mr_iid: 510, head_sha: head }, A);

    const R = env.deps.ports.runner;
    R.sketchCheckContent = SKETCH_JSON;
    R.targetSha = "c".repeat(40);
    R.envRefs = { ARCH_DESK: "d".repeat(40) };
    R.tapContent = "TAP version 13\n1..1\nnot ok 1 - 门的判定 → 页面\n  ---\n  message: '原则：只做判定'\n  ...\n";
    R.script((_c, phase) => (phase === "run" ? { exit_code: 0 } : { exit_code: 0 }));
    const run = await call(env, "check_run", { project: "h5player", task: "#51", check: code, wait_seconds: 30 }, A);
    expect(run.data.status).toBe("done");
    const req = R.calls.at(-1)!;
    // G-8：GitLab 项目注入 origin/<目标分支>；G7：草图原文交给 runner
    expect(req.targetRef).toBe("origin/release/1.0");
    expect(req.sketch).toBe(SKETCH);

    const ev = (await env.db.query(`select facts from evidence where id = $1`, [run.data.evidence_id])).rows[0].facts;
    expect(ev.sketch_check).toMatchObject({ kind: "arch.sketch-check", error: null, counts: { warning: 1 } });
    expect(ev).toMatchObject({ target_ref: "origin/release/1.0", target_sha: "c".repeat(40), env_refs: { ARCH_DESK: "d".repeat(40) }, head_source: { source: "gitlab" } });
    // G-3：失败用例带 message
    expect(ev.cases).toEqual([expect.objectContaining({ status: "failed", message: "原则：只做判定" })]);

    // 门：结构偏离不进缺项，只进偏离说明的提醒
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 510, auto_fetch: false }, A);
    expect(JSON.stringify(g.data.missing)).not.toMatch(/sketch/);
    const nudge = (g.data.attention ?? []).find((x: { kind: string }) => x.kind === "deviation_brief");
    expect(nudge?.text).toMatch(/sketch:missing-relation:rel\.gate\.evidence/);

    // 放行门：「和约定对照」里出现结构偏离卡（锚点指向差异图的模块）；深链按配置拼
    env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
    try {
      const v = (await call(env, "task_get", { task: "#51", detail: "full" }, HUMAN)).data;
      const card = v.brief.attention.cards.find((c: { structure?: unknown[] }) => c.structure);
      expect(card).toMatchObject({ type: "gix", group: "dev", anchor: "m:core.gate", what: "约定里「门的判定」要向「证据」查询，代码里没有这条交互" });
      expect(v.brief.structure).toMatchObject({ open: 1, check: code });
      // 卡上的建议是结构专用的说法：哪个模块、去架构台看图、不拦合入
      expect(card.advice).toMatch(/^「门的判定」.*和约定的草图不一样，点页头「在架构台里看 ↗」能看图；这只是提示，不拦合入/);
      // 第二轮 R2：第一次 checks_upsert 时 GIX 照抄开始档案追加一版拍基线，约定草图取最新那版（草图原文不变）
      const ver = (await env.db.query(`select max(version)::int as v from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 51 and p.phase = 'start'`)).rows[0].v;
      expect(ver).toBeGreaterThan(sd.rows[0].version);
      expect(v.brief.arch_link).toBe(
        `http://localhost:5720/#/p/h5p/t/h5player%2351?head=${head}&base=${"c".repeat(40)}&m=core.gate,core.evidence,core.ui&sel=m:core.gate&sketch=h5player%2351%2Fplan%2F${ver}&sketchYaml=${encodeURIComponent(SKETCH)}&from=gix&back=${encodeURIComponent(`${env.deps.config.reviewBaseUrl ?? env.deps.config.publicUrl}/ui/#/tasks/h5player-51`)}`,
      );
    } finally {
      delete env.deps.config.archDesk;
    }
    const v2 = (await call(env, "task_get", { task: "#51", detail: "full" }, HUMAN)).data;
    expect(v2.brief.arch_link).toBeNull();
  });
});

describe("融合 W4 补丁 C-1(a)：gate JSON 的 plannedUndescribed → 证据 → 放行门一条提示（fixture）", () => {
  it("执行机从 gate 的 stdout 取出约定内、描述待跟上的新依赖，存进 facts.arch_gate；task_get 的 brief 给「约定内的新连线，描述待跟上 N 条」，不进缺项", async () => {
    seedIssue(env, 54, { title: "门查缓存" });
    const A = agent("s54");
    await call(env, "task_open", { task: "#54" });
    await call(env, "task_claim", { task: "#54", sessionId: "s54" }, A);
    await call(env, "plan_submit", { task: "#54", phase: "start", intent: { statements: [{ part: "goal", text: "门查缓存", source: { kind: "issue", ref: "#54" } }, { part: "done", text: "C1：架构检查通过", source: { kind: "issue", ref: "#54" } }], readiness: "ready", reason: "x", structure: { sketch: SKETCH } } }, A);
    await call(env, "plan_submit", { task: "#54", body: "正文", impact_paths: ["src/**"], outcome: "门查缓存", explain_html: minimalExplainHtml({ summary: "x" }) }, A);
    const up = await call(env, "checks_upsert", { task: "#54", checks: [{ name: "架构检查", category: "architecture", criteria: { text: "不新增违规" }, run: ARCH_RUN }] }, A);
    const code = up.data.checks.find((c: { category: string }) => c.category === "architecture").code as string;
    const head = "9".repeat(40);
    env.deps.ports.gitlab.seedMr(GL, { iid: 540, sha: head, source_branch: "feat/54", target_branch: "release/1.0" });
    env.deps.ports.gitlab.seedMrChanges(GL, 540, ["src/gate.ts"]);
    await call(env, "round_report", { task: "#54", sessionId: "s54", done: "做完", mr_iid: 540, head_sha: head }, A);
    const R = env.deps.ports.runner;
    R.reset();
    const GATE = JSON.stringify({ schemaVersion: 1, kind: "arch.gate", project: "h5player", ok: true, plannedUndescribed: [{ key: "core.gate->core.evidence", from: { id: "core.gate", name: "门的判定" }, to: { id: "core.evidence", name: "证据" }, evidence: [], more: 0, principles: [], anchor: "d:core.gate->core.evidence" }, { from: "core.gate", to: "core.cache", relation: "rel.gate.cache" }, { from: 1 }] });
    R.script((cmd, phase) => (phase === "run" && cmd.includes("-- gate ") ? { exit_code: 0, stdout: GATE } : { exit_code: 0, stdout: "" }));
    const run = await call(env, "check_run", { project: "h5player", task: "#54", check: code, wait_seconds: 30 }, A);
    expect(run.data.status).toBe("done");
    const ev = (await env.db.query(`select facts, outcome from evidence where id = $1`, [run.data.evidence_id])).rows[0];
    expect(ev.outcome).toBe("pass");
    expect(ev.facts.arch_gate).toEqual({
      planned_undescribed: [
        { from: "core.gate", to: "core.evidence", from_name: "门的判定", to_name: "证据", key: "core.gate->core.evidence", anchor: "d:core.gate->core.evidence", relation: null },
        { from: "core.gate", to: "core.cache", from_name: "core.gate", to_name: "core.cache", key: null, anchor: null, relation: "rel.gate.cache" },
      ],
    });
    const v = (await call(env, "task_get", { task: "#54", detail: "full" }, HUMAN)).data;
    expect(v.brief.planned_undescribed).toMatchObject({ n: 2, text: "约定内的新连线，描述待跟上 2 条", check: code });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 540, auto_fetch: false }, A);
    expect(JSON.stringify(g.data.missing)).not.toMatch(/描述待跟上|plannedUndescribed/);
  });

  it("gate JSON 没有这个字段 → 空；不是 gate 的 JSON / 不是 JSON → 不认识（null）", async () => {
    const { parsePlannedUndescribed } = await import("../../src/ports/desk-contract.ts");
    expect(parsePlannedUndescribed(JSON.stringify({ schemaVersion: 1, kind: "arch.gate" }))).toEqual([]);
    expect(parsePlannedUndescribed(JSON.stringify({ kind: "arch.sketch-check" }))).toBeNull();
    expect(parsePlannedUndescribed("ok 1")).toBeNull();
  });
});

/* ───────── 融合 W3：约定外（C-3）与没有方案档案时的提醒（G-4） ───────── */

/** 架构台 sketch-check --sketch --base 多出的一类（W3 C-3）：代码里多了约定草图没写的模块连线 */
const UNPLANNED_JSON = JSON.stringify({
  schemaVersion: 1,
  kind: "arch.sketch-check",
  project: "h5player",
  sketch: { id: "task-h5player-52", mount: "core", file: "/tmp/x.yaml", sha1: "0".repeat(40) },
  against: { ref: "worktree", commit: "1".repeat(40) },
  parseIssues: [],
  deviations: [
    {
      key: "unplanned:core.gate>ui.release",
      code: "sketch.unplanned",
      severity: "warning",
      title: "代码里「门的判定」连到了「放行页」，约定的草图里没有这条",
      message: "head 新增依赖 core.gate -> ui.release，草图没有覆盖",
      target: { modules: [{ id: "core.gate", name: "门的判定" }, { id: "ui.release", name: "放行页" }] },
      anchor: "d:core.gate->ui.release",
      rules: ["X4"],
    },
  ],
  counts: { error: 0, warning: 1, info: 0 },
  consistent: false,
});

describe("约定外的连线（W3 C-3，fixture，不依赖架构台真跑）", () => {
  it("parse / classify：键 unplanned:<从>><到>、标签「约定外的连线」、约定那栏写「约定的草图里没有这条连线」", () => {
    const sc = { ...parseSketchCheck(UNPLANNED_JSON), evidence_id: "e2", check: "C1" };
    expect(sc.deviations[0]).toMatchObject({ key: "unplanned:core.gate>ui.release", code: "sketch.unplanned", severity: "warning", anchor: "d:core.gate->ui.release" });
    const [it0] = classifySketch(sc);
    expect(it0).toMatchObject({ key: "sketch:unplanned:core.gate>ui.release", cls: "substantive", label: "约定外的连线", agreed: "约定的草图里没有这条连线（「门的判定」→「放行页」）" });
    expect(COVER_RE.test("sketch:unplanned:core.gate>ui.release")).toBe(true);
    // 联调 54 G-4：「改成」写偏离的 message（代码实际做了什么），不照抄标题；没有 message 时退回标题
    expect(it0!.actual).toBe("head 新增依赖 core.gate -> ui.release，草图没有覆盖");
    const noMsg = classifySketch({ ...sc, deviations: sc.deviations.map((d) => ({ ...d, message: null })) });
    expect(noMsg[0]!.actual).toBe("代码里「门的判定」连到了「放行页」，约定的草图里没有这条");
  });

  it("放行门照常出结构偏离卡（只提示、不拦）；建议是专门的说法：要么补进约定，要么撤掉", () => {
    const sketch = { ...parseSketchCheck(UNPLANNED_JSON), evidence_id: "e2", check: "C1" };
    const a = attentionFor({ plan: { deviations: [], impact_paths: [] }, intentHistory: [], checksDiff: null, outside: [], sketch });
    expect(a.cards).toHaveLength(1);
    const card = a.cards[0]!;
    expect(card).toMatchObject({ type: "gix", group: "dev", explained: false, gix: [{ key: "sketch:unplanned:core.gate>ui.release" }] });
    expect(adviceOf(card, null, false, { archLink: true })).toBe(
      "代码里多了约定没写的连线（「门的判定」→「放行页」）：要么补进约定（回开始门），要么撤掉，点页头「在架构台里看 ↗」能看图；这只是提示，不拦合入。智能体没说为什么，建议追问",
    );
    expect(adviceOf({ ...card, explained: true }, null, false)).toMatch(/^代码里多了约定没写的连线.*要么补进约定（回开始门），要么撤掉；这只是提示，不拦合入。智能体说明了为什么/);
    // 和别的偏离混在一张卡上时，退回通用说法
    const mixed = { ...card, structure: [...card.structure!, { ...card.structure![0]!, code: "sketch.missing-relation" }] };
    expect(adviceOf(mixed, null, false)).toMatch(/和约定的草图不一样/);
    const rs = releaseStateOf({
      status: "in_progress", mr: { iid: 5, state: "opened" },
      gate: { state: "pass", mr_iid: 5, head_sha: "a".repeat(40), judged_head_sha: "a".repeat(40), missing: [] },
      cards: a.cards, checks: [{ code: "C1", name: "架构检查", when: "pre_merge", state: "pass", head_run: null }], checksSummary: { passed: 1, total: 1 }, regressions: [],
      review: { state: "skipped", text: "免审", rounds: 0, findings: 0, open: 0 } as never, rejects: [], agent: "a", now: null, title: "t",
    });
    expect(rs).toMatchObject({ k: "ok", can_merge: true });
  });

  it("G-3：测试桩图解按 scrollHeight 回报高度（不再写死 h:1），照样过 explain_lint", async () => {
    const h = minimalExplainHtml({ summary: "x" });
    expect(h).toContain("gix-height");
    expect(h).toContain("scrollHeight");
    expect(h).not.toContain("documentElement.scrollHeight");
    expect(h).not.toMatch(/h:1\b/);
    const { lintExplain } = await import("../../src/modules/explain/lint.ts");
    expect(lintExplain(h, { glossary: [] }).ok).toBe(true);
  });

  it("sketchNudge（G-4）：没有方案档案时也给一条「草图对不上 N 处」；info / 没核成 / 没结果不提醒", () => {
    expect(sketchNudge(parseSketchCheck(UNPLANNED_JSON))).toMatch(/^草图对不上 1 处（结构偏离，只提示，不挡门）：sketch:unplanned:core\.gate>ui\.release——还没交方案档案/);
    expect(sketchNudge(parseSketchCheck(SKETCH_JSON))).toMatch(/^草图对不上 1 处/);
    expect(sketchNudge(parseSketchCheck("x"))).toBeNull();
    expect(sketchNudge(null)).toBeNull();
    expect(sketchNudge({ error: null, deviations: [{ key: "a:b", severity: "info" }] })).toBeNull();
  });

  it("集成（G-4）：交方案档案之前判门，attention 里就有「草图对不上 1 处」；检查项命令带 --base \"$GIX_TARGET_REF\"", async () => {
    seedIssue(env, 52, { title: "门直接连放行页" });
    const A = agent("s52");
    await call(env, "task_open", { task: "#52" });
    await call(env, "task_claim", { task: "#52", sessionId: "s52" }, A);
    await call(env, "plan_submit", { task: "#52", phase: "start", intent: { statements: [{ part: "goal", text: "门的判定改走缓存", source: { kind: "issue", ref: "#52" } }], readiness: "ready", reason: "x", structure: { sketch: SKETCH } } }, A);
    const run = { ...ARCH_RUN, commands: [ARCH_RUN.commands[0]!.replace('--sketch "$GIX_SKETCH"', '--sketch "$GIX_SKETCH" --base "$GIX_TARGET_REF"'), ARCH_RUN.commands[1]!] };
    const up = await call(env, "checks_upsert", { task: "#52", checks: [{ name: "架构检查", category: "architecture", criteria: { text: "不新增违规" }, run }] }, A);
    const code = up.data.checks.find((c: { category: string }) => c.category === "architecture").code as string;
    const head = "e".repeat(40);
    env.deps.ports.gitlab.seedMr(GL, { iid: 520, sha: head, source_branch: "feat/52", target_branch: "main" });
    env.deps.ports.gitlab.seedMrChanges(GL, 520, ["src/gate.ts"]);
    await call(env, "round_report", { task: "#52", sessionId: "s52", done: "做完", mr_iid: 520, head_sha: head }, A);
    const R = env.deps.ports.runner;
    R.sketchCheckContent = UNPLANNED_JSON;
    R.script(() => ({ exit_code: 0 }));
    await call(env, "check_run", { project: "h5player", task: "#52", check: code, wait_seconds: 30 }, A);
    expect(R.calls.at(-1)!.spec.commands[0]).toContain('--base "$GIX_TARGET_REF"');
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 520, auto_fetch: false }, A);
    expect(JSON.stringify(g.data.missing)).not.toMatch(/sketch/);
    const nudge = (g.data.attention ?? []).find((x: { kind: string }) => x.kind === "deviation_brief");
    expect(nudge?.text).toMatch(/^草图对不上 1 处（结构偏离，只提示，不挡门）：sketch:unplanned:core\.gate>ui\.release/);
  });
});
