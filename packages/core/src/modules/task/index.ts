import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { TaskKind, TaskState } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import { contractBrief, omitKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { setTaskStatus } from "../../repo/task.ts";
import { ensureTaskForIssue, selfMadeOf, syncIssueNote } from "./create.ts";
import { computeNext } from "./next.ts";
import { lockTask, projectById, resolveProject, resolveTask, taskRef, TaskRow } from "./repo.ts";
import { taskRow, taskSummary, taskView } from "./view.ts";
import { waitingOf } from "./waiting.ts";

/** 任务（K1）：task_list / task_get（合入审阅页聚合视图）/ task_open（已有 issue 直接建任务）/ task_set_status（人：不做 / 先放着 / 改回进行中）。 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");
const TaskArg = z.string().describe("任务：项目#issue号（如 media-platform#104）、#号 + project、或 issue 链接");

export const taskList = defineTool({
  name: "task_list",
  description: "任务列表：按事实态（open 进行中 / waiting_human 等你 / in_review 审阅中 / merged / done / dropped / shelved）、类型筛；attention=true 只看需要留意（卡住），mine=true 只看我做过或我建的。每行带现在在做什么、检查项小结、门、等你回答的发问。",
  input: z.object({
    project: Proj,
    state: z.array(TaskState).optional(),
    kind: TaskKind.optional(),
    attention: z.boolean().optional(),
    mine: z.boolean().optional(),
    sessionId: z.string().optional().describe("mine=true 时智能体带自己的会话 id"),
    include_closed: z.boolean().optional().describe("包括完成 / 不做 / 先放着"),
  }),
  readOnly: true,
  http: { method: "GET", path: "/api/tasks" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    const p = await resolveProject(q, i.project);
    const me = ctx.actor.kind === "agent" && i.sessionId ? `agent:${i.sessionId}` : actorText(ctx.actor);
    const closed = (i.state ?? []).some((s) => ["done", "dropped", "shelved"].includes(s));
    const r = await q.query(
      `select t.* from task t where t.project_id = $1
         and ($2::text is null or t.kind = $2)
         and ($3::boolean is not true or exists (select 1 from reminder m where m.task_id = t.id and m.resolved_at is null))
         and ($4::boolean is not true or t.created_by = $5 or exists (select 1 from round r where r.task_id = t.id and r.actor = $5))
         and ($6::boolean is true or t.status not in ('done','dropped','shelved'))
       order by t.updated_at desc`,
      [p.id, i.kind ?? null, i.attention ?? null, i.mine ?? null, me, (i.include_closed ?? false) || closed],
    );
    const rows = [];
    for (const raw of r.rows) {
      const row = await taskRow(q, ctx.deps, TaskRow.parse(raw));
      if (i.state && !i.state.includes(row.state)) continue;
      rows.push(row);
    }
    const rank = (s: string) => (s === "waiting_human" ? 0 : s === "in_review" ? 1 : 2);
    rows.sort((a, b) => rank(a.state) - rank(b.state) || Number(b.attention.length > 0) - Number(a.attention.length > 0));
    return { data: { tasks: rows, count: rows.length, attention: rows.filter((x) => x.attention.length).length } };
  },
});

export const taskGet = defineTool({
  name: "task_get",
  description:
    "任务详情。默认（智能体）只给摘要：门能不能合、缺项与谁来补、检查项小结、未答发问、方案一句话、要留意、下一步；要全文带 detail: \"full\"。full = 合入审阅页要的全部数据：门的状态与缺项、一句话结论、要你留意（改到方案范围外 / 测试首次失败后被改 / 不改的审核意见 / 先按建议做的未答发问 / 依赖未合 / 门判后有新提交）、" +
    "最新方案档案与历史版本、检查项（规则要求 / 智能体加，六状态）、改动文件、过程时间线（节点、发问与回答原话、审核轮次、门的变化、合入）、档案、下一步。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    detail: z.enum(["summary", "full"]).optional().describe("summary = 门 / 缺项（带 who）/ 检查项小结 / 未答发问 / 方案一句话 / 下一步（≤ 8KB）；full = 审阅页全部数据。不给：智能体默认 summary，人默认 full"),
  }),
  readOnly: true,
  http: { method: "GET", path: "/api/tasks/:task" },
  // 瘦身 S3：MCP 上的摘要模式再瘦——约定条文只给编号和要点、审法只出现一次（HTTP 不变；full 不变）
  mcpResult: (d) => {
    const o = d as Obj;
    if (o.detail !== "summary") return o;
    const c = contractBrief(o.start_contract);
    const rs = o.review_summary as Obj | null;
    return {
      ...o,
      start_contract: c,
      ...(rs ? { review_summary: c && rs.plan_text === c.review_text ? omitKeys(rs, ["plan_text"]) : rs } : {}),
    };
  },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const view = await taskView(ctx.deps.db, ctx.deps, t);
    // SL-P4-D1：调用来源（MCP / HTTP）不在 ToolCtx 里；按身份定默认——智能体走 MCP 默认摘要，人（界面 / CLI）默认全量
    const detail = i.detail ?? (ctx.actor.kind === "agent" ? "summary" : "full");
    if (detail === "summary") return { data: taskSummary(view) as Record<string, unknown>, next: view.next };
    return { data: { ...view, detail: "full" } as Record<string, unknown>, next: view.next };
  },
});

export const taskOpen = defineTool({
  name: "task_open",
  description:
    "按已有的 GitLab issue 建任务（不出立项卡）：给 项目#号 / #号 + project / issue 链接。已建过就返回原任务。GitLab 上会留一条评论（GIX 任务页链接 + 状态）。" +
    "任务只由人发起：智能体只在人让它做某个 issue 时建（task_claim 也会自动建，不必先调这个）；执行中发现的范围外问题录线索（lead_record），不要自己建任务、自己领。智能体建的任务标「智能体自建」，进人的「等你」等人留着或不做。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    kind: TaskKind.optional().describe("不给按 issue 标签判：有 bug / defect / 缺陷 → 缺陷，否则需求"),
    depends_on: z.array(z.string()).optional().describe("依赖的任务（项目#号 / #号）"),
  }),
  http: { method: "POST", path: "/api/tasks/open" },
  async handler(ctx, i) {
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "task.open", requestId: ctx.requestId }, async (w) => {
      const dependsOn = [];
      for (const d of i.depends_on ?? []) dependsOn.push(await resolveTask(w.tx, d, i.project));
      const r = await ensureTaskForIssue(w, ctx.deps, i.task, i.project, { kind: i.kind, dependsOn, via: "open" });
      if (!r) throw new GixError("bad_input", `「${i.task}」不是 issue 号`, "写 项目#号（如 media-platform#104）、#号 + project、或 issue 链接");
      return r;
    });
    const ref = taskRef(out.project.key, out.task);
    const self = out.created ? selfMadeOf(out.task) : null;
    return {
      data: { task: ref, created: out.created, title: out.task.title, kind: out.task.kind, self_made: self },
      next: {
        text: `${out.created ? "已建任务" : "任务已在"} ${ref}${self ? "（智能体建：标「智能体自建」，进人的「等你」；范围外的问题应录线索，不要自己建任务）" : ""}；让智能体：做 ${ref}`,
        waiting_on: "agent",
        command: `做 ${ref}`,
      },
    };
  },
});

export const taskSetStatus = defineTool({
  name: "task_set_status",
  description: "人改任务事实：dropped 不做 / shelved 先放着 / open 改回进行中（必填理由）。合入、完成由 GIX 按合入请求与验收证据自动记，不在这里改。只许人调。",
  input: z.object({ project: Proj, task: TaskArg, status: z.enum(["dropped", "shelved", "open"]), reason: z.string().min(1) }),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/tasks/status" },
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    await runWrite(ctx.deps.db, ctx.actor, { action: "task.status", projectId: t0.project_id, requestId: ctx.requestId }, async (w) => {
      const t = await lockTask(w.tx, t0.id);
      if (["merged", "done"].includes(t.status)) throw new GixError("bad_input", `${t.code} 已${t.status === "done" ? "完成" : "合入"}`, "合入 / 完成的任务不改；新问题另开 issue");
      await setTaskStatus(w, t, i.status, i.reason);
      const p = await projectById(w.tx, t.project_id);
      await syncIssueNote(w, ctx.deps, p, t, i.status === "dropped" ? `不做：${i.reason}` : i.status === "shelved" ? `先放着：${i.reason}` : "进行中");
    });
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const p = await projectById(ctx.deps.db, t.project_id);
    return { data: { task: taskRef(p.key, t), status: t.status }, next: await computeNext(ctx.deps.db, t) };
  },
});

export const taskSelfMadeAck = defineTool({
  name: "task_self_made_ack",
  description:
    "人处理智能体自建的任务（第 17 版 M6：智能体自建不拦，进人的待办，人留着或叫停）：keep 留着（不再进「等你」，标签保留）/ stop 叫停（必填理由）。" +
    "叫停的后果：任务改为不做，改动不合入（GIX 不再判门、不再提示合入；已建的合入请求请在 GitLab 关掉，GIX 不替你关）；之后要做得改回进行中。drop 是 stop 的旧名。只许人调。",
  input: z.object({ project: Proj, task: TaskArg, decision: z.enum(["keep", "stop", "drop"]), reason: z.string().optional().describe("stop 时必填：为什么叫停") }),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/tasks/self-made" },
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    if (!selfMadeOf(t0)) throw new GixError("bad_input", `${t0.code} 不是智能体建的任务`, "只有智能体自建的任务要在这里处理");
    if (i.decision !== "keep" && !i.reason?.trim()) throw new GixError("bad_input", "叫停要写理由", "reason 写一句为什么叫停");
    await runWrite(ctx.deps.db, ctx.actor, { action: "task.self_made_ack", projectId: t0.project_id, requestId: ctx.requestId }, async (w) => {
      const t = await lockTask(w.tx, t0.id);
      await w.tx.query("update task set self_made_ack_at = coalesce(self_made_ack_at, now()), self_made_ack_by = coalesce(self_made_ack_by, $2), updated_at = now() where id = $1", [t.id, actorText(ctx.actor)]);
      if (i.decision === "keep") {
        w.emit({ action: "task.self_made_ack", projectId: t.project_id, subjectType: "task", subjectId: t.id, payload: { task_id: t.id, task: t.code, decision: "keep" } });
        return;
      }
      if (t.status !== "open") throw new GixError("bad_input", `${t.code} 已不是进行中`, "只有进行中的任务能叫停");
      const reason = `智能体自建，人叫停：${i.reason!.trim()}`;
      await setTaskStatus(w, t, "dropped", reason);
      const p = await projectById(w.tx, t.project_id);
      await syncIssueNote(w, ctx.deps, p, t, `叫停：${reason}（改动不合入）`);
    });
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const p = await projectById(ctx.deps.db, t.project_id);
    const mr = (await ctx.deps.db.query<{ mr_iid: number }>("select mr_iid from task_mr where task_id = $1 and state = 'opened' limit 1", [t.id])).rows[0];
    return {
      data: { task: taskRef(p.key, t), status: t.status, self_made: selfMadeOf(t), stopped: i.decision !== "keep" },
      next: {
        text: i.decision === "keep" ? `已留着 ${taskRef(p.key, t)}` : `已叫停 ${taskRef(p.key, t)}：任务改为不做，改动不合入${mr ? `；合入请求 !${mr.mr_iid} 还开着，请在 GitLab 关掉` : ""}`,
        waiting_on: "none",
      },
    };
  },
});

export const waitingList = defineTool({
  name: "waiting_list",
  description:
    "「等你」（第 17 版 X2）：现在要人做的事，按两道门分组——放行门（审查偏离 / 去合入 / 去处理）、开始门（立项卡看立项 / issue 开始门看验收 / 回开始门去授权）、智能体自建（去处理：留着或叫停）、停在对话里等你（只读：看对话位置）。" +
    "每件带 group / kind / pill / act（按钮动作词）/ title / sub / waited_minutes / target；total = 各组件数之和（单位「件」），侧栏角标同口径。任务上的条目取自任务看板记录（task_get 的 board.todo），任务列表也读同一份。不给 project 列全部没归档的项目；已归档的项目不在里面（它的卡和任务用 card_list / task_list 查）。",
  input: z.object({ project: z.string().optional().describe("项目 key；不给 = 全部项目") }),
  readOnly: true,
  http: { method: "GET", path: "/api/waiting" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    // PA-D1：归档的项目只读，它在途的卡、待合入的任务都不算「等你」——不带 project 时跳过它，指名要也只回空的（历史用 card_list / task_list 查）
    const one = i.project ? await resolveProject(q, i.project) : null;
    if (one?.archived_at) {
      const w = await waitingOf(q, ctx.deps, []);
      return { data: w as unknown as Record<string, unknown>, next: { text: `项目 ${one.key} 已归档：没有要你做的事（历史照常查）`, waiting_on: "none" } };
    }
    const ps = one ? [one] : (await q.query<{ id: string; key: string }>("select id, key from project where archived_at is null order by key")).rows;
    const w = await waitingOf(q, ctx.deps, ps.map((p) => ({ id: p.id, key: p.key })));
    return { data: w as unknown as Record<string, unknown>, next: { text: w.text, waiting_on: w.total ? "human" : "none" } };
  },
});

export const module = defineModule({ name: "task", owner: "W1", tools: [taskList, taskGet, taskOpen, taskSetStatus, taskSelfMadeAck, waitingList] });
