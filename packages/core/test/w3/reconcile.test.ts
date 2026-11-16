import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { PortError } from "../../src/ports/index.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { call, HUMAN, intakeBase, raw } from "../w1/helpers.ts";

/** 在途对账（G10）四种提醒 + 自动关闭；MR 状态同步；GitLab 不可达时 issue 待建与重试（M-6）。 */

let env: TestEnv;
let projectId = "";
const REPO = "/repo/h5player";
const GL = "web/h5player";
const hoursBefore = (h: number) => new Date(env.clock.now.getTime() - h * 3600000).toISOString();

async function task(code: string, stage = "implement") {
  const r = await env.db.query(
    `insert into task(project_id, no, code, kind, title, stage, created_by) values ($1,$2,$3,'requirement',$4,$5,'human:qingkong') returning id`,
    [projectId, Number(code.split("-")[1]), code, `${code} 标题`, stage],
  );
  return r.rows[0].id as string;
}
const open = async (kind: string) =>
  (await env.db.query("select dedupe_key, detail, card_id from reminder where kind = $1 and resolved_at is null order by first_seen", [kind])).rows;
const run = () => reconcileAll(env.deps, {}, { project: "h5player" });

beforeAll(async () => {
  env = await createTestEnv("w3_reconcile");
  const p = await runWrite(env.db, { kind: "system", id: "t" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL, local_repo_path: REPO }));
  projectId = p.id;
});
afterAll(() => env.cleanup());

describe("在途对账", () => {
  it("做完未推送：任务分支有本地提交、没有合入请求、超过 4 小时 → 提醒；建了 MR 后自动关闭", async () => {
    const id = await task("R-101");
    const repo = env.deps.ports.gitLocal.repo(REPO);
    repo.branches = [
      { name: "main", head: "m", upstream: "origin/main", ahead: 0, lastCommitAt: hoursBefore(1) },
      { name: "feat/R-101-abr", head: "h1", upstream: null, ahead: 2, lastCommitAt: hoursBefore(5) },
      { name: "feat/r-909-nobody", head: "h9", upstream: null, ahead: 1, lastCommitAt: hoursBefore(9) },
    ];
    await run();
    const r = await open("unpushed");
    expect(r).toEqual([expect.objectContaining({ dedupe_key: "branch:feat/R-101-abr", detail: expect.objectContaining({ task: "R-101", ahead: 2 }) })]);
    // task_list 的「需要留意」读它
    const tl = await call(env, "task_list", { attention: true }, HUMAN);
    expect(tl.data.tasks.map((x: { code: string; attention: string[] }) => `${x.code}:${x.attention.join(",")}`)).toEqual(["R-101:unpushed"]);
    // 再跑一次不重复开
    await run();
    expect(await open("unpushed")).toHaveLength(1);
    // 建了 MR（汇报登记）→ 关闭；MR 合入后同步状态
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, source_branch) values ($1, 11, $2, 'feat/R-101-abr')", [projectId, id]);
    env.deps.ports.gitlab.seedMr(GL, { iid: 11, sha: "a".repeat(40), state: "merged", merged_at: hoursBefore(1) });
    const out = await run();
    expect(out[0]!.resolved).toContain("unpushed:branch:feat/R-101-abr");
    expect(out[0]!.mr_merged).toBe(1);
    expect((await env.db.query("select state, head_sha from task_mr where mr_iid = 11")).rows[0]).toEqual({ state: "merged", head_sha: "a".repeat(40) });
    expect(await open("unpushed")).toEqual([]);
  });

  it("卡住：在途轮次 4 小时没汇报、或已到期 → 提醒；汇报后自动关闭", async () => {
    const a = await task("R-102");
    const b = await task("R-103");
    await env.db.query("insert into round(task_id, n, kind, actor, claimed_at, expires_at) values ($1,1,'implement','agent:s2',$2,$3)", [a, hoursBefore(5), hoursBefore(-1)]);
    await env.db.query("insert into round(task_id, n, kind, actor, claimed_at, expires_at) values ($1,1,'implement','agent:s3',$2,$3)", [b, hoursBefore(3), hoursBefore(1)]);
    const fresh = await task("R-104");
    await env.db.query("insert into round(task_id, n, kind, actor, claimed_at, expires_at) values ($1,1,'implement','agent:s4',$2,$3)", [fresh, hoursBefore(1), hoursBefore(-1)]);
    await run();
    const r = await open("stuck");
    expect(r.map((x) => `${x.detail.task}:${x.detail.why}`).sort()).toEqual(["R-102:no_report", "R-103:expired"]);
    await env.db.query("update round set ended_at = now(), end_kind = 'report' where task_id = $1", [a]);
    await run();
    expect((await open("stuck")).map((x) => x.detail.task)).toEqual(["R-103"]);
  });

  it("可能过期：锁定的方案影响范围 / 已锁测试文件在默认分支上被别人改了 → 提醒；没命中的不提醒", async () => {
    const id = await task("R-105");
    await env.db.query(
      `insert into plan_version(task_id, version, body, impact_paths, status, locked_at, locked_by, created_by) values ($1,1,'x','{src/abr/**}','locked',$2,'human:q','agent:a')`,
      [id, hoursBefore(48)],
    );
    await env.db.query(
      `insert into "check"(task_id, code, name, category, criteria, test_fingerprint, fingerprint_locked_at) values ($1,'C1','单测','unit',$2,'fp',$3)`,
      [id, JSON.stringify({ text: "x", tests: ["test/abr.test.ts › 切码率"] }), hoursBefore(24)],
    );
    const other = await task("R-106");
    await env.db.query(`insert into plan_version(task_id, version, body, impact_paths, status, locked_at, locked_by, created_by) values ($1,1,'x','{src/ui/**}','locked',$2,'human:q','agent:a')`, [other, hoursBefore(48)]);
    const repo = env.deps.ports.gitLocal.repo(REPO);
    repo.log.set("main", [
      { sha: "c1", title: "别人改了 abr", authoredAt: hoursBefore(30), files: ["src/abr/ladder.ts", "README.md"] },
      { sha: "c2", title: "别人改了测试", authoredAt: hoursBefore(2), files: ["test/abr.test.ts"] },
      { sha: "c0", title: "锁定之前", authoredAt: hoursBefore(60), files: ["src/ui/a.ts"] },
    ]);
    await run();
    const r = await open("maybe_stale");
    expect(r).toHaveLength(1);
    expect(r[0]!.detail.task).toBe("R-105");
    expect(r[0]!.detail.hits.map((h: { what: string; sha: string }) => `${h.what}:${h.sha}`).sort()).toEqual(["plan:c1", "test:c2"]);
    // 方案重新锁定（在这些提交之后）→ 不再命中 plan；测试文件也重新锁定 → 关闭
    await env.db.query("update plan_version set locked_at = $2 where task_id = $1", [id, hoursBefore(1)]);
    await env.db.query(`update "check" set fingerprint_locked_at = $2 where task_id = $1`, [id, hoursBefore(1)]);
    await run();
    expect(await open("maybe_stale")).toEqual([]);
  });

  it("绕过合入门：每天一次扫已合入 MR → 绕过卡 + 提醒；人处理完卡自动关闭；不到一天不重扫", async () => {
    env.deps.ports.gitlab.seedMr(GL, { iid: 21, sha: "b".repeat(40), state: "merged", merged_at: hoursBefore(2), title: "直接合了" });
    const out = await run();
    expect(out[0]!.bypass_scan).toBeNull(); // 前面几次已扫过（不到 24 小时）
    const forced = await reconcileAll(env.deps, {}, { project: "h5player", forceBypass: true });
    // !21 直接合入；!11（R-101）合入时也没过合入门 —— 两个都出绕过卡
    expect((forced[0]!.bypass_scan as { bypassed: Array<{ mr_iid: number }> }).bypassed.map((b) => b.mr_iid).sort()).toEqual([11, 21]);
    const r = await open("gate_bypass");
    expect(r.map((x) => x.dedupe_key).sort()).toEqual([`!11@${"a".repeat(40)}`, `!21@${"b".repeat(40)}`]);
    expect(r.every((x) => typeof x.card_id === "string")).toBe(true);
    for (const x of r) {
      const card = (await env.db.query("select code from card where id = $1", [x.card_id])).rows[0].code;
      await call(env, "card_decide", { card, decision: "confirm", answers: { handle: "accept" }, via: "cli" }, HUMAN);
    }
    await run();
    expect(await open("gate_bypass")).toEqual([]);
    // 默认间隔：bypassEveryHours 过了才重扫
    env.clock.now = new Date(env.clock.now.getTime() + 25 * 3600000);
    const later = await run();
    expect(later[0]!.bypass_scan).not.toBeNull();
    env.clock.now = new Date(env.clock.now.getTime() - 25 * 3600000);
  });

  it("手动触发只许人 / system（HTTP 工具 reconcile_run），智能体不行；reminder_list 列出提醒", async () => {
    expect(await raw(env, "reconcile_run", { project: "h5player" })).toMatchObject({ ok: false, code: "forbidden" });
    const r = await call(env, "reconcile_run", { project: "h5player" }, HUMAN);
    expect(r.data.projects[0].kinds).toEqual(["stuck", "unpushed", "maybe_stale", "gate_bypass"]);
    const l = await call(env, "reminder_list", {});
    expect(l.data.reminders.map((x: { kind: string }) => x.kind)).toEqual(["stuck"]);
  });
});

describe("GitLab 不可达时立项照常，issue 待建、在途对账重试（M-6）", () => {
  it("立项卡确认不回滚；task_get 显示待建；对账重试成功后补写 issue 并记事件", async () => {
    const gl = env.deps.ports.gitlab;
    const real = gl.createIssue.bind(gl);
    gl.createIssue = async () => {
      throw new PortError("gitlab", "被 Cloudflare 拦截（403，环境异常）");
    };
    const l = await call(env, "lead_record", { kind: "requirement", text: "加个统计", source_type: "conversation" });
    const d = await call(env, "intake_draft", { kind: "requirement", title: "加个统计", leads: [l.data.code], paths: ["src/stats/a.ts"], ...intakeBase });
    const c = await call(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(c.data.stage).toBe("plan");
    expect(c.data.effects.issue).toMatchObject({ iid: null, pending: true });
    const g = await call(env, "task_get", { task: d.data.task });
    expect(g.data.issue_pending).toMatchObject({ text: "issue 待建（GitLab 不可达）", mode: "create" });
    // 还是不可达：记次数
    await run();
    expect((await env.db.query("select attempts from task_issue_pending")).rows[0].attempts).toBe(1);
    // 恢复后对账补建
    gl.createIssue = real;
    const out = await run();
    expect(out[0]!.issues.created).toEqual([d.data.task]);
    const g2 = await call(env, "task_get", { task: d.data.task });
    expect(g2.data.issue_pending).toBeNull();
    expect(g2.data.issues).toEqual([expect.objectContaining({ role: "main", issue_url: expect.stringContaining("/issues/") })]);
    const ev = await env.db.query("select action from event where action in ('task.issue_pending','task.issue_late','task.issue') order by id");
    expect(ev.rows.map((r) => r.action)).toEqual(["task.issue_pending", "task.issue", "task.issue_late"]);
  });

  it("跳过立项卡（已决定做）时 GitLab 不可达也照建任务", async () => {
    const gl = env.deps.ports.gitlab;
    const real = gl.createIssue.bind(gl);
    gl.createIssue = async () => {
      throw new PortError("gitlab", "连不上");
    };
    try {
      const l = await call(env, "lead_record", { kind: "requirement", text: "就做", source_type: "conversation", decided: true });
      const d = await call(env, "intake_draft", { kind: "requirement", title: "就做", leads: [l.data.code], paths: ["src/x.ts"], ...intakeBase });
      expect(d.data).toMatchObject({ skipped: true, stage: "plan", issue: { pending: true } });
    } finally {
      gl.createIssue = real;
    }
  });
});
