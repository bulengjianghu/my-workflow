#!/usr/bin/env node
/**
 * gix#10021：只读量一遍真实库里任务的任务包（task_claim 返回的 package）有多大。
 * 连接串强制 default_transaction_read_only=on，任何写都会失败；不领取、不建段，用一个假的段对象拼包。
 *
 *   node packages/core/scripts/measure-package.ts gix#10014 gix#10019 …
 *   GIX3_DATABASE_URL 不给时读 ~/.gix3/config.yaml 的 databaseUrl
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPool } from "../src/db/pool.ts";
import { defaultCoreConfig } from "../src/context.ts";
import { createFakePorts } from "../src/testing/index.ts";
import { buildTaskPackage } from "../src/modules/round/package.ts";
import type { RoundRow } from "../src/modules/round/service.ts";
import type { TaskRow } from "../src/modules/task/repo.ts";

const url = process.env.GIX3_DATABASE_URL ?? /databaseUrl:\s*(\S+)/.exec(readFileSync(`${homedir()}/.gix3/config.yaml`, "utf8"))![1]!;
const db = createPool({ connectionString: url, max: 2 });
db.on("connect", (c) => void c.query("set default_transaction_read_only = on"));
const deps = { db, ports: createFakePorts(), config: defaultCoreConfig({ dataDir: `${homedir()}/.gix3`, publicUrl: "http://127.0.0.1:7331" }), now: () => new Date() };
for (const ref of process.argv.slice(2)) {
  const [key, iid] = ref.split("#");
  const t = (await db.query("select t.* from task t join project p on p.id = t.project_id where p.key = $1 and t.issue_iid = $2", [key, Number(iid)])).rows[0] as TaskRow | undefined;
  if (!t) { console.log(`${ref}\t没有这个任务`); continue; }
  const round = { id: "x", task_id: t.id, n: 99, actor: "agent:measure", session_id: null, claimed_at: new Date().toISOString(), expires_at: new Date().toISOString(), renewed_at: null, ended_at: null, end_kind: null, report: null } as RoundRow;
  const pkg = await buildTaskPackage(db, deps as never, t, round);
  const parts = Object.entries(pkg).map(([k, v]) => `${k}=${Buffer.byteLength(JSON.stringify(v) ?? "")}`).join(" ");
  if (process.env.DUMP) console.log(JSON.stringify(pkg[process.env.DUMP as keyof typeof pkg], null, 1));
  console.log(`${ref}\t${Buffer.byteLength(JSON.stringify(pkg))} 字节\t${parts}`);
}
await db.end();
