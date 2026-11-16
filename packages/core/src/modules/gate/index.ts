import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { gateCheck, scanBypass } from "./service.ts";

/** 合入门：gate_check（G8）+ 绕过核对与绕过卡（W2）。 */

export const gateCheckTool = defineTool({
  name: "gate_check",
  description: [
    "合入门（合入只经 gix-merge 技能：先 gate_check，过了才 `glab mr merge --sha <head_sha>`）。",
    "MR 必须先经 round_report（带 mr_iid）登记到任务，否则返回 mr_not_reported。",
    "GIX 取 MR 最新头提交，先按轮次汇报里的证据位置去取证、取头提交的 CI（判据改过的重取），改动命中的项目规则下限自动补成「规则要求」检查项，再判（只问证据，不看走了哪条路）：本任务全部「合入前」检查项（单测按头提交、真机 / 冒烟按绑在头提交上的包）+ 项目规则缺项（按 MR 实际改动 ∪ 影响范围；取不到改动 = 环境异常不放行）+ 未结论的审核意见 + 测试指纹冲突 + 依赖是否已合入（只认合入请求真合入）。",
    "门判通过不改任务事实；MR 真合入后在途对账记「已合入」。合入由人在 GitLab 点。",
    "过：在 MR 写备注「GIX 通过 · 版本 <短指纹>」，返回 pass 与 head_sha（合入时用它，门判后再推提交要重判）。不过：返回缺项清单，每项带补证据指引。",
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
    return {
      data: { result: r.decision.result, task: r.task, mr_iid: i.mr_iid, head_sha: r.head_sha, version: r.version, package_fingerprint: r.package_fingerprint, missing: r.missing, rule_added: r.rule_added, checks: r.verdicts, note: r.note, gate_decision_id: r.decision.id, auto_fetch: r.auto_fetch, auto_fetch_errors: r.auto_fetch_errors },
      next: pass
        ? { text: `合入门通过（版本 ${r.version}）：可以合入，合入时带上头提交`, waiting_on: "agent", command: `glab mr merge ${i.mr_iid} --sha ${r.head_sha}` }
        : { text: `合入门不过，缺 ${r.missing.length} 项：${r.missing.map((m) => `${m.ref}${m.state ? ` ${m.state}` : ""}`).join("、")}；补齐后再 gate_check`, waiting_on: r.missing.some((m) => m.state === "conflict") ? "human" : "agent" },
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
