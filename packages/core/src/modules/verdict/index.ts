import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { getCheck, listChecks, loadTask } from "../evidence/repo.ts";
import { judgeCheck, resolveSubject } from "./service.ts";

/** 判定：check_status（六状态）（W2）。 */

export const checkStatus = defineTool({
  name: "check_status",
  description:
    "看检查项的六状态（通过 / 未通过 / 缺证据 / 证据不完整 / 环境异常 / 冲突）及依据的证据编号、原因和补证据指引。判定对象：单测、人工看与架构检查 = MR 头提交；真机 / 冒烟 / 回归场景 = 被测包指纹。不给 mr_iid / package_fingerprint 时用任务登记的 MR 与最近登记的包。只读，不会去取新证据（取证用 evidence_fetch）。",
  input: z.object({
    project: z.string(),
    task: z.string(),
    check: z.string().optional().describe("只看一项；不给看全部"),
    mr_iid: z.number().int().positive().optional(),
    head_sha: z.string().optional(),
    package_fingerprint: z.string().optional(),
  }),
  readOnly: true,
  http: { method: "POST", path: "/api/checks/status" },
  async handler(ctx, i) {
    const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
    const subj = await resolveSubject(ctx.deps, project, task, i);
    const checks = i.check ? [await getCheck(ctx.deps.db, task.id, i.check)] : await listChecks(ctx.deps.db, task.id);
    const verdicts = [];
    for (const c of checks) verdicts.push(await judgeCheck(ctx.deps.db, c, subj));
    const notPass = verdicts.filter((v) => v.state !== "pass");
    return {
      data: { task: task.code, head_sha: subj.headSha, package_fingerprint: subj.packageFp, mr_iid: subj.mr_iid, checks: verdicts },
      next: notPass.length
        ? {
            // 区分「缺证据」与「未通过」（W4 走查缺陷 6）：缺证据 = missing；未通过 = 其余非通过状态
            text: [
              notPass.some((v) => v.state === "missing") ? `缺证据 ${notPass.filter((v) => v.state === "missing").length} 项：${notPass.filter((v) => v.state === "missing").map((v) => v.code).join("、")}` : null,
              notPass.some((v) => v.state !== "missing") ? `未通过 ${notPass.filter((v) => v.state !== "missing").length} 项：${notPass.filter((v) => v.state !== "missing").map((v) => `${v.code} ${v.state}`).join("、")}` : null,
            ].filter(Boolean).join("；"),
            waiting_on: notPass.some((v) => v.state === "conflict") ? "human" : "agent",
          }
        : { text: "全部通过；合入前调 gate_check", waiting_on: "agent" },
    };
  },
});

export const module = defineModule({ name: "verdict", owner: "W2", tools: [checkStatus] });
