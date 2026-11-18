import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropSchema, migrate, MIGRATIONS_DIR } from "../../src/db/migrate.ts";
import { createPool, type Db } from "../../src/db/pool.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { TEST_DATABASE_URL } from "../../src/testing/db.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/** 立项卡重写后旧卡作废（缺陷：旧卡停在 revise 继续占着线索，再次重写报 lead_not_pending） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("intake_rewrite");
  await seedProject(env);
});
afterAll(() => env.cleanup());

const cardRow = async (code: string) => (await env.db.query("select status, payload from card where code = $1", [code])).rows[0] as { status: string; payload: Record<string, unknown> };

describe("立项卡重写", () => {
  it("连续重写两次（A→B→C）不报 lead_not_pending；A、B 都是 void、replaced_by 指向下一张；C 可确认", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "首帧统计口径", source_type: "during_work" }, agent("U"))).data.code;
    const a = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "A", leads: [l] }, agent("U"))).data.card as string;
    await call(env, "card_decide", { card: a, decision: "revise", reason: "范围再收一收", via: "cli" }, HUMAN);
    const b = (await call(env, "intake_draft", { ...intakeBase, card: a, kind: "requirement", title: "B", leads: [l] }, agent("U"))).data.card as string;
    await call(env, "card_decide", { card: b, decision: "revise", reason: "还要再收", via: "cli" }, HUMAN);
    const c = (await call(env, "intake_draft", { ...intakeBase, card: b, kind: "requirement", title: "C", leads: [l] }, agent("U"))).data.card as string;
    expect(await cardRow(a)).toMatchObject({ status: "void", payload: { replaced_by: b, rewritten_by: b } });
    expect(await cardRow(b)).toMatchObject({ status: "void", payload: { replaced_by: c, rewritten_by: c, rewrite_of: a } });
    expect((await cardRow(c)).status).toBe("pending");
    const ev = (await env.db.query("select payload from event where action = 'card.void' order by id")).rows.map((r) => r.payload);
    expect(ev).toEqual([expect.objectContaining({ card: a, replaced_by: b }), expect.objectContaining({ card: b, replaced_by: c })]);
    // 作废的卡不能再重写；等你里只剩 C
    expect(await raw(env, "intake_draft", { ...intakeBase, card: a, kind: "requirement", title: "x", leads: [l] }, agent("U"))).toMatchObject({ ok: false, code: "bad_input" });
    const list = (await call(env, "card_list", {}, HUMAN)).data.cards.map((x: { code: string }) => x.code);
    expect(list).toContain(c);
    expect(list).not.toContain(a);
    expect(list).not.toContain(b);
    const done = await call(env, "card_decide", { card: c, decision: "confirm", via: "cli" }, HUMAN);
    expect(done.data.task).toMatch(/^h5player#\d+$/);
  });
});

describe("迁移 1009：存量被重写过还停在 revise 的立项卡置 void", () => {
  const dirUpTo = (upto: string) => {
    const d = mkdtempSync(path.join(tmpdir(), "gix3-mig-"));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith(".sql") && f.slice(0, 4) <= upto) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(d, f));
    return d;
  };
  let s: string;
  let db: Db;
  beforeAll(async () => {
    s = `t_mig_1009_${randomUUID().slice(0, 8)}`;
    await migrate(TEST_DATABASE_URL, s, dirUpTo("1008"));
    db = createPool({ connectionString: TEST_DATABASE_URL, schema: s, max: 2 });
  });
  afterAll(async () => {
    await db.end();
    await dropSchema(TEST_DATABASE_URL, s);
  });

  it("只动 type=intake、status=revise 且有 rewritten_by 的卡；补 replaced_by 和 card.void 事件", async () => {
    const p = (await db.query("insert into project(key, name, gitlab_path) values ('mig', 'mig', 'x/mig') returning id")).rows[0].id as string;
    const card = async (no: number, status: string, payload: Record<string, unknown>, type = "intake") =>
      (
        await db.query(
          `insert into card(project_id, no, code, type, subject_type, title, payload, status, decided_by, via, created_by) values ($1,$2,$3,$4,$4,'立项 · x',$5,$6,$7,$8,'agent:x') returning id`,
          [p, no, `K-${no}`, type, JSON.stringify(payload), status, status === "pending" ? null : "human:q", status === "pending" ? null : "cli"],
        )
      ).rows[0].id as string;
    const old = await card(1, "revise", { rewritten_by: "K-2" });
    const live = await card(2, "revise", { rewrite_of: "K-1" }); // 被打回、还没重写：不动
    const pend = await card(3, "pending", {});
    const r = await migrate(TEST_DATABASE_URL, s, dirUpTo("1009"));
    expect(r.applied).toEqual(["1009_void_rewritten_intake_cards.sql"]);
    const rows = (await db.query("select id, status, payload from card")).rows.reduce((m, x) => ({ ...m, [x.id]: x }), {} as Record<string, { status: string; payload: Record<string, unknown> }>);
    expect(rows[old]).toMatchObject({ status: "void", payload: { rewritten_by: "K-2", replaced_by: "K-2", voided_by: "migration:1009" } });
    expect(rows[live]!.status).toBe("revise");
    expect(rows[pend]!.status).toBe("pending");
    const ev = (await db.query("select actor, action, subject_id, payload from event where action = 'card.void'")).rows;
    expect(ev).toEqual([{ actor: "system:migration:1009", action: "card.void", subject_id: old, payload: expect.objectContaining({ card: "K-1", replaced_by: "K-2" }) }]);
  });
});
