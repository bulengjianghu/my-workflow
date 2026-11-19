#!/usr/bin/env node
// gix3：往 Claude Code 的 settings.json 里写 / 撤 GIX 执行记录钩子（K2，X6）。由 deploy/gix3.sh 调用。
//
//   node claude-settings.mjs add    <settings.json> <备份目录> <钩子命令>
//   node claude-settings.mjs remove <settings.json> <备份目录>
//
// add：先把原文件备份到 <备份目录>/claude-settings-<时间>.json，再在 hooks.Stop、hooks.SessionEnd、hooks.UserPromptSubmit 各放一条
//   { type: "command", command: <钩子命令>, timeout: 10 }。幂等：已有的 gix3-trail.mjs 条目先删再加（命令路径变了也能更新）。
// remove：只删命令里含 gix3-trail.mjs 的条目，删空的分组 / 事件也一并去掉；别的钩子一概不动。
// settings.json 不是合法 JSON 时不改、退出码 3。

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const MARK = "gix3-trail.mjs";
// P2：UserPromptSubmit 用来采「停在对话里等人」之后人回答的原话，并自动记「已继续」
const EVENTS = ["Stop", "SessionEnd", "UserPromptSubmit"];

const [, , op, file, backupDir, command] = process.argv;
if (!["add", "remove"].includes(op) || !file || !backupDir || (op === "add" && !command)) {
  process.stderr.write("用法：claude-settings.mjs add <settings.json> <备份目录> <钩子命令> | remove <settings.json> <备份目录>\n");
  process.exit(2);
}

let cfg = {};
if (existsSync(file)) {
  const text = readFileSync(file, "utf8");
  try {
    cfg = text.trim() ? JSON.parse(text) : {};
  } catch {
    process.stderr.write(`${file} 不是合法 JSON，没改；请手动修好再重跑\n`);
    process.exit(3);
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    process.stderr.write(`${file} 顶层不是对象，没改\n`);
    process.exit(3);
  }
}

const isOurs = (h) => h && typeof h.command === "string" && h.command.includes(MARK);
const strip = () => {
  let removed = 0;
  if (!cfg.hooks || typeof cfg.hooks !== "object") return 0;
  for (const ev of Object.keys(cfg.hooks)) {
    const groups = Array.isArray(cfg.hooks[ev]) ? cfg.hooks[ev] : [];
    const kept = [];
    for (const g of groups) {
      const hs = Array.isArray(g?.hooks) ? g.hooks : [];
      const left = hs.filter((h) => !isOurs(h));
      removed += hs.length - left.length;
      if (left.length) kept.push({ ...g, hooks: left });
      else if (!hs.length) kept.push(g);
    }
    if (kept.length) cfg.hooks[ev] = kept;
    else delete cfg.hooks[ev];
  }
  if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
  return removed;
};

const before = JSON.stringify(cfg);
const removed = strip();
if (op === "add") {
  cfg.hooks ??= {};
  for (const ev of EVENTS) (cfg.hooks[ev] ??= []).push({ hooks: [{ type: "command", command, timeout: 10 }] });
}
const after = JSON.stringify(cfg);
if (after === before) {
  process.stdout.write(op === "add" ? "钩子已在，没改\n" : "没有 GIX 钩子，没改\n");
  process.exit(0);
}
mkdirSync(backupDir, { recursive: true });
if (existsSync(file)) {
  const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  const b = path.join(backupDir, `claude-settings-${ts}.json`);
  copyFileSync(file, b);
  process.stdout.write(`已备份 ${file} → ${b}\n`);
}
mkdirSync(path.dirname(file), { recursive: true });
const tmp = `${file}.gix3.tmp`;
writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`);
renameSync(tmp, file);
process.stdout.write(op === "add" ? `已写入钩子（${EVENTS.join(" / ")}）${removed ? `，替换旧条目 ${removed} 条` : ""}\n` : `已撤掉 GIX 钩子 ${removed} 条\n`);
