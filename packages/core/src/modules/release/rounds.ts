import type { ToolCtx } from "../../context.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import type { Queryable } from "../../db/pool.ts";
import { GixError } from "../../tools/result.ts";
import type { Next } from "../../tools/result.ts";
import type { ToolOk } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { roundActor } from "../round/service.ts";
import { resolveProject } from "../task/repo.ts";
import { fetchReleaseCheck, getRelease, releaseStatus, syncVersionChecks, type ReleaseRow } from "./service.ts";

/**
 * 版本级检查的领取轮次（G12「版本级检查走 gix-claim 领取」）：task_claim / task_renew / task_release / round_report
 * 的 task 填版本号（如 `5.2.8` 或 `5.2.8 版本级检查`）时转到这里，轮次挂 release_id、kind = release_check（决策 W3-D7）。
 */

/** 不是 R-n / B-n、以数字版本号开头的当发版 */
export const releaseRefOf = (task: string): string | null => {
  const m = /^\s*v?(\d+(?:\.\d+)+)(?:\s*版本级检查)?\s*$/i.exec(task);
  return m ? m[1]! : null;
};

interface Base {
  project?: string;
  task: string;
  sessionId?: string;
}

async function load(ctx: ToolCtx, i: Base): Promise<{ rel: ReleaseRow; actor: Actor; projectKey: string }> {
  const p = await resolveProject(ctx.deps.db, i.project);
  const rel = await getRelease(ctx.deps.db, p.id, releaseRefOf(i.task)!);
  return { rel, actor: roundActor(ctx.actor, i.sessionId), projectKey: p.key };
}

async function active(q: Queryable, releaseId: string) {
  return (await q.query("select * from round where release_id = $1 and ended_at is null", [releaseId])).rows[0] ?? null;
}

export async function claimRelease(ctx: ToolCtx, i: Base): Promise<ToolOk<unknown>> {
  const { rel, actor } = await load(ctx, i);
  if (rel.status !== "preparing") throw new GixError("not_claimable", `${rel.version} 是「${rel.status}」，不用再做版本级检查`, "只有准备中的版本可领版本级检查");
  const now = ctx.deps.now();
  const out = await runWrite(ctx.deps.db, actor, { action: "round.claim", projectId: rel.project_id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query("select id from release where id = $1 for update", [rel.id]);
    await syncVersionChecks(w, rel);
    const cur = await active(w.tx, rel.id);
    const who = actorText(actor);
    if (cur) {
      if (cur.actor === who) return { round: cur, resumed: true };
      if (Date.parse(cur.expires_at) > now.getTime()) throw new GixError("round_busy", `${rel.version} 版本级检查第 ${cur.n} 轮在途（${cur.actor}）`, "等对方汇报 / 释放，或到期后再领");
      await w.tx.query("update round set ended_at = expires_at, end_kind = 'expired' where id = $1", [cur.id]);
      w.emit({ action: "round.expire", projectId: rel.project_id, subjectType: "round", subjectId: cur.id, payload: { release_id: rel.id, version: rel.version, n: cur.n, actor: cur.actor } });
    }
    const n = ((await w.tx.query<{ n: number }>("select coalesce(max(n),0)::int as n from round where release_id = $1", [rel.id])).rows[0]!.n ?? 0) + 1;
    const r = await w.tx.query(
      "insert into round(release_id, n, kind, actor, session_id, claimed_at, expires_at) values ($1,$2,'release_check',$3,$4,$5,$6) returning *",
      [rel.id, n, who, actor.kind === "agent" ? actor.id : null, now.toISOString(), new Date(now.getTime() + ctx.deps.config.claimMinutes * 60000).toISOString()],
    );
    w.emit({ action: "round.claim", projectId: rel.project_id, subjectType: "round", subjectId: r.rows[0].id, payload: { release_id: rel.id, version: rel.version, n, kind: "release_check", actor: who } });
    return { round: r.rows[0], resumed: false };
  });
  const st = await releaseStatus(ctx.deps.db, ctx.deps, rel);
  const todo = st.version_checks.filter((v) => v.state !== "pass");
  return {
    data: {
      resumed: out.resumed,
      handoff: {
        round: { n: out.round.n, kind: "release_check", label: "版本级检查", actor: out.round.actor, expires_at: out.round.expires_at, renew_every_minutes: ctx.deps.config.renewMinutes },
        release: { version: rel.version, candidate: st.candidate, status: rel.status },
        goal: `在 ${rel.version} 候选包 ${st.candidate.short} 上跑完版本级检查（回归场景全集 + 发版冒烟），证据绑候选包指纹`,
        version_checks: st.version_checks,
        blockers: st.blockers,
        todo: [
          ...todo.map((v) => `${v.code} ${v.name}：${v.command}`),
          "真机回归场景：先 verify_register(release: 版本号, check: V编号, package_fingerprint: 候选包, commit)，再驱动 Remote 在候选包上跑，跑完把登记号 + runId 交给 GIX（release_check_fetch source=remote registration=… 或 round_report 证据位置 remote:<登记号>:<debugId>:<runId,…>）",
          "发版冒烟：跑 L3 冒烟，把报告路径交给 GIX（release_check_fetch source=local_smoke 或 smoke:<V编号>:<路径>）",
          "结束必须 round_report（task 填版本号），不要转述结果",
        ],
      },
    },
    next: { text: `已领取 ${rel.version} 版本级检查第 ${out.round.n} 轮：还差 ${todo.length} 项`, waiting_on: "agent" },
  };
}

async function myRound(ctx: ToolCtx, i: Base) {
  const { rel, actor, projectKey } = await load(ctx, i);
  const cur = await active(ctx.deps.db, rel.id);
  if (!cur) throw new GixError("no_active_round", `${rel.version} 没有在途的版本级检查轮次`, `先领取：领取 GIX 任务 ${rel.version}`);
  if (cur.actor !== actorText(actor)) throw new GixError("not_your_round", `${rel.version} 第 ${cur.n} 轮是 ${cur.actor} 领的`, "sessionId 要和领取时一致");
  return { rel, actor, cur, projectKey };
}

export async function renewRelease(ctx: ToolCtx, i: Base): Promise<ToolOk<unknown>> {
  const { rel, actor, cur } = await myRound(ctx, i);
  const now = ctx.deps.now();
  if (Date.parse(cur.expires_at) <= now.getTime()) throw new GixError("round_expired", `${rel.version} 第 ${cur.n} 轮已到期`, `重新领取：领取 GIX 任务 ${rel.version}`);
  const exp = new Date(now.getTime() + ctx.deps.config.claimMinutes * 60000).toISOString();
  await runWrite(ctx.deps.db, actor, { action: "round.renew", projectId: rel.project_id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query("update round set expires_at = $2, renewed_at = $3 where id = $1", [cur.id, exp, now.toISOString()]);
    w.emit({ action: "round.renew", projectId: rel.project_id, subjectType: "round", subjectId: cur.id, payload: { release_id: rel.id, version: rel.version, n: cur.n, expires_at: exp } });
  });
  return { data: { task: rel.version, n: cur.n, expires_at: exp }, next: { text: `已续期到 ${exp}`, waiting_on: "agent" } };
}

export async function releaseReleaseRound(ctx: ToolCtx, i: Base & { reason: string }): Promise<ToolOk<unknown>> {
  const { rel, actor, cur } = await myRound(ctx, i);
  await runWrite(ctx.deps.db, actor, { action: "round.release", projectId: rel.project_id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query("update round set ended_at = $2, end_kind = 'release', report = $3 where id = $1", [cur.id, ctx.deps.now().toISOString(), JSON.stringify({ released_reason: i.reason })]);
    w.emit({ action: "round.release", projectId: rel.project_id, subjectType: "round", subjectId: cur.id, payload: { release_id: rel.id, version: rel.version, n: cur.n, reason: i.reason } });
  });
  return { data: { task: rel.version, n: cur.n, end_kind: "release" }, next: { text: `已释放；接着做：领取 GIX 任务 ${rel.version}`, waiting_on: "agent", command: `领取 GIX 任务 ${rel.version}` } };
}

/**
 * 版本级检查的证据位置：smoke:<V>:<路径>、remote:<登记号 V-…>:<debugId 或 ->:<runId,…>，
 * 或对象 { source, check, registration, run_ids, debug_id, export_dir, path }。真机必须带登记号（F1-9）。
 */
export function parseReleaseRef(ref: unknown): { check?: string; source: "remote" | "local_smoke"; registration?: string; run_ids?: string[]; debug_id?: string; export_dir?: string; path?: string } | null {
  if (typeof ref === "string") {
    let m = /^smoke:(V\d+):(.+)$/i.exec(ref.trim());
    if (m) return { check: m[1]!.toUpperCase(), source: "local_smoke", path: m[2]!.trim() };
    m = /^remote:(V-[0-9a-f-]{8,36}):([^:\s]+):(\S+)$/i.exec(ref.trim());
    if (m) return { source: "remote", registration: m[1]!, debug_id: m[2] === "-" ? undefined : m[2], run_ids: m[3]!.split(",").filter(Boolean) };
    return null;
  }
  if (!ref || typeof ref !== "object") return null;
  const o = ref as Record<string, unknown>;
  if (o.source === "local_smoke") {
    return typeof o.check === "string" && typeof o.path === "string" ? { check: o.check, source: "local_smoke", path: o.path } : null;
  }
  if (o.source === "remote") {
    const runs = Array.isArray(o.run_ids) ? o.run_ids.map(String) : [];
    return runs.length && typeof o.registration === "string"
      ? { check: typeof o.check === "string" ? o.check : undefined, source: "remote", registration: o.registration, run_ids: runs, debug_id: typeof o.debug_id === "string" ? o.debug_id : undefined, export_dir: typeof o.export_dir === "string" ? o.export_dir : undefined }
      : null;
  }
  return null;
}

export async function reportRelease(ctx: ToolCtx, i: Base & { done: string; evidence?: unknown[]; [k: string]: unknown }): Promise<ToolOk<unknown>> {
  const { rel, actor, cur } = await myRound(ctx, i);
  const { project: _p, task: _t, sessionId: _s, ...report } = i;
  await runWrite(ctx.deps.db, actor, { action: "round.report", projectId: rel.project_id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query("update round set ended_at = $2, end_kind = 'report', report = $3 where id = $1", [cur.id, ctx.deps.now().toISOString(), JSON.stringify(report)]);
    w.emit({ action: "round.report", projectId: rel.project_id, subjectType: "round", subjectId: cur.id, payload: { release_id: rel.id, version: rel.version, n: cur.n, kind: "release_check", evidence: (i.evidence ?? []).length, duration_ms: ctx.deps.now().getTime() - Date.parse(cur.claimed_at) } });
  });
  // 汇报后按证据位置去取（失败不影响汇报）
  const fetched: unknown[] = [];
  const errors: unknown[] = [];
  const p = await resolveProject(ctx.deps.db, i.project);
  for (const raw of i.evidence ?? []) {
    const ref = parseReleaseRef(raw);
    if (!ref) {
      errors.push({ ref: raw, code: "unrecognized", message: "认不出的证据位置：冒烟写 smoke:<V编号>:<路径>；真机先 verify_register(release, check) 再写 remote:<登记号>:<debugId 或 ->:<runId,…>" });
      continue;
    }
    try {
      fetched.push(await fetchReleaseCheck({ ...ctx, actor }, p, rel, ref));
    } catch (e) {
      errors.push({ ref: raw, code: (e as GixError).code ?? "error", message: (e as Error).message });
    }
  }
  const st = await releaseStatus(ctx.deps.db, ctx.deps, rel);
  const next: Next = st.ready
    ? { text: `${rel.version} 0 阻塞，可以请人标记可发（release_mark_ready，只许人：CLI / 客户端，或对话内确认带原话）`, waiting_on: "human" }
    : { text: st.summary, waiting_on: st.blockers.some((b) => b.kind === "version_check") ? "agent" : "human" };
  return { data: { task: rel.version, n: cur.n, auto_fetch: { fetched, errors }, status: { ready: st.ready, blocker_count: st.blocker_count, summary: st.summary } }, next };
}
