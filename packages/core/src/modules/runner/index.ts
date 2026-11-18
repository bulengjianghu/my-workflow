import { z } from "zod";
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

export const checkRun = defineTool({
  name: "check_run",
  description: [
    "让 GIX 用本机 runner 跑某检查项登记的命令（checks_upsert 的 run），机械出证据。你只给项目 + 任务 + 检查项（可选 MR），不能传命令、也不交结果。",
    "GIX 取 MR 头提交，在本机仓库建临时干净 git worktree（不动开发者工作目录），按登记的 setup / commands 跑（带超时），记下头提交、命令原文、退出码、完整输出、起止时间、Node 等版本、测试文件哈希，写成一条证据（级别「本机 runner」，低于 CI）。",
    "判定：退出码全 0 = 通过；非 0 或超时 = 未通过；前提不满足（缺命令、缺环境、准备步骤失败）= 环境异常。失败、重跑都留证据；推新提交后旧证据不算。",
    "命令标了副作用（如会出声）时：人登记过覆盖它的常驻授权（项目 / 任务 / 检查项级）就直接跑，consent 记 via=standing 和授权号；没有授权覆盖时先出发问卡等人同意，人选「同意」后再调一次才跑。",
    "默认立即返回执行号（在后台跑）；给 wait_seconds 可等结果（≤900 秒）。之后用 check_run_status 看。",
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
  async handler(ctx, i) {
    const r = await startRun(ctx, i);
    let view = r.view;
    if (r.started && i.wait_seconds) {
      await awaitRun(view.run_id, i.wait_seconds * 1000);
      view = (await listRuns(ctx, { project: i.project, task: i.task, run: view.run }))[0]!;
    }
    return { data: { ...view, started: r.started }, next: nextOf(view, i.check) };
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
  async handler(ctx, i) {
    if (i.run && i.wait_seconds) {
      const [v] = await listRuns(ctx, { project: i.project, task: i.task, run: i.run });
      if (v?.status === "running") await awaitRun(v.run_id, i.wait_seconds * 1000);
    }
    const runs = await listRuns(ctx, i);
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
