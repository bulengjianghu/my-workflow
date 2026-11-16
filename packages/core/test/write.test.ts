import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allocNo } from "../src/db/numbering.ts";
import { withTx, type Tx } from "../src/db/pool.ts";
import { upsertProject } from "../src/repo/project.ts";
import { runWrite } from "../src/write/run-write.ts";
import { createTestDb, type TestDb } from "../src/testing/db.ts";
import type { Actor } from "../src/domain/actor.ts";

const human: Actor = { kind: "human", id: "qingkong" };
let t: TestDb;
let projectId: string;

beforeAll(async () => {
  t = await createTestDb("write");
  const p = await runWrite(t.db, human, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: "web/h5player" }));
  projectId = p.id;
});
afterAll(async () => t.cleanup());

describe("runWrite + event", () => {
  it("业务表与 event 同事务写入", async () => {
    const r = await t.db.query("select actor, action, subject_type from event where action = 'project.upsert'");
    expect(r.rows).toEqual([{ actor: "human:qingkong", action: "project.upsert", subject_type: "project" }]);
  });

  it("fn 抛错：业务表与 event 都回滚", async () => {
    const before = (await t.db.query("select count(*)::int as n from event")).rows[0].n;
    await expect(
      runWrite(t.db, human, { action: "lead.record", projectId }, async (w) => {
        await w.tx.query(
          "insert into lead(project_id, no, code, kind, text, source_type, recorder) values ($1, 1, 'L-1', 'defect', 'x', 'conversation', 'human:qingkong')",
          [projectId],
        );
        w.emit({ action: "lead.record" });
        throw new Error("故意失败");
      }),
    ).rejects.toThrow("故意失败");
    expect((await t.db.query("select count(*)::int as n from lead")).rows[0].n).toBe(0);
    expect((await t.db.query("select count(*)::int as n from event")).rows[0].n).toBe(before);
  });

  it("没 emit 时补记 op.action", async () => {
    await runWrite(t.db, { kind: "system", id: "reconcile" }, { action: "reconcile.tick", projectId }, async () => {});
    const r = await t.db.query("select actor, project_id from event where action = 'reconcile.tick'");
    expect(r.rows).toEqual([{ actor: "system:reconcile", project_id: projectId }]);
  });

  it("event 只追加：update / delete 被拒", async () => {
    await expect(t.db.query("update event set action = 'x'")).rejects.toThrow(/只追加/);
    await expect(t.db.query("delete from event")).rejects.toThrow(/只追加/);
  });
});

describe("编号分配", () => {
  it("并发 30 个事务分配 L 号：连续不重", async () => {
    const got = await Promise.all(Array.from({ length: 30 }, () => withTx(t.db, (tx: Tx) => allocNo(tx, projectId, "L"))));
    expect(got.map((g) => g.no).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(got.find((g) => g.no === 7)?.code).toBe("L-7");
  });

  it("R / B / K 各自独立；C 按任务内", async () => {
    const r = await withTx(t.db, async (tx) => [
      await allocNo(tx, projectId, "R"),
      await allocNo(tx, projectId, "B"),
      await allocNo(tx, projectId, "B"),
      await allocNo(tx, projectId, "K"),
      await allocNo(tx, projectId, "C", "task-a"),
      await allocNo(tx, projectId, "C", "task-a"),
      await allocNo(tx, projectId, "C", "task-b"),
    ]);
    expect(r.map((x) => x.code)).toEqual(["R-1", "B-1", "B-2", "K-1", "C1", "C2", "C1"]);
  });

  it("事务回滚不消耗编号", async () => {
    await expect(
      withTx(t.db, async (tx) => {
        await allocNo(tx, projectId, "K");
        throw new Error("回滚");
      }),
    ).rejects.toThrow();
    const n = await withTx(t.db, (tx) => allocNo(tx, projectId, "K"));
    expect(n.code).toBe("K-2");
  });
});
