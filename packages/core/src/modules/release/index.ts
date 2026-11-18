import { z } from "zod";
import { DecideVia } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import type { Next } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { registerCardHandler } from "../card/decide.ts";
import { resolveProject } from "../task/repo.ts";
import { createRelease, fetchReleaseCheck, getRelease, markReady, onWaiverDecided, releaseStatus, requestWaiver, updateRelease } from "./service.ts";

/** 发版：release_create / release_update / release_status / release_waiver_request / release_check_fetch / release_mark_ready（G12）（W3）。 */

registerCardHandler("waiver", onWaiverDecided);

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");
const Version = z.string().min(1).describe("版本号，如 5.2.8");

export const releaseCreate = defineTool({
  name: "release_create",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "圈定一次发版：版本号 + 候选包指纹（H5 = 交付 manifest 的 buildHash）+ 任务集合。GIX 同时建版本级检查：回归场景全集（每个在用回归场景一条 V1..）+ 发版冒烟，证据都绑候选包指纹。人或智能体代人调。",
  input: z.object({
    project: Proj,
    version: Version,
    candidate_fingerprint: z.string().min(12),
    candidate_label: z.string().optional().describe("候选包名，如 rc2"),
    candidate_built_at: z.string().datetime({ offset: true }).optional().describe("出包时间"),
    tasks: z.array(z.string()).default([]).describe("任务：#issue号 / 项目#号"),
  }),
  http: { method: "POST", path: "/api/releases" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rel = await runWrite(ctx.deps.db, ctx.actor, { action: "release.create", projectId: p.id, requestId: ctx.requestId }, (w) => createRelease(w, p, i));
    const st = await releaseStatus(ctx.deps.db, ctx.deps, rel);
    return { data: st, next: { text: `${rel.version} 已圈定：${st.summary}`, waiting_on: st.ready ? "human" : "agent", command: `做 ${rel.version} 版本级检查` } };
  },
});

export const releaseUpdate = defineTool({
  name: "release_update",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "改一次发版：加 / 移出任务（移出本版可再加回）、换候选包（换了包版本级检查要在新包上重跑）。已标可发的版本改动后回到准备中。",
  input: z.object({
    project: Proj,
    version: Version,
    add_tasks: z.array(z.string()).optional(),
    remove_tasks: z.array(z.string()).optional(),
    candidate_fingerprint: z.string().min(12).optional(),
    candidate_label: z.string().optional(),
    candidate_built_at: z.string().datetime({ offset: true }).optional(),
    reason: z.string().min(1),
  }),
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rel0 = await getRelease(ctx.deps.db, p.id, i.version);
    const rel = await runWrite(ctx.deps.db, ctx.actor, { action: "release.update", projectId: p.id, requestId: ctx.requestId }, (w) => updateRelease(w, p, rel0, i));
    const st = await releaseStatus(ctx.deps.db, ctx.deps, rel);
    return { data: st, next: { text: `${rel.version}：${st.summary}`, waiting_on: st.ready ? "human" : "agent" } };
  },
});

export const releaseStatusTool = defineTool({
  name: "release_status",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description:
    "发版就绪一览：每个任务的验收状态（未合入算阻塞，依赖未合入也算；合入后检查项按候选包指纹判六状态）、豁免（待批算阻塞）、版本级检查（回归场景全集 + 发版冒烟，六状态 + 证据级别 + 补跑指令）、阻塞清单（每项带证据编号与指引）。不给版本列出全部发版。",
  input: z.object({ project: Proj, version: Version.optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/releases/status" },
  async handler(ctx, i): Promise<{ data: unknown; next?: Next }> {
    const p = await resolveProject(ctx.deps.db, i.project);
    if (!i.version) {
      const r = await ctx.deps.db.query("select version from release where project_id = $1 order by created_at desc", [p.id]);
      const list = [];
      for (const row of r.rows) {
        const st = await releaseStatus(ctx.deps.db, ctx.deps, await getRelease(ctx.deps.db, p.id, row.version));
        list.push({ version: st.version, status: st.status, tasks: st.tasks.length, blockers: st.blocker_count, version_checks: st.version_checks_summary, waivers_pending: st.waivers.filter((w) => w.status === "pending").length, summary: st.summary });
      }
      return { data: { releases: list } };
    }
    const st = await releaseStatus(ctx.deps.db, ctx.deps, await getRelease(ctx.deps.db, p.id, i.version));
    return {
      data: st,
      next: st.ready
        ? st.status === "preparing"
          ? { text: `${st.version} 0 阻塞，等人标记可发`, waiting_on: "human" }
          : { text: `${st.version} ${st.status === "ready" ? "已标记可发" : "已发"}`, waiting_on: "none" }
        : { text: st.summary, waiting_on: st.blockers.some((b) => b.kind === "waiver_pending") ? "human" : "agent" },
    };
  },
});

export const releaseWaiverRequest = defineTool({
  name: "release_waiver_request",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "申请豁免：发版里某任务的某检查项（不给 check = 整个任务）这次不补，出「审批卡 · 豁免」等人批；批了才不算阻塞，待批期间算 1 项阻塞。",
  input: z.object({ project: Proj, version: Version, task: z.string(), check: z.string().optional(), reason: z.string().min(1) }),
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rel = await getRelease(ctx.deps.db, p.id, i.version);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "release.waiver_request", projectId: p.id, requestId: ctx.requestId }, (w) => requestWaiver(w, p, rel, i));
    return { data: out, next: { text: `豁免要人批：等人确认审批卡 ${out.card}`, waiting_on: "human", command: `gix3 card ${out.card}` } };
  },
});

export const releaseCheckFetch = defineTool({
  name: "release_check_fetch",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description:
    "让 GIX 去取某条版本级检查（V1..）的证据。source=remote：先 verify_register(release, check, 候选包指纹, commit) 拿登记号，跑完给 registration + run_ids（+ debug_id / export_dir），GIX 按登记的断言与次数（不低于回归场景定义）对候选包指纹判；source=local_smoke 给 check 与 L3 冒烟报告路径。证据一律绑候选包指纹，不转述结果；判据只来自回归场景定义，不接受调用方给断言。",
  input: z
    .object({
      project: Proj,
      version: Version,
      check: z.string().optional().describe("版本级检查编号 V1..（local_smoke 必填；remote 可由登记号推出）"),
      source: z.enum(["remote", "local_smoke"]),
      registration: z.string().optional().describe("remote：verify_register 返回的登记号 V-…"),
      run_ids: z.array(z.string()).optional(),
      debug_id: z.string().optional(),
      export_dir: z.string().optional(),
      path: z.string().optional(),
    })
    .strict(),
  // 取证按调用那一刻的登记与候选包判：断线补发会绑到旧登记上，不入队（L-27）
  noOfflineQueue: true,
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rel = await getRelease(ctx.deps.db, p.id, i.version);
    const r = await fetchReleaseCheck(ctx, p, rel, i);
    const st = await releaseStatus(ctx.deps.db, ctx.deps, rel);
    return { data: { ...r, release: { ready: st.ready, blocker_count: st.blocker_count, summary: st.summary } }, next: { text: `${r.check} ${r.verdict.state}；${st.summary}`, waiting_on: st.ready ? "human" : "agent" } };
  },
});

export const releaseMarkReady = defineTool({
  name: "release_mark_ready",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "标记可发（只许人）：人经 CLI / 客户端（via=cli/ui）；智能体只能在人对话里明确说可发后，via=chat 并附人的原话。有阻塞时拒绝。",
  input: z.object({ project: Proj, version: Version, via: DecideVia, humanQuote: z.string().optional().describe("对话内确认时人的原话") }),
  http: { method: "POST", path: "/api/releases/mark-ready" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rel = await runWrite(ctx.deps.db, ctx.actor, { action: "release.mark_ready", projectId: p.id, requestId: ctx.requestId }, (w) => markReady(w, ctx.deps, p, i.version, i));
    return { data: { version: rel.version, status: rel.status, candidate_fingerprint: rel.candidate_fingerprint, marked_by: rel.marked_by, marked_at: rel.marked_at }, next: { text: `${rel.version} 已标记可发（发版包指纹 ${rel.candidate_fingerprint?.slice(0, 6)}）`, waiting_on: "none" } };
  },
});

export const module = defineModule({ name: "release", owner: "W3", tools: [releaseCreate, releaseUpdate, releaseStatusTool, releaseWaiverRequest, releaseCheckFetch, releaseMarkReady] });
