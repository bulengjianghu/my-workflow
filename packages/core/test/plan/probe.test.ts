import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { checksUpsert } from "../../src/modules/plan/index.ts";
import { probeChecks } from "../../src/modules/plan/probe.ts";
import { Project } from "../../src/domain/entities.ts";
import { seedTask } from "../w2/seed.ts";

/** 可取证预检（gix#10002）：建项时逐条说证据从哪来、能不能取到；情形 ↔ 用例在本机仓库里找得到才算对上。 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("probe");
});
afterAll(async () => env.cleanup());

const agent = { kind: "agent" as const, id: "sess-probe" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (input: Record<string, unknown>): Promise<any> => {
  const r = await invokeTool(checksUpsert, env.ctx(agent), input as never);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};

const REPO = "/repo/probe";
const n = { v: 0 };

const UPsert = { checks: [
  { name: "单测", category: "unit", criteria: { text: "单测过", cases: [{ situation: "情形一", test: "test/x.test.ts > 情形一" }, { situation: "没写用例的情形" }] } },
  { name: "真机", category: "iphone", criteria: { text: "真机过" } },
  { name: "人看", category: "manual", criteria: { text: "人看过" } },
] };

async function setup(o: { forge?: string; capabilities?: string[]; files?: Record<string, string> } = {}) {
  n.v += 1;
  const task = `B-${920 + n.v}`;
  const key = `p${n.v}`; // 每例独立项目：forge / 仓库路径 / 能力不互相污染
  const s = await seedTask(env, { project: key, task, checks: [] });
  await env.db.query(`update project set local_repo_path = $2, forge = $3 where id = $1`, [s.projectId, REPO, o.forge ?? "gitlab"]);
  for (const k of o.capabilities ?? [])
    await env.db.query(`insert into capability(project_id, kind, name, summary, guide_source, created_by) values ($1,$2,$2,'指南','/tmp/guide.md','human:qingkong')`, [s.projectId, k]);
  const gl = env.deps.ports.gitLocal.repo(REPO);
  for (const [f, body] of Object.entries(o.files ?? {})) gl.files.set(`HEAD:${f}`, body);
  return { ...s, task, key };
}

describe("checks_upsert 返回预检", () => {
  it("没登记能力：单测（无 run、无 CI）与真机当场 block，人工看 ok", async () => {
    const { task, key } = await setup();
    const r = await call({ project: key, task, ...UPsert });
    expect(r.ok).toBe(true);
    const probes = Object.fromEntries((r.data.probes as Array<{ check: string; status: string; source: string; hint: string }>).map((p) => [p.check, p])) as Record<string, { status: string; source?: string; hint?: string }>;
    expect(probes.C1!).toMatchObject({ status: "block", source: "ci" });
    expect(probes.C1!.hint).toMatch(/run|能力/);
    expect(probes.C2!).toMatchObject({ status: "block", source: "remote" });
    expect(probes.C3!).toMatchObject({ status: "ok", source: "manual" });
    expect(r.next.text).toMatch(/预检：C1（CI 自动测试）取不到证据/);
  });

  it("本地托管：单测没 run = 没有 CI 取不到；登记了 run 就 ok", async () => {
    const { task, key } = await setup({ forge: "local" });
    const r1 = await call({ project: key, task, checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }] });
    expect(r1.data.probes.find((p: { check: string }) => p.check === "C1")).toMatchObject({ status: "block", source: "ci" });
    expect(r1.data.no_ci_checks).toContain("C1");

    const r2 = await call({ project: key, task, checks: [{ code: "C1", name: "单测", category: "unit", criteria: { text: "x" }, run: { commands: ["pnpm test"] } }] });
    expect(r2.data.probes.find((p: { check: string }) => p.check === "C1")).toMatchObject({ status: "ok", source: "runner" });
    expect(r2.next.text).not.toMatch(/取不到证据：/);
  });

  it("登记了能力 / 本机仓库后：来源就说得清；情形用例名在代码里找得到才算对上", async () => {
    const { task, key } = await setup({ capabilities: ["ci", "remote", "local_smoke"], files: { "test/x.test.ts": `it("情形一", () => {});\n` } });
    const r = await call({ project: key, task, ...UPsert });
    const probes = Object.fromEntries((r.data.probes as Array<{ check: string; status: string }>).map((p) => [p.check, p])) as Record<string, { status: string; source?: string }>;
    expect(probes.C1!).toMatchObject({ status: "ok", source: "ci" });
    expect(probes.C2!).toMatchObject({ status: "ok", source: "remote" });
    expect(r.data.cases_unmatched).toEqual([{ check: "C1", situation: "没写用例的情形", reason: "没写用例名" }]);
    expect(r.next.text).not.toMatch(/没对上用例.*情形一/);
  });

  it("用例名在文件里没有、文件不存在 → 情形没对上，只提醒不拦", async () => {
    const { task, key } = await setup({ capabilities: ["ci"], files: { "test/x.test.ts": `it("别的用例", () => {});\n` } });
    const r1 = await call({ project: key, task, checks: [{ name: "单测", category: "unit", criteria: { text: "x", cases: [{ situation: "情形一", test: "test/x.test.ts > 情形一" }] } }] });
    expect(r1.data.cases_unmatched).toEqual([{ check: "C1", situation: "情形一", reason: expect.stringContaining("没找到") }]);

    const r2 = await call({ project: key, task, checks: [{ code: "C1", name: "单测", category: "unit", criteria: { text: "x", cases: [{ situation: "情形一", test: "test/none.test.ts > 情形一" }] } }] });
    expect(r2.data.cases_unmatched).toEqual([{ check: "C1", situation: "情形一", reason: expect.stringContaining("没有") }]);
    expect(r2.ok).toBe(true);
  });
});

describe("probeChecks 直调", () => {
  it("没登记本机仓库：替跑命令的检查项 block", async () => {
    const s = await seedTask(env, { task: "B-940", checks: [{ code: "C1", category: "unit", criteria: { text: "x", run: { commands: ["pnpm test"] } } }] });
    await env.db.query(`update project set local_repo_path = null where id = $1`, [s.projectId]);
    const project = Project.parse((await env.db.query(`select * from project where id = $1`, [s.projectId])).rows[0]);
    const r = await probeChecks(env.deps.db, env.deps.ports, project, s.taskId);
    expect(r.blocks).toEqual(["C1"]);
    expect(r.probes[0]).toMatchObject({ status: "block", hint: expect.stringContaining("本机仓库") });
  });
});
