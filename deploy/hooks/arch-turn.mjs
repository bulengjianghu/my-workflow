#!/usr/bin/env node
// gix3：Claude Code 回合结束钩子——让架构台对本回合的改动做一次只读判定，把结论回灌给智能体（融合 W3 T3.2 hook；契约 X8）。
//
// 两个事件，同一个脚本：
//   Stop：智能体一回合结束。按会话 id 问 GIX 这个会话在做哪个任务、对应哪个架构台项目、约定里有没有草图（POST /api/arch-turn），
//     再跑架构台的 `arch turn-check --project <id> [--sketch <文件>] --text`（命令见下面 TURN_CHECK，一处集中），
//     把它的文字结论存成本会话的待回灌，并用 systemMessage 给人看一眼。**任何情况下都不拦**：不输出 decision、永远 exit 0。
//   UserPromptSubmit：下一回合开始时，有待回灌就作为 additionalContext 交给智能体（只交一次），然后删掉。
//     Stop 钩子本身没有「不拦又让智能体看到」的写法（decision=block 会让它接着干），所以放到下一回合开头交。
//
// 静默跳过（不打扰、不报错，只写日志）：ARCH_DESK 没设；$ARCH_DESK 下没有架构台（没有 package.json）；npm 不在；
//   命令退出码 2（没跑成：参数不认、项目不对、读不到源码……）或 126 / 127；超时；会话没领 GIX 任务；项目没对应架构台项目；
//   cwd 不是 git 工作树；工作树（HEAD + 改动）和本会话上次判定时一样（不重复回灌同样的话）。
// 草图取自当前任务约定（最新一版开始档案的 intent.structure.sketch），写成临时文件传 --sketch、跑完删掉；拿不到就不传。
// 只依赖 Node（≥18）和 git。网络请求 2 秒超时；架构台命令超时见 TURN_CHECK.timeoutMs。
//
// 装法（手动；装机脚本不改这一条，因为要先有架构台检出）：在 ~/.claude/settings.json 的 hooks 里加
//   "Stop":             [{ "hooks": [{ "type": "command", "command": "ARCH_DESK=<架构台包目录> node <gix3 仓库>/deploy/hooks/arch-turn.mjs", "timeout": 90 }] }],
//   "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node <gix3 仓库>/deploy/hooks/arch-turn.mjs", "timeout": 10 }] }]
// （<架构台包目录> = 跑 `npm run arch` 的那个目录，同执行机的 $ARCH_DESK；也可以把 ARCH_DESK 写进 settings.json 的 env。）
// 配置（环境变量）：ARCH_DESK；GIX3_HOME（默认 ~/.gix3，读 token、config.yaml 的 port，待回灌和日志也放这里）、GIX3_URL（覆盖服务地址）、
//   GIX3_ARCH_TURN_DRY_RUN=1 只把要回灌的话打到 stderr、不存。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 架构台命令（契约 X8）。**X8 定稿前按派单里的签名写；主会话合并时只需对齐这一处。**
 * 调法和执行机跑 arch gate 一样：`npm --prefix "$ARCH_DESK" run -s arch -- <子命令> …`，源码根由 ARCH_SOURCE_ROOT_<项目> 给（项目 ID 转大写、非字母数字换 _）。
 */
export const TURN_CHECK = {
  /** 子命令与参数；sketch 为 null 时不传 --sketch */
  args: (o) => ["--prefix", o.archDesk, "run", "-s", "arch", "--", "turn-check", "--project", o.project, ...(o.sketch ? ["--sketch", o.sketch] : []), "--text"],
  bin: "npm",
  /** 这些退出码 = 没跑成，静默跳过（X8 未定；按 §0.3 的 2 = 没跑成，126 / 127 = 命令不在） */
  skipCodes: [2, 126, 127],
  /** 0 / 1 都回灌（1 若表示「有提示」也只是提示，不拦） */
  timeoutMs: 60_000,
  /** 回灌给智能体的文字上限（字符） */
  maxChars: 4000,
  /** 源码根的环境变量名 */
  sourceRootVar: (project) => `ARCH_SOURCE_ROOT_${String(project).toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
};

const REQ_TIMEOUT_MS = 2000;

export function resolveConf(env = process.env) {
  const home = env.GIX3_HOME || path.join(homedir(), ".gix3");
  let token = "";
  try {
    token = readFileSync(path.join(home, "token"), "utf8").trim();
  } catch {
    /* 没装 GIX */
  }
  let port = "7331";
  try {
    const m = /^port:\s*(\d+)/m.exec(readFileSync(path.join(home, "config.yaml"), "utf8"));
    if (m) port = m[1];
  } catch {
    /* 用默认端口 */
  }
  return {
    home, token,
    url: (env.GIX3_URL || `http://127.0.0.1:${port}`).replace(/\/$/, ""),
    archDesk: env.ARCH_DESK || "",
    dir: path.join(home, "arch-turn"),
    log: path.join(home, "logs", "arch-turn-hook.log"),
    dry: env.GIX3_ARCH_TURN_DRY_RUN === "1",
  };
}

function log(conf, msg) {
  try {
    mkdirSync(path.dirname(conf.log), { recursive: true });
    appendFileSync(conf.log, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* 日志写不了也不挡 */
  }
}

const safeId = (sid) => String(sid).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
const pendingFile = (conf, sid) => path.join(conf.dir, `${safeId(sid)}.txt`);
const stateFile = (conf, sid) => path.join(conf.dir, `${safeId(sid)}.state`);

/** 问 GIX：会话 → 任务、架构台项目 ID、约定草图 */
export async function contextOf(conf, sid, fetchImpl = fetch) {
  if (!conf.token) return null;
  try {
    const res = await fetchImpl(`${conf.url}/api/arch-turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${conf.token}`, "content-type": "application/json", "x-gix3-actor": `agent:${sid}` },
      body: JSON.stringify({ session_id: sid }),
      signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
    });
    const j = await res.json();
    return j && j.ok ? j.data : null;
  } catch {
    return null;
  }
}

/** 工作树指纹：HEAD + 改动清单（含未跟踪）；不是 git 工作树为 null */
export function treePrint(cwd) {
  const g = (args) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000 });
  const head = g(["rev-parse", "HEAD"]);
  if (head.status !== 0) return null;
  const st = g(["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
  const diff = g(["diff", "HEAD"]);
  return createHash("sha1").update(`${head.stdout}\0${st.stdout ?? ""}\0${diff.stdout ?? ""}`).digest("hex");
}

/** 跑架构台的 turn-check；返回 { skip: 原因, ran: 命令起过没有 } 或 { code, text } */
export function runTurnCheck(conf, o) {
  if (!conf.archDesk) return { skip: "ARCH_DESK 没设" };
  if (!existsSync(path.join(conf.archDesk, "package.json"))) return { skip: `$ARCH_DESK（${conf.archDesk}）下没有架构台` };
  let sketchFile = null;
  try {
    if (o.sketch) {
      const d = path.join(tmpdir(), "gix3-arch-turn");
      mkdirSync(d, { recursive: true });
      sketchFile = path.join(d, `${safeId(o.sid)}-${process.pid}.yaml`);
      writeFileSync(sketchFile, o.sketch);
    }
    const r = spawnSync(TURN_CHECK.bin, TURN_CHECK.args({ archDesk: conf.archDesk, project: o.project, sketch: sketchFile }), {
      cwd: o.cwd,
      encoding: "utf8",
      timeout: TURN_CHECK.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, [TURN_CHECK.sourceRootVar(o.project)]: o.cwd, ARCH_DESK: conf.archDesk },
    });
    if (r.error) return { ran: r.error.code !== "ENOENT", skip: r.error.code === "ENOENT" ? `${TURN_CHECK.bin} 不在` : r.error.code === "ETIMEDOUT" ? `超时（${TURN_CHECK.timeoutMs / 1000} 秒）` : String(r.error.message) };
    if (r.status === null) return { ran: true, skip: `被信号 ${r.signal} 结束` };
    if (TURN_CHECK.skipCodes.includes(r.status)) return { ran: true, skip: `退出码 ${r.status}：${String(r.stderr || "").trim().split("\n")[0]?.slice(0, 200) ?? ""}` };
    const text = String(r.stdout || "").trim();
    return { code: r.status, text: text.length > TURN_CHECK.maxChars ? `${text.slice(0, TURN_CHECK.maxChars - 1)}…` : text };
  } finally {
    if (sketchFile) rmSync(sketchFile, { force: true });
  }
}

/** 回灌给智能体的那段话 */
export const feedbackText = (task, project, text) =>
  `【架构台 · 上一回合结束时的结构判定】${task}（架构台项目 ${project}），只读、只提示，不拦：\n${text}\n——要改约定的结构先回开始门（gix-claim back.md）；只是提示的不用为它停下。`;

/** Stop：判定 → 存待回灌 + 给人一条 systemMessage；返回要写到 stdout 的 JSON（没有为 null） */
export async function onStop(conf, input, fetchImpl = fetch) {
  const sid = input.session_id;
  const cwd = input.cwd || process.cwd();
  if (!sid) return null;
  if (!conf.archDesk) return (log(conf, `跳过 session=${sid}：ARCH_DESK 没设`), null);
  const print = treePrint(cwd);
  if (!print) return (log(conf, `跳过 session=${sid}：${cwd} 不是 git 工作树`), null);
  let last = null;
  try {
    last = readFileSync(stateFile(conf, sid), "utf8").trim();
  } catch {
    /* 第一次 */
  }
  if (last === print) return (log(conf, `跳过 session=${sid}：工作树和上次判定时一样`), null);
  const ctx = await contextOf(conf, sid, fetchImpl);
  if (!ctx?.mapped) return (log(conf, `跳过 session=${sid}：没领 GIX 任务或 GIX 不通`), null);
  if (!ctx.arch_project) return (log(conf, `跳过 session=${sid}：${ctx.task} 的项目没对应架构台项目`), null);
  const r = runTurnCheck(conf, { sid, cwd, project: ctx.arch_project, sketch: ctx.sketch });
  if ("skip" in r && !r.ran) return (log(conf, `跳过 session=${sid} ${ctx.task}：${r.skip}`), null);
  // 命令起过（含没跑成）就记下指纹：工作树不变就不再起命令
  try {
    mkdirSync(conf.dir, { recursive: true });
    writeFileSync(stateFile(conf, sid), print);
  } catch {
    /* 下次再判一遍而已 */
  }
  if ("skip" in r) return (log(conf, `跳过 session=${sid} ${ctx.task}：${r.skip}`), null);
  if (!r.text) return (log(conf, `session=${sid} ${ctx.task}：退出码 ${r.code}，没有输出`), null);
  const fb = feedbackText(ctx.task, ctx.arch_project, r.text);
  log(conf, `session=${sid} ${ctx.task}：退出码 ${r.code}，回灌 ${r.text.length} 字${ctx.sketch ? "（带草图）" : ""}`);
  if (conf.dry) {
    process.stderr.write(`${fb}\n`);
    return null;
  }
  writeFileSync(pendingFile(conf, sid), fb);
  return { systemMessage: `架构台判定（下一回合交给智能体）：${r.text.split("\n")[0].slice(0, 200)}` };
}

/** UserPromptSubmit：有待回灌就交给智能体（只交一次） */
export function onPrompt(conf, input) {
  const sid = input.session_id;
  if (!sid) return null;
  const f = pendingFile(conf, sid);
  let text;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    return null;
  }
  rmSync(f, { force: true });
  return text.trim() ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } } : null;
}

async function main() {
  const conf = resolveConf();
  let input = {};
  try {
    const raw = readFileSync(0, "utf8");
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return;
  }
  const ev = input.hook_event_name;
  const out = ev === "UserPromptSubmit" ? onPrompt(conf, input) : ev === "Stop" ? await onStop(conf, input) : null;
  if (out) process.stdout.write(JSON.stringify(out));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 兜底：架构台命令超时之外再留一点，整体不超过 90 秒（settings.json 里 timeout 写 90）
  const guard = setTimeout(() => process.exit(0), TURN_CHECK.timeoutMs + 20_000);
  guard.unref();
  main()
    .catch(() => {})
    .finally(() => process.exit(0));
}
