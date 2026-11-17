import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { addFinding, concludeFinding, finalizeBatch, getBatch } from "./service.ts";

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

export const module = defineModule({ name: "review", owner: "W2", tools: [reviewFindingAdd, reviewFindingConclude, reviewBatchFinalize, reviewBatchGet] });
