import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { PortError } from "../../src/ports/index.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { call, HUMAN, intakeBase, raw } from "../w1/helpers.ts";

/** 在途对账（G10）：B5 起只生成卡住 / 绕过合入门两种提醒 + 自动关闭（旧 unpushed / maybe_stale 自动关）；MR 状态同步；GitLab 不可达时立项卡确认失败、可重试（K1：任务按 issue 建，不再「待建」）。 */

let env: TestEnv;
let projectId = "";
const REPO = "/repo/h5player";
const GL = "web/h5player";
const hoursBefore = (h: number) => new Date(env.clock.now.getTime() - h * 3600000).toISOString();

/** 任务 = issue：code 写 #101 */
async function task(code: string) {
  const iid = Number(code.slice(1));
  const r = await env.db.query(
    `insert into task(project_id, no, code, kind, title, issue_iid, created_by) values ($1,$2,$3,'requirement',$4,$2,'human:qingkong') returning id`,
    [projectId, iid, code, `${code} 标题`],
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
  it("B5：不再生成做完未推送；库里还开着的旧 unpushed / maybe_stale 下次对账自动关闭；MR 状态照常同步", async () => {
    const id = await task("#101");
    const repo = env.deps.ports.gitLocal.repo(REPO);
    repo.branches = [
      { name: "main", head: "m", upstream: "origin/main", ahead: 0, lastCommitAt: hoursBefore(1) },
      { name: "feat/101-abr", head: "h1", upstream: null, ahead: 2, lastCommitAt: hoursBefore(5) },
    ];
    // 改造前留下的两条开着的提醒
    for (const [kind, key] of [["unpushed", "branch:feat/101-abr"], ["maybe_stale", `task:${id}`]])
      await env.db.query("insert into reminder(project_id, kind, task_id, dedupe_key, detail, first_seen, last_seen) values ($1,$2,$3,$4,'{}',now(),now())", [projectId, kind, id, key]);
    const tl0 = await call(env, "task_list", { attention: true }, HUMAN);
    expect(tl0.data.tasks.map((x: { code: string }) => x.code)).toEqual(["#101"]);
    const first = await run();
    expect(first[0]!.resolved.sort()).toEqual(["maybe_stale:task:" + id, "unpushed:branch:feat/101-abr"]);
    expect(await open("unpushed")).toEqual([]);
    expect(await open("maybe_stale")).toEqual([]);
    const tl = await call(env, "task_list", { attention: true }, HUMAN);
    expect(tl.data.tasks).toEqual([]);
    // 建了 MR、合入后同步状态
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, source_branch) values ($1, 11, $2, 'feat/101-abr')", [projectId, id]);
    env.deps.ports.gitlab.seedMr(GL, { iid: 11, sha: "a".repeat(40), state: "merged", merged_at: hoursBefore(1) });
    const out = await run();
    expect(out[0]!.mr_merged).toBe(1);
    expect(out[0]!.opened).toEqual([]);
    expect((await env.db.query("select state, head_sha from task_mr where mr_iid = 11")).rows[0]).toEqual({ state: "merged", head_sha: "a".repeat(40) });
  });

  it("卡住：在途轮次 4 小时没汇报、或已到期 → 提醒；汇报后自动关闭", async () => {
    const a = await task("#102");
    const b = await task("#103");
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at) values ($1,1,'agent:s2',$2,$3)", [a, hoursBefore(5), hoursBefore(-1)]);
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at) values ($1,1,'agent:s3',$2,$3)", [b, hoursBefore(3), hoursBefore(1)]);
    const fresh = await task("#104");
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at) values ($1,1,'agent:s4',$2,$3)", [fresh, hoursBefore(1), hoursBefore(-1)]);
    await run();
    const r = await open("stuck");
    expect(r.map((x) => `${x.detail.task}:${x.detail.why}`).sort()).toEqual(["#102:no_report", "#103:expired"]);
    await env.db.query("update round set ended_at = now(), end_kind = 'report' where task_id = $1", [a]);
    await run();
    expect((await open("stuck")).map((x) => x.detail.task)).toEqual(["#103"]);
  });

  it("绕过合入门：每天一次扫已合入 MR → 绕过卡 + 提醒；人处理完卡自动关闭；不到一天不重扫", async () => {
    env.deps.ports.gitlab.seedMr(GL, { iid: 21, sha: "b".repeat(40), state: "merged", merged_at: hoursBefore(2), title: "直接合了" });
    const out = await run();
    expect(out[0]!.bypass_scan).toBeNull(); // 前面几次已扫过（不到 24 小时）
    // 精简改造 B6：没设「门已强制」不扫
    const off = await reconcileAll(env.deps, {}, { project: "h5player", forceBypass: true });
    expect(off[0]!.bypass_scan).toMatchObject({ skipped: "not_enforced", bypassed: [] });
    await env.db.query("update project set gate_enforced_at = now() - interval '30 days' where key = 'h5player'");
    const forced = await reconcileAll(env.deps, {}, { project: "h5player", forceBypass: true });
    // !11（#101）合入时没过合入门 → 绕过卡；!21 没关联 GIX 任务 → 只记未纳管合入，不出卡
    expect((forced[0]!.bypass_scan as { bypassed: Array<{ mr_iid: number }>; unmanaged: number }).bypassed.map((b) => b.mr_iid)).toEqual([11]);
    expect((forced[0]!.bypass_scan as { unmanaged: number }).unmanaged).toBe(1);
    const r = await open("gate_bypass");
    expect(r.map((x) => x.dedupe_key)).toEqual([`!11@${"a".repeat(40)}`]);
    expect(r.every((x) => typeof x.card_id === "string")).toBe(true);
    for (const x of r) {
      const card = (await env.db.query("select code from card where id = $1", [x.card_id])).rows[0].code;
      await call(env, "card_decide", { card, decision: "confirm", answers: { handle: "accept" }, via: "cli" }, HUMAN);
    }
    await run();
    expect(await open("gate_bypass")).toEqual([]);
    // 默认间隔：bypassEveryHours 过了才重扫（扫描事件的时间是库里的 now()，测试时钟要拨得比真实时间晚一天以上，K1 修时间相关的偶发红）
    const saved = env.clock.now;
    env.clock.now = new Date(Date.now() + 25 * 3600000);
    try {
      const later = await run();
      expect(later[0]!.bypass_scan).not.toBeNull();
    } finally {
      env.clock.now = saved;
    }
  });

  it("手动触发与 reminder_list 只许人 / system，智能体不行（B7）；reminder_list 列出提醒", async () => {
    expect(await raw(env, "reconcile_run", { project: "h5player" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "reminder_list", {})).toMatchObject({ ok: false, code: "forbidden" });
    const r = await call(env, "reconcile_run", { project: "h5player" }, HUMAN);
    expect(r.data.projects[0].kinds).toEqual(["stuck", "unpushed", "maybe_stale", "gate_bypass"]);
    const l = await call(env, "reminder_list", {}, HUMAN);
    expect(l.data.reminders.map((x: { kind: string }) => x.kind)).toEqual(["stuck"]);
  });
});

describe("GitLab 不可达时立项卡确认失败、卡留着可重试（K1）", () => {
  it("确认时建 issue 失败 → port_error，卡仍待确认、没建任务；恢复后再确认成功", async () => {
    const gl = env.deps.ports.gitlab;
    const real = gl.createIssue.bind(gl);
    gl.createIssue = async () => {
      throw new PortError("gitlab", "被 Cloudflare 拦截（403，环境异常）");
    };
    const l = await call(env, "lead_record", { kind: "requirement", text: "加个统计", source_type: "conversation" });
    const d = await call(env, "intake_draft", { kind: "requirement", title: "加个统计", leads: [l.data.code], paths: ["src/stats/a.ts"], ...intakeBase });
    expect(await raw(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "port_error" });
    expect((await env.db.query("select status from card where code = $1", [d.data.card])).rows[0].status).toBe("pending");
    expect((await env.db.query("select count(*)::int as n from task where title = '加个统计'")).rows[0].n).toBe(0);
    gl.createIssue = real;
    const c = await call(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(c.data.task).toMatch(/^h5player#\d+$/);
  });
});
