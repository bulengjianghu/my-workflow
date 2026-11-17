import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import type { Next } from "../../tools/result.ts";
import { addFinding, concludeFinding, finalizeBatch, getBatch } from "./service.ts";
import { allowReview, awaitReview, listReviews, MAX_REVIEW_ROUNDS, recordReceipt, setReviewDefaults, startReview, type ReviewRunView } from "./run.ts";

/** 审核意见：review_finding_add / review_finding_conclude（W2）。 */

export const reviewFindingAdd = defineTool({
  name: "review_finding_add",
  description: "记一条审核意见（换模型审核或人提的），原文照录。模型审核由审核者本人调用：带 sessionId（审核者自己的会话号，记为审核者身份）、reviewer_executor、prompt，原始输出可同时给 raw_output。同一轮的后续意见带第一条返回的 batch。未下结论的意见会挡住合入门；每条都要用 review_finding_conclude 下结论。",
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
  }),
  http: { method: "POST", path: "/api/review/findings" },
  async handler(ctx, i) {
    const f = await addFinding(ctx, i);
    return { data: { finding: f.id, ...f }, next: { text: "改完或决定不改后用 review_finding_conclude 下结论", waiting_on: "agent" } };
  },
});

export const reviewBatchFinalize = defineTool({
  name: "review_batch_finalize",
  description: "模型审核进程结束后，把审核者的完整原始输出（如 codex exec -o 写出的文件）补进这一轮，只补一次、不能覆盖；通常由执行者调用，GIX 记下收尾人。没收尾的模型审核批次挡合入门。",
  input: z.object({ project: z.string(), task: z.string(), batch: z.uuid(), raw_output: z.string().min(1).max(100000) }),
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
  http: { method: "GET", path: "/api/review/batches/:batch" },
  async handler(ctx, i) { return { data: await getBatch(ctx, i), next: { text: "已读取审核批次原文", waiting_on: "none" } }; },
});

export const reviewFindingConclude = defineTool({
  name: "review_finding_conclude",
  description:
    "给审核意见下结论：fixed（已改，给 fix_commit）/ wont_fix（不改，detail 写理由）/ out_of_scope（范围外，转成线索：给已有线索编号 lead，或不给由 GIX 自动录一条 L-n）。",
  input: z.object({
    project: z.string(),
    finding: z.string().describe("review_finding_add 返回的 id（可只给前 8 位）"),
    conclusion: z.enum(["fixed", "wont_fix", "out_of_scope"]),
    detail: z.string().max(4000).optional(),
    fix_commit: z.string().optional(),
    lead: z.string().optional(),
  }),
  http: { method: "POST", path: "/api/review/findings/conclude" },
  async handler(ctx, i) {
    const f = await concludeFinding(ctx, i);
    return { data: f, next: { text: f.lead_code ? `已转线索 ${f.lead_code}` : "已下结论", waiting_on: "none" } };
  },
});


const Reviewer = z.enum(["codex", "claude", "glm"]);
const WAIT_MAX = 900;

const reviewNext = (v: ReviewRunView): Next => {
  switch (v.status) {
    case "running":
      return { text: `${v.run}：GIX 已拉起 ${v.reviewer} 审第 ${v.n} 轮（提交 ${v.commit.slice(0, 8)}）；用 review_run_status run=${v.run} wait_seconds=… 等它结束`, waiting_on: "evidence" };
    case "failed":
    case "aborted":
      return { text: `${v.run} 没审成（${v.error ?? v.status}）；不算一轮，修好环境后重调 review_run`, waiting_on: "agent" };
    case "done":
      if (v.card) return { text: `${v.run} 第 ${v.n} 轮：${v.findings} 条意见，${v.open} 条没结论；已满 ${v.limit} 轮，出了 ${v.card} 等人决定`, waiting_on: "human", command: `gix3 card ${v.card}` };
      if (v.open) return { text: `${v.run} 第 ${v.n} 轮：${v.findings} 条阻塞意见，逐条修、用 review_finding_conclude 下结论${(v.n ?? 0) < v.limit ? `，修完再调 review_run 审第 ${(v.n ?? 0) + 1} 轮` : ""}`, waiting_on: "agent" };
      return { text: `${v.run} 第 ${v.n} 轮：${v.findings ? "意见都已下结论" : "没有阻塞问题"}；可以 gate_check`, waiting_on: "agent" };
  }
};

export const reviewRun = defineTool({
  name: "review_run",
  description: [
    "门前交叉审核（L-25）：GIX 自己拉起和执行者不同的模型做只读审核，你不用手动拉起、也不转述。",
    "GIX 按调用方会话的执行记录判执行者是哪种模型（Claude 执行→Codex 审，Codex 执行→Opus 审，GLM 执行→Codex 审；项目可改），在合入请求头提交的临时副本里无界面拉起审核者，带好令牌、审核会话号和只抓阻塞问题的提示词；",
    `审核者经 gix3 自己记意见，结束后 GIX 补原话（身份由 GIX 确认）。只算审完的，默认最多 ${MAX_REVIEW_ROUNDS} 轮（人可 gix3 review allow 放行多审一轮）；到上限后还有没结论的意见会出等你卡。`,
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
  description: "看交叉审核：给 run（RV-…）看那一次（可带 wait_seconds 等它结束），否则列本任务最近几次：审核者、第几轮、意见数、没结论的条数、等你卡。",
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
  description: "GIX 拉起的审核者在记完全部意见后交完成回执（只交一次）：记了几条、一两句结论。没交回执、或条数和实际记下的对不上，这次审核不算审完、不算一轮。只认这次审核的令牌。",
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
  async handler(ctx, i) {
    const d = await setReviewDefaults(ctx, i);
    return { data: { project: i.project, defaults: d }, next: { text: "已改项目默认审核者", waiting_on: "none" } };
  },
});

export const reviewAllow = defineTool({
  name: "review_allow",
  description: `人放行本任务再审一轮交叉审核（默认最多 ${MAX_REVIEW_ROUNDS} 轮，每放行一次多一轮）；必填原因，如「方向改了，新代码没审过」。只给人（gix#10010 / L-35）。`,
  input: z.object({ project: z.string(), task: z.string(), reason: z.string().min(1).max(500) }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/review/allow" },
  async handler(ctx, i) {
    const d = await allowReview(ctx, i);
    return { data: d, next: { text: `已放行：${d.task} 交叉审核上限 ${d.limit} 轮（已审完 ${d.rounds_done} 轮）；执行者可再调 review_run`, waiting_on: "agent" } };
  },
});

export const module = defineModule({ name: "review", owner: "W2", tools: [reviewFindingAdd, reviewFindingConclude, reviewBatchFinalize, reviewBatchGet, reviewRun, reviewRunStatus, reviewDone, reviewConfig, reviewAllow] });
