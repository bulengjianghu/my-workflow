import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CoreConfig } from "../../context.ts";
import { GixError } from "../../tools/result.ts";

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

/** explain_path 读取上限（F3-D2） */
export const EXPLAIN_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 图解来源二选一（F3-D2）：explain_html 内联，或 explain_path 本机文件绝对路径（服务端读取后照常存档）。
 * explain_path 只认 .html / .htm 普通文件（不跟符号链接）、不超过 2MB。返回 HTML 与 sha256；都没给返回 null。
 */
export async function resolveExplain(i: { explain_html?: string; explain_path?: string }): Promise<{ html: string; sha256: string } | null> {
  if (i.explain_html !== undefined && i.explain_path !== undefined)
    throw new GixError("bad_input", "explain_html 与 explain_path 只能给一个", "图解写到本机文件后只传 explain_path；或只传 explain_html");
  let html: string;
  if (i.explain_path !== undefined) {
    const p = i.explain_path;
    const bad = (why: string) => new GixError("bad_input", `explain_path 不可用：${why}（${p}）`, "给图解 HTML 文件的绝对路径：普通文件、.html 结尾、不超过 2MB；不行就改传 explain_html");
    if (!path.isAbsolute(p)) throw bad("不是绝对路径");
    if (!/\.html?$/i.test(p)) throw bad("不是 .html 文件");
    const st = await lstat(p).catch(() => null);
    if (!st) throw bad("文件不存在");
    if (!st.isFile()) throw bad(st.isSymbolicLink() ? "是符号链接" : "不是普通文件");
    if (st.size > EXPLAIN_MAX_BYTES) throw bad(`超过 2MB（${st.size} 字节）`);
    html = await readFile(p, "utf8");
  } else if (i.explain_html !== undefined) html = i.explain_html;
  else return null;
  if (!html) return null;
  return { html, sha256: createHash("sha256").update(html).digest("hex") };
}
