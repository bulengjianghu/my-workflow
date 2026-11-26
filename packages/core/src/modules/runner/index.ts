import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ToolCtx } from "../../context.ts";
import { cutText, omitKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import type { Next } from "../../tools/result.ts";
import { awaitRun, listRuns, startRun, type RunView } from "./service.ts";
import { allowEffect, listGrants, revokeGrant } from "./grant.ts";

/**
 * 本机 runner 工具（决策 R-D1…R-D9）：check_run（开跑）、check_run_status（看执行与结果）。
 * 入参只有项目 / 任务 / 检查项 / MR，`.strict()`——带命令、结果、退出码等任何别的字段一律 bad_input。
 */

const WAIT_MAX = 900;

const nextOf = (v: RunView, cmdCheck: string): Next => {
  switch (v.status) {
    case "awaiting_consent":
      return {
        text: `${v.check} 的命令标了副作用（${v.side_effects.join("、")}），没有常驻授权覆盖，已发问 ${v.card} 等人同意；人选「同意」后再调一次 check_run（同样的参数）才会跑。人也可以登记常驻授权（gix3 runner allow …），之后再调 check_run 直接跑`,
        waiting_on: "human",
        command: v.card ? `gix3 card ${v.card}` : undefined,
      };
    case "declined":
      return { text: `人没有同意运行 ${v.check}（${v.card ?? "—"}）；要再问就再调 check_run，会重新发问`, waiting_on: "agent" };
    case "running":
      return { text: `${v.run} 在跑（提交 ${v.commit.slice(0, 8)}）；用 check_run_status run=${v.run} wait_seconds=… 等结果，GIX 跑完自己写证据`, waiting_on: "evidence" };
    case "aborted":
      return { text: `${v.run} 中断：${v.summary ?? ""}；重新调 check_run`, waiting_on: "agent" };
    case "done":
      if (v.verdict?.state === "pass") return { text: `${v.check} 本机 runner 通过（${v.summary}）；全部合入前项齐了就 gate_check`, waiting_on: "agent" };
      return {
        text: `${v.check} 本机 runner 结果：${v.outcome}（${v.summary}）${v.outcome === "env_error" ? "；环境异常不算未通过，修好环境 / 命令后重跑" : "；修好后推新提交再 check_run"}`,
        waiting_on: "agent",
      };
  }
  return { text: `看 check_run_status ${cmdCheck}`, waiting_on: "agent" };
};

/**
 * 瘦身 S3（L-82）：MCP 通道里一次执行的样子——不回显命令原文和内部号。
 * 失败输出（fail_output）由工具本身带上（withFailOutput），MCP 和 HTTP / 命令行一样，这里只是照搬。
 */
const TAIL_LINES = 40;
function runForAgent(v: Obj): Obj {
  const out: Obj = omitKeys(v, ["run_id", "commands", "requested_by", "created_at", "started_at", "head_source", "commit"]);
  if (Array.isArray(v.side_effects) && !v.side_effects.length) delete out.side_effects;
  for (const k of ["consent", "card"]) if (out[k] == null) delete out[k];
  if (v.commit) out.commit = String(v.commit).slice(0, 12);
  return out;
}

/**
 * L-106：没过（fail / env_error）的执行带失败那一步 stdout + stderr 的最后 40 行，智能体不用再去 ~/.gix3/evidence 里翻。
 * 放在工具本身的返回里：智能体等长跑检查常走命令行（gix3 call，HTTP 通道），以前只有 MCP 带，命令行看不到。
 */
async function withFailOutput<T extends RunView>(ctx: ToolCtx, v: T): Promise<T & { fail_output?: Obj }> {
  if ((v.outcome !== "fail" && v.outcome !== "env_error") || !v.evidence_id) return v;
  const tail = await failTail(ctx, String(v.evidence_id));
  return tail ? { ...v, fail_output: tail } : v;
}

async function failTail(ctx: ToolCtx, evidenceId: string): Promise<Obj | null> {
  const r = await ctx.deps.db.query<{ facts: { steps?: Array<{ phase?: string; command?: string; exit_code?: number | null; timed_out?: boolean; stdout_ref?: string; stderr_ref?: string }> } }>(
    "select facts from evidence where id = $1",
    [evidenceId],
  );
  const steps = r.rows[0]?.facts?.steps ?? [];
  if (!steps.length) return null;
  const bad = steps.find((x) => x.timed_out || (x.exit_code != null && x.exit_code !== 0)) ?? steps[steps.length - 1]!;
  const read = (ref?: string) => {
    if (!ref) return "";
    const abs = path.resolve(ctx.deps.config.dataDir, ref);
    return existsSync(abs) ? readFileSync(abs, "utf8") : "";
  };
  const lines = [...read(bad.stdout_ref).split("\n"), ...read(bad.stderr_ref).split("\n")].filter((l) => l.trim() !== "");
  const kept = lines.slice(-TAIL_LINES).map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l));
  return {
    step: bad.phase ?? null,
    command: cutText(bad.command, 200),
    exit_code: bad.exit_code ?? null,
    ...(bad.timed_out ? { timed_out: true } : {}),
    tail: kept.join("\n"),
    ...(lines.length > TAIL_LINES ? { omitted_lines: lines.length - TAIL_LINES } : {}),
    more: "完整输出在证据里：check_status / 审阅页",
  };
}

export const checkRun = defineTool({
  name: "check_run",
  description: [
    "让 GIX 用本机 runner 在 MR 头提交的临时干净副本里跑某检查项登记的命令（checks_upsert 的 run），机械出证据。你只给项目 + 任务 + 检查项（可选 MR），不能传命令、也不交结果。",
    "判定：退出码全 0 = 通过；非 0 或超时 = 未通过；前提不满足（缺命令、缺环境、准备步骤失败）= 环境异常。推新提交后旧证据不算。",
    "命令标了副作用（如会出声）又没有常驻授权覆盖时，先出发问卡，人同意后再调一次才跑。",
    "默认立即返回执行号（在后台跑）；给 wait_seconds 可等结果（≤900 秒）。之后用 check_run_status 看。没过时返回带 fail_output：失败那一步输出的最后 40 行。",
  ].join("\n"),
  input: z
    .object({
      project: z.string().describe("项目 key，如 media-platform"),
      task: z.string().describe("任务：项目#issue号 / #号"),
      check: z.string().describe("检查项编号 C1..（要先用 checks_upsert 登记 run）"),
      mr_iid: z.number().int().positive().optional().describe("验哪个 MR 的头提交；不给用任务登记的 MR"),
      wait_seconds: z.number().int().min(0).max(WAIT_MAX).optional().describe("最多等几秒看结果（默认 0 = 不等）"),
    })
    .strict(),
  http: { method: "POST", path: "/api/runner/run" },
  // 跑的是调用那一刻 MR 头提交的干净检出：断线补发会替旧提交跑出证据，不入队（L-27）
  noOfflineQueue: true,
  // 瘦身 S3：MCP 不回显命令；失败输出两个通道都带（L-106）
  mcpResult: (d) => runForAgent(d as unknown as Obj),
  async handler(ctx, i) {
    const r = await startRun(ctx, i);
    let view = r.view;
    if (r.started && i.wait_seconds) {
      await awaitRun(view.run_id, i.wait_seconds * 1000);
      view = (await listRuns(ctx, { project: i.project, task: i.task, run: view.run }))[0]!;
    }
    return { data: { ...(await withFailOutput(ctx, view)), started: r.started }, next: nextOf(view, i.check) };
  },
});

export const checkRunStatus = defineTool({
  name: "check_run_status",
  description: "看本机 runner 的执行：给 run（RUN-…）看那一次，否则列检查项（或整个任务）最近几次。带 wait_seconds 时等那一次跑完（≤900 秒）。结果里有退出码判定、证据号与该检查项在头提交上的判定。",
  input: z
    .object({
      project: z.string(),
      task: z.string().describe("任务：项目#issue号 / #号"),
      check: z.string().optional().describe("检查项编号 C1..；不给列整个任务"),
      run: z.string().optional().describe("执行号 RUN-…（check_run 返回）"),
      wait_seconds: z.number().int().min(0).max(WAIT_MAX).optional().describe("给了 run 时最多等几秒"),
    })
    .strict(),
  readOnly: true,
  // 瘦身 S3：同 check_run
  mcpResult: (d) => ({ ...(d as Obj), runs: ((d as { runs: Obj[] }).runs ?? []).map((v) => runForAgent(v)) }),
  async handler(ctx, i) {
    if (i.run && i.wait_seconds) {
      const [v] = await listRuns(ctx, { project: i.project, task: i.task, run: i.run });
      if (v?.status === "running") await awaitRun(v.run_id, i.wait_seconds * 1000);
    }
    const runs = await Promise.all((await listRuns(ctx, i)).map((v) => withFailOutput(ctx, v)));
    return { data: { runs }, next: runs[0] ? nextOf(runs[0], i.check ?? runs[0].check) : { text: "还没有执行记录：调 check_run", waiting_on: "agent" } };
  },
});

const grantInput = {
  project: z.string().describe("项目 key"),
};

export const runnerAllow = defineTool({
  name: "runner_allow",
  description: "人登记副作用常驻授权（精简改造 B3）：某项目（可细到任务 + 检查项）允许某种副作用（关键词，与检查项 run.side_effects 的值相等或被包含即算覆盖，如「出声」覆盖「会出声」）。之后智能体调 check_run 遇到被全部覆盖的副作用直接跑，不再出发问卡。必填理由。只给人。",
  input: z
    .object({
      ...grantInput,
      effect: z.string().min(1).max(100).describe("副作用关键词，如 出声"),
      reason: z.string().min(1).max(500),
      task: z.string().optional().describe("只授权这个任务（项目#号 / #号）；不给 = 全项目"),
      check: z.string().optional().describe("只授权这个任务的这条检查项（C1..）；要和 task 一起给"),
    })
    .strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/runner/grants" },
  async handler(ctx, i) {
    const g = await allowEffect(ctx, i);
    const scope = g.task ? `${g.task}${g.check ? ` ${g.check}` : ""}` : `项目 ${g.project} 全部任务`;
    const warn = g.check_exists === false ? `（注意：${g.task} 现在没有检查项 ${g.check}，登记后才生效）` : "";
    return { data: g, next: { text: `已授权 ${g.grant}：${scope} 允许「${g.effect}」${warn}；智能体再调 check_run 会直接跑。撤销：gix3 runner revoke ${g.grant}`, waiting_on: "none" } };
  },
});

export const runnerGrantList = defineTool({
  name: "runner_grant_list",
  description: "列某项目的副作用常驻授权（默认只看没撤销的）。只给人。",
  input: z.object({ ...grantInput, include_revoked: z.boolean().optional() }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  readOnly: true,
  http: { method: "GET", path: "/api/runner/grants" },
  async handler(ctx, i) {
    const grants = await listGrants(ctx, i);
    return { data: { grants, count: grants.length } };
  },
});

export const runnerRevoke = defineTool({
  name: "runner_revoke",
  description: "撤销一条副作用常驻授权（RG-…）。撤销后智能体再调 check_run 遇到该副作用又会出发问卡。只给人。",
  input: z.object({ grant: z.string().describe("授权号 RG-…"), reason: z.string().max(500).optional() }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/runner/grants/revoke" },
  async handler(ctx, i) {
    const g = await revokeGrant(ctx, i);
    return { data: g, next: { text: `已撤销 ${g.grant}（「${g.effect}」）`, waiting_on: "none" } };
  },
});

export const module = defineModule({ name: "runner", owner: "W2", tools: [checkRun, checkRunStatus, runnerAllow, runnerGrantList, runnerRevoke] });
