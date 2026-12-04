import { z } from "zod";
import { pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { forgeName } from "../../forge/index.ts";
import { gateCheck, scanBypass, setGateEnforced, type GateWho } from "./service.ts";

const WHO_TEXT: Record<GateWho, string> = { agent: "你补", human: "要人定", gix: "等环境" };

/** 合入门：gate_check（G8）+ 绕过核对与绕过卡（W2）。 */

export const gateCheckTool = defineTool({
  name: "gate_check",
  description: [
    "合入门：判定并回写托管端（GitLab、GitHub 写提交状态 gix/gate 和合入请求上的 GIX 备注；本地托管存本机库）。智能体只负责让门变绿（补证据、修问题、交图解），不合入，合入由人点。",
    "MR 必须先登记到任务（mr_open，或 round_report 带 mr_iid），否则返回 mr_not_reported。",
    "只问证据：本任务「合入前」检查项、项目规则缺项（自动补成「规则要求」检查项）、头提交的流水线、审核意见与交叉审核、依赖是否已合入。每条缺项带 who：agent 你能补 / human 要人定 / gix 环境问题；attention 只提示、不挡门。",
    "之后取证（evidence_fetch）或交新方案（plan_submit）时 GIX 自动重判；推了新提交要再调。",
  ].join("\n"),
  input: z.object({
    project: z.string(),
    mr_iid: z.number().int().positive(),
    task: z.string().optional().describe("只做核对：给了必须等于 MR 登记的任务"),
    package_fingerprint: z.string().optional().describe("只做核对：不给用 verify_register 里 commit = 头提交的包；给了但不一致即拒"),
    auto_fetch: z.boolean().optional().describe("判之前先自动取证（默认 true）"),
  }),
  http: { method: "POST", path: "/api/gate/check" },
  // 判的是调用那一刻的头提交：断线补发会拿旧提交判出新结果，不入队（L-27）
  noOfflineQueue: true,
  // 第二轮 R4（84 §5-3）：MCP 上绿灯只回结论和 attention（逐条检查、流水线、回写明细不回；全文看 HTTP / gix3 call）；没绿照旧整份
  mcpResult: (d) => {
    const o = d as Obj;
    if (o.result !== "pass" || o.superseded_by) return o;
    return { ...pickKeys(o, ["result", "task", "mr_iid", "head_sha", "version", "attention", "review_url", "merge_where"]), gitlab_ok: !!(o.gitlab as { status?: { ok?: boolean } } | null)?.status?.ok };
  },
  async handler(ctx, i) {
    const r = await gateCheck(ctx, i);
    const pass = r.decision.result === "pass";
    // GH-D5：提示文字按托管端（GitHub 是 PR，别的叫 MR）
    const where = forgeName({ forge: r.forge });
    const mrWord = r.forge === "github" ? "PR" : "MR";
    const hn = r.head_note ? `【${r.head_note}，${where} 恢复后重跑 gate_check 核对】` : "";
    const statusWhere = r.forge === "local" ? "本地提交状态" : "提交状态";
    // Codex 审核 r4 I2：同一 MR + 头提交上有更新的门判，这次没（全部）回写，以更新的那条为准
    const sup = r.gitlab.superseded;
    const data = {
      result: r.decision.result, task: r.task, mr_iid: i.mr_iid, head_sha: r.head_sha, head_source: r.head_source, head_note: r.head_note, version: r.version, package_fingerprint: r.package_fingerprint,
      missing: r.missing, attention: r.attention, pipeline: r.pipeline, merge_check: r.merge_check, rule_added: r.rule_added, checks: r.verdicts, explain_check: r.explain_check, gitlab: r.gitlab, note: r.note, review_url: r.review_url,
      forge: r.forge, merge_where: r.merge_where,
      gate_decision_id: r.decision.id, ...(sup ? { superseded_by: sup.by } : {}), auto_fetch: r.auto_fetch, auto_fetch_errors: r.auto_fetch_errors,
    };
    if (sup)
      return {
        data,
        next: {
          text: `${hn}这次门判（${pass ? "通过" : `缺 ${r.missing.length} 项`}）发布时，同一合入请求头提交上已有更新的门判，${sup.at === "before_status" ? `没回写${statusWhere}和 ${mrWord} 备注` : `${mrWord} 备注没写`}，以更新的门判为准；重跑 gate_check 看最新结果`,
          waiting_on: "agent" as const,
        },
      };
    return {
      data,
      next: pass
        ? { text: `${hn}门绿（版本 ${r.version}）：${r.gitlab.status.ok ? `已给头提交写${statusWhere} gix/gate=success` : `${statusWhere}没写上（${r.gitlab.status.error}），重跑 gate_check 再写`}。等人看审阅页 ${r.review_url} 后${r.merge_where}；你不要合入`, waiting_on: "human" }
        : {
            text: `${hn}门还不能合，缺 ${r.missing.length} 项：${r.missing.map((m) => `${m.ref}${m.state ? ` ${m.state}` : ""}（${WHO_TEXT[m.who]}）`).join("、")}；${r.missing.some((m) => m.who === "agent") ? "你能补的补齐后再 gate_check" : "没有你能补的，等人 / 等环境"}${r.gitlab.status.ok ? "" : `；另外${statusWhere} gix/gate=failed 没写上（${r.gitlab.status.error}），${where} 上仍是旧状态，重跑 gate_check 再写`}`,
            waiting_on: r.missing.some((m) => m.who === "agent") ? "agent" : r.missing.some((m) => m.who === "human") ? "human" : "evidence",
          },
    };
  },
});

export const gateBypassScan = defineTool({
  name: "gate_bypass_scan",
  description:
    "绕过核对：项目设了「门已强制」时间才扫；只看这之后合入、登记到 GIX 任务的 MR，用 MR 头提交匹配合入门通过记录，没匹配的合成一张「绕过」汇总卡给人处理；没登记到任务的合入只记「未纳管合入」事件。每天定时跑，也可手动触发。只给人。",
  input: z.object({
    project: z.string(),
    since: z.string().datetime({ offset: true }).optional().describe("从何时起（ISO）；默认 7 天前，不早于门已强制时间"),
    target_branch: z.string().optional(),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/gate/bypass-scan" },
  async handler(ctx, i) {
    const r = await scanBypass(ctx.deps, ctx.actor, i);
    if (r.skipped) return { data: r, next: { text: `项目 ${r.project} 没设「门已强制」时间，不扫绕过（人用 gate_enforce 设置）`, waiting_on: "none" } };
    return {
      data: r,
      next: r.card
        ? { text: `${r.bypassed.length} 个 MR 绕过了合入门，已出汇总绕过卡 ${r.card}${r.unmanaged ? `；另有 ${r.unmanaged} 个未纳管合入（只记事件）` : ""}`, waiting_on: "human", command: `gix3 card ${r.card}` }
        : { text: `没有新的绕过合入门的合入${r.unmanaged ? `（${r.unmanaged} 个未纳管合入，只记事件）` : ""}`, waiting_on: "none" },
    };
  },
});

export const gateEnforce = defineTool({
  name: "gate_enforce",
  description: "人声明项目「门已强制」的时间（之后合入的、登记到 GIX 任务的 MR 才做绕过扫描）；at 不给 = 现在；clear = 清除（不再扫）。只给人（CLI：gix3 call gate_enforce '{\"project\":\"…\"}'）。",
  input: z.object({ project: z.string(), at: z.string().datetime({ offset: true }).optional(), clear: z.boolean().optional() }).strict(),
  actors: ["human"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/gate/enforce" },
  async handler(ctx, i) {
    const r = await setGateEnforced(ctx.deps, ctx.actor, i);
    return { data: r, next: { text: r.gate_enforced_at ? `已设：${r.project} 门自 ${r.gate_enforced_at} 起强制，之后的绕过会被扫出` : `已清除：${r.project} 不再扫绕过`, waiting_on: "none" } };
  },
});

export const module = defineModule({ name: "gate", owner: "W2", tools: [gateCheckTool, gateBypassScan, gateEnforce] });
