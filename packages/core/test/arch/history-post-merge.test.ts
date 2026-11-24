import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { archiveMessage, awaitPostMerge, designsReadyToArchive, parseStale, postMergeCheck } from "../../src/modules/arch/post-merge.ts";
import { designNameOf } from "../../src/modules/arch/desk-contract.ts";
import { pathMatches } from "../../src/modules/arch/history.ts";
import type { ArchStaleRequest } from "../../src/ports/arch.ts";
import { call, raw, HUMAN, agent, seedIssue } from "../w1/helpers.ts";

/**
 * 融合 W4：R2 履历（X7）、约定草图（X5 sketch 引用）、G11 合入后自建任务（X10）。
 */

let env: TestEnv;
let projectId = "";
const A = agent("sess-h");
const ARCH = agent("arch-desk");
const GL = "web/h5player";
const sha = (c: string) => c.repeat(40);

const SKETCH = ["sketch:", "  id: task-h5player-61", "  mount: core", "  modules:", "    - id: core.cache", "      name: 证据缓存", ""].join("\n");

beforeAll(async () => {
  env = await createTestEnv("arch_history");
  const p = await runWrite(env.db, { kind: "system", id: "t" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL, local_repo_path: "/repo/h5player" }));
  projectId = p.id;
  env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
});
afterAll(() => env.cleanup());

async function taskWithMr(iid: number, mr: number, o: { state: "merged" | "opened" | "closed"; files: string[]; title?: string; mergedAt?: string }) {
  seedIssue(env, iid, { title: o.title ?? `任务 ${iid}` });
  await call(env, "task_open", { task: `#${iid}` });
  const t = (await env.db.query("select id from task where issue_iid = $1", [iid])).rows[0].id as string;
  await env.db.query("insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha, state, merged_at, updated_at) values ($1,$2,$3,'b',$4,$5,$6,$7)", [
    projectId, mr, t, sha(String(mr % 10)), o.state, o.mergedAt ?? null, o.mergedAt ?? "2026-11-10T00:00:00Z",
  ]);
  env.deps.ports.gitlab.seedMr(GL, { iid: mr, sha: sha(String(mr % 10)), state: o.state });
  env.deps.ports.gitlab.seedMrChanges(GL, mr, o.files);
  return t;
}

describe("R2 履历 / 约定草图", () => {
  it("按合入请求实际改到的文件查任务：约定摘要、偏离数、动了哪里；states / since / limit / truncated", async () => {
    // #61：有开工约定（确认过）和约定草图、方案档案里说明了偏离和动了哪里
    const t61 = await taskWithMr(61, 101, { state: "merged", files: ["src/gate/service.ts", "README.md"], title: "门查证据先走缓存", mergedAt: "2026-11-20T08:00:00Z" });
    await call(env, "task_claim", { task: "#61", sessionId: "sess-h" }, A);
    const s = await call(env, "plan_submit", {
      task: "#61", phase: "start",
      intent: {
        statements: [
          { part: "now", text: "门每次都现查证据", source: { kind: "issue", ref: "#61" } },
          { part: "goal", text: "门先查缓存", source: { kind: "issue", ref: "#61" } },
          { part: "done", text: "C1：命中缓存时不再现查", source: { kind: "issue", ref: "#61" } },
        ],
        readiness: "needs_alignment", reason: "要加模块", cost: { size: "约 1 天", hard: [] },
        structure: { modules: [{ id: "core.cache", name: "证据缓存", change: "add" }], links: [], sketch: SKETCH },
      },
    }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "ui" }, HUMAN);
    const startV = (await env.db.query("select max(version)::int as v from plan_doc where task_id = $1 and phase = 'start'", [t61])).rows[0].v as number;
    await env.db.query(
      `insert into plan_doc(task_id, version, phase, body, impact_paths, rejected, ask_codes, created_by, deviations, areas)
       values ($1, $2, 'plan', '方案', '{}', '[]', '{}', 'test', $3, $4)`,
      [t61, startV + 1,
        JSON.stringify([{ what: "缓存放在门里", agreed: "新模块", actual: "门里", why: "少一层", covers: ["sketch:missing-module:core.cache"] }, { what: "措辞", agreed: "a", actual: "b", why: "c", class: "wording" }]),
        JSON.stringify([{ name: "门的判定", paths: ["src/gate/**"], anchor: "m:core.gate" }, { name: "说明", paths: ["README.md"] }])],
    );
    // #62：开着、改到同一目录；#63：关了；#64：改别处
    await taskWithMr(62, 102, { state: "opened", files: ["src/gate/cache.ts"] });
    await taskWithMr(63, 103, { state: "closed", files: ["src/gate/old.ts"] });
    await env.db.query("update task set status = 'dropped' where issue_iid = 63");
    await taskWithMr(64, 104, { state: "merged", files: ["src/ui/x.ts"], mergedAt: "2026-11-21T00:00:00Z" });

    const h = await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/gate"] }, ARCH);
    expect(h.data).toMatchObject({ schemaVersion: 1, kind: "arch.history", truncated: false, unavailable: 0 });
    expect(h.data.tasks.map((x: { task: string }) => x.task)).toEqual(["h5player#61", "h5player#62"]);
    const e = h.data.tasks[0];
    expect(e).toMatchObject({
      title: "门查证据先走缓存", state: "merged", mergedAt: "2026-11-20T08:00:00.000Z",
      mr: { iid: 101, url: null, head: sha("1") }, matched: ["src/gate/service.ts"],
      contract: { goal: "门先查缓存", done: ["C1：命中缓存时不再现查"], items: 4 }, // 3 条 + 结构条文 a1（新增模块）
      deviations: { count: 1, structural: 0 },
      areas: [{ name: "门的判定", anchor: "m:core.gate" }, { name: "说明" }],
      url: "http://127.0.0.1:7331/ui/#/tasks/h5player-61",
    });
    // E-8：每条带 created_via
    expect(h.data.tasks.map((x: { created_via: string }) => x.created_via)).toEqual(["open", "open"]);
    expect(h.data.tasks[1]).toMatchObject({ task: "h5player#62", state: "open", matched: ["src/gate/cache.ts"], contract: { goal: null, done: [], items: 0 } });

    // glob、states、since、limit
    const all = await call(env, "task_history_by_paths", { repo: "h5player", paths: "src/**/*.ts,README.md", states: "merged,open,closed" }, ARCH);
    expect(all.data.tasks.map((x: { task: string }) => x.task).sort()).toEqual(["h5player#61", "h5player#62", "h5player#63", "h5player#64"]);
    expect((await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/**"], states: ["merged"], since: "2026-11-20T12:00:00Z" }, ARCH)).data.tasks.map((x: { task: string }) => x.task)).toEqual(["h5player#64"]);
    const lim = await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/**"], states: ["merged", "open", "closed"], limit: 2 }, ARCH);
    expect(lim.data).toMatchObject({ truncated: true });
    expect(lim.data.tasks).toHaveLength(2);
    // 文件清单缓存：托管端读不到了也照用（同头提交）
    env.deps.ports.gitlab.seedMrChanges(GL, 101, []);
    expect((await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/gate/service.ts"] }, ARCH)).data.tasks.map((x: { task: string }) => x.task)).toEqual(["h5player#61"]);
    // 入参错误、版本
    expect(await raw(env, "task_history_by_paths", { project: "h5player", paths: [] }, ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "task_history_by_paths", { project: "h5player", paths: ["a"], states: ["nope"] }, ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "task_history_by_paths", { project: "h5player", paths: ["a"], schemaVersion: 3 }, ARCH)).toMatchObject({ ok: false, code: "unsupported_version" });

    // 约定草图：<任务号>/plan/<版本>
    const sk = await call(env, "arch_sketch_get", { ref: `h5player#61/plan/${startV}` }, ARCH);
    expect(sk.data).toEqual({ schemaVersion: 1, kind: "arch.sketch", ref: `h5player#61/plan/${startV}`, task: "h5player#61", version: startV, yaml: SKETCH });
    expect(await raw(env, "arch_sketch_get", { ref: "h5player#61/plan/99" }, ARCH)).toMatchObject({ ok: false, code: "not_found" });
    expect(await raw(env, "arch_sketch_get", { ref: "h5player#999/plan/1" }, ARCH)).toMatchObject({ ok: false, code: "not_found" });
    expect(await raw(env, "arch_sketch_get", { ref: "nonsense" }, ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    // D-3：版本在、没有草图 → yaml: null（不是 not_found）
    await call(env, "plan_submit", { task: "#61", phase: "start", intent: { statements: [{ part: "goal", text: "门查证据先走缓存", source: { kind: "issue", ref: "#61" } }], readiness: "ready", reason: "去掉草图" } }, A);
    const noSk = (await env.db.query("select max(version)::int as v from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 61 and p.phase = 'start'")).rows[0].v as number;
    expect(noSk).toBeGreaterThan(startV);
    expect((await call(env, "arch_sketch_get", { ref: `h5player#61/plan/${noSk}` }, ARCH)).data).toMatchObject({ version: noSk, yaml: null });
  });

  it("路径匹配：glob 照 areas.paths；不是 glob 的路径也当目录前缀", () => {
    expect(pathMatches("src/gate/**", "src/gate/a/b.ts")).toBe(true);
    expect(pathMatches("src/gate", "src/gate/a.ts")).toBe(true);
    expect(pathMatches("src/gate/", "src/gate/a.ts")).toBe(true);
    expect(pathMatches("src/ga", "src/gate/a.ts")).toBe(false);
    expect(pathMatches("src/gate/a.ts", "src/gate/a.ts")).toBe(true);
  });
});

describe("G11 合入后自建任务", () => {
  const staleWith = (count: number) => (req: ArchStaleRequest) => ({
    step: { command: "arch stale", exit_code: 0, timed_out: false, spawn_error: null, duration_ms: 1, stdout: "", stderr: "" },
    json: {
      schemaVersion: 1, kind: "arch.stale", project: req.archProject, base: req.base, head: req.head, count,
      modules: count ? [{ id: "core.gate", name: "门的判定", reasons: ["explainer"], explainers: ["model/h5p/explainers/gate.html"], paths: ["src/gate/service.ts"] }, { id: "ui.release", name: "放行门页面", reasons: ["description", "explainer"], explainers: [], paths: ["src/ui/x.ts"] }].slice(0, count) : [],
    },
    arch_desk_commit: sha("d"),
    env_error: null,
  });

  it("合入事件（对账发现 GitLab 合入）→ 执行机跑 arch stale；有过期就以 agent: 录线索、不出卡建 issue 和任务（created_via = post_merge）", async () => {
    env.deps.ports.arch.staleResult = staleWith(2);
    const t = await taskWithMr(70, 170, { state: "opened", files: ["src/gate/service.ts"] });
    env.deps.ports.gitlab.seedMr(GL, { iid: 170, sha: sha("7"), state: "merged", merge_commit_sha: sha("8"), merged_at: "2026-11-24T00:00:00Z" });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    await awaitPostMerge();
    const st = env.deps.ports.arch.staled;
    expect(st.at(-1)).toEqual({ archProject: "h5p", repoPath: "/repo/h5player", base: `${sha("8")}^1`, head: sha("8") });
    const row = (await env.db.query("select * from post_merge_check where mr_iid = 170")).rows[0];
    expect(row).toMatchObject({ status: "created", task_id: t, arch_project: "h5p", head: sha("8") });
    const nt = (await env.db.query("select * from task where id = $1", [row.new_task_id])).rows[0];
    expect(nt).toMatchObject({ created_via: "post_merge", created_by: "agent:gix-post-merge", status: "open", kind: "requirement" });
    expect(nt.title).toBe("说明书过期：门的判定、放行门页面（!170 合入后）");
    expect(nt.scope.do).toEqual(["更新「门的判定」的讲解（model/h5p/explainers/gate.html）", "更新「放行门页面」的描述和讲解"]);
    const lead = (await env.db.query("select * from lead where id = $1", [row.lead_id])).rows[0];
    expect(lead).toMatchObject({ source_type: "post_merge", source_ref: `h5player!170@${sha("8")}`, decided: true, status: "merged", recorder: "agent:gix-post-merge" });
    expect(lead.text).toContain("「门的判定」的讲解落后于代码（改到：src/gate/service.ts）");
    // 新建了 issue；任务是智能体自建，进「等你」的「智能体自建」组
    expect(nt.issue_iid).toBeTruthy();
    const w = await call(env, "waiting_list", {}, HUMAN);
    const self = w.data.groups.find((g: { id: string }) => g.id === "self");
    expect(self.items.map((x: { task: string }) => x.task)).toContain(`h5player#${nt.issue_iid}`);
    // 角标把合入后检查建的说明书任务算进去
    expect((await call(env, "arch_pending", { archProject: "h5p" }, ARCH)).data.breakdown.tasks).toBe(1);
  });

  it("联调 64 G-3：合入后自建、还没开合入请求的任务也进履历——按合入后检查判过期的模块改到的源码路径算，mr 为 null", async () => {
    const h = await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/ui"] }, ARCH);
    const pm = h.data.tasks.find((x: { created_via: string }) => x.created_via === "post_merge");
    expect(pm).toMatchObject({ state: "open", mr: null, mergedAt: null, matched: ["src/ui/x.ts"], deviations: { count: 0, structural: 0 } });
    expect(pm.title).toBe("说明书过期：门的判定、放行门页面（!170 合入后）");
    // 路径不沾边的不出；只要 merged 的也不出
    expect((await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/other"] }, ARCH)).data.tasks).toEqual([]);
    expect((await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/ui"], states: ["merged"] }, ARCH)).data.tasks.some((x: { created_via: string }) => x.created_via === "post_merge")).toBe(false);
    // 联调 64 收尾复走 G-11：凭描述提交收尾（done）后算 merged，缺省 states 里仍看得到；mr 仍是 null
    await env.db.query("update task set status = 'done' where created_via = 'post_merge'");
    const after = (await call(env, "task_history_by_paths", { project: "h5player", paths: ["src/ui"] }, ARCH)).data.tasks.find((x: { created_via: string }) => x.created_via === "post_merge");
    expect(after).toMatchObject({ state: "merged", mr: null });
  });

  it("同一个合入只判一次、只建一次（再来一次 / 并发）", async () => {
    const n0 = (await env.db.query("select count(*)::int as n from task where created_via = 'post_merge'")).rows[0].n;
    const calls0 = env.deps.ports.arch.staled.length;
    const ev = { projectId, mrIid: 170, taskId: null, base: "a", head: "b" };
    await Promise.all([postMergeCheck(env.deps, ev), postMergeCheck(env.deps, ev)]);
    expect(env.deps.ports.arch.staled.length).toBe(calls0);
    // 新合入，两路并发进来：只跑一次 stale、只建一个任务
    const ev2 = { projectId, mrIid: 171, taskId: null, base: sha("1"), head: sha("2") };
    await Promise.all([postMergeCheck(env.deps, ev2), postMergeCheck(env.deps, ev2)]);
    expect(env.deps.ports.arch.staled.length).toBe(calls0 + 1);
    expect((await env.db.query("select count(*)::int as n from task where created_via = 'post_merge'")).rows[0].n).toBe(n0 + 1);
    expect((await env.db.query("select count(*)::int as n from post_merge_check where mr_iid = 171")).rows[0].n).toBe(1);
  });

  it("没过期 → clean 不建；没判成（退出码 2 / 环境异常 / 版本不对）→ failed 不建；没对应架构台项目 → 什么也不记", async () => {
    const n0 = (await env.db.query("select count(*)::int as n from task")).rows[0].n;
    env.deps.ports.arch.staleResult = staleWith(0);
    await postMergeCheck(env.deps, { projectId, mrIid: 180, taskId: null, base: "a", head: "b" });
    env.deps.ports.arch.staleResult = (r) => ({ ...staleWith(1)(r), step: { ...staleWith(1)(r).step, exit_code: 2, stderr: "base 取不到" }, json: null });
    await postMergeCheck(env.deps, { projectId, mrIid: 181, taskId: null, base: "a", head: "b" });
    env.deps.ports.arch.staleResult = (r) => ({ ...staleWith(1)(r), env_error: "执行机环境没有 ARCH_DESK" });
    await postMergeCheck(env.deps, { projectId, mrIid: 182, taskId: null, base: "a", head: "b" });
    env.deps.ports.arch.staleResult = (r) => ({ ...staleWith(1)(r), json: { schemaVersion: 2, kind: "arch.stale", count: 1, modules: [] } });
    await postMergeCheck(env.deps, { projectId, mrIid: 183, taskId: null, base: "a", head: "b" });
    const rows = (await env.db.query("select mr_iid, status, note from post_merge_check where mr_iid between 180 and 183 order by mr_iid")).rows;
    expect(rows.map((r: { status: string }) => r.status)).toEqual(["clean", "failed", "failed", "failed"]);
    expect(rows[1].note).toContain("退出码 2");
    expect(rows[2].note).toContain("ARCH_DESK");
    expect(rows[3].note).toContain("只认 1");
    expect((await env.db.query("select count(*)::int as n from task")).rows[0].n).toBe(n0);
    // 项目没对应架构台项目
    const saved = env.deps.config.archDesk;
    env.deps.config.archDesk = { url: "http://localhost:5720", projects: {} };
    await postMergeCheck(env.deps, { projectId, mrIid: 190, taskId: null, base: "a", head: "b" });
    env.deps.config.archDesk = saved;
    expect((await env.db.query("select count(*)::int as n from post_merge_check where mr_iid = 190")).rows[0].n).toBe(0);
  });

  it("读 arch stale 的 JSON：只认 schemaVersion 1；error 当没判成；count 缺了按模块数", () => {
    expect(parseStale(null)).toEqual({ error: "arch stale 没有输出 JSON" });
    expect(parseStale({ schemaVersion: 1, kind: "arch.stale", error: { code: "base", message: "x" } })).toMatchObject({ error: expect.stringContaining("没判成") });
    expect(parseStale({ schemaVersion: 1, modules: [{ id: "a", reasons: ["explainer"] }, { name: "缺 id" }] })).toEqual({ count: 1, modules: [{ id: "a", name: "a", reasons: ["explainer"], explainers: [], paths: [] }], base: null, head: null });
  });
});

describe("C-8 合入后尝试归档（X10，59 号裁决）", () => {
  const lead = (rid: string, design: string) =>
    call(env, "arch_lead_record", { schemaVersion: 1, request_id: rid, type: "design", project: "h5player", title: rid, text: "按设计拆任务", source: { archProject: "h5p", design } }, ARCH);
  const mergeInto = async (leadCode: string, iid: number) =>
    env.deps.db.query("update lead set status = 'merged', merged_into = (select id from task where issue_iid = $2) where code = $1", [leadCode, iid]);

  it("设计名：去掉 @<版本>；intent: 开头的不是设计", () => {
    expect(designNameOf("player-v2@3")).toBe("player-v2");
    expect(designNameOf("player-v2@sketch")).toBe("player-v2");
    expect(designNameOf("player-v2")).toBe("player-v2");
    expect(designNameOf("intent:sk-1")).toBeNull();
    expect(designNameOf("")).toBeNull();
    expect(archiveMessage("h5player", 9, "player-v2", ["h5player#81"])).toContain("GIX-Design: player-v2\nGIX-Task: h5player#81\nGIX-MR: h5player!9");
  });

  it("R3 拆出的任务都合入了才归档；归档成功的不再跑；三关不过只记录，下次合入再试；撤回的线索不算；还有没立项 / 没合入的不归档", async () => {
    env.deps.ports.arch.staleResult = (req: ArchStaleRequest) => ({ step: { command: "stale", exit_code: 0, timed_out: false, spawn_error: null, duration_ms: 1, stdout: "", stderr: "" }, json: { schemaVersion: 1, kind: "arch.stale", project: req.archProject, count: 0, modules: [] }, arch_desk_commit: null, env_error: null });
    // 设计 player-v2：两条线索 → #81（合入）、#82（还开着）；一条撤回的
    const l1 = (await lead("h5p:design:pv2-a", "player-v2@3")).data.lead;
    const l2 = (await lead("h5p:design:pv2-b", "player-v2@3")).data.lead;
    const l3 = (await lead("h5p:design:pv2-c", "player-v2@3")).data.lead;
    await env.db.query("update lead set status = 'withdrawn' where code = $1", [l3]);
    await taskWithMr(81, 281, { state: "merged", files: ["a"], mergedAt: "2026-11-24T01:00:00Z" });
    await taskWithMr(82, 282, { state: "opened", files: ["b"] });
    await mergeInto(l1, 81);
    await mergeInto(l2, 82);
    // 设计 cache-v1：一条线索还没立项；intent: 的不算设计
    await lead("h5p:design:cache-a", "cache-v1@1");
    const l5 = (await lead("h5p:intent:x", "intent:sk-9")).data.lead;
    await taskWithMr(85, 285, { state: "merged", files: ["c"], mergedAt: "2026-11-24T01:00:00Z" });
    await mergeInto(l5, 85);
    expect(await designsReadyToArchive(env.db, projectId, "h5p")).toEqual([]);

    const ar = env.deps.ports.arch.archived;
    await postMergeCheck(env.deps, { projectId, mrIid: 290, taskId: null, base: sha("1"), head: sha("2") });
    expect(ar).toHaveLength(0);

    // #82 合入 → player-v2 齐了；第一次三关不过 → 只记录
    await env.db.query("update task_mr set state = 'merged', merged_at = now() where mr_iid = 282");
    expect(await designsReadyToArchive(env.db, projectId, "h5p")).toEqual([{ design: "player-v2", tasks: ["h5player#81", "h5player#82"] }]);
    env.deps.ports.arch.archiveResult = (rq) => ({ commands: [`npm run arch -- sketch archive ${rq.design} --project ${rq.archProject}`], steps: [], repo: "d", branch: "fusion/main", commit: null, exit: 1, files: [], error: { code: "command", message: "三关没过：描述还没跟上" } });
    await postMergeCheck(env.deps, { projectId, mrIid: 291, taskId: null, base: sha("2"), head: sha("3") });
    expect(ar).toHaveLength(1);
    expect(ar[0]).toMatchObject({ archProject: "h5p", design: "player-v2", sourceRoot: "/repo/h5player" });
    expect(ar[0]!.message).toContain("GIX-MR: h5player!291");
    let row = (await env.db.query("select * from arch_design_archive where design = 'player-v2'")).rows[0];
    expect(row).toMatchObject({ status: "failed", attempts: 1, last_mr_iid: 291, arch_project: "h5p" });
    expect(row.note).toContain("三关没过：描述还没跟上");
    // 同一合入再来：不重复试
    await postMergeCheck(env.deps, { projectId, mrIid: 291, taskId: null, base: sha("2"), head: sha("3") });
    expect(ar).toHaveLength(1);

    // 下一次合入再试 → 成功
    env.deps.ports.arch.archiveResult = (rq) => ({ commands: [], steps: [], repo: "d", branch: "fusion/main", commit: "c".repeat(40), exit: 0, files: [`model/${rq.archProject}/designs/${rq.design}/design.yaml`], error: null });
    await postMergeCheck(env.deps, { projectId, mrIid: 292, taskId: null, base: sha("3"), head: sha("4") });
    expect(ar).toHaveLength(2);
    row = (await env.db.query("select * from arch_design_archive where design = 'player-v2'")).rows[0];
    expect(row).toMatchObject({ status: "archived", attempts: 2, last_mr_iid: 292, commit_sha: "c".repeat(40), note: null });
    // 归档成功的不再跑
    await postMergeCheck(env.deps, { projectId, mrIid: 293, taskId: null, base: sha("4"), head: sha("5") });
    expect(ar).toHaveLength(2);
    const ev = await env.db.query("select payload from event where action = 'arch.design_archive' order by id");
    expect(ev.rows.map((r: { payload: { ok: boolean } }) => r.payload.ok)).toEqual([false, true]);
  });
});
