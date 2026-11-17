#!/usr/bin/env node
// gix3：往 Codex 的 config.toml 里写 / 撤 gix3 MCP 配置（gix#10006）。由 deploy/gix3.sh 调用。
//
//   node codex-config.mjs add    <config.toml> <备份目录> <MCP 地址>
//   node codex-config.mjs remove <config.toml> <备份目录>
//
// add：只增改需要的键——[mcp_servers.gix3] 的 url / bearer_token_env_var，
//   [mcp_servers.gix3.tools.review_finding_add] 与 [mcp_servers.gix3.tools.review_done]（gix#10009）的 approval_mode；文件里别的段、gix3 段里用户自己加的键
//   和别的 [mcp_servers.gix3.tools.*] 一概原样保留。
// remove：删掉 [mcp_servers.gix3] 与 [mcp_servers.gix3.*] 全部段（服务已卸，留着无用），别的段不动。
// 两者改前都先把原文件备份到 <备份目录>/codex-config-<时间>.toml，再写临时文件、改名替换（不会只写一半）。
// 认不出的写法（多行字符串没闭合、方括号没配对）不改、退出码 3；没有要改的不写、不备份。

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const SERVER = "mcp_servers.gix3";
const APPROVE_TOOLS = ["review_finding_add", "review_done"];

const [, , op, file, backupDir, url] = process.argv;
if (!["add", "remove"].includes(op) || !file || !backupDir || (op === "add" && !url)) {
  process.stderr.write("用法：codex-config.mjs add <config.toml> <备份目录> <MCP 地址> | remove <config.toml> <备份目录>\n");
  process.exit(2);
}
const fail = (msg) => {
  process.stderr.write(`${file}：${msg}，没改；请手动检查后重跑\n`);
  process.exit(3);
};

const original = existsSync(file) ? readFileSync(file, "utf8") : "";
const lines = original.length ? original.replace(/\r?\n$/, "").split(/\r?\n/) : [];

/**
 * 表名规范化：`mcp_servers."gix3"`、`mcp_servers . 'gix3'` 和 `mcp_servers.gix3` 是同一张表（TOML 点分键）。
 * 引号里的内容按字面取；认不出返回 null。
 */
function tableName(raw) {
  const parts = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(\.|$)/y;
  let m;
  while (re.lastIndex < raw.length && (m = re.exec(raw))) {
    parts.push(m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : (m[2] ?? m[3]));
    if (m[4] === "") break;
  }
  return re.lastIndex >= raw.length || /^\s*$/.test(raw.slice(re.lastIndex)) ? parts.join(".") : null;
}

/** 去掉行内字符串与注释后的文本（只用来数方括号、认表头）。 */
const bare = (s) => s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""').replace(/#.*$/, "");

/** 按表头切段：段 = { name | null（文件开头）, lines[] }。多行字符串和跨行数组里的行不当表头。 */
function split() {
  const blocks = [{ name: null, lines: [] }];
  let inStr = null; // '"""' 或 "'''"
  let depth = 0;
  for (const line of lines) {
    if (inStr) {
      if (line.includes(inStr)) inStr = null;
      blocks.at(-1).lines.push(line);
      continue;
    }
    const m = depth === 0 ? /^\s*\[(\[?)((?:[^\]"']|"(?:[^"\\]|\\.)*"|'[^']*')+)\]\]?\s*(#.*)?$/.exec(line) : null;
    if (m) {
      const name = tableName(m[2]);
      if (name === null) fail(`认不出表头 ${line.trim()}`);
      blocks.push({ name: m[1] ? `[[${name}]]` : name, lines: [line] });
      continue;
    }
    blocks.at(-1).lines.push(line);
    for (const q of ['"""', "'''"]) {
      const n = line.split(q).length - 1;
      if (n % 2 === 1) inStr = q;
    }
    if (!inStr) {
      const b = bare(line);
      depth += (b.match(/\[/g) ?? []).length - (b.match(/\]/g) ?? []).length;
      if (depth < 0) fail("方括号没配对");
    }
  }
  if (inStr) fail("多行字符串没闭合");
  if (depth !== 0) fail("方括号没配对");
  return blocks;
}

const ours = (name) => name === SERVER || (typeof name === "string" && name.startsWith(`${SERVER}.`));

/** 在段里设一个键：已有就改那一行，没有就加在段尾（段尾空行之前）。 */
function setKey(block, key, value) {
  const line = `${key} = ${JSON.stringify(value)}`;
  const re = new RegExp(`^\\s*${key}\\s*=`);
  const at = block.lines.findIndex((l, i) => i > 0 && re.test(l));
  if (at > 0) block.lines[at] = line;
  else {
    let end = block.lines.length;
    while (end > 1 && block.lines[end - 1].trim() === "") end--;
    block.lines.splice(end, 0, line);
  }
}

const blocks = split();
let out;
if (op === "add") {
  const want = [
    [SERVER, { url, bearer_token_env_var: "GIX3_TOKEN" }],
    ...APPROVE_TOOLS.map((t) => [`${SERVER}.tools.${t}`, { approval_mode: "approve" }]),
  ];
  for (const [name, keys] of want) {
    let b = blocks.find((x) => x.name === name);
    if (!b) {
      // 新段：紧跟在最后一个 gix3 段后面；文件里没有 gix3 段就放到末尾
      const last = blocks.findLastIndex((x) => ours(x.name));
      b = { name, lines: [`[${name}]`] };
      const prev = blocks[last >= 0 ? last : blocks.length - 1];
      if (prev.lines.length && prev.lines.at(-1).trim() !== "") prev.lines.push("");
      const at = last >= 0 ? last + 1 : blocks.length;
      if (at < blocks.length) b.lines.push(""); // 插在中间：和后面的段隔一行
      blocks.splice(at, 0, b);
    }
    for (const [k, v] of Object.entries(keys)) setKey(b, k, v);
  }
  out = blocks;
} else {
  out = blocks.filter((b) => !ours(b.name));
}

// 没动的段原样拼回（不压缩空行、不去头尾）：只有新加的段自带一行空行分隔
let text = out.flatMap((b) => b.lines).join("\n");
if (text && (original === "" || original.endsWith("\n"))) text += "\n";
if (text === original) {
  process.stdout.write(op === "add" ? "Codex 配置已是最新，没改\n" : "Codex 配置里没有 gix3，没改\n");
  process.exit(0);
}
mkdirSync(backupDir, { recursive: true });
if (existsSync(file)) {
  const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  const b = path.join(backupDir, `codex-config-${ts}.toml`);
  copyFileSync(file, b);
  process.stdout.write(`已备份 ${file} → ${b}\n`);
}
mkdirSync(path.dirname(file), { recursive: true });
const tmp = `${file}.gix3.tmp`;
writeFileSync(tmp, text);
renameSync(tmp, file);
process.stdout.write(op === "add" ? `已写入 Codex 的 gix3 MCP 配置：${file}\n` : `已从 ${file} 删掉 gix3 段\n`);
