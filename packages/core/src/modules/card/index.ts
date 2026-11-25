import { z } from "zod";
import { CardStatus, CardType, DecideVia, AskMode } from "../../domain/enums.ts";
import type { Queryable } from "../../db/pool.ts";
import { cutText, FULL_HINT, omitKeys, pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { actorText } from "../../domain/actor.ts";
import { roundActor } from "../round/service.ts";
import { CARD_TYPE_LABEL, computeNext } from "../task/next.ts";
import { projectById, resolveCard, resolveTask, taskById, taskRef, type CardRow } from "../task/repo.ts";
import { taskStateOf } from "../task/state.ts";
import { resolveExplain } from "../plan/explain.ts";
import { intentCounts, type StoredIntent } from "../plan/start.ts";
import { normalizeIntent } from "../plan/intent-lint.ts";
import { AskOption, AskReversible, askTemplateHint, createAsk, type OptionNote } from "./ask.ts";
import { checkDecideCaller, decideCard, runCardAfterCommit } from "./decide.ts";
import { Revision, revokeContract, startContractOf } from "../plan/contract.ts";
import { ReviewPlan } from "../review/plan.ts";
import { BackInput, backsOf, openBack } from "../plan/back.ts";
import { rejudgeIfJudged } from "../gate/service.ts";

/**
 * 卡（K1）：card_list / card_get / card_decide / ask_human。
 * 「等你」排序（原型第 4 版 Z2）：发问 · 停着等 → 发问 · 先按建议做 → 立项 → 审批 / 绕过；同类按等待时长。
 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省（卡号全局唯一时也可省）");

/** 排序键：数字越小越靠前 */
export function waitRank(c: Pick<CardRow, "type" | "payload">): number {
  if (c.type === "ask") return c.payload.mode === "proceeding" ? 3 : 1;
  if (c.type === "start" || c.type === "back") return 2;
  if (c.type === "intake") return 4;
  return 5;
}

export function intakeBlocks(payload: Record<string, unknown>) {
  const leads = (payload.leads as Array<Record<string, unknown>> | undefined) ?? [];
  const draft = (payload.draft as { depends_on?: string[] } | undefined) ?? {};
  const authorize = (payload.authorize as Record<string, unknown> | undefined) ?? {
    leads: leads.map((l) => ({ code: l.code, kind: l.kind, text: l.text, source_type: l.source_type, decided: null })),
    priority: payload.priority ?? null,
    severity: payload.severity ?? null,
    depends_on: draft.depends_on ?? [],
  };
  // 任务模型：旧数据兼容（「智能体定」→ agent），按归一后的结果重算推断 / 智能体定的 / 待补到行条数（IQ-D1）
  const pi = (payload.intent as (StoredIntent & Record<string, unknown>) | null | undefined) ?? null;
  const intent = pi && Array.isArray(pi.statements) ? { ...normalizeIntent(pi), ...intentCounts(pi), lint: pi.lint ?? null } : pi;
  return { authorize, intent };
}

function startBlock(payload: Record<string, unknown>) {
  return {
    line: (payload.line as string | undefined) ?? null,
    worth: (payload.worth as string | undefined) ?? null,
    cost: payload.cost ?? null,
    items: (payload.items as unknown[] | undefined) ?? [],
    rewrite: payload.rewrite ?? null,
    revoked_from: payload.revoked_from ?? null,
    prefill: payload.prefill ?? null,
    // gix#10016：「怎么审」一块（预填、一句话、本机可选项、执行者种类）；旧卡没有为 null
    review: payload.review ?? null,
    doc_version: (payload.doc_version as number | undefined) ?? null,
    // gix#10014：三句人话、不画图的理由（开始门卡存在 payload 顶层；立项卡在 payload.intent 里）
    plain: payload.plain ?? (payload.intent as { plain?: unknown } | null | undefined)?.plain ?? null,
    no_explain: payload.no_explain ?? (payload.intent as { no_explain?: unknown } | null | undefined)?.no_explain ?? null,
    // 融合 W3 G1：架构落点（不改结构的任务、旧卡为 null）
    landing: payload.landing ?? null,
    // 第三轮 S3：小档 / 标准档（旧卡为 null，界面照标准档画）
    tier: payload.tier ?? null,
    // 第三轮 S2：落点图例（旧卡、不改结构的为 null）
    legend: payload.legend ?? null,
  };
}

async function cardView(q: Queryable, c: CardRow, now: Date) {
  const t = c.task_id ? await taskById(q, c.task_id) : null;
  const p = await projectById(q, c.project_id);
  const ask = c.type === "ask";
  const q0 = c.questions[0];
  return {
    code: c.code,
    type: c.type,
    type_label: CARD_TYPE_LABEL[c.type],
    status: c.status,
    reason: c.reason,
    reason_text: c.reason_text,
    title: c.title,
    project: p.key,
    task: t ? { ref: taskRef(p.key, t), code: t.code, title: t.title, kind: t.kind, ...(await taskStateOf(q, t)) } : null,
    /** 发问卡：blocking 智能体停着等 / proceeding 智能体先按建议做；其余卡 null */
    mode: ask ? ((c.payload.mode as string | undefined) ?? "blocking") : null,
    wait_rank: waitRank(c),
    ask: ask
      ? {
          question: q0?.text ?? c.title,
          context: (c.payload.context as string | null) ?? null,
          /** 选项带业务说明（effect 业务上会看到什么 / change_cost 以后改的代价）；旧卡没有就是 null */
          options: (q0?.options ?? []).map((o) => {
            const n = ((c.payload.option_notes as Record<string, OptionNote> | undefined) ?? {})[o.id];
            return { ...o, effect: n?.effect ?? null, change_cost: n?.change_cost ?? null };
          }),
          /** 能否回退（卡级）；旧卡 null */
          reversible: (c.payload.reversible as AskReversible | null | undefined) ?? null,
          suggestion: q0?.suggestion ?? null,
          why_human: (c.payload.why_human as string | null) ?? null,
          before_mr: (c.payload.before_mr as boolean | undefined) ?? null,
          legacy_type: (c.payload.legacy_type as string | undefined) ?? null,
        }
      : null,
    /** 立项卡第一层两块（开始门 S3）：authorize 要不要做 + 轻重缓急；intent 任务模型（没带为 null）。旧卡从 payload 里补 authorize */
    intake: c.type === "intake" ? intakeBlocks(c.payload) : null,
    /** P1 开始门卡 / 立项卡：条文（带 id，逐条标对错用）、一句话、值不值得做、代价、重写时相对旧卡改了什么；任务当前的开工约定 */
    start: c.type === "start" || c.type === "intake"
      ? {
          ...startBlock(c.payload),
          // gix#10017：任务现有的检查项编号（上层的 C 编号按它判在不在、能不能点；立项卡还没有任务为 null，界面改认「怎么算做到」里以「Cn：」开头的条文）
          checks: t ? (await q.query<{ code: string }>(`select code from "check" where task_id = $1 and status = 'active' order by code`, [t.id])).rows.map((r) => r.code) : null,
          // 第二轮 R1：立项卡「怎么验收」（检查项草案逐条：编号、名字、类别、取证命令；没带草案为 null）。只给立项卡，开始门卡不变
          ...(c.type === "intake" ? { accept: c.payload.accept ?? null } : {}),
        }
      : null,
    start_contract: t && (c.type === "start" || c.type === "intake" || c.type === "back") ? await startContractOf(q, t.id) : null,
    /** 融合 W4 G10 说明书卡：架构台的请求（种类、情境、人拥有的文件与 diff、影响、执行机要跑的命令、在架构台里看）与执行机落盘结果 */
    arch: c.type === "arch" ? { ...((c.payload.arch as Record<string, unknown>) ?? {}), exec: c.payload.exec ?? null } : null,
    /** P2 回开始门：五种情况的哪一种、改前（约定里现在写的）、每个选项的改后、状态（待答 / 已授权 · 选了什么 / 已作废） */
    back: c.type === "back" && t ? ((await backsOf(q, t.id, now)).find((b) => b.code === c.code) ?? null) : null,
    explain_url: c.explain_url,
    questions: c.questions,
    missing_by_rule: c.missing_by_rule,
    payload: c.payload,
    created_at: c.created_at,
    waited_minutes: Math.max(0, Math.round(((c.decided_at ? Date.parse(c.decided_at) : now.getTime()) - Date.parse(c.created_at)) / 60000)),
    decided:
      c.status === "pending"
        ? null
        : {
            answers: c.answers,
            answer_label: q0 && c.answers?.[q0.id] ? (q0.options.find((o) => o.id === c.answers![q0.id])?.label ?? null) : null,
            text: (c.answers?._text as string | undefined) ?? null,
            by: c.decided_by,
            at: c.decided_at,
            via: c.via,
            quote: c.quote,
          },
  };
}

export const cardList = defineTool({
  name: "card_list",
  description: "列卡（默认只列待确认，即「等你」）。可按类型、任务筛。排序：发问 · 停着等 → 发问 · 先按建议做 → 立项 → 审批 / 绕过；同类等得久的在前。",
  input: z.object({ project: Proj, status: z.array(CardStatus).optional(), type: z.array(CardType).optional(), task: z.string().optional().describe("任务：项目#号 / #号") }),
  readOnly: true,
  http: { method: "GET", path: "/api/cards" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    const taskId = i.task ? (await resolveTask(q, i.task, i.project)).id : null;
    const r = await q.query(
      `select c.* from card c join project p on p.id = c.project_id
       where ($1::text is null or p.key = $1) and c.status = any($2) and ($3::text[] is null or c.type = any($3)) and ($4::uuid is null or c.task_id = $4)
       order by c.created_at, c.no`,
      [i.task ? null : (i.project ?? null), i.status ?? ["pending"], i.type ?? null, taskId],
    );
    const now = ctx.deps.now();
    const cards = [];
    for (const row of r.rows) {
      const v = await cardView(q, row as CardRow, now);
      cards.push({
        code: v.code, type: v.type, type_label: v.type_label, status: v.status, title: v.title, project: v.project, task: v.task?.ref ?? null, task_title: v.task?.title ?? null,
        mode: v.mode, wait_rank: v.wait_rank, question: v.ask?.question ?? null, explain_url: v.explain_url, waited_minutes: v.waited_minutes,
      });
    }
    cards.sort((a, b) => a.wait_rank - b.wait_rank || b.waited_minutes - a.waited_minutes);
    return { data: { cards, count: cards.length } };
  },
});

/**
 * 瘦身 S3：card_get 在 MCP 上默认给摘要（卡类型、标题、状态、要人定的几件、人的回答），约 1–2k 字符；
 * 入参带 detail: "full" 给全卡。HTTP（界面）照旧拿全卡。detail 不在 zod 里：zod 本来就收下并丢掉多余的键，这里读原始入参。
 */
/** 摘要里的「改写过的条文号」：人确认 / 退回时逐条改写、删掉的（answers._revisions），重写卡相对旧卡新加的 */
function briefRevised(v: Obj): Obj {
  const decided = v.decided as { answers?: { _revisions?: Array<{ id: string; mode: string }> } } | null;
  const rv = decided?.answers?._revisions ?? [];
  const rw = (v.start as { rewrite?: { added?: Array<{ id: string }> } | null } | null)?.rewrite;
  return {
    ...(rv.length ? { revised: rv.map((r) => `${r.id}:${r.mode}`) } : {}),
    ...(rw?.added?.length ? { rewrite_added: rw.added.map((x) => x.id) } : {}),
  };
}

function cardBrief(v: Obj): Obj {
  const start = v.start as { items?: Obj[] } | null;
  const arch = v.arch as Obj | null;
  const back = v.back as Obj | null;
  const ask = v.ask as Obj | null;
  const task = v.task as { ref?: string } | null;
  const decided = v.decided as Obj | null;
  return {
    detail: "summary",
    ...pickKeys(v, ["code", "type", "type_label", "status", "title", "project", "mode", "reason_text", "waited_minutes", "explain_url"]),
    task: task?.ref ?? null,
    ...(ask ? { ask: { question: ask.question, why_human: cutText(ask.why_human, 200), suggestion: ask.suggestion ?? null } } : {}),
    questions: ((v.questions as Obj[] | null) ?? []).map((q) => ({
      id: q.id,
      text: cutText(q.text, 200),
      options: ((q.options as Obj[] | undefined) ?? []).map((o) => ({ id: o.id, label: cutText(o.label, 100) })),
      suggestion: (q.suggestion as { option?: string } | undefined)?.option ?? null,
    })),
    // 第二轮 R4（84 §5-3）：摘要不再带全部条文——只给条数、人改写 / 删过的条文号、重写卡相对旧卡加了哪几条；条文全文 detail: "full"
    ...(start?.items?.length ? { items_n: start.items.length, ...briefRevised(v) } : {}),
    ...((start as { accept?: { checks?: unknown[] } | null } | null)?.accept?.checks?.length ? { accept_n: (start as { accept: { checks: unknown[] } }).accept.checks.length } : {}),
    ...(arch ? { arch: { ...pickKeys(arch, ["type_label", "title"]), ...(arch.exec ? { exec: arch.exec } : {}) } } : {}),
    ...(back ? { back: pickKeys(back, ["case_label", "title", "status", "status_label"]) } : {}),
    decided: decided ? { ...omitKeys(decided, ["quote"]), ...(decided.quote ? { quote: cutText(decided.quote, 300) } : {}) } : null,
    more: FULL_HINT("card_get") + "（条文全文与出处、问题背景、每个选项的会怎样 / 代价、怎么验收、审法、payload）；对话里把卡摆给人时取全卡",
  };
}

export const cardGet = defineTool({
  name: "card_get",
  description: "看一张卡：默认给摘要（类型、标题、状态、要人定的几件、人的回答）；带 detail: \"full\" 给全卡（问题背景、选项的会怎样 / 代价、条文出处、审法等），对话内确认时用全卡原样摆给人。",
  input: z.object({ project: Proj, card: z.string().describe("卡号 K-n") }),
  readOnly: true,
  // 瘦身 S3：MCP 默认摘要；detail: "full" 给全卡（HTTP 不变）
  mcpSchema: { add: { detail: { type: "string", enum: ["summary", "full"], description: "summary（默认）= 类型、标题、状态、要人定的几件、人的回答；full = 全卡（在对话里把卡摆给人时用）" } } },
  mcpResult: (d, raw) => (raw.detail === "full" ? { ...(d as Obj), detail: "full" } : cardBrief(d as Obj)),
  async handler(ctx, i) {
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    return { data: await cardView(ctx.deps.db, c, ctx.deps.now()) };
  },
});

export const cardDecideTool = defineTool({
  name: "card_decide",
  description:
    "拍板一张卡（G7）。只在人明确回答后调：智能体必须 via=chat 并把人的原话原样放进 humanQuote，不得替人选；人用 CLI / 客户端时 via=cli / ui。" +
    "发问卡：decision=confirm，answers.q = 选项 id 和 / 或 text = 人写的回答（原话原样记，进过程时间线）。" +
    "立项卡：confirm 确认（建 issue、建任务）/ revise 退回重写（理由或逐条修订至少一样）/ shelve 先放着 / reject 不做（必填理由）。" +
    "开始门卡（start）：confirm 确认 / 按修订确认（answers 每道方向题都要选；revisions 逐条删掉或改成，人看过的条文来历变成「你确认过的」，方向的验收进约定和检查项）/ revise 退回重写（智能体重写开始档案，新卡只露出改了什么）。" +
    "立项卡也收 revisions，确认后人改过的条文和方向验收进开工约定。审批 / 绕过卡：confirm / reject（必填理由）。",
  input: z.object({
    project: Proj,
    card: z.string(),
    decision: z.enum(["confirm", "revise", "shelve", "reject"]),
    answers: z.record(z.string(), z.string()).optional().describe("问题 id → 选项 id（发问卡的问题 id 是 q）"),
    text: z.string().optional().describe("发问卡：人写的回答 / 补充"),
    reason: z.string().optional().describe("理由：不做必填；退回重写时理由和 revisions 至少一样"),
    revisions: z.array(Revision).optional().describe("开始门卡 / 立项卡：人逐条标的修订 [{ id 条文 id（卡 payload.items[].id）, mode: del 删掉 | rep 改成, text 改成什么, part? }]；人的原话照抄，不替人改写"),
    review: ReviewPlan.optional().describe("开始门卡 / 立项卡：人在「怎么审」里配的审法 { mode: skip 免审 | review 要审, rounds: [{ reviewer?, model?, effort? }], note? }；不给 = 按卡上预填的（项目默认 / GIX 建议）。智能体经对话代人确认时只照人的原话填"),
    tier: z.enum(["standard"]).optional().describe("立项卡 / 开始门卡退回重写时：人要改成标准档（小档卡上的「改成标准档」）"),
    via: DecideVia,
    humanQuote: z.string().optional().describe("via=chat 时必填：人在对话里的原话"),
  }),
  http: { method: "POST", path: "/api/cards/:card/decide" },
  async handler(ctx, i) {
    checkDecideCaller(ctx.actor, i);
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "card.decide", projectId: c.project_id, requestId: ctx.requestId }, (w) => decideCard(w, ctx.deps, c, i));
    runCardAfterCommit(ctx.deps, out.card);
    const taskId = c.task_id ?? (out.effects.task_id as string | undefined) ?? null;
    const task = taskId ? await taskById(ctx.deps.db, taskId) : null;
    const p = await projectById(ctx.deps.db, c.project_id);
    let next = task ? await computeNext(ctx.deps.db, task) : { text: "已处理", waiting_on: "none" as const };
    if (c.type === "ask") next = { text: `已回答 ${c.code} · 智能体下次查看时会看到（card_get / updates / task_claim）`, waiting_on: "agent", command: task ? `继续做 ${taskRef(p.key, task)}` : undefined };
    else if (c.type === "start" && i.decision === "revise")
      next = { text: `已退回 ${c.code} · 智能体按人的意见重写任务理解（plan_submit phase=start），新卡只露出改了什么`, waiting_on: "agent", command: task ? `继续做 ${taskRef(p.key, task)}` : undefined };
    else if (c.type === "back" && task) {
      // 授权后新增 / 改过判据的验收进合入判定：判过门的立刻按新的检查项重判
      const regate = await rejudgeIfJudged(ctx, task.id);
      const ck = out.effects.checks as { added?: string[]; updated?: string[]; removed?: string[] } | undefined;
      const newer = [...(ck?.added ?? []), ...(ck?.updated ?? [])];
      next = {
        text: `已授权 ${c.code}：开工约定追加一版（来历「你确认过的」，注明来自 ${c.code}）${newer.length ? `；新的验收 ${newer.join("、")} 要有这一版的通过记录才能合` : ""}${regate?.result ? `；门已重判：${regate.result === "pass" ? "通过" : "还不能合"}` : ""}`,
        waiting_on: "agent",
        command: `继续做 ${taskRef(p.key, task)}`,
      };
    } else if (c.type === "arch") {
      // 融合 W4 G10：说明书卡（不挂任务）；同意且请求带 after 时执行机去架构台仓库落盘
      const ar = c.payload.arch as { after?: string[] } | undefined;
      const run = out.card.answers?.q === "agree" && (ar?.after ?? []).length > 0;
      next = { text: run ? `已决定 ${c.code}：执行机正在架构台仓库执行 ${(ar!.after ?? []).map((a) => `arch ${a}`).join("、")} 并提交到描述分支（提交说明带 GIX-Card: ${c.code}）` : `已决定 ${c.code}，不用执行命令；架构台据此撤回或照议题的裁决写进描述`, waiting_on: "none" };
    } else if (task && i.decision === "confirm") next = { ...next, text: `已确认 ${c.code}，成为开工约定（你确认过的）· ${next.text}` };
    return { data: { card: c.code, status: out.card.status, task: task ? taskRef(p.key, task) : null, effects: out.effects }, next };
  },
});

export const startBack = defineTool({
  name: "start_back",
  description:
    "回开始门：中途要改开工约定里人看得见的条文（① loosen 验收删了或改松了 ② direction 方向变了 ③ scope 范围或内容变了 ④ premise 前提被推翻 ⑤ hard 要做没提到的难撤回动作）时，发一笔待授权提案进人的「等你」。" +
    "入参：哪种情况、改前涉及哪几条（targets）、至少两个选项（做法 / 会怎样 / 好处 / 代价 / 改后 + 对约定的 edits + 验收的 checks 增改删 + 可选审法）、选错的代价、建议。人授权后 GIX 追加一版约定并按选项改检查项。" +
    "什么时候必须回来、待答期间怎么做见技能 gix-claim 的 back.md；普通中途问题不走这里（chat_wait）。",
  input: BackInput.extend({
    project: Proj,
    task: z.string().describe("任务：项目#号 / #号"),
    sessionId: z.string().optional().describe("智能体会话 id"),
  }),
  // 瘦身 S1：选项里的检查项结构同 checks_upsert，公布的定义不再整份嵌一遍；服务端照旧用同一个 zod（CheckInput）校验
  mcpSchema: { loose: { "options[].checks.upsert": "授权后增改的检查项：每项同 checks_upsert 的 checks[] 一项（带 code 改那条，不带新增；服务端按同一份校验）" } },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const actor = roundActor(ctx.actor, i.sessionId);
    const card = await runWrite(ctx.deps.db, actor, { action: "back.open", projectId: t.project_id, requestId: ctx.requestId }, (w) => openBack(w, ctx.deps, t, i, { askedBy: `${actor.kind}:${actor.id}` }));
    const p = await projectById(ctx.deps.db, t.project_id);
    return {
      data: { card: card.code, task: taskRef(p.key, t), case: i.case, status: "pending" },
      next: { text: `已发回开始门 ${card.code}，等人授权。期间照原约定继续做、不扩大范围；人答了在 card_get ${card.code} / updates 里看到；没答就按原约定合入时自动作废`, waiting_on: "agent", command: `gix3 card ${card.code}` },
    };
  },
});

export const askHuman = defineTool({
  name: "ask_human",
  description:
    "【只为旧会话保留】中途问人直接在对话里问并调 chat_wait；要改开工约定用 start_back。" +
    "本工具出一张发问卡进「等你」：题干、业务背景 context、选项（effect / change_cost）、reversible、建议（不预选）、why_human；mode blocking 先停下等 / proceeding 先按建议做。" +
    "改一张没答的卡带 replaces: \"K-n\" 重发（旧卡作废）。人的回答用 card_get / updates 看。",
  input: z.object({
    project: Proj,
    task: z.string().describe("任务：项目#号 / #号 / issue 链接"),
    sessionId: z.string().optional().describe("智能体会话 id"),
    question: z.string().min(1).max(300).describe("题干：一句话"),
    context: z.string().max(4000).optional().describe("业务背景：用业务语言讲清这件事是什么、为什么现在要定，不用技术名词（不限字数）"),
    options: z.array(AskOption).max(6).optional().describe("选项；开放问题可不给。每项尽量带 effect（业务上会看到什么）与 change_cost（以后改的代价）"),
    reversible: AskReversible.optional().describe("能否回退：can 能否回头；done_so_far 已做到哪；rework_if_switch 之后换选项要返工多少"),
    suggestion: z.object({ option: z.string(), reason: z.string().min(1) }).optional().describe("你的建议（选项 id）与理由；不预选"),
    why_human: z.string().min(1).describe("为什么需要人拍板"),
    mode: AskMode.describe("blocking 我先停下等你 / proceeding 我先按建议做、你可以改"),
    explain_html: z.string().optional().describe("一屏小图解 HTML；与 explain_path 二选一"),
    explain_path: z.string().optional().describe("一屏小图解本机文件绝对路径"),
    replaces: z.string().regex(/^[Kk]-\d+$/).optional().describe("替换同任务一张还没回答的发问卡（K-n）：同一事务里作废旧卡、建这张新卡。补齐模板字段后重发、或改问法时用；人已答的卡不能替换"),
  }),
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const actor = roundActor(ctx.actor, i.sessionId);
    const ex = await resolveExplain(i);
    const card = await runWrite(ctx.deps.db, actor, { action: "ask.create", projectId: t.project_id, requestId: ctx.requestId }, (w) =>
      createAsk(w, ctx.deps, t.id, { ...i, explain_html: ex?.html }, `${actor.kind}:${actor.id}`),
    );
    const p = await projectById(ctx.deps.db, t.project_id);
    const ref = taskRef(p.key, t);
    const hint = askTemplateHint(i, card.code);
    const notice = "第 17 版：中途问人请直接在对话里问并调 chat_wait；要改开工约定用 start_back。ask_human 只为旧会话保留";
    return {
      data: { card: card.code, task: ref, mode: i.mode, explain_url: card.explain_url, ...(i.replaces ? { replaced: String(card.payload.replaces ?? i.replaces) } : {}), ...(hint ? { hint } : {}), notice },
      next:
        i.mode === "blocking"
          ? { text: `已发问 ${card.code}，你先停下等人回答（人回答后 card_get ${card.code} 看答案）`, waiting_on: "human", command: `gix3 card ${card.code}` }
          : { text: `已发问 ${card.code}；你先按建议 ${i.suggestion!.option} 继续做，人改了会在 updates / card_get 里看到`, waiting_on: "agent" },
    };
  },
});

export const startRevoke = defineTool({
  name: "start_revoke",
  description:
    "撤销开工约定的确认（第 17 版 S6：要改约定先撤销）。只在人明确说要撤销后调：智能体 via=chat 并附人的原话；人用 CLI / 客户端 via=cli / ui。" +
    "GIX 追加一条撤销记录（不改已发生的确认），并按撤销前的条文出一张新的开始门卡（预填原来的方向），人改完再确认。",
  input: z.object({
    project: Proj,
    task: z.string().describe("任务：项目#号 / #号"),
    reason: z.string().optional().describe("为什么撤销（人的话）"),
    via: DecideVia,
    humanQuote: z.string().optional().describe("via=chat 时必填：人在对话里的原话"),
  }),
  http: { method: "POST", path: "/api/tasks/start/revoke" },
  async handler(ctx, i) {
    checkDecideCaller(ctx.actor, { decision: "confirm", via: i.via, humanQuote: i.humanQuote });
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "start.revoke", projectId: t.project_id, requestId: ctx.requestId }, (w) =>
      revokeContract(w, ctx.deps, t, { reason: i.reason?.trim() || null, via: i.via, quote: i.humanQuote ?? null }),
    );
    const task = await taskById(ctx.deps.db, t.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    return {
      data: { task: taskRef(p.key, task), card: out.card, seq: out.seq, start_contract: await startContractOf(ctx.deps.db, task.id) },
      next: { text: `已撤销 ${taskRef(p.key, task)} 的开工约定确认；新开始门卡 ${out.card} 等人改完再确认（期间按撤销前的约定，不扩大范围）`, waiting_on: "human", command: `gix3 card ${out.card}` },
    };
  },
});

/**
 * 第三轮 S1-d：人在界面上打开过一张立项卡 / 开始门卡（界面打开卡页时调一次）。只记第一次（payload.seen_at / seen_by），
 * 智能体重写这张卡时据此决定新卡上要不要露出差异对比。只许人、不上 MCP；只是看过的标记，不记事件（免得界面跟着整页重读）。
 */
export const cardSeenTool = defineTool({
  name: "card_seen",
  description: "人在界面上打开过这张卡（立项卡 / 开始门卡）：记第一次看到的时间。只许人调。",
  input: z.object({ project: Proj, card: z.string() }),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    const r = await ctx.deps.db.query<{ code: string }>(
      `update card set payload = payload || jsonb_build_object('seen_at', $2::text, 'seen_by', $3::text)
        where id = $1 and type in ('intake', 'start') and status = 'pending' and not (payload ? 'seen_at') returning code`,
      [c.id, ctx.deps.now().toISOString(), actorText(ctx.actor)],
    );
    return { data: { card: c.code, marked: !!r.rowCount } };
  },
});

export const module = defineModule({ name: "card", owner: "W1", tools: [cardList, cardGet, cardDecideTool, askHuman, startRevoke, startBack, cardSeenTool] });
export { createCard, voidPendingCards } from "./create.ts";
export { registerCardHandler, decideCard } from "./decide.ts";
