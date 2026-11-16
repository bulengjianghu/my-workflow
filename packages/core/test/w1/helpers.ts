import { allTools } from "../../src/modules/registry.ts";
import { invokeTool } from "../../src/tools/invoke.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { runWrite } from "../../src/write/run-write.ts";
import type { Actor } from "../../src/domain/actor.ts";
import type { Envelope } from "../../src/tools/result.ts";
import type { TestEnv } from "../../src/testing/index.ts";

export const HUMAN: Actor = { kind: "human", id: "qingkong" };
export const agent = (id: string): Actor => ({ kind: "agent", id });
const TOOLS = new Map(allTools().map((t) => [t.name, t]));

/** 调工具，返回信封（不抛） */
export async function raw(env: TestEnv, tool: string, input: unknown, actor: Actor = agent("sess-a")): Promise<Envelope> {
  const def = TOOLS.get(tool);
  if (!def) throw new Error(`没有工具 ${tool}`);
  return invokeTool(def, env.ctx(actor), input);
}

/** 调工具，失败就抛（带 code / hint） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call(env: TestEnv, tool: string, input: unknown, actor: Actor = agent("sess-a")): Promise<{ data: any; next: any }> {
  const e = await raw(env, tool, input, actor);
  if (!e.ok) throw new Error(`${tool} 失败：${e.code} ${e.message} / ${e.hint}`);
  return { data: e.data, next: e.next };
}

export async function seedProject(env: TestEnv, key = "h5player") {
  return runWrite(env.db, { kind: "system", id: "test" }, { action: "project.upsert" }, (w) => upsertProject(w, { key, gitlab_path: `web/${key}` }));
}

export const rule = (env: TestEnv, paths: string[], must: Array<{ category: string; scenario?: string }>, project = "h5player") =>
  call(env, "rule_upsert", { project, paths, must_have: must, reason: "测试规则" }, HUMAN);

/** 在假 GitLab 上灌一个 issue（K1：任务 = issue） */
export const seedIssue = (env: TestEnv, iid: number, o: { title?: string; labels?: string[]; path?: string; state?: "opened" | "closed" } = {}) =>
  env.deps.ports.gitlab.seedIssue(o.path ?? "web/h5player", { iid, title: o.title ?? `issue ${iid}`, labels: o.labels ?? [], ...(o.state ? { state: o.state } : {}) });

export const intakeBase = {
  summary: "整合结论",
  scope: { do: ["做这件事"], not: ["不做那件事"] },
  priority: { level: "high", reason: "客户在催" },
  issue: { mode: "create" },
};
