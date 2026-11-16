import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import YAML from "yaml";

/** 工具信封（与 @gix3/core 的 Envelope 同形；CLI 不依赖 core，只认 HTTP 契约）。 */
export type Envelope =
  | { ok: true; data: unknown; next?: { text: string; waiting_on: string; command?: string } }
  | { ok: false; code: string; message: string; hint: string };

export interface ToolClient {
  call(tool: string, input?: Record<string, unknown>): Promise<Envelope>;
}

export interface ClientConfig {
  baseUrl: string;
  token: string;
  /** human:<名>，默认 human:$USER，GIX3_ACTOR 覆盖 */
  actor: string;
}

/** 从 GIX3_HOME（默认 ~/.gix3）读 config.yaml 的 port / token 与 token 文件。 */
export function loadClientConfig(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  const home = (env.GIX3_HOME ?? "~/.gix3").replace(/^~(?=$|\/)/, homedir());
  const file = path.join(home, "config.yaml");
  const raw = (existsSync(file) ? (YAML.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null) : null) ?? {};
  const port = Number(env.GIX3_PORT ?? raw.port ?? 7331);
  const tokenFile = path.join(home, "token");
  const token = String(raw.token ?? (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : ""));
  return { baseUrl: env.GIX3_URL ?? `http://127.0.0.1:${port}`, token, actor: env.GIX3_ACTOR ?? `human:${userInfo().username}` };
}

export function httpClient(c: ClientConfig, timeoutMs = 15000): ToolClient {
  return {
    async call(tool, input = {}) {
      const r = await fetch(`${c.baseUrl}/api/tools/${tool}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${c.token}`, "x-gix3-actor": c.actor },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return (await r.json()) as Envelope;
    },
  };
}
