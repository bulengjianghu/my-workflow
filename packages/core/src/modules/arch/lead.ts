import { z } from "zod";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import { Lead } from "../../domain/entities.ts";
import { notFound, GixError } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { insertLead } from "../lead/index.ts";
import { taskPageUrl } from "../task/create.ts";
import { resolveProject, TaskRow, taskRef } from "../task/repo.ts";
import { archRequestOf, checkSchemaVersion, isUniqueViolation, uiBase, type ArchRequestRow } from "./common.ts";

/**
 * X11 · R3 / R4 从架构台记线索（55 号 §4）：GIX 只把它录成线索（原话 + 来源，同 lead_record），不自动立项；
 * 立项仍按 GIX 现有流程（gix-intake 写立项草稿 → 立项卡 → 人确认）。R3 设计拆任务 type=design，R4 核对里的「待修」type=fix。
 * 来源记 source_type = arch，source_ref = arch:<架构台项目>[/design/<设计>][/check/<条目>][@<ref>]；原样请求存 arch_request.body。
 */

export const ArchLeadRequest = z
  .object({
    schemaVersion: z.number().int(),
    kind: z.literal("arch.lead").optional(),
    request_id: z.string().min(1).max(200).describe("幂等键；同一键再来返回原来那条线索"),
    type: z.enum(["design", "fix"]).describe("design 设计拆任务（R3，记成需求）/ fix 核对里的「待修」（R4，记成缺陷）"),
    project: z.string().min(1).max(100).describe("GIX 项目 key"),
    title: z.string().min(1).max(300),
    text: z.string().min(1).max(20_000).describe("原话"),
    source: z
      .object({
        archProject: z.string().min(1).max(100),
        ref: z.string().max(200).optional(),
        anchors: z.array(z.string().max(200)).max(100).optional(),
        design: z.string().max(200).optional().describe("<设计 ID>@<版本>"),
        check: z.string().max(500).optional().describe("核对条目键"),
      })
      .passthrough(),
  })
  .passthrough();
export type ArchLeadRequest = z.infer<typeof ArchLeadRequest>;

export interface LeadReceipt {
  schemaVersion: 1;
  kind: "arch.lead-receipt";
  request_id: string;
  lead: string;
  url: string;
  duplicate: boolean;
}

export const sourceRefOf = (s: ArchLeadRequest["source"]) =>
  `arch:${s.archProject}${s.design ? `/design/${s.design}` : ""}${s.check ? `/check/${s.check}` : ""}${s.ref ? `@${s.ref}` : ""}`.slice(0, 1000);

async function leadOf(q: Queryable, id: string): Promise<Lead> {
  return Lead.parse((await q.query("select * from lead where id = $1", [id])).rows[0]);
}

/** 立项前的去向：GIX 的线索页并展开这一条（#/tasks/leads/L-n）；原来给「等你」过滤页，可线索不是卡、那里看不到（联调 64 G-4） */
const leadUrl = (deps: ServiceDeps, code: string) => `${uiBase(deps.config)}/tasks/leads/${encodeURIComponent(code)}`;

async function receiptOf(q: Queryable, deps: ServiceDeps, row: ArchRequestRow, duplicate: boolean): Promise<LeadReceipt> {
  const lead = await leadOf(q, row.lead_id!);
  return { schemaVersion: 1, kind: "arch.lead-receipt", request_id: row.request_id, lead: lead.code, url: leadUrl(deps, lead.code), duplicate };
}

export async function recordArchLead(ctx: ToolCtx, body: ArchLeadRequest): Promise<LeadReceipt> {
  checkSchemaVersion(body.schemaVersion);
  const old = await archRequestOf(ctx.deps.db, "lead", body.request_id);
  if (old) return receiptOf(ctx.deps.db, ctx.deps, old, true);
  const project = await resolveProject(ctx.deps.db, body.project).catch((e) => {
    if (e instanceof GixError && e.code === "not_found") throw new GixError("bad_input", `GIX 里没有项目 ${body.project}`, "project 填 GIX 项目 key");
    throw e;
  });
  try {
    const row = await runWrite(ctx.deps.db, ctx.actor, { action: "arch.lead", projectId: project.id, requestId: ctx.requestId }, async (w) => {
      const lead = await insertLead(w, project.id, {
        kind: body.type === "fix" ? "defect" : "requirement",
        text: `${body.title}\n\n${body.text}`,
        source_type: "arch",
        source_ref: sourceRefOf(body.source),
      });
      const r = await w.tx.query<ArchRequestRow>(
        "insert into arch_request(project_id, kind, request_id, arch_project, body, lead_id, created_by) values ($1, 'lead', $2, $3, $4, $5, $6) returning *",
        [project.id, body.request_id, body.source.archProject, JSON.stringify(body), lead.id, actorText(ctx.actor)],
      );
      w.emit({ action: "arch.lead", projectId: project.id, subjectType: "lead", subjectId: lead.id, payload: { lead: lead.code, request_id: body.request_id, type: body.type, arch_project: body.source.archProject } });
      return r.rows[0]!;
    });
    return receiptOf(ctx.deps.db, ctx.deps, row, false);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const again = await archRequestOf(ctx.deps.db, "lead", body.request_id);
    if (!again) throw e;
    return receiptOf(ctx.deps.db, ctx.deps, again, true);
  }
}

export interface LeadState {
  schemaVersion: 1;
  kind: "arch.lead-state";
  request_id: string;
  lead: string;
  /** pending 待立项 / merged 已并入任务 / parked 先放着 / withdrawn 已撤回 / rejected 不做 */
  state: Lead["status"];
  task?: string;
  task_state?: string;
  task_url?: string;
  /** 57 号 C-3：立项前 =「等你」过滤页（?arch=<架构台项目>），立项后 = 任务页 */
  url: string;
}

export async function archLeadState(ctx: ToolCtx, requestId: string): Promise<LeadState> {
  const row = await archRequestOf(ctx.deps.db, "lead", requestId);
  if (!row) throw notFound(`架构台记的线索 ${requestId}`, "request_id 照架构台记线索时的原样");
  const lead = await leadOf(ctx.deps.db, row.lead_id!);
  const out: LeadState = { schemaVersion: 1, kind: "arch.lead-state", request_id: requestId, lead: lead.code, state: lead.status, url: leadUrl(ctx.deps, lead.code) };
  if (lead.merged_into) {
    const t = TaskRow.parse((await ctx.deps.db.query("select * from task where id = $1", [lead.merged_into])).rows[0]);
    const key = (await ctx.deps.db.query<{ key: string }>("select key from project where id = $1", [t.project_id])).rows[0]!.key;
    const taskUrl = taskPageUrl(ctx.deps.config, key, t);
    // 57 号 C-3：立项后 url 给任务页；立项前给线索页上的这一条（联调 64 G-4）
    Object.assign(out, { task: taskRef(key, t), task_state: t.status, task_url: taskUrl, url: taskUrl });
  }
  return out;
}
