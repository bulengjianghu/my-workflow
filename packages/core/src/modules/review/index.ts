import { SEVERITIES } from "./converge.ts";
import { pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import type { Next } from "../../tools/result.ts";
import { addFinding, concludeFinding, finalizeBatch, getBatch } from "./service.ts";
import { forgeName, forgeOf } from "../../forge/index.ts";
import type { ToolCtx } from "../../context.ts";
import { runWrite } from "../../write/run-write.ts";
import { actorText } from "../../domain/actor.ts";
import { GixError } from "../../tools/result.ts";
import { lockTask, projectById, resolveTask, taskRef } from "../task/repo.ts";
import { roundActor } from "../round/service.ts";
import { startContractOf } from "../plan/contract.ts";
import { BY_LABEL, checkPlan, effortText, planText, ReviewPlan, reviewerOptions } from "./plan.ts";
import { allowReview, awaitReview, listReviews, MAX_REVIEW_ROUNDS, recordReceipt, setReviewDefaults, startReview, waiveReview, type ReviewRunView } from "./run.ts";

/** 审核意见：review_finding_add / review_finding_conclude（W2）。 */

export const reviewFindingAdd = defineTool({
  name: "review_finding_add",
  description: "记一条审核意见（换模型审核或人提的），原文照录。模型审核由审核者本人调用：带 sessionId（审核者自己的会话号，记为审核者身份）、reviewer_executor、prompt，原始输出可同时给 raw_output（有就存，没有不挡门）。同一轮的后续意见带第一条返回的 batch。未下结论的意见会挡住合入门；每条都要用 review_finding_conclude 下结论。",
  input: z.object({
    project: z.string(),
    task: z.string(),
    text: z.string().min(1).max(8000),
    by_kind: z.enum(["model", "human"]).describe("换模型审核 / 人"),
    by: z.string().max(200).optional().describe("审核者（模型名或人名）；不给记调用方"),
    batch: z.uuid().optional().describe("同一轮审核的后续意见带第一条返回的 batch（审核轮次按批次算）；不给 = 新开一轮"),
    reviewer_executor: z.string().regex(/^[a-z0-9_-]+$/).max(100).optional().describe("审核者执行端（自报），如 codex / claude_code；模型审核新开一轮时必填"),
    prompt: z.string().min(1).max(40000).optional().describe("本轮审核提示词原文；只在新建审核轮次时传"),
    raw_output: z.string().min(1).max(100000).optional().describe("审核者原始输出；可在首条意见时传，或审核进程结束后由执行者用 review_batch_finalize 补一次完整输出"),
    severity: z.enum(SEVERITIES).optional().describe("严重度：critical 严重 / high 高 / medium 中 / low 低；只有高、严重挡门。GIX 拉起的审核者必填"),
    category: z.string().trim().min(1).max(40).optional().describe("类别，一两个词（正确性 / 并发 / 数据 / 安全 / 契约 / 测试…）；GIX 拉起的审核者必填"),
    file: z.string().trim().min(1).max(400).optional().describe("主要涉及的文件路径；GIX 拉起的审核者必填"),
    in_scope: z.boolean().optional().describe("是否属于本任务范围"),
    regression: z.boolean().optional().describe("是否上一轮修复引起的新问题（回归也挡门）"),
  }),
  http: { method: "POST", path: "/api/review/findings" },
  async handler(ctx, i) {
    const f = await addFinding(ctx, i);
    return { data: { finding: f.id, ...f }, next: { text: "改完或决定不改后用 review_finding_conclude 下结论", waiting_on: "agent" } };
  },
});

export const reviewBatchFinalize = defineTool({
  name: "review_batch_finalize",
  description: "人把审核者的完整原始输出（如 codex exec -o 写出的文件）补进这一轮，只补一次、不能覆盖；GIX 记下收尾人。精简改造 B2：没补不挡合入门。只给人（CLI / HTTP）。",
  input: z.object({ project: z.string(), task: z.string(), batch: z.uuid(), raw_output: z.string().min(1).max(100000) }),
  expose: { mcp: false },
  http: { method: "POST", path: "/api/review/batches/finalize" },
  async handler(ctx, i) {
    const b = await finalizeBatch(ctx, i);
    return { data: { batch: b.id, finalized_at: b.finalized_at }, next: { text: "审核原始输出已收尾；执行者可逐条下结论", waiting_on: "agent" } };
  },
});

export const reviewBatchGet = defineTool({
  name: "review_batch_get",
  description: "读取一轮审核保存的提示词和原始输出；任务视图只给 batch 标识，原文经此只读接口按需取。",
  input: z.object({ project: z.string(), task: z.string(), batch: z.uuid() }),
  expose: { mcp: false },
  http: { method: "GET", path: "/api/review/batches/:batch" },
  async handler(ctx, i) { return { data: await getBatch(ctx, i), next: { text: "已读取审核批次原文", waiting_on: "none" } }; },
});

/**
 * 第二轮 R4（L-90）：fix_commit 要是真提交，且在这个任务的合入请求上（是合入请求的头提交，或托管端说这个提交属于它）。
 * 任务还没有合入请求时只核提交在不在。返回完整提交号。托管端不通报 port_error（过一会重试）。
 */
async function resolveFixCommit(ctx: ToolCtx, row: { task_id: string; project_id: string; task_code: string }, ref: string): Promise<string> {
  const want = ref.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(want)) throw new GixError("bad_input", `fix_commit「${ref}」不是提交号`, "填改它的那个提交的提交号（7–40 位十六进制，git rev-parse HEAD 拿到的）");
  const mrs = (await ctx.deps.db.query<{ mr_iid: number; head_sha: string | null }>("select mr_iid, head_sha from task_mr where task_id = $1", [row.task_id])).rows;
  // 就是合入请求现在的头提交（最常见）：不用问托管端
  const head = mrs.find((m) => m.head_sha?.toLowerCase().startsWith(want.toLowerCase()))?.head_sha;
  if (head) return head.toLowerCase();
  const project = await projectById(ctx.deps.db, row.project_id);
  const forge = forgeOf(ctx.deps, project);
  const c = await forge.getCommit(project.gitlab_path, want.toLowerCase());
  if (!c) throw new GixError("bad_input", `fix_commit ${want} 在${forgeName(project)}上找不到`, "先把改动推到合入请求的分支上，再用推上去的提交号下结论");
  const sha = c.id.toLowerCase();
  if (!mrs.length) return sha;
  const on = new Set((await forge.listMrsForCommit(project.gitlab_path, sha)).map((m) => m.iid));
  if (mrs.some((m) => on.has(m.mr_iid))) return sha;
  throw new GixError("bad_input", `fix_commit ${sha.slice(0, 8)} 不在 ${row.task_code} 的合入请求（${mrs.map((m) => `!${m.mr_iid}`).join("、")}）上`, "填这个任务合入请求分支上的那个提交；提交在别的分支上就先合过来再下结论");
}

export const reviewFindingConclude = defineTool({
  name: "review_finding_conclude",
  description:
    "给审核意见下结论：fixed（已改，给 fix_commit：这个任务合入请求分支上的提交号，GIX 核得到才收）/ wont_fix（不改，detail 写理由）/ out_of_scope（范围外，转成线索：给已有线索编号 lead，或不给由 GIX 自动录一条 L-n）。结论下错了，合入前可以再调一次改正（只能改一次）。",
  input: z.object({
    project: z.string(),
    finding: z.string().describe("review_finding_add 返回的 id（可只给前 8 位）"),
    conclusion: z.enum(["fixed", "wont_fix", "out_of_scope"]),
    detail: z.string().max(4000).optional(),
    fix_commit: z.string().optional(),
    lead: z.string().optional(),
  }),
  http: { method: "POST", path: "/api/review/findings/conclude" },
  // 第二轮 R4（L-90）：MCP 只回编号和结论（意见原文不回显；HTTP 不变）
  mcpResult: (d) => pickKeys(d as Obj, ["id", "conclusion", "fix_commit", "lead_code"]),
  async handler(ctx, i) {
    const f = await concludeFinding(ctx, i, (row, ref) => resolveFixCommit(ctx, row, ref));
    return { data: f, next: { text: f.lead_code ? `已转线索 ${f.lead_code}` : "已下结论", waiting_on: "none" } };
  },
});


const Reviewer = z.enum(["codex", "claude", "glm"]);
const WAIT_MAX = 900;

/** 到 / 超出建议轮数的提示：人配的写「你设的」，项目默认 / GIX 建议照实写 */
const limitText = (v: ReviewRunView) => {
  const whose = v.configured_by === "human" ? "你设的" : v.configured_by === "project" ? "项目默认的" : "建议的";
  return v.over_limit ? `超出${whose} ${v.limit} 轮` : `已到${whose} ${v.limit} 轮`;
};
const runConf = (v: ReviewRunView) => [v.model, effortText(v.effort)].filter(Boolean).join(" · ");

const reviewNext = (v: ReviewRunView): Next => {
  switch (v.status) {
    case "running":
      return {
        text: `${v.run}：GIX 已拉起 ${v.reviewer}${runConf(v) ? `（${runConf(v)}）` : ""} 审第 ${v.n} 轮（提交 ${v.commit.slice(0, 8)}${v.configured_label ? `；按开工约定的审法，${v.configured_label}` : ""}${v.over_limit ? `；${limitText(v)}，只是提示` : ""}）；用 review_run_status run=${v.run} wait_seconds=… 等它结束`,
        waiting_on: "evidence",
      };
    case "waived":
      return { text: `${v.run} 没审成（${v.error ?? "原因未记"}），人已决定这次不审${v.waived ? `（${v.waived.by}：${v.waived.reason}）` : ""}；合入门不再因它拦`, waiting_on: "none" };
    case "failed":
    case "aborted":
      return { text: `${v.run} 没审成（${v.error ?? v.status}）；不算一轮，修好环境后重调 review_run`, waiting_on: "agent" };
    case "done":
      // gix#10023：判停结论在前——收敛了明说「不必再审」；没收敛说挡门的几条；重复出现交人
      if (v.converge) {
        const what = v.kind === "recheck" ? `${v.run} 收尾复核` : `${v.run} 第 ${v.n} 轮`;
        if (v.converge.converged)
          return { text: `${what}：${v.converge_text}${v.open ? `；还有 ${v.open} 条意见没结论，逐条下结论` : ""}；之后又提交修复的话，GIX 会要求补一次只看修复的复核；可以 gate_check`, waiting_on: "agent" };
        if (v.converge.repeat.length)
          return { text: `${what}：${v.converge_text}。合入门上有一条归人的缺项，等人决定回开始门还是接着修；先把意见逐条下结论`, waiting_on: "human" };
        return { text: `${what}：${v.converge_text}；逐条修、用 review_finding_conclude 下结论，修完再调 review_run（只审修复）${(v.n ?? 0) >= v.limit ? `（${limitText(v)}，只是提示，不拦）` : ""}`, waiting_on: "agent" };
      }
      // G12：轮数只作提示，不转等人；以前出过的「到上限」卡（v.card）只在数据里展示，不左右下一步
      if (v.open) return { text: `${v.run} 第 ${v.n} 轮：${v.findings} 条阻塞意见，逐条修、用 review_finding_conclude 下结论；需要时修完再调 review_run 审第 ${(v.n ?? 0) + 1} 轮${(v.n ?? 0) >= v.limit ? `（${limitText(v)}，只是提示，不拦）` : ""}`, waiting_on: "agent" };
      return { text: `${v.run} 第 ${v.n} 轮：${v.findings ? "意见都已下结论" : "没有阻塞问题"}；可以 gate_check`, waiting_on: "agent" };
  }
};

export const reviewRun = defineTool({
  name: "review_run",
  description: [
    "门前交叉审核：GIX 按开工约定里的审法（人在开始门配的 / 项目默认 / GIX 建议）自己拉起和执行者不同的模型做只读审核，你不用拉起、也不转述；免审就不拉起（报 review_skipped）。约定里的审法要改走 start_back。",
    `审核者自己记意见（带严重度等标签），审完你逐条下结论。每次审完 GIX 判停：没有「高 / 严重」和修复引起的回归就算收敛、不必再审，剩下的中低意见自动录成线索；第 2 轮起只审上一次审过的提交 → 头提交（即修复）；收敛后又提交修复，再调一次就是只看修复的收尾复核（不算轮数）。合入门要求：不在审、最近一次审成了、意见都有结论、收敛后的修复复核过。`,
    "默认立即返回审核号（后台在审）；给 wait_seconds 等结果。带 sessionId（执行者自己的会话号）。",
  ].join("\n"),
  input: z
    .object({
      project: z.string(),
      task: z.string().describe("任务：项目#issue号 / #号"),
      reviewer: Reviewer.optional().describe("指定审核者种类；不给按执行者种类和项目默认表选；不能和执行者同一种"),
      mr_iid: z.number().int().positive().optional().describe("审哪个合入请求的头提交；不给用任务登记的"),
      wait_seconds: z.number().int().min(0).max(WAIT_MAX).optional(),
    })
    .strict(),
  http: { method: "POST", path: "/api/review/runs" },
  async handler(ctx, i) {
    let v = await startReview(ctx, i);
    if (i.wait_seconds) {
      await awaitReview(v.run_id, i.wait_seconds * 1000);
      v = (await listReviews(ctx, { project: i.project, task: i.task, run: v.run }))[0]!;
    }
    return { data: v, next: reviewNext(v) };
  },
});

export const reviewRunStatus = defineTool({
  name: "review_run_status",
  description: "看交叉审核：给 run（RV-…）看那一次（可带 wait_seconds 等它结束），否则列本任务最近几次：审核者、第几轮、意见数、没结论的条数、是否超出建议轮数（over_limit）。",
  input: z
    .object({ project: z.string(), task: z.string(), run: z.string().optional(), wait_seconds: z.number().int().min(0).max(WAIT_MAX).optional() })
    .strict(),
  readOnly: true,
  async handler(ctx, i) {
    if (i.run && i.wait_seconds) {
      const [v] = await listReviews(ctx, { project: i.project, task: i.task, run: i.run });
      if (v?.status === "running") await awaitReview(v.run_id, i.wait_seconds * 1000);
    }
    const runs = await listReviews(ctx, i);
    return { data: { runs }, next: runs[0] ? reviewNext(runs[0]) : { text: "还没有交叉审核：调 review_run", waiting_on: "agent" } };
  },
});

export const reviewDone = defineTool({
  name: "review_done",
  description: "GIX 拉起的审核者在记完全部意见后交完成回执（只交一次）：记了几条、一两句结论。没交回执、或条数和实际记下的对不上，这次审核不算审完、不算一轮。带提示词里给的审核会话号 sessionId。",
  input: z.object({ project: z.string(), task: z.string(), findings: z.number().int().min(0), summary: z.string().min(1).max(2000) }).strict(),
  async handler(ctx, i) {
    const r = await recordReceipt(ctx, i);
    return { data: r, next: { text: "完成回执已收到；结束会话即可，GIX 会补原话并判这一轮", waiting_on: "none" } };
  },
});

export const reviewConfig = defineTool({
  name: "review_config",
  description: "人改项目的默认审核者（执行者种类 → 审核者种类，如 { claude: \"codex\", codex: \"claude\", glm: \"codex\" }）；没写的沿用默认表。",
  input: z.object({ project: z.string(), defaults: z.object({ claude: Reviewer.optional(), codex: Reviewer.optional(), glm: Reviewer.optional() }).strict() }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const d = await setReviewDefaults(ctx, i);
    return { data: { project: i.project, defaults: d }, next: { text: "已改项目默认审核者", waiting_on: "none" } };
  },
});

export const reviewPolicy = defineTool({
  name: "review_policy",
  description:
    "gix#10016：人设项目的默认审法（开始门「怎么审」先预填它，单个任务在开始门覆盖）。policy = { mode: skip 免审、你自己把关 | review 要审, rounds: [{ reviewer?, model?, effort? }], note? }；policy = null 清掉（回到用 GIX 按风险算的建议）。不带 policy 只读：当前默认和本机可选的审核者 / 模型 / 推理强度。只给人。",
  input: z.object({ project: z.string(), policy: ReviewPlan.nullable().optional() }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/review/policy" },
  async handler(ctx, i) {
    const p = await ctx.deps.db.query<{ id: string; review_policy: unknown }>("select id, review_policy from project where key = $1", [i.project]);
    if (!p.rows[0]) throw new GixError("not_found", `项目 ${i.project} 不存在`, "project_list 看已登记项目");
    const options = reviewerOptions(ctx.deps);
    if (i.policy === undefined) {
      const cur = ReviewPlan.safeParse(p.rows[0].review_policy);
      const policy = cur.success ? cur.data : null;
      return { data: { project: i.project, policy, text: policy ? planText(policy) : null, options }, next: { text: policy ? `项目默认审法：${planText(policy)}` : "项目没设默认审法：开始门预填 GIX 按风险算的建议", waiting_on: "none" } };
    }
    const policy = i.policy ? checkPlan(i.policy, options, { where: "项目默认审法" }) : null;
    await runWrite(ctx.deps.db, ctx.actor, { action: "review.policy", projectId: p.rows[0].id, requestId: ctx.requestId }, async (w) => {
      await w.tx.query("update project set review_policy = $2 where id = $1", [p.rows[0]!.id, policy ? JSON.stringify(policy) : null]);
      w.emit({ action: "review.policy", projectId: p.rows[0]!.id, subjectType: "project", subjectId: p.rows[0]!.id, payload: { project: i.project, policy, was: p.rows[0]!.review_policy ?? null } });
    });
    return {
      data: { project: i.project, policy, text: policy ? planText(policy) : null, options },
      next: { text: policy ? `已设项目默认审法：${planText(policy)}；之后新出的开始门卡按它预填，已确认的任务不变` : "已清掉项目默认审法：开始门预填 GIX 按风险算的建议", waiting_on: "none" },
    };
  },
});

export const reviewAllow = defineTool({
  name: "review_allow",
  description: `人放行本任务再审一轮交叉审核（建议轮数默认 ${MAX_REVIEW_ROUNDS}，每放行一次多一轮；精简改造 B2 后超出只提示，放行不再是再审的必要条件，只留痕）；必填原因。只给人（gix#10010 / L-35）。`,
  input: z.object({ project: z.string(), task: z.string(), reason: z.string().min(1).max(500) }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/review/allow" },
  async handler(ctx, i) {
    const d = await allowReview(ctx, i);
    return { data: d, next: { text: `已放行：${d.task} 交叉审核建议轮数 ${d.limit} 轮（已审完 ${d.rounds_done} 轮）；执行者可再调 review_run`, waiting_on: "agent" } };
  },
});

export const reviewWaive = defineTool({
  name: "review_waive",
  description: "最近一次交叉审核没审成（failed / aborted）时，人决定这次不审：记成 waived 并留原因，合入门不再因它出缺项。必填原因。只给人（精简改造 B2）。",
  input: z.object({ project: z.string(), task: z.string(), reason: z.string().min(1).max(500) }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/review/waive" },
  async handler(ctx, i) {
    const d = await waiveReview(ctx, i);
    return { data: d, next: { text: `已记下：${d.task} 的 ${d.run} 不审（原 ${d.was}）；重跑 gate_check`, waiting_on: "agent" } };
  },
});

export { isDocPath } from "./plan.ts";
import { isDocPath } from "./plan.ts";

export const reviewSkip = defineTool({
  name: "review_skip",
  description:
    "很简单的任务，智能体自己决定免掉换模型审核（第 17 版 M7）：记一条「免审 + 理由」，任务视图和放行门都显示「智能体判断任务很简单，免了」并带理由。" +
    "什么算很简单：只改文档、注释、文案，没有代码改动（技能 gix-claim 的 review.md）。常规任务都要审（review_run）；拿不准就审。" +
    "免了以后又跑了审核，按审核结果显示。理由必填，写清为什么简单（改了哪些、没动哪些）。",
  input: z.object({
    project: z.string().optional(),
    task: z.string().describe("任务：项目#号 / #号"),
    sessionId: z.string().optional().describe("智能体会话 id"),
    reason: z.string().min(1).max(2000).describe("为什么很简单：改了哪些、没动哪些（例如「只改接入文档一节，没有代码改动；示例已在示例工程跑过」）"),
  }),
  http: { method: "POST", path: "/api/review/skip" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    if (["merged", "done", "dropped"].includes(t.status)) throw new GixError("task_closed", `${t.code} 已是「${t.status}」`, "合入 / 关了的任务不用再记免审");
    const actor = roundActor(ctx.actor, i.sessionId);
    // gix#10016：开工约定里人确认过「要审」，智能体不能自己免掉（要改走回开始门）
    const guard = async (q: Parameters<typeof startContractOf>[0]) => {
      const c = await startContractOf(q, t.id);
      if (c?.review?.mode === "review" && c.review_locked)
        throw new GixError("bad_input", `${t.code} 的开工约定里定了要审（${BY_LABEL[c.review.by]}：${planText(c.review)}），智能体不能自己免掉`, "按约定调 review_run；真要免审，回开始门改审法（start_back，选项带 review: { mode: \"skip\" }）");
    };
    await guard(ctx.deps.db);
    // 只提示不拦：方案影响范围或合入请求改动里有不是文档的文件 → 提醒常规任务要审
    const paths = (
      await ctx.deps.db.query<{ p: string }>(
        `select unnest(impact_paths) as p from plan_doc where task_id = $1 and phase = 'plan' and version = (select max(version) from plan_doc where task_id = $1 and phase = 'plan')`,
        [t.id],
      )
    ).rows.map((r) => r.p);
    const code = paths.filter((p) => !isDocPath(p));
    await runWrite(ctx.deps.db, actor, { action: "review.skip", projectId: t.project_id, requestId: ctx.requestId }, async (w) => {
      // 审核 RV-e4f656a4 第 4 条：和开始门确认 / 回开始门授权同一把任务锁，锁住后再核一次审法
      await lockTask(w.tx, t.id);
      await guard(w.tx);
      await w.tx.query("insert into review_skip(task_id, reason, by, at) values ($1,$2,$3,$4)", [t.id, i.reason.trim(), actorText(actor), ctx.deps.now().toISOString()]);
      w.emit({ action: "review.skip", projectId: t.project_id, subjectType: "task", subjectId: t.id, payload: { task_id: t.id, task: t.code, reason: i.reason.trim(), code_paths: code.slice(0, 20), at: ctx.deps.now().toISOString() } });
    });
    const p = await projectById(ctx.deps.db, t.project_id);
    const hint = code.length ? `方案影响范围里有不是文档的文件（${code.slice(0, 3).join("、")}${code.length > 3 ? " 等" : ""}）：有代码改动的常规任务都要审，确认真的很简单再免` : null;
    return {
      data: { task: taskRef(p.key, t), skipped: true, reason: i.reason.trim(), ...(hint ? { hint } : {}) },
      next: { text: `已记 ${taskRef(p.key, t)} 免审：放行门显示「智能体判断任务很简单，免了」和理由${hint ? `。注意：${hint}` : ""}`, waiting_on: "agent" },
    };
  },
});

export const module = defineModule({ name: "review", owner: "W2", tools: [reviewFindingAdd, reviewFindingConclude, reviewBatchFinalize, reviewBatchGet, reviewRun, reviewRunStatus, reviewDone, reviewConfig, reviewPolicy, reviewAllow, reviewWaive, reviewSkip] });
