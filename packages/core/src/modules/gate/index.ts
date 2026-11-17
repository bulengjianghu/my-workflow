import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { gateCheck, scanBypass } from "./service.ts";

/** 合入门：gate_check（G8）+ 绕过核对与绕过卡（W2）。 */

export const gateCheckTool = defineTool({
  name: "gate_check",
  description: [
    "合入门：判定并回写 GitLab。智能体只负责让门变绿（补证据、修问题、交图解），不合入；合入由人在 GitLab 点（CI job gix-gate 读 GIX 写的提交状态）。",
    "MR 必须先经 round_report（带 mr_iid）登记到任务，否则返回 mr_not_reported。",
    "GIX 取 MR 最新头提交，先写提交状态 gix/gate=pending，按执行段汇报里的证据位置去取证、取头提交的 CI（判据改过的重取），改动命中的项目规则下限自动补成「规则要求」检查项，再判（只问证据，不看走了哪条路）：本任务全部「合入前」检查项（单测按头提交、真机 / 冒烟按绑在头提交上的包）+ 项目规则缺项（按 MR 实际改动 ∪ 影响范围；取不到改动 = 环境异常不放行）+ 图解（最新方案档案要有图解，且按实际改动规模核对通过）+ 未结论的审核意见 + 依赖是否已合入（只认合入请求真合入）。",
    "判完给头提交写提交状态 gix/gate（success / failed，描述一句话，链接到合入审阅页），并在 MR 上写 / 改同一条 GIX 备注（结果 + 缺项清单 + 审阅页链接）；GitLab 写失败不改判定，返回 gitlab 里带错误。",
    "之后取证（evidence_fetch）或交新方案（plan_submit）时 GIX 会自动重判这个 MR。门判后再推提交要重判。",
  ].join("\n"),
  input: z.object({
    project: z.string(),
    mr_iid: z.number().int().positive(),
    task: z.string().optional().describe("只做核对：给了必须等于 MR 登记的任务"),
    package_fingerprint: z.string().optional().describe("只做核对：不给用 verify_register 里 commit = 头提交的包；给了但不一致即拒"),
    auto_fetch: z.boolean().optional().describe("判之前先自动取证（默认 true）"),
  }),
  http: { method: "POST", path: "/api/gate/check" },
  async handler(ctx, i) {
    const r = await gateCheck(ctx, i);
    const pass = r.decision.result === "pass";
    const hn = r.head_note ? `【${r.head_note}，GitLab 恢复后重跑 gate_check 核对】` : "";
    const statusWhere = r.forge === "local" ? "本地提交状态" : "提交状态";
    return {
      data: {
        result: r.decision.result, task: r.task, mr_iid: i.mr_iid, head_sha: r.head_sha, head_source: r.head_source, head_note: r.head_note, version: r.version, package_fingerprint: r.package_fingerprint,
        missing: r.missing, rule_added: r.rule_added, checks: r.verdicts, explain_check: r.explain_check, gitlab: r.gitlab, note: r.note, review_url: r.review_url,
        forge: r.forge, merge_where: r.merge_where,
        gate_decision_id: r.decision.id, auto_fetch: r.auto_fetch, auto_fetch_errors: r.auto_fetch_errors,
      },
      next: pass
        ? { text: `${hn}门绿（版本 ${r.version}）：${r.gitlab.status.ok ? `已给头提交写${statusWhere} gix/gate=success` : `${statusWhere}没写上（${r.gitlab.status.error}），重跑 gate_check 再写`}。等人看审阅页 ${r.review_url} 后${r.merge_where}；你不要合入`, waiting_on: "human" }
        : { text: `${hn}门还不能合，缺 ${r.missing.length} 项：${r.missing.map((m) => `${m.ref}${m.state ? ` ${m.state}` : ""}`).join("、")}；补齐后再 gate_check`, waiting_on: r.missing.some((m) => m.state === "conflict") ? "human" : "agent" },
    };
  },
});

export const gateBypassScan = defineTool({
  name: "gate_bypass_scan",
  description: "绕过核对：扫项目近期已合入的 MR，用 MR 头提交匹配合入门通过记录，没匹配的出「绕过」卡给人处理。每天定时跑，也可手动触发。",
  input: z.object({
    project: z.string(),
    since: z.string().datetime({ offset: true }).optional().describe("从何时起（ISO）；默认 7 天前"),
    target_branch: z.string().optional(),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/gate/bypass-scan" },
  async handler(ctx, i) {
    const r = await scanBypass(ctx.deps, ctx.actor, i);
    return {
      data: r,
      next: r.bypassed.length ? { text: `${r.bypassed.length} 个 MR 绕过了合入门，已出绕过卡：${r.bypassed.map((b) => b.card).join("、")}`, waiting_on: "human" } : { text: "没有绕过合入门的合入", waiting_on: "none" },
    };
  },
});

export const module = defineModule({ name: "gate", owner: "W2", tools: [gateCheckTool, gateBypassScan] });
