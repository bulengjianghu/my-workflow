import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultCoreConfig, type ServiceDeps, type ToolCtx } from "../context.ts";
import type { Actor } from "../domain/actor.ts";
import { createFakePorts, type FakePorts } from "../ports/fakes/index.ts";
import { createTestDb, type TestDb } from "./db.ts";
import { installHooks } from "../wiring.ts";

export { createTestDb, TEST_DATABASE_URL, type TestDb } from "./db.ts";
export * from "../ports/fakes/index.ts";

export interface TestEnv extends TestDb {
  deps: ServiceDeps & { ports: FakePorts };
  /** 可改的当前时间（deps.now 读它） */
  clock: { now: Date };
  ctx(actor?: Actor): ToolCtx;
}

/** 测试夹具：独立 schema + 假外部依赖 + 临时数据目录 + 可控时钟。 */
export async function createTestEnv(name: string): Promise<TestEnv> {
  const t = await createTestDb(name);
  const clock = { now: new Date("2026-11-16T09:00:00.000Z") };
  const deps = {
    db: t.db,
    ports: createFakePorts(),
    config: defaultCoreConfig({ dataDir: mkdtempSync(path.join(tmpdir(), "gix3-test-")) }),
    now: () => clock.now,
  };
  installHooks(deps.config);
  return { ...t, deps, clock, ctx: (actor = { kind: "agent", id: "test-session" } as Actor) => ({ deps, actor, requestId: null }) };
}
export { minimalExplainHtml, seedPlanWithExplain } from "./explain.ts";
