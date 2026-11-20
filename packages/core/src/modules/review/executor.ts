import type { Queryable } from "../../db/pool.ts";
import type { ReviewerKind } from "../../ports/reviewer.ts";

/** 执行者是哪种模型、默认该谁审（只依赖库查询，单独一个文件，免得开始档案 / 开工约定和审核拉起互相引用） */

/** 执行者种类 → 默认审核者（L-25：Claude 执行→Codex，Codex 执行→Opus，GLM 执行→Codex）；项目 review_defaults 可覆盖 */
export const DEFAULT_REVIEWERS: Record<ReviewerKind, ReviewerKind> = { claude: "codex", codex: "claude", glm: "codex" };

/** 执行端 + 模型 → 模型种类；认不出返回 null */
export function familyOf(executor: string | null | undefined, model: string | null | undefined): ReviewerKind | null {
  if (model && /glm/i.test(model)) return "glm";
  if (executor === "codex" || (model && /^(gpt|o\d|codex)/i.test(model))) return "codex";
  if (executor === "claude_code" || (model && /claude|opus|sonnet|haiku|fable/i.test(model))) return "claude";
  return null;
}

/** gix#10013：MCP 客户端自报的名字 → 执行端（claude-code/… → claude_code，codex…/… → codex）；认不出返回 null */
export function clientExecutor(client: string | null | undefined): string | null {
  const name = client?.trim().split(/[\s/]/)[0]?.toLowerCase() ?? "";
  if (name === "claude-code") return "claude_code";
  if (name.startsWith("codex")) return "codex";
  return null;
}

/**
 * 执行者是哪种模型，依次看（取第一个认得出的）：
 * 1 调用方会话的执行记录 → 2 调用方会话领任务时记下的执行端（MCP 客户端自报的名字，gix#10013）→
 * 3 本任务最近一条执行记录 → 4 本任务最近一次领取记下的执行端（GIX 拉起的审核会话除外）。
 * 执行记录要等 Claude Code 停下来（Stop / SessionEnd 钩子）才报，长回合的会话调审核时常常还没有；领取一定先于审核。
 */
export interface ExecutorGuess {
  family: ReviewerKind | null;
  /** 依据只有客户端名字时，同一个客户端还可能跑的别的种类（Claude Code 也能接 GLM 后端，见 docs/决策.md RV-D7）；审核者不许选其中任何一种 */
  maybe: ReviewerKind[];
  source: string;
}

/** 客户端名字判出的种类，及同一客户端还可能跑的种类 */
function fromClient(client: string): { family: ReviewerKind | null; maybe: ReviewerKind[] } {
  const family = familyOf(clientExecutor(client), null);
  return { family, maybe: family === "claude" ? ["glm"] : [] };
}

export async function executorFamily(q: Queryable, taskId: string, callerSession: string | null): Promise<ExecutorGuess> {
  const missing: string[] = [];
  const trail = async (session: string | null) => {
    const r = session
      ? await q.query(`select executor, model, session_id from exec_trail where task_id = $1 and session_id = $2 order by updated_at desc limit 1`, [taskId, session])
      : await q.query(
          `select executor, model, session_id from exec_trail e where task_id = $1 and not exists (select 1 from review_run v where v.session_id = e.session_id)
            order by updated_at desc limit 1`,
          [taskId],
        );
    return r.rows[0] as { executor: string | null; model: string | null; session_id: string } | undefined;
  };
  /** 领取记录里的执行端：取最近一条认得出的（认不出的名字不遮蔽先前认得出的，审核第 2 轮意见）；都认不出时给最近一条供报错 */
  const claimed = async (session: string | null) => {
    const r = await q.query<{ client: string; actor: string }>(
      `select payload->>'client' as client, actor from event e where action in ('round.claim', 'round.client') and payload->>'task_id' = $1 and payload->>'client' is not null
         and ($2::text is null or actor = $2) and not exists (select 1 from review_run v where 'agent:' || v.session_id = e.actor)
       order by id desc limit 50`,
      [taskId, session ? `agent:${session}` : null],
    );
    return r.rows.find((x) => clientExecutor(x.client)) ?? r.rows[0];
  };
  if (callerSession) {
    const t = await trail(callerSession);
    const f = t ? familyOf(t.executor, t.model) : null;
    if (f) return { family: f, maybe: [], source: `调用方会话 ${callerSession} 的执行记录` };
    missing.push(t ? `调用方会话的执行记录认不出（${t.executor ?? "?"} / ${t.model ?? "?"}）` : "调用方会话没有执行记录");
    const c = await claimed(callerSession);
    const cf = c ? fromClient(c.client) : null;
    if (cf?.family) return { ...cf, source: `调用方会话 ${callerSession} 领任务时的执行端（${c!.client}）` };
    missing.push(c ? `领任务时的执行端认不出（${c.client}）` : "调用方会话领任务时没记下执行端");
  }
  const t = await trail(null);
  const f = t ? familyOf(t.executor, t.model) : null;
  if (f) return { family: f, maybe: [], source: `本任务最近的执行记录（会话 ${t!.session_id}）` };
  missing.push(t ? `本任务最近的执行记录认不出（${t.executor ?? "?"} / ${t.model ?? "?"}）` : "本任务没有执行记录");
  const c = await claimed(null);
  const cf = c ? fromClient(c.client) : null;
  if (cf?.family) return { ...cf, source: `本任务最近一次领取时的执行端（${c!.actor}，${c!.client}）` };
  missing.push(c ? `本任务最近一次领取的执行端认不出（${c.client}）` : "本任务领取时都没记下执行端（不是经 MCP 领的，或客户端没自报名字）");
  return { family: null, maybe: [], source: missing.join("；") };
}

/** 按执行者种类和项目默认表解析出的默认审核者（执行者认不出为 null）；avoid = 不能选的种类（执行者及可能的种类） */
export interface ResolvedDefault {
  resolved: ReviewerKind | null;
  avoid: ReviewerKind[];
  /** 执行者可能是几种之一（只凭客户端名字），而默认表对它们给的审核者不一样：没写审核者的轮次拉起时会被拒（审核 RV-eafd8693 第 2 条） */
  ambiguous: ReviewerKind[] | null;
}
export async function resolvedDefault(q: Queryable, projectId: string, taskId: string | null): Promise<ResolvedDefault> {
  if (!taskId) return { resolved: null, avoid: [], ambiguous: null };
  const ex = await executorFamily(q, taskId, null);
  if (!ex.family) return { resolved: null, avoid: [], ambiguous: null };
  const pd = await q.query<{ review_defaults: Partial<Record<ReviewerKind, ReviewerKind>> | null }>("select review_defaults from project where id = $1", [projectId]);
  const d = { ...DEFAULT_REVIEWERS, ...(pd.rows[0]?.review_defaults ?? {}) };
  const possible = [ex.family, ...ex.maybe];
  const ambiguous = possible.some((f) => d[f] !== d[ex.family!]) ? possible : null;
  return { resolved: d[ex.family], avoid: possible, ambiguous };
}

