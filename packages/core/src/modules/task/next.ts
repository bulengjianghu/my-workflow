import type { Queryable } from "../../db/pool.ts";
import type { Next } from "../../tools/result.ts";
import { projectById, taskRef, type TaskRow } from "./repo.ts";
import { isLegacyGate, LEGACY_GATE_NOTE, normalizeGateMissing } from "./gate-legacy.ts";
import { deriveBlockers, waitingOnOf, type Blocker, type BlockerCheck } from "./blockers.ts";

/** G13 下一步（K1）：一句话 + 等谁 + 可复制指令。不按阶段算，只看事实：未答发问、在途执行段、合入请求与门。 */

export const CARD_TYPE_LABEL: Record<string, string> = {
  intake: "立项卡",
  start: "开始门",
  ask: "发问",
  approval: "审批卡",
  bypass: "绕过卡",
  back: "回开始门",
  arch: "说明书",
};

/** 「做 #312」/「继续做 #312」指令（原型第 4 版 Z13） */
export const claimCommand = (ref: string, continuing = false) => `${continuing ? "继续做" : "做"} ${ref}`;

export async function computeNext(q: Queryable, t: TaskRow): Promise<Next> {
  const n = await computeNext0(q, t);
  if (t.status !== "open") return n;
  // P2：回开始门的提案待答——不挡智能体（照原约定做），但写在下一步里；按原约定合入时自动作废
  const backs = (await q.query<{ code: string }>("select code from card where task_id = $1 and type = 'back' and status = 'pending' order by no", [t.id])).rows;
  if (!backs.length) return n;
  return { ...n, text: `${n.text}；回开始门 ${backs.map((b) => b.code).join("、")} 等人授权（期间照原约定做；按原约定合入时自动作废）` };
}

async function computeNext0(q: Queryable, t: TaskRow): Promise<Next> {
  const p = await projectById(q, t.project_id);
  const ref = taskRef(p.key, t);
  if (t.status === "done") return { text: `${ref} 已完成`, waiting_on: "none" };
  if (t.status === "dropped") return { text: `${ref} 不做了`, waiting_on: "none" };
  if (t.status === "shelved") return { text: `${ref} 先放着；要接着做让人改回进行中（task_set_status）`, waiting_on: "human" };
  const asks = await q.query<{ code: string; title: string; mode: string | null }>(
    "select code, title, payload->>'mode' as mode from card where task_id = $1 and type = 'ask' and status = 'pending' order by no",
    [t.id],
  );
  // P1：开始门卡没确认前智能体停着等（开始门比普通发问先）
  const sc = (await q.query<{ code: string }>("select code from card where task_id = $1 and type = 'start' and status = 'pending' order by no desc limit 1", [t.id])).rows[0];
  if (sc) return { text: `等人在开始门确认 ${sc.code}：逐条看任务理解对不对${asks.rows.length ? `（另有 ${asks.rows.length} 个发问）` : ""}`, waiting_on: "human", command: `gix3 card ${sc.code}` };
  // P2：停在对话里等人（chat_wait）——问题在智能体的对话里，GIX 只显示状态和去哪里答
  const hasChat = (await q.query<{ ok: boolean }>("select to_regclass('chat_wait') is not null as ok")).rows[0]!.ok;
  const chat = hasChat
    ? (
        await q.query<{ who: string | null; executor: string | null; session_name: string | null; session_id: string }>(
          `select * from (select distinct on (session_id) * from chat_wait where task_id = $1 and kind in ('wait', 'resume') order by session_id, at desc, n desc) x where kind = 'wait' order by at limit 1`,
          [t.id],
        )
      ).rows[0]
    : undefined;
  if (chat)
    return { text: `停在对话里等你回答：去${[chat.who, chat.executor, chat.session_name ? `会话「${chat.session_name}」` : `会话 ${chat.session_id.slice(0, 8)}`].filter(Boolean).join(" · ")} 里答`, waiting_on: "human" };
  const blocking = asks.rows.find((a) => a.mode !== "proceeding");
  if (blocking) return { text: `等人回答 ${blocking.code}：${blocking.title}${asks.rows.length > 1 ? `（共 ${asks.rows.length} 个发问）` : ""}`, waiting_on: "human", command: `gix3 card ${blocking.code}` };
  const seg = await q.query<{ n: number; actor: string; expires_at: string }>("select n, actor, expires_at from round where task_id = $1 and ended_at is null", [t.id]);
  if (seg.rows[0]) {
    const s = seg.rows[0];
    return { text: `智能体在做 ${ref}（第 ${s.n} 段 · ${s.actor}），${new Date(s.expires_at).toISOString()} 前要汇报或续期`, waiting_on: "agent" };
  }
  const claimed = (await q.query("select 1 from round where task_id = $1 limit 1", [t.id])).rows.length > 0;
  if (t.status === "merged") return { text: `${ref} 已合入，等合入后验收项的证据`, waiting_on: "evidence" };
  const mr = await q.query<{ mr_iid: number; head_sha: string | null }>("select mr_iid, head_sha from task_mr where task_id = $1 and state = 'opened' order by updated_at desc limit 1", [t.id]);
  if (mr.rows[0]) {
    const g = await q.query<{ result: string; head_sha: string; missing: unknown; rules_version: number | null }>(
      "select result, head_sha, missing, rules_version from gate_decision where task_id = $1 and mr_iid = $2 order by created_at desc limit 1",
      [t.id, mr.rows[0].mr_iid],
    );
    const gate = g.rows[0];
    // Codex r2 F11：旧规则下的门判（无论红绿）不能当结论——旧绿灯没查过流水线，不提示人合入；让智能体（或人）重跑 gate_check
    if (gate && isLegacyGate(gate))
      return { text: `${ref} 的合入请求 !${mr.rows[0].mr_iid} 最近一次门判是旧规则下的（${LEGACY_GATE_NOTE}）：智能体（或人）重跑 gate_check 再看能不能合`, waiting_on: "agent", command: claimCommand(ref, true) };
    const iid = mr.rows[0].mr_iid;
    // 有效门判 = 新规则（上面已排除旧规则）+ 判的是现在的头提交（MR 头提交没记下时按门判本身）
    const current = gate && (!mr.rows[0].head_sha || mr.rows[0].head_sha === gate.head_sha);
    if (gate && current && gate.result === "pass")
      return { text: `${ref} 门已通过（!${iid}），等人看审阅页后在 GitLab 合入`, waiting_on: "human" };
    if (gate && current) {
      // Codex r5 I4：按有效门判缺项的 who 决定等谁，与 gate_check 的 next 同口径（有 agent → 智能体；否则有 human → 人；只剩 gix → 等环境 / 证据）
      // gix#10026：等谁只读挡门项清单（blockers.ts），和放行门同一份推导：检查项按这一版的实时判定、审核按最近一次的实时状态
      const missing = normalizeGateMissing(gate.missing).missing;
      const last = (await q.query<{ status: string }>("select status from review_run where task_id = $1 order by created_at desc limit 1", [t.id])).rows[0]?.status ?? null;
      const bs = deriveBlockers({ gate: { state: "fail", head_sha: gate.head_sha, judged_head_sha: gate.head_sha, missing: missing as never }, checks: await liveChecks(q, t.id, gate.head_sha), review: { last } });
      const hintOf = (b: Blocker) => {
        const m = missing.find((x) => x.kind === b.kind && (x.ref ?? null) === b.ref);
        return String(m?.hint ?? m?.reason ?? b.action);
      };
      const refs = (xs: Blocker[]) => xs.map((b) => `${String(b.ref ?? b.kind)}${b.state ? ` ${String(b.state)}` : ""}`).join("、");
      const on = waitingOnOf(bs);
      if (on === "agent") {
        const agentBs = bs.filter((b) => b.who === "agent");
        return { text: `${ref} 的合入请求 !${iid} 门还没过：智能体补证据 / 处理缺项${agentBs.length ? `（${refs(agentBs)}）` : ""}`, waiting_on: "agent", command: claimCommand(ref, true) };
      }
      if (on === "human")
        return {
          text: `${ref} 的合入请求 !${iid} 门还没过，剩下的要人做：${bs.filter((b) => b.who === "human").map((b) => `${String(b.ref ?? b.kind)}${b.state ? ` ${String(b.state)}` : ""}——${hintOf(b)}`).join("；")}；人做完后重跑 gate_check`,
          waiting_on: "human",
        };
      return { text: `${ref} 的合入请求 !${iid} 门还没过，只剩环境 / 证据问题（${refs(bs)}），没有智能体能补的；环境恢复后重跑 gate_check`, waiting_on: "evidence" };
    }
    if (gate) return { text: `${ref} 的合入请求 !${iid} 门判后又推了新提交：智能体（或人）重跑 gate_check`, waiting_on: "agent", command: claimCommand(ref, true) };
    return { text: `${ref} 的合入请求 !${iid} 还没判过门：智能体补证据后 gate_check`, waiting_on: "agent", command: claimCommand(ref, true) };
  }
  return { text: `下一步：在智能体里${claimed ? "继续做" : "做"} ${ref}`, waiting_on: "agent", command: claimCommand(ref, claimed) };
}

/**
 * gix#10026（审核 RV-9022a70e）：下一步用的检查项实时状态——这一版（头提交）上最近一次判定、runner 在不在跑；
 * 和审阅页 checkGroups 同一来源（verdict 表在取证、判门时都写），只取推导要的几个字段，不拉证据和运行历史。
 */
async function liveChecks(q: Queryable, taskId: string, head: string): Promise<BlockerCheck[]> {
  const rows = (
    await q.query<{ id: string; code: string; when: string; state: string | null }>(
      `select c.id, c.code, c.run_when as "when",
              (select v.state from verdict v where v.check_id = c.id and lower(v.subject_ref) = lower($2) order by v.decided_at desc limit 1) as state
         from "check" c where c.task_id = $1 and c.status = 'active'`,
      [taskId, head],
    )
  ).rows;
  const running = new Set((await q.query<{ check_id: string }>(`select check_id from runner_run where task_id = $1 and lower(commit_sha) = lower($2) and status = 'running'`, [taskId, head])).rows.map((r) => r.check_id));
  return rows.map((r) => ({ code: r.code, when: r.when, state: r.state ?? "missing", head_run: running.has(r.id) ? { status: "running" } : null }));
}
