import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { rejudgeIfJudged } from "../gate/service.ts";
import { roundActor } from "../round/service.ts";
import { projectById, resolveProject, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { Anchor, calibration, createQuestion, createReject, REASON_LABEL, RejectReason, replyQuestion, withdrawReject, writeRejectNote } from "./service.ts";

/**
 * 放行门追问 / 打回 / 开始判断校准（S7、S8）。
 * review_question、review_reject、start_calibration 只给人（CLI / HTTP）；question_reply 给智能体（MCP）。
 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");
const TaskRef = z.string().describe("任务：项目#号 / #号 / issue 链接");

export const reviewQuestion = defineTool({
  name: "review_question",
  description: "人在审阅页追问（看不懂缺解释）：锚在一条具体主张上（检查项 / 方案版本 / 任务模型 / 偏离项 / 文件），生成 Q-n，通过 updates 推给领任务的智能体。",
  input: z.object({
    project: Proj,
    task: TaskRef,
    text: z.string().min(1).max(4000).describe("问题原话"),
    anchor: Anchor.optional().describe("问的是哪条主张：check C1 / plan 版本号 / intent 条目 / deviation 偏离项 / file 路径"),
  }),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const q = await runWrite(ctx.deps.db, ctx.actor, { action: "question.ask", projectId: t.project_id, requestId: ctx.requestId }, (w) => createQuestion(w, t.id, i));
    const p = await projectById(ctx.deps.db, t.project_id);
    const ref = taskRef(p.key, t);
    return {
      data: { question: q.code, task: ref, text: q.text, anchor: q.anchor, at: q.created_at },
      next: { text: `已追问 ${q.code}，领 ${ref} 的智能体会在 updates 里看到并回答（附证据）`, waiting_on: "agent" },
    };
  },
});

export const questionReply = defineTool({
  name: "question_reply",
  description:
    "回答人在审阅页的追问（updates 里 kind=human_question，或任务包 / task_get 里没回答的 Q-n）。" +
    "用人的语言讲清楚，附证据链接（refs：证据 / 流水线 / 作业 / 代码位置 file:line / 图解地址）；回答引出图解要改的，再 plan_submit 交新一版图解。可以对同一条再答一次补充，以最新一次为准。",
  input: z.object({
    project: Proj,
    task: TaskRef,
    question: z.string().regex(/^[Qq]-\d+$/).describe("追问编号 Q-n"),
    sessionId: z.string().optional().describe("智能体会话 id"),
    text: z.string().min(1).max(8000).describe("回答"),
    refs: z.array(z.string().min(1).max(1000)).max(30).optional().describe("证据链接 / 位置"),
  }),
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const actor = roundActor(ctx.actor, i.sessionId);
    const out = await runWrite(ctx.deps.db, actor, { action: "question.reply", projectId: t.project_id, requestId: ctx.requestId }, (w) => replyQuestion(w, t.id, i));
    const p = await projectById(ctx.deps.db, t.project_id);
    const hint = out.refs.length ? undefined : "回答没附证据链接（refs）：人看不懂时多半要对照原始证据，能附就附";
    return {
      data: { question: out.question, task: taskRef(p.key, t), refs: out.refs, at: out.at, again: out.again, ...(hint ? { hint } : {}) },
      next: { text: `已回答 ${out.question}，人在审阅页看到；回答引出图解要改的，plan_submit 交新一版图解`, waiting_on: "human" },
    };
  },
});

export const reviewReject = defineTool({
  name: "review_reject",
  description:
    "人打回（放行门不放）：不给 anchor = 整单打回（本轮结束、任务回到执行中）；给 anchor（kind=deviation，ref=对照卡号 d1 / g1）= 只打回那一处，撤出前挡门、其余改动不动。" +
    "理由分类 direction 方向不对 / unclear 看不懂（追问了还不懂）/ evidence 证据不足 / other 其他，加原话。能用 review_reject_undo 撤销。" +
    "记一条打回记录，同一事务里记一条人的审核意见（未下结论挡合入门，智能体 review_finding_conclude 下结论后放行）；门判过的任务自动重判。" +
      "并在 MR 上另写一条「GIX 打回」备注（不动 GIX 合入门备注）；GitLab 写失败不影响记录。",
  input: z.object({
    project: Proj,
    task: TaskRef,
    mr_iid: z.number().int().positive().optional().describe("合入请求号；不填取本任务最近登记的一个"),
    reason: RejectReason.default("other"),
    text: z.string().min(1).max(4000).describe("打回原话"),
    anchor: Anchor.extend({ what: z.string().max(400).optional() }).optional().describe("只打回某一处：{ kind: 'deviation', ref: 'd1' }；不给 = 整单打回"),
  }),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const rej = await runWrite(ctx.deps.db, ctx.actor, { action: "review.reject", projectId: t.project_id, requestId: ctx.requestId }, (w) => createReject(w, ctx.deps, t.id, i));
    const task = await taskById(ctx.deps.db, t.id);
    const note = await writeRejectNote(ctx.deps, ctx.deps.db, rej, task);
    // 门判过的任务：多了一条未结论的人工意见，重判让门变红（照 plan_submit / evidence_fetch）
    const regate = await rejudgeIfJudged(ctx, t.id);
    const p = await projectById(ctx.deps.db, t.project_id);
    const ref = taskRef(p.key, task);
    const noteText = note.skipped ? "（本任务没登记合入请求，没写 MR 备注）" : note.ok ? `，已在 !${rej.mr_iid} 上写打回备注` : `；MR 备注没写上（${note.error}），打回已记`;
    return {
      data: { task: ref, id: rej.id, scope: rej.scope, anchor: rej.anchor, consequence: rej.consequence, reason: rej.reason, reason_label: REASON_LABEL[rej.reason], text: rej.text, mr_iid: rej.mr_iid, at: rej.created_at, finding: rej.finding_id, note, regate },
      next: {
        text: `已${rej.scope === "part" ? `打回这一处「${rej.anchor?.what ?? rej.anchor?.ref ?? ""}」` : "整单打回"} ${ref}（${REASON_LABEL[rej.reason]}）${noteText}；记为人工审核意见 ${rej.finding_id.slice(0, 8)}，未下结论前挡合入门` +
          (regate ? (regate.error ? `（门重判出错：${regate.error}）` : `，门已重判：${regate.result}`) : "") + "；领任务的智能体会在 updates 里看到",
        waiting_on: "agent",
      },
    };
  },
});

export const reviewRejectUndo = defineTool({
  name: "review_reject_undo",
  description: "人撤销打回（第 17 版 R5）：打回记录不删，记下撤销；对应的人工审核意见不再挡门，门判过的任务自动重判。智能体已经处理过的打回不能撤销。",
  input: z.object({
    project: Proj,
    task: TaskRef,
    reject: z.string().min(4).max(64).optional().describe("打回记录号（task_get feedback.rejects[].id 或前 8 位）；不填撤销最近一条还在生效的"),
    note: z.string().max(4000).optional().describe("撤销的原因（可不写）"),
  }),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "review.reject_withdraw", projectId: t.project_id, requestId: ctx.requestId }, (w) => withdrawReject(w, ctx.deps.now(), t.id, i));
    const regate = await rejudgeIfJudged(ctx, t.id);
    const p = await projectById(ctx.deps.db, t.project_id);
    const ref = taskRef(p.key, t);
    return {
      data: { task: ref, reject: out.id, scope: out.scope, anchor: out.anchor, at: out.at, regate },
      next: { text: `已撤销 ${ref} 的${out.scope === "part" ? "这处打回" : "整单打回"}${regate ? (regate.error ? `（门重判出错：${regate.error}）` : `，门已重判：${regate.result}`) : ""}`, waiting_on: "none" },
    };
  },
});

export const startCalibration = defineTool({
  name: "start_calibration",
  description: "开始判断校准（D4 观察）：按任务列第一版开始档案的 readiness 和打回分类，汇总「判断 ready 却被以方向不对打回」的比例。",
  input: z.object({ project: Proj, since: z.string().datetime({ offset: true }).optional().describe("只看这之后开始的任务（ISO 时间）") }),
  readOnly: true,
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const out = await calibration(ctx.deps.db, p, i.since ?? null);
    return { data: { project: p.key, since: i.since ?? null, ...out } };
  },
});

export const module = defineModule({ name: "feedback", owner: "W5", tools: [reviewQuestion, questionReply, reviewReject, reviewRejectUndo, startCalibration] });
export { feedbackOf, unansweredFor, type Feedback } from "./service.ts";
