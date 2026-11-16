import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { addFinding, concludeFinding } from "./service.ts";

/** 审核意见：review_finding_add / review_finding_conclude（W2）。 */

export const reviewFindingAdd = defineTool({
  name: "review_finding_add",
  description: "记一条审核意见（换模型审核或人提的），原文照录；同一轮的多条带同一个 batch。未下结论的意见会挡住合入门；每条都要用 review_finding_conclude 下结论。",
  input: z.object({
    project: z.string(),
    task: z.string(),
    text: z.string().min(1).max(8000),
    by_kind: z.enum(["model", "human"]).describe("换模型审核 / 人"),
    by: z.string().max(200).optional().describe("审核者（模型名或人名）；不给记调用方"),
    batch: z.uuid().optional().describe("同一轮审核的后续意见带第一条返回的 batch（审核轮次按批次算）；不给 = 新开一轮"),
  }),
  http: { method: "POST", path: "/api/review/findings" },
  async handler(ctx, i) {
    const f = await addFinding(ctx, i);
    return { data: { finding: f.id, ...f }, next: { text: "改完或决定不改后用 review_finding_conclude 下结论", waiting_on: "agent" } };
  },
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

export const module = defineModule({ name: "review", owner: "W2", tools: [reviewFindingAdd, reviewFindingConclude] });
