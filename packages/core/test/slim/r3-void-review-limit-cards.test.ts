import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropSchema, migrate, MIGRATIONS_DIR } from "../../src/db/migrate.ts";
import { createPool, type Db } from "../../src/db/pool.ts";
import { TEST_DATABASE_URL } from "../../src/testing/db.ts";
import { stateFactsOf, stateOf } from "../../src/modules/task/state.ts";

/**
 * 迁移 1006（Codex r3 G12）：升级前挂在 review_run.card_id 上、仍待答的轮数上限发问卡置 void，补 card.void 事件；
 * 别的待答卡、已答的轮数卡不动。库先停在 1005（1005 不存在时就是 1004）再跑 1006。
 */

const dirUpTo = (upto: string) => {
  const d = mkdtempSync(path.join(tmpdir(), "gix3-mig-"));
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith(".sql") && f.slice(0, 4) <= upto) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(d, f));
  return d;
};

let s: string;
let db: Db;
beforeAll(async () => {
  s = `t_mig_1006_${randomUUID().slice(0, 8)}`;
  await migrate(TEST_DATABASE_URL, s, dirUpTo("1005"));
  db = createPool({ connectionString: TEST_DATABASE_URL, schema: s, max: 2 });
});
afterAll(async () => {
  await db.end();
  await dropSchema(TEST_DATABASE_URL, s);
});

describe("迁移 1006", () => {
  it("只作废被 review_run.card_id 引用且仍待答的发问卡：保留记录、payload 记来源、补 card.void 事件；任务不再等人", async () => {
    const p = (await db.query("insert into project(key, name, gitlab_path) values ('mig', 'mig', 'x/mig') returning id")).rows[0].id as string;
    const task = async (no: number) => (await db.query("insert into task(project_id, no, code, kind, title, status, created_by) values ($1,$2,$3,'requirement','t','open','human:qingkong') returning id", [p, no, `M-${no}`])).rows[0].id as string;
    const [t1, t2] = [await task(1), await task(2)];
    const card = async (taskId: string, no: number, decided = false) =>
      (
        await db.query(
          decided
            ? `insert into card(project_id, task_id, no, code, type, subject_type, title, payload, status, decided_by, decided_at, via, created_by) values ($1,$2,$3,$4,'ask','ask','到审核轮数上限，还审吗？','{"mode":"blocking"}','confirmed','human:qingkong',now(),'ui','system:review') returning id`
            : `insert into card(project_id, task_id, no, code, type, subject_type, title, payload, created_by) values ($1,$2,$3,$4,'ask','ask','到审核轮数上限，还审吗？','{"mode":"blocking"}','system:review') returning id`,
          [p, taskId, no, `K-${no}`],
        )
      ).rows[0].id as string;
    const limitPending = await card(t1, 1);
    const limitDecided = await card(t2, 2, true);
    const otherAsk = await card(t2, 3);
    let i = 0;
    const run = async (taskId: string, cardId: string | null) => {
      i++;
      await db.query(
        "insert into review_run(project_id, task_id, n, reviewer, session_id, commit_sha, prompt, token_sha256, status, card_id, requested_by, created_at, finished_at) values ($1,$2,$3,'codex',$4,'abc','提示词',$5,'done',$6,'agent:x',now(),now())",
        [p, taskId, i, `review-mig-${i}`, `sha-${i}`, cardId],
      );
    };
    await run(t1, null);
    await run(t1, limitPending);
    await run(t2, limitDecided);
    expect(stateOf(await stateFactsOf(db, t1, "open"))).toBe("waiting_human");

    const r = await migrate(TEST_DATABASE_URL, s, dirUpTo("1006"));
    expect(r.applied).toEqual(["1006_void_review_limit_cards.sql"]);

    const cards = (await db.query("select id, status, payload from card")).rows.reduce((m, x) => ({ ...m, [x.id]: x }), {} as Record<string, { status: string; payload: Record<string, unknown> }>);
    expect(cards[limitPending]).toMatchObject({ status: "void", payload: { mode: "blocking", voided_by: "migration:1006", void_reason: "review_limit_card" } });
    expect(cards[limitDecided]!.status).toBe("confirmed");
    expect(cards[otherAsk]!.status).toBe("pending");
    expect((await db.query("select count(*)::int as n from review_run where card_id = $1", [limitPending])).rows[0].n).toBe(1);

    const ev = (await db.query("select actor, action, project_id, subject_type, subject_id, payload from event where action = 'card.void'")).rows;
    expect(ev).toEqual([{ actor: "system:migration:1006", action: "card.void", project_id: p, subject_type: "card", subject_id: limitPending, payload: expect.objectContaining({ card: "K-1", task_id: t1, voided_by: "migration:1006" }) }]);

    expect(stateOf(await stateFactsOf(db, t1, "open"))).toBe("open");
    expect(stateOf(await stateFactsOf(db, t2, "open"))).toBe("waiting_human");
  });
});
