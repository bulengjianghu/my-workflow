import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { publishGate } from "../../src/modules/gate/gitlab.ts";
import { getProject } from "../../src/repo/project.ts";
import type { GlCommitStatusInput } from "../../src/ports/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { GL_PATH, seedTask, sha, TEST_REF } from "../w2/seed.ts";

/**
 * Codex 审核第 4 轮（合入门发布 / 归属）：
 * I2 同一 MR + 头提交的门判发布串行，较早的绿判不在较新的红判之后写回 GitLab；
 * I3 GitLab 全不通 + 已锁测试指纹 → 门判照样落库、返回 pipeline env_error；
 * I4 没登记执行命令的人工检查项缺证据 → who=human，只有它缺时 next.waiting_on=human。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r4_gate_publish");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());
afterEach(() => env.deps.ports.gitlab.failures.clear());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, mrIid: number, head: string, o: { tick?: boolean } = { tick: true }) {
  const S = `sess-r4-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }] }, agent(S));
  gl().seedMr(GL, { iid: mrIid, sha: head });
  gl().seedMrChanges(GL, mrIid, ["src/a.ts"]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: mrIid, head_sha: head }, agent(S));
  if (o.tick) await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  return S;
}

const gatePl = (id: number, at: string, status: string, job: string) =>
  gl().seedPipeline(GL, { id, sha: at, ref: "feat", status, web_url: `https://gitlab.fake/p/${id}`, created_at: "2026-11-18T00:00:00Z", source: "push" }, [
    { id: id * 100, name: "unit", stage: "test", status: job, pipeline_id: id, sha: at, web_url: "", finished_at: null, allow_failure: false },
  ]);

describe("I2：同一 MR + 头提交的门判发布串行，只发布最新判定", () => {
  it("早判（绿）卡在写提交状态时晚判（红）落库并排队；早判恢复后跳过备注（superseded），晚判随后写 failed——GitLab 最终是红", async () => {
    const head = sha("a");
    await setup(701, 701, head);
    gatePl(7011, head, "success", "success");
    const fake = gl();
    const orig = fake.setCommitStatus.bind(fake);
    const finals: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let stuck = false;
    let reached!: () => void;
    const reachedP = new Promise<void>((r) => (reached = r));
    fake.setCommitStatus = async (path: string, s: string, st: GlCommitStatusInput) => {
      if (st.state !== "pending") {
        if (st.state === "success" && !stuck) {
          stuck = true;
          reached();
          await held;
        }
        finals.push(st.state);
      }
      return orig(path, s, st);
    };
    try {
      tick();
      const early = call(env, "gate_check", { project: P, mr_iid: 701, auto_fetch: false });
      await reachedP;
      // 早判已落库（绿）、正卡在写 success；此时流水线变红，再判一次
      gatePl(7012, head, "failed", "failed");
      tick();
      const late = call(env, "gate_check", { project: P, mr_iid: 701, auto_fetch: false });
      // 等晚判落库（它随后在发布锁上排队，等早判发完）
      for (let k = 0; k < 200; k++) {
        const n = (await env.db.query(`select count(*)::int as n from gate_decision where mr_iid = 701 and head_sha = $1`, [head])).rows[0].n;
        if (n >= 2) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(finals).toEqual([]);
      release();
      const [e, l] = await Promise.all([early, late]);
      expect(e.data.result).toBe("pass");
      expect(l.data.result).toBe("fail");
      // 绿先写、红后写：较早的绿判不会在较新的红判之后写回
      expect(finals).toEqual(["success", "failed"]);
      expect(fake.statusesOf(GL, head)).toEqual([expect.objectContaining({ name: "gix/gate", state: "failed" })]);
      // 早判发现被取代：备注不写，回执标 superseded
      expect(e.data.gitlab.superseded).toEqual({ by: l.data.gate_decision_id, at: "before_note" });
      expect(e.data.gitlab.note).toMatchObject({ ok: false, skipped: true });
      expect(e.data.superseded_by).toBe(l.data.gate_decision_id);
      expect(e.next.text).toMatch(/已有更新的门判/);
      expect(l.data.gitlab.superseded).toBeUndefined();
      expect(l.data.gitlab.status.ok).toBe(true);
      const notes = await fake.listMrNotes(GL, 701);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.body).toMatch(/还不能合/);
      const ev = (await env.db.query(`select action from event where subject_type = 'gate_decision' and subject_id = $1 and action like 'gate.gitlab%'`, [e.data.gate_decision_id])).rows;
      expect(ev.map((x) => x.action)).toEqual(["gate.gitlab_superseded"]);
    } finally {
      fake.setCommitStatus = orig;
    }
  });

  it("拿到发布锁时已有更新的门判 → 状态和备注都不发（before_status）", async () => {
    const head = sha("b");
    await setup(702, 702, head);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 702, auto_fetch: false });
    expect(g.data.result).toBe("pass");
    tick();
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 702, auto_fetch: false });
    const project = await getProject(env.db, P);
    const before = gl().calls.length;
    const sync = await publishGate(env.deps, project, { taskId: g.data.gate_decision_id, decisionId: g.data.gate_decision_id, mrIid: 702, head, pass: true, version: "x", missing: [], url: "http://x" });
    expect(sync.superseded).toEqual({ by: g2.data.gate_decision_id, at: "before_status" });
    expect(sync.status).toMatchObject({ ok: false, skipped: true });
    expect(gl().calls.slice(before).filter((c) => ["setCommitStatus", "addMrNote", "updateMrNote"].includes(c.method))).toEqual([]);
  });
});

describe("I3：GitLab 全不通 + 已锁测试指纹，门判照样落库并返回约定缺项", () => {
  const REPO = "/repo/h5player-r4";
  const CF = "被 Cloudflare 拦截（403，环境异常）：切到内网 / 公司出口后再取";
  const DOWN = ["getMr", "getMrChanges", "getMrDiffStat", "setCommitStatus", "addMrNote", "updateMrNote", "listMrNotes", "getIssue", "addIssueNote", "updateIssueNote", "listPipelines", "listPipelineJobs", "getJob", "getFileMeta"];

  it("头提交走回退记录 → 不去远端重算指纹（只提示）；落下 pipeline env_error / gix；门判入库", async () => {
    const s = await seedTask(env, { task: "B-401", mrIid: 801, checks: [{ code: "C1", category: "unit", criteria: { text: "单测", tests: [TEST_REF] } }] });
    await env.db.query(`update "check" set test_fingerprint = 'locked-fp' where id = $1`, [s.checks.C1]);
    await env.db.query(`update project set local_repo_path = $2 where id = $1`, [s.projectId, REPO]);
    await env.db.query(`update task_mr set head_sha = $3, state = 'opened' where project_id = $1 and mr_iid = $2`, [s.projectId, 801, sha("4")]);
    env.deps.ports.gitLocal.repo(REPO).refs.set(sha("4"), sha("4"));
    env.deps.ports.gitLocal.repo(REPO).changed.set(`origin/main..${sha("4")}`, ["src/a.ts"]);
    DOWN.forEach((m) => gl().failures.set(m, CF));
    const metaBefore = gl().calls.filter((c) => c.method === "getFileMeta").length;
    tick();
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 801, auto_fetch: false });
    expect(g.data.head_source).toMatchObject({ source: "gix_record" });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix" }), expect.objectContaining({ kind: "check", ref: "C1" })]));
    expect(g.data.attention).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "test_fingerprint", ref: "C1" })]));
    expect(gl().calls.filter((c) => c.method === "getFileMeta").length).toBe(metaBefore);
    const row = (await env.db.query(`select result from gate_decision where id = $1`, [g.data.gate_decision_id])).rows[0];
    expect(row.result).toBe("fail");
  });

  it("头提交实时核对、只有读测试文件元数据出错 → 记提示，不中断门判", async () => {
    const s = await seedTask(env, { task: "B-402", mrIid: 802, checks: [{ code: "C1", category: "unit", criteria: { text: "单测", tests: [TEST_REF] } }] });
    await env.db.query(`update "check" set test_fingerprint = 'locked-fp' where id = $1`, [s.checks.C1]);
    gl().seedMr(GL_PATH, { iid: 802, sha: sha("5") });
    gl().seedMrChanges(GL_PATH, 802, ["src/a.ts"]);
    gl().failures.set("getFileMeta", "GET …/files → 500");
    tick();
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 802, auto_fetch: false });
    expect(g.data.head_source).toBeNull();
    expect(g.data.attention).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "test_fingerprint", ref: "C1", text: expect.stringContaining("500") })]));
    expect(g.data.gate_decision_id).toBeTruthy();
  });
});

describe("I4：人工检查项缺证据归人", () => {
  it("没登记执行命令的 manual 项缺证据 → who=human；只有它缺 → next.waiting_on=human；人勾选后门绿", async () => {
    const head = sha("c");
    await setup(703, 703, head, { tick: false });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 703, auto_fetch: false });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "missing", who: "human" })]);
    expect(g.next.waiting_on).toBe("human");
    expect(g.next.text).toMatch(/要人定/);
    await call(env, "evidence_fetch", { project: P, task: "#703", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    tick();
    expect((await call(env, "gate_check", { project: P, mr_iid: 703, auto_fetch: false })).data.result).toBe("pass");
  });

  it("manual 项被勾了不通过 → 归智能体（要修）；人工项缺 + 单测缺 → manual 仍归人，next 等智能体先补自己能补的", async () => {
    await setup(704, 704, sha("d"), { tick: false });
    await call(env, "evidence_fetch", { project: P, task: "#704", source: "manual", check: "C1", outcome: "fail" }, HUMAN);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 704, auto_fetch: false });
    expect(g.data.missing).toEqual([expect.objectContaining({ ref: "C1", state: "fail", who: "agent" })]);

    await setup(705, 705, sha("e"), { tick: false });
    await call(env, "checks_upsert", { task: `${P}#705`, checks: [{ name: "回前台继续播", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] } }] }, agent(`sess-r4-705`));
    tick();
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 705, auto_fetch: false });
    const who = Object.fromEntries((g2.data.missing as Array<{ ref: string; who: string }>).map((m) => [m.ref, m.who]));
    expect(who).toEqual({ C1: "human", C2: "agent" });
    expect(g2.next.waiting_on).toBe("agent");
  });
});
