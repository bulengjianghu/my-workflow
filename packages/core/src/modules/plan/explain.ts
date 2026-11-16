import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CoreConfig } from "../../context.ts";

/** 图解 HTML 托管：存 <数据目录>/explain/<project>/<task>/<plan|verify>-v<n>.html，由 GET /explain/<task>/<plan|verify>/v<n> 提供。 */

export type ExplainKind = "plan" | "verify";

export const explainUrl = (cfg: Pick<CoreConfig, "publicUrl">, taskCode: string, kind: ExplainKind, version: number): string =>
  `${cfg.publicUrl.replace(/\/$/, "")}/explain/${taskCode}/${kind}/v${version}`;

export const explainFile = (cfg: Pick<CoreConfig, "dataDir">, projectKey: string, taskCode: string, kind: ExplainKind, version: number): string =>
  path.join(cfg.dataDir, "explain", projectKey, taskCode, `${kind}-v${version}.html`);

export async function saveExplain(cfg: Pick<CoreConfig, "dataDir">, projectKey: string, taskCode: string, kind: ExplainKind, version: number, html: string): Promise<string> {
  const file = explainFile(cfg, projectKey, taskCode, kind, version);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html, "utf8");
  return file;
}
