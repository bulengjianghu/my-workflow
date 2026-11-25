import { z } from "zod";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import type { CardQuestion } from "../../domain/entities.ts";
import type { ArchApplyRecord } from "../../ports/arch.ts";
import { PortError } from "../../ports/index.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import { registerCardAfterCommit, registerCardHandler, type DecideInput } from "../card/decide.ts";
import { CardRow, resolveProject } from "../task/repo.ts";
import { archCardUrl, archRequestOf, checkSchemaVersion, isUniqueViolation, iso, type ArchRequestRow } from "./common.ts";
import { ARCH_AFTER, type ArchAfter } from "../../ports/desk-contract.ts";

/**
 * G10 说明书决定卡（R1；契约 X6；55 号 §1）：架构台请人决定——确认归属 / 规矩改动审批 / 架构议题。
 * - 卡不挂任务（X6 task 只记在卡上），进「等你」的「说明书」组；卡面是方向题格式：情境 → 各选项的做法、会怎样、代价、怎么验 → 选错代价 → 建议不预选。
 * - 人决定「同意」且请求带 after（own / baseline / review，57 号 C-1）：写事务里只标 queued，提交后由执行机在架构台仓库执行命令、直接提交到描述分支
 *   （提交说明带 GIX-Card: K-n，P4 = A）；结果记回请求行，GET /api/arch/decision/<id> 带出来。执行失败卡上标「落盘失败」，卡不回「等你」。
 * - 同一 request_id 只出一张卡，再来返回原回执（duplicate: true）。
 * - 65 号 C-3：原请求落盘失败（exec_status = failed）时，同一 request_id 再来 = 照原卡的决定重新排队执行，回执 duplicate: false、requeued: true；
 *   卡上「再执行一次」按钮（arch_decision_retry，只许人）也走同一个入口。卡上改动和描述分支对不上（exec.error.code = diff）的不重跑：要架构台按新内容另发请求。
 */

export const DECISION_TYPES = ["confirm_owned", "rule_change", "arch_issue"] as const;
export const DECISION_TYPE_LABEL: Record<(typeof DECISION_TYPES)[number], string> = { confirm_owned: "确认归属", rule_change: "规矩改动审批", arch_issue: "架构议题" };

const RelPath = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => !p.startsWith("/") && !p.split("/").includes("..") && !p.includes("\\") && !p.includes("\0"), "路径要相对描述目录，不能有 .. 或绝对路径");

const OwnedFile = z.object({ path: RelPath, change: z.enum(["added", "modified", "removed"]), diff: z.string().max(400_000).optional() }).passthrough();
const IssueOption = z
  .object({
    id: z.string().min(1).max(20),
    label: z.string().min(1).max(1000).describe("做法：一句话说选了就怎么做"),
    effect: z.string().min(1).max(4000).describe("会怎样"),
    pros: z.string().max(4000).optional(),
    cons: z.string().min(1).max(4000).describe("代价"),
    verify: z.string().min(1).max(4000).describe("怎么验"),
  })
  .passthrough();

export const DecisionRequest = z
  .object({
    schemaVersion: z.number().int().describe("契约版本，GIX 支持 1"),
    kind: z.literal("arch.decision-request").optional(),
    request_id: z.string().min(1).max(200).describe("幂等键 <项目>:<type>:<内容哈希前 12 位>；同一键重复发返回原来那张卡"),
    type: z.enum(DECISION_TYPES).describe("confirm_owned 确认归属 / rule_change 规矩改动审批（含接受新基线）/ arch_issue 架构议题"),
    project: z.string().min(1).max(100).describe("架构台项目 ID"),
    repo: z.string().min(1).max(100).describe("被描述项目在 GIX 里的项目 key；卡挂到这个项目"),
    task: z.string().max(200).nullish().describe("由哪个 GIX 任务引起（只记在卡上，不挂任务）"),
    title: z.string().min(1).max(300),
    situation: z.string().min(1).max(20_000),
    files: z.array(OwnedFile).max(200).optional(),
    effects: z
      .object({ newViolations: z.number().optional(), resolvedViolations: z.number().optional(), cyclicity: z.unknown().optional(), text: z.string().max(4000).optional() })
      .passthrough()
      .optional(),
    after: z.array(z.enum(ARCH_AFTER)).max(ARCH_AFTER.length).optional().describe("人同意后执行机按序跑：own 确认归属 / baseline 接受新基线 / review 描述复核（要带 modules）"),
    modules: z.array(z.string().min(1).max(200)).max(200).optional().describe("after 含 review 时复核哪些模块（模块 ID）"),
    options: z.array(IssueOption).max(6).optional(),
    wrong_cost: z.string().max(4000).optional(),
    suggestion: z.object({ option: z.string(), reason: z.string().min(1).max(4000) }).optional(),
    anchors: z.array(z.string().max(200)).max(100).optional(),
    deeplink: z.object({ path: z.string().max(2000).optional(), query: z.string().max(8000).optional() }).passthrough().optional(),
    source: z.object({ arch_item: z.string().max(500).optional(), at: z.string().max(1000).optional() }).passthrough().optional(),
  })
  .passthrough();
export type DecisionRequest = z.infer<typeof DecisionRequest>;

export interface DecisionReceipt {
  schemaVersion: 1;
  kind: "arch.decision-receipt";
  request_id: string;
  card: string;
  state: "waiting" | "decided" | "withdrawn";
  url: string;
  duplicate: boolean;
  /** GET 查状态时：人的决定与执行机落盘（X6 §6.5 的 decision / exec），还没决定为 null */
  decision?: { option: string; label: string | null; words: string | null; by: string; at: string } | null;
  exec?: Record<string, unknown> | null;
  exec_status?: ArchRequestRow["exec_status"];
  /** 65 号 C-3：原请求落盘失败，这次照原卡的决定重新排队执行了 */
  requeued?: boolean;
}

const AFTER_WHAT: Record<ArchAfter, string> = { own: "登记这些人拥有的文件（确认归属）", baseline: "把现在的结构记成新基线", review: "把这些模块的描述记成已复核" };
const DEFAULT_OPTIONS = (type: DecisionRequest["type"], after: ArchAfter[]) => {
  const what = after.map((a) => AFTER_WHAT[a]).join("，再");
  return [
    {
      id: "agree",
      label: "同意",
      effect: `执行机在架构台仓库${what}，直接提交到描述分支，提交说明带这张卡的卡号`,
      cons: type === "rule_change" ? "规矩按改后的生效，之后的架构检查按新规矩判" : "这些改动成为说明书的正式内容，以后再改要重新确认",
      verify: "架构台仓库描述分支上有一个提交，提交说明里有「GIX-Card: <这张卡>」；核对里这条不再「待确认」",
    },
    {
      id: "disagree",
      label: "不同意",
      effect: "不执行命令；改动由架构台撤回（恢复文件或另发请求）",
      cons: "这次改动不生效，引起它的任务要换做法",
      verify: "架构台核对里这条仍是「待确认」，直到架构台撤回改动",
    },
  ];
};

/** 请求按 type 补齐、核对（不碰库） */
export function normalizeDecision(r: DecisionRequest): { after: ArchAfter[]; question: CardQuestion } {
  const files = r.files ?? [];
  const review = (r.after ?? []).includes("review");
  if (review && !(r.modules ?? []).length) throw new GixError("bad_input", "描述复核（after 含 review）要列出复核哪些模块（modules）", "modules: [\"<模块 ID>\", …]");
  // 57 号 C-1：只做描述复核的请求可以不带文件
  if (r.type !== "arch_issue" && !files.length && !review) throw new GixError("bad_input", `${DECISION_TYPE_LABEL[r.type]}要列出改了哪些人拥有的文件（files）`, "files: [{ path, change, diff }]，path 相对描述目录");
  if (r.type === "rule_change" && !r.effects) throw new GixError("bad_input", "规矩改动审批要写改了之后的影响（effects）", "effects: { newViolations, resolvedViolations, cyclicity, text }");
  if (r.type === "arch_issue") {
    if ((r.options ?? []).length < 2) throw new GixError("bad_input", "架构议题至少要两个选项（options）", "每个选项写 id / label 做法 / effect 会怎样 / cons 代价 / verify 怎么验；可以有一个「先不改」");
    if (!r.wrong_cost?.trim()) throw new GixError("bad_input", "架构议题要写选错的代价（wrong_cost）", "选错有多严重、以后能不能改回");
    if ((r.after ?? []).length) throw new GixError("bad_input", "架构议题不执行命令（after 要为空）", "裁决写进 ADR 或描述，由后续任务做");
  }
  const after: ArchAfter[] = r.type === "arch_issue" ? [] : r.after?.length ? [...new Set(r.after)] : ["own"];
  const options = r.type === "arch_issue" || r.options?.length ? (r.options ?? []).map((o) => ({ id: o.id, label: o.label, effect: o.effect, pros: o.pros, cons: o.cons, verify: o.verify })) : DEFAULT_OPTIONS(r.type, after);
  if (r.type !== "arch_issue" && r.options?.length && !options.some((o) => o.id === "agree"))
    throw new GixError("bad_input", "自带选项时要有一个 id 为 agree 的「同意」", "人选 agree 时执行机才执行 after 里的命令");
  // 联调 64 G-5：只做描述复核（没带文件）的卡，问的是模块描述，不是人拥有的文件
  const text = r.type === "confirm_owned" && review && !files.length ? "这些模块的描述改动，复核通过吗？" : { confirm_owned: "这些人拥有的文件改动，确认吗？", rule_change: "这条规矩改动，批不批？", arch_issue: r.title }[r.type];
  return {
    after,
    question: {
      id: "q",
      text,
      situation: r.situation,
      options,
      ...(r.suggestion ? { suggestion: r.suggestion } : {}),
      ...(r.wrong_cost ? { wrong_cost: r.wrong_cost } : {}),
    },
  };
}

/**
 * 57 号 C-2：卡上人拥有的文件没附 diff（架构台只有指纹、没有登记时的原文）时，执行机在描述仓库里自己算 `git diff`，
 * 存进卡（runner_diff）给人看；算不出写 runner_diff_error。落盘前执行机再算一次，和这份不一样就不落盘（apply 的 shown_diff）。
 */
async function runnerDiffs(deps: ServiceDeps, r: DecisionRequest): Promise<Map<string, { runner_diff: string | null; runner_diff_error: string | null }>> {
  const out = new Map<string, { runner_diff: string | null; runner_diff_error: string | null }>();
  const need = (r.files ?? []).filter((f) => !f.diff?.trim());
  if (r.type === "arch_issue" || !need.length) return out;
  try {
    const d = await deps.ports.arch.diff({ archProject: r.project, files: need.map((f) => ({ path: f.path, change: f.change })) });
    for (const f of need) {
      const x = d.files.find((y) => y.path === f.path);
      out.set(f.path, { runner_diff: x?.diff ?? null, runner_diff_error: x?.diff != null ? null : (x?.error ?? d.error ?? "执行机没算出 diff") });
    }
  } catch (e) {
    for (const f of need) out.set(f.path, { runner_diff: null, runner_diff_error: `执行机没算出 diff：${(e as Error).message}` });
  }
  return out;
}

/** 卡面用的「在架构台里看」：架构台根（archDesk.url）+ X5 的 path/query；没配架构台根就不给 */
function deeplinkUrl(deps: ServiceDeps, r: DecisionRequest): string | null {
  const root = deps.config.archDesk?.url?.replace(/\/$/, "");
  const p = r.deeplink?.path;
  if (!root || !p || !p.startsWith("/")) return null;
  return `${root}/#${p}${r.deeplink?.query ? `?${r.deeplink.query.replace(/^\?/, "")}` : ""}`;
}

function stateOf(status: string): DecisionReceipt["state"] {
  return status === "pending" ? "waiting" : status === "void" ? "withdrawn" : "decided";
}

export async function receiptOf(q: Queryable, deps: ServiceDeps, row: ArchRequestRow, duplicate: boolean, full = false): Promise<DecisionReceipt> {
  const card = CardRow.parse((await q.query("select * from card where id = $1", [row.card_id])).rows[0]);
  const base: DecisionReceipt = {
    schemaVersion: 1,
    kind: "arch.decision-receipt",
    request_id: row.request_id,
    card: card.code,
    state: stateOf(card.status),
    url: archCardUrl(deps.config, card.code),
    duplicate,
  };
  if (!full) return base;
  const opt = card.answers?.q as string | undefined;
  return {
    ...base,
    decision:
      card.status === "pending" || card.status === "void" || !opt
        ? null
        : {
            option: opt,
            label: card.questions[0]?.options.find((o) => o.id === opt)?.label ?? null,
            words: card.quote ?? ((card.answers?._text as string | undefined) ?? null),
            by: card.decided_by ?? "",
            at: iso(card.decided_at) ?? "",
          },
    exec: row.exec,
    exec_status: row.exec_status,
  };
}

/** 收一份决定请求：去重 → 出卡（一个写事务）。返回回执 */
export async function requestDecision(ctx: ToolCtx, body: DecisionRequest): Promise<DecisionReceipt> {
  checkSchemaVersion(body.schemaVersion);
  const old = await archRequestOf(ctx.deps.db, "decision", body.request_id);
  if (old) {
    // C-3：落盘失败的请求再来 = 重新执行（不回 duplicate）；diff 对不上的不重跑（同内容再跑还是对不上）
    if (old.exec_status === "failed" && retryable(old)) {
      const row = await requeueExec(ctx.deps, old.id, ctx.actor, "resend");
      if (row) return { ...(await receiptOf(ctx.deps.db, ctx.deps, row, false)), requeued: true };
    }
    return receiptOf(ctx.deps.db, ctx.deps, old, true);
  }
  const { after, question } = normalizeDecision(body);
  const shown = await runnerDiffs(ctx.deps, body);
  const project = await resolveProject(ctx.deps.db, body.repo).catch((e) => {
    if (e instanceof GixError && e.code === "not_found") throw new GixError("bad_input", `GIX 里没有项目 ${body.repo}`, "repo 填被描述项目在 GIX 里的项目 key（gix3.sh project add 登记的）");
    throw e;
  });
  try {
    const row = await runWrite(ctx.deps.db, ctx.actor, { action: "arch.decision_request", projectId: project.id, requestId: ctx.requestId }, async (w) => {
      const label = DECISION_TYPE_LABEL[body.type];
      const card = await createCard(w, {
        projectId: project.id,
        type: "arch",
        subjectType: "arch_decision",
        title: `${label} · ${body.title}`,
        questions: [question],
        createdAt: ctx.deps.now().toISOString(),
        payload: {
          arch: {
            request_id: body.request_id,
            type: body.type,
            type_label: label,
            project: body.project,
            task: body.task ?? null,
            title: body.title,
            situation: body.situation,
            files: (body.files ?? []).map((f) => ({ path: f.path, change: f.change, diff: f.diff ?? null, ...(shown.get(f.path) ?? {}) })),
            effects: body.effects ?? null,
            after,
            modules: body.modules ?? [],
            anchors: body.anchors ?? [],
            deeplink: deeplinkUrl(ctx.deps, body),
            source: body.source ?? null,
            from: actorText(ctx.actor),
          },
        },
      });
      const r = await w.tx.query<ArchRequestRow>(
        `insert into arch_request(project_id, kind, request_id, arch_project, body, card_id, created_by) values ($1, 'decision', $2, $3, $4, $5, $6) returning *`,
        [project.id, body.request_id, body.project, JSON.stringify(body), card.id, actorText(ctx.actor)],
      );
      w.emit({ action: "arch.decision_request", projectId: project.id, subjectType: "card", subjectId: card.id, payload: { card: card.code, request_id: body.request_id, type: body.type, arch_project: body.project, task: body.task ?? null, after } });
      return r.rows[0]!;
    });
    return receiptOf(ctx.deps.db, ctx.deps, row, false);
  } catch (e) {
    // 同一 request_id 并发：另一边先建成了，按重复返回原回执
    if (!isUniqueViolation(e)) throw e;
    const again = await archRequestOf(ctx.deps.db, "decision", body.request_id);
    if (!again) throw e;
    return receiptOf(ctx.deps.db, ctx.deps, again, true);
  }
}

export async function getDecision(ctx: ToolCtx, requestId: string): Promise<DecisionReceipt> {
  const row = await archRequestOf(ctx.deps.db, "decision", requestId);
  if (!row) throw notFound(`说明书决定请求 ${requestId}`, "request_id 照架构台发请求时的原样");
  return receiptOf(ctx.deps.db, ctx.deps, row, false, true);
}

/* ───────── 人决定后：执行机落盘 ───────── */

const EXEC_ACTOR: Actor = { kind: "system", id: "runner" };
const inflight = new Map<string, Promise<void>>();
/** 人决定后、还没查到请求行起执行的那一小段（afterDecided 里先读库再 startExec）；awaitArchExec 也要等它，否则会早退 */
const starting = new Set<Promise<void>>();

/** 测试 / 查询等执行机落完（最多 ms 毫秒） */
export async function awaitArchExec(requestRowId?: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const ps = [...starting, ...(requestRowId ? [inflight.get(requestRowId)].filter((p): p is Promise<void> => !!p) : [...inflight.values()])];
    if (!ps.length) return;
    const left = deadline - Date.now();
    if (left <= 0) return;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(ps), new Promise<void>((r) => (t = setTimeout(r, left)))]);
    if (t) clearTimeout(t);
  }
}

/** 写事务里（card.decide 同一事务）：人选了 agree 且有 after → queued；其余 → none，exec 记 null（X6 §6.5） */
async function onDecided(w: WriteScope, _deps: ServiceDeps, card: CardRow, _i: DecideInput): Promise<void> {
  const r = await w.tx.query<ArchRequestRow>("select * from arch_request where card_id = $1 for update", [card.id]);
  const row = r.rows[0];
  if (!row) return;
  const after = ((card.payload.arch as { after?: string[] } | undefined)?.after ?? []) as string[];
  const opt = card.answers?.q;
  const run = card.status === "confirmed" && opt === "agree" && after.length > 0;
  await w.tx.query("update arch_request set exec_status = $2, updated_at = now() where id = $1", [row.id, run ? "queued" : "none"]);
  w.emit({ action: "arch.decision_decided", projectId: card.project_id, subjectType: "card", subjectId: card.id, payload: { card: card.code, request_id: row.request_id, option: opt ?? null, exec: run ? "queued" : "none" } });
}

/** 提交后：起执行（不等） */
function afterDecided(deps: ServiceDeps, card: CardRow): void {
  const p: Promise<void> = (async () => {
    const row = (await deps.db.query<ArchRequestRow>("select * from arch_request where card_id = $1", [card.id])).rows[0];
    if (!row || row.exec_status !== "queued") return;
    startExec(deps, row.id);
  })()
    .catch((e) => console.error(`[arch.exec] ${card.code}: ${(e as Error).message}`))
    .finally(() => starting.delete(p));
  starting.add(p);
}

/** 起一次执行（已在跑就不重复起）；服务重启后留在 queued 的也可以再调 */
export function startExec(deps: ServiceDeps, rowId: string): void {
  if (inflight.has(rowId)) return;
  const p = execute(deps, rowId)
    .catch((e) => console.error(`[arch.exec] ${rowId}: ${(e as Error).message}`))
    .finally(() => inflight.delete(rowId));
  inflight.set(rowId, p);
}

/* ───────── 65 号 C-3：落盘失败后再执行一次 ───────── */

const execErrorCode = (row: Pick<ArchRequestRow, "exec">): string | null => ((row.exec?.error as { code?: unknown } | null | undefined)?.code as string | undefined) ?? null;
/** diff：卡上给人看的改动和描述分支现在的对不上——同一张卡再跑还是对不上，要架构台按新内容另发请求（新 request_id） */
export const retryable = (row: Pick<ArchRequestRow, "exec">): boolean => execErrorCode(row) !== "diff";

/**
 * 把一份落盘失败的请求重新排队并起执行（只有 failed → queued 这一步，并发只有一个成功）。返回排上的行；没排上（不是 failed）返回 null。
 * how：resend 架构台用同一 request_id 重发 / button 人在卡上点「再执行一次」。
 */
export async function requeueExec(deps: ServiceDeps, rowId: string, actor: Actor, how: "resend" | "button"): Promise<ArchRequestRow | null> {
  const row = await runWrite(deps.db, actor, { action: "arch.decision_retry" }, async (w) => {
    const r = await w.tx.query<ArchRequestRow>("update arch_request set exec_status = 'queued', updated_at = now() where id = $1 and exec_status = 'failed' returning *", [rowId]);
    const x = r.rows[0];
    if (!x) return null;
    const card = (await w.tx.query<{ code: string; project_id: string }>("select code, project_id from card where id = $1", [x.card_id])).rows[0]!;
    const n = Number((x.exec as { retries?: unknown } | null)?.retries ?? 0) + 1;
    await w.tx.query("update card set payload = payload || $2::jsonb where id = $1", [x.card_id, JSON.stringify({ exec: { ok: null, running: true, retry: n, how } })]);
    w.emit({ action: "arch.decision_retry", projectId: card.project_id, subjectType: "card", subjectId: x.card_id, payload: { card: card.code, request_id: x.request_id, how, retry: n, previous: x.exec?.error ?? null } });
    return x;
  });
  if (row) startExec(deps, row.id);
  return row;
}

/** 人在卡上点「再执行一次」：卡要是已决定「同意」、落盘失败、不是 diff 对不上 */
export async function retryDecision(ctx: ToolCtx, cardCode: string, projectKey?: string | null): Promise<DecisionReceipt> {
  const r = await ctx.deps.db.query<ArchRequestRow & { card_code: string }>(
    `select r.*, c.code as card_code from arch_request r join card c on c.id = r.card_id join project p on p.id = c.project_id
      where r.kind = 'decision' and c.code = $1 and ($2::text is null or p.key = $2)`,
    [cardCode.trim().toUpperCase(), projectKey ?? null],
  );
  if (r.rows.length > 1) throw new GixError("bad_input", `卡号 ${cardCode} 在不止一个项目里`, "带上 project");
  const row = r.rows[0];
  if (!row) throw notFound(`说明书卡 ${cardCode}`, "卡号写 K-n，是架构台发来的说明书卡");
  if (row.exec_status !== "failed") throw new GixError("bad_input", `${row.card_code} 没有落盘失败（现在是 ${row.exec_status}）`, "只有落盘失败的说明书卡能再执行一次");
  if (!retryable(row)) throw new GixError("bad_input", `${row.card_code} 卡上的改动和描述分支现在的对不上，再执行还是会失败`, "请架构台按现在的改动重新发一份请求（会出一张新卡）");
  const x = await requeueExec(ctx.deps, row.id, ctx.actor, "button");
  if (!x) throw new GixError("conflict", `${row.card_code} 已经在重新执行了`, "稍等刷新看结果");
  return { ...(await receiptOf(ctx.deps.db, ctx.deps, x, false, true)), requeued: true };
}

const AFTER_SHORT: Record<string, string> = { own: "确认归属", baseline: "接受新基线", review: "描述复核" };
export function commitMessage(card: Pick<CardRow, "code">, a: { type: DecisionRequest["type"]; title: string; task: string | null; request_id: string; after: string[] }, decidedBy: string): string {
  const what = a.after.map((x) => AFTER_SHORT[x] ?? x).join("、");
  return [
    `说明书：${what} · ${a.title}`.slice(0, 200),
    "",
    `${DECISION_TYPE_LABEL[a.type]}，人在 GIX 卡 ${card.code} 上决定「同意」（${decidedBy}），执行机执行 ${a.after.map((x) => `arch ${x}`).join("、")} 后提交。`,
    "",
    `GIX-Card: ${card.code}`,
    ...(a.task ? [`GIX-Task: ${a.task}`] : []),
    `GIX-Request: ${a.request_id}`,
  ].join("\n");
}

async function execute(deps: ServiceDeps, rowId: string): Promise<void> {
  // 抢到 queued → running（只一个执行者）
  const claimed = await deps.db.query<ArchRequestRow>("update arch_request set exec_status = 'running', updated_at = now() where id = $1 and exec_status = 'queued' returning *", [rowId]);
  const row = claimed.rows[0];
  if (!row) return;
  const card = CardRow.parse((await deps.db.query("select * from card where id = $1", [row.card_id])).rows[0]);
  const a = card.payload.arch as {
    type: DecisionRequest["type"]; title: string; task: string | null; request_id: string; after: ArchAfter[]; project: string; modules?: string[];
    files: Array<{ path: string; change: "added" | "modified" | "removed"; diff: string | null; runner_diff?: string | null }>;
  };
  const project = (await deps.db.query<{ local_repo_path: string | null }>("select local_repo_path from project where id = $1", [card.project_id])).rows[0];
  const started = deps.now().toISOString();
  let rec: ArchApplyRecord;
  try {
    rec = await deps.ports.arch.apply({
      archProject: a.project,
      after: a.after,
      files: a.files.map((f) => ({ path: f.path, change: f.change, ...(f.diff ? { diff: f.diff } : typeof f.runner_diff === "string" ? { shown_diff: f.runner_diff } : {}) })),
      ...(a.modules?.length ? { modules: a.modules } : {}),
      message: commitMessage(card, a, card.decided_by ?? ""),
      sourceRoot: project?.local_repo_path ?? null,
    });
  } catch (e) {
    rec = { commands: [], steps: [], repo: null, branch: null, commit: null, exit: null, files: [], error: { code: "env", message: e instanceof PortError ? e.message : `执行机出错：${(e as Error).message}` } };
  }
  const ok = !rec.error;
  const exec = {
    commands: rec.commands,
    repo: rec.repo,
    branch: rec.branch,
    commit: rec.commit,
    exit: rec.exit,
    // P4 = A：说明书提交不随合入请求
    mr: null,
    files: rec.files,
    started_at: started,
    finished_at: deps.now().toISOString(),
    error: rec.error,
    // C-3：第几次执行（0 = 第一次）
    retries: Number(((row.exec as { retries?: unknown } | null)?.retries as number | undefined) ?? -1) + 1,
    steps: rec.steps.map((s) => ({ ...s, stdout: s.stdout.slice(-4000), stderr: s.stderr.slice(-4000) })),
  };
  await runWrite(deps.db, EXEC_ACTOR, { action: "arch.decision_exec", projectId: card.project_id }, async (w) => {
    await w.tx.query("update arch_request set exec_status = $2, exec = $3, updated_at = now() where id = $1", [row.id, ok ? "done" : "failed", JSON.stringify(exec)]);
    // X6 §6.5：执行失败卡上标「落盘失败」，卡不改回「等你」（决定已做，失败的是执行）
    await w.tx.query("update card set payload = payload || $2::jsonb where id = $1", [card.id, JSON.stringify({ exec: ok ? { ok: true, commit: rec.commit, branch: rec.branch } : { ok: false, failed: `落盘失败：${rec.error!.message}`, code: rec.error!.code, retryable: rec.error!.code !== "diff" } })]);
    w.emit({ action: "arch.decision_exec", projectId: card.project_id, subjectType: "card", subjectId: card.id, payload: { card: card.code, request_id: row.request_id, ok, commit: rec.commit, branch: rec.branch, exit: rec.exit, error: rec.error } });
  });
}

registerCardHandler("arch_decision", onDecided);
registerCardAfterCommit("arch_decision", afterDecided);
