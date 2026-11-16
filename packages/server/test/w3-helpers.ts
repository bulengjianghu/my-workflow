import type { FastifyInstance } from "fastify";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { runWrite, upsertProject } from "@gix3/core";
import { createApp } from "../src/app.ts";
import { httpClient } from "../../cli/src/client.ts";
import { run as cli } from "../../cli/src/run.ts";

/** W3 端到端测试夹具：真监听随机端口；HTTP 调工具；人用 CLI。 */

export const TOKEN = "gix3_test_token";
export const HUMAN = "human:qingkong";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Env = { ok: boolean; data: any; next?: { text: string; waiting_on: string; command?: string }; code?: string; message?: string; hint?: string };

export interface W3App {
  env: TestEnv;
  app: FastifyInstance;
  base: string;
  api(tool: string, body: unknown, actor?: string): Promise<Env>;
  ok(tool: string, body: unknown, actor?: string): Promise<Env>;
  gix3(...argv: string[]): Promise<{ code: number; out: string }>;
  close(): Promise<void>;
}

export async function startW3(name: string, o: { gitlabPath: string; localRepoPath?: string | null; agent?: string }): Promise<W3App> {
  const env = await createTestEnv(name);
  await runWrite(env.db, { kind: "system", id: "setup" }, { action: "project.upsert" }, (w) =>
    upsertProject(w, { key: "h5player", gitlab_path: o.gitlabPath, local_repo_path: o.localRepoPath ?? null }),
  );
  const app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  env.deps.config.publicUrl = base;
  const agent = o.agent ?? "agent:sess-a";
  const api = async (tool: string, body: unknown, actor = agent): Promise<Env> => {
    const r = await fetch(`${base}/api/tools/${tool}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor },
      body: JSON.stringify(body),
    });
    return (await r.json()) as Env;
  };
  const ok = async (tool: string, body: unknown, actor = agent): Promise<Env> => {
    const e = await api(tool, body, actor);
    if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
    return e;
  };
  const gix3 = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await cli(argv, { client: httpClient({ baseUrl: base, token: TOKEN, actor: HUMAN }), out: (l) => lines.push(l) });
    return { code, out: lines.join("\n") };
  };
  return {
    env, app, base, api, ok, gix3,
    async close() {
      await app.close();
      await env.cleanup();
    },
  };
}
