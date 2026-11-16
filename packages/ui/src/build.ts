import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 客户端单页的「构建」：沿用原型 proto-src/build.py 的拼接做法（W5-D1）——
 * 01-head.html（样式与骨架）+ 按文件名顺序的各段原生 JS，各包一个 <script>。
 * 不打包、不转译；服务端启动时拼一次缓存。BOOT_MARK 处由服务端注入令牌与 actor（W5-D2）。
 */

export const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const BOOT_MARK = "<!--GIX3_BOOT-->";

export function uiSources(dir = SRC_DIR): string[] {
  return readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
}

export function buildUiHtml(dir = SRC_DIR): string {
  let out = readFileSync(path.join(dir, "01-head.html"), "utf8");
  // 原型的验证图解 JSON 注入（EXPLAIN）在真实界面里不用：检查项来自服务端
  out += `${BOOT_MARK}\n<script>\n"use strict";\nconst EXPLAIN={};\n</script>\n`;
  for (const f of uiSources(dir)) out += `<script>\n/* ── ${f} ── */\n${readFileSync(path.join(dir, f), "utf8").replace(/<\/script/gi, "<\\/script")}</script>\n`;
  return `${out}</body>\n</html>\n`;
}

/** 把令牌与界面身份注入页面（只在同源本机页面里出现；服务端只监听 127.0.0.1 并校验 Host） */
export function injectBoot(html: string, boot: { token: string; actor: string; project?: string | null }): string {
  const json = JSON.stringify(boot).replace(/</g, "\\u003c");
  return html.replace(BOOT_MARK, `<script>window.GIX3_BOOT=${json};</script>`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.join(SRC_DIR, "..", "dist");
  mkdirSync(dist, { recursive: true });
  const html = buildUiHtml();
  writeFileSync(path.join(dist, "index.html"), html);
  console.log(`dist/index.html ${html.length} 字节`);
}
