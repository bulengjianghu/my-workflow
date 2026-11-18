import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { rejudgeIfJudged } from "../gate/service.ts";
import { GixError } from "../../tools/result.ts";
import type { Next } from "../../tools/result.ts";
import { loadTask } from "./repo.ts";
import { advanceAfterMerge } from "../release/acceptance.ts";
import { fetchCi, fetchFromRoundReports, fetchRemote, fetchSmoke, recordManual, registerVerify, type FetchResult } from "./service.ts";
import { adaptersSelftest } from "./selftest.ts";

/** 证据：evidence_fetch / verify_register（证据三级、复用 G6、测试指纹 G5）（W2）。 */

const nextOf = (r: FetchResult): Next => {
  const changed = r.test_changed.length ? `测试在第一次失败后被改过（${r.test_changed.map((x) => x.check).join("、")}），不挡门，合入审阅页会提示人留意。` : "";
  const n = nextOf0(r);
  return changed ? { ...n, text: `${changed}${n.text}` } : n;
};
const nextOf0 = (r: FetchResult): Next => {
  const bad = r.fetched.filter((f) => f.verdict.state !== "pass");
  if (r.fetched.length && !bad.length) return { text: "取到的证据都判通过；全部合入前项齐了就可以 gate_check", waiting_on: "agent" };
  if (bad.length) return { text: `还有 ${bad.length} 项没过：${bad.map((f) => `${f.check} ${f.verdict.state}`).join("、")}`, waiting_on: "agent" };
  return { text: "没有取到新证据", waiting_on: "evidence" };
};

export const evidenceFetch = defineTool({
  name: "evidence_fetch",
  description: [
    "让 GIX 立刻去取某检查项的证据并判定。你只给「去哪取」，GIX 自己读原始记录，不接受转述的结果。",
    "source=ci：给 mr_iid / pipeline_id / job_id 之一（不给就用任务登记的 MR），GIX 读 GitLab 流水线与 junit.xml 原文；单测第一次红在断言上会自动锁定测试指纹。",
    "source=remote：给 verify_register 返回的登记号 registration、Remote 的 run_ids，以及 debug_id（GIX 自己调 mediactl 导出）或 export_dir（读已导出的目录）。",
    "source=local_smoke：给检查项 check 与 L3 报告（l3-report/v1）路径 path。",
    "source=manual：人工勾选（人调；智能体只能在人明确回答后带 quote=人的原话代登记）。",
    "source=report：按本任务各轮 round_report 里汇报的证据位置逐个去取。",
  ].join("\n"),
  input: z.object({
    project: z.string().describe("项目 key，如 h5player"),
    task: z.string().describe("任务：项目#issue号 / #号"),
    source: z.enum(["ci", "remote", "local_smoke", "manual", "report"]),
    check: z.string().optional().describe("检查项编号 C1..；ci 不给 = 本任务全部单测类检查项"),
    mr_iid: z.number().int().positive().optional(),
    pipeline_id: z.number().int().positive().optional(),
    job_id: z.number().int().positive().optional(),
    registration: z.string().optional().describe("verify_register 返回的登记号 V-…"),
    run_ids: z.array(z.string().min(1)).max(50).optional(),
    debug_id: z.string().optional(),
    export_dir: z.string().optional(),
    path: z.string().optional().describe("冒烟报告绝对路径"),
    package_fingerprint: z.string().optional(),
    outcome: z.enum(["pass", "fail"]).optional().describe("manual：人看的结论"),
    note: z.string().max(2000).optional(),
    quote: z.string().max(2000).optional().describe("manual 由智能体代登记时，人的原话"),
    commit: z.string().optional(),
  }),
  http: { method: "POST", path: "/api/evidence/fetch" },
  // CI / Remote / 冒烟都按调用那一刻登记的头提交与包取：断线补发会绑到旧提交上，不入队（L-27）
  noOfflineQueue: true,
  async handler(ctx, i) {
    const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
    const need = (k: keyof typeof i, what: string) => {
      if (i[k] === undefined) throw new GixError("bad_input", `source=${i.source} 需要 ${String(k)}`, what);
    };
    let r: FetchResult;
    switch (i.source) {
      case "ci":
        r = await fetchCi(ctx, project, task, i);
        break;
      case "remote":
        need("registration", "先 verify_register 拿登记号");
        need("run_ids", "列出 Remote 的 runId");
        r = await fetchRemote(ctx, project, task, { registration: i.registration!, run_ids: i.run_ids!, debug_id: i.debug_id, export_dir: i.export_dir });
        break;
      case "local_smoke":
        need("check", "给检查项编号");
        need("path", "给 L3 报告路径");
        r = await fetchSmoke(ctx, project, task, { check: i.check!, path: i.path!, registration: i.registration, package_fingerprint: i.package_fingerprint });
        break;
      case "manual":
        need("check", "给检查项编号");
        need("outcome", "pass / fail");
        r = await recordManual(ctx, project, task, { check: i.check!, outcome: i.outcome!, note: i.note, quote: i.quote, commit: i.commit, mr_iid: i.mr_iid });
        break;
      case "report":
        r = await fetchFromRoundReports(ctx, project, task, { auto: false });
        break;
    }
    // F1-8：取到证据后看一次合入后验收能否推进（MR 已合入 → merge → accept → done）
    const advanced = await advanceAfterMerge(ctx.deps, task.id);
    // K3（X8）：证据变了，门判过的开着的合入请求自动重判（提交状态 gix/gate 跟着变）
    const regate = r.fetched.length ? await rejudgeIfJudged(ctx, task.id) : null;
    const data = { ...r, ...(advanced.length ? { advanced } : {}), ...(regate ? { regate } : {}) };
    return { data, next: nextOf(r) };
  },
});

export const verifyRegister = defineTool({
  name: "verify_register",
  description: [
    "跑真机（或冒烟）前先登记：检查项、场景、被测包指纹（H5 = 交付 manifest 的 buildHash；原生 App = 包 sha256）、构建它的提交（必填，合入前项必须等于 MR 头提交）、Remote 断言（原样，GIX 之后核对运行记录里一条不少、一字不改）、通过次数下限。",
    "断言只能在检查项判据之上加、不能删改；次数下限不能低于判据——判据要改用 checks_upsert 改检查项。",
    "任务检查项给 task + check（C1..）。发版 / 版本级检查已冻结：智能体给 release 一律报 frozen（只有人经 CLI / HTTP 还能登记版本级检查）。",
    "返回登记号 V-…，跑完把登记号 + debugId + runId 交给 evidence_fetch 或写进 round_report。",
  ].join("\n"),
  input: z.object({
    project: z.string(),
    task: z.string().optional().describe("任务：项目#issue号 / #号（与 release 二选一）"),
    release: z.string().optional().describe("版本级检查：版本号，如 5.2.8（与 task 二选一）。发版已冻结：智能体给了报 frozen，只人可用"),
    check: z.string().describe("检查项编号 C1..；版本级检查 V1.."),
    scenario: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe("场景（Remote run.start 的 scenario 原样）"),
    package_fingerprint: z.string().describe("被测包指纹（十六进制，≥12 位，建议给全长）"),
    commit: z.string().min(7).describe("构建这个包的提交（必填；合入前检查项必须等于 MR 头提交）"),
    assertions: z.array(z.record(z.string(), z.unknown())).max(100).optional().describe("Remote 断言（kind=log/ui/app/step …）；不给用检查项判据里的；给了必须包含判据里的全部断言"),
    min_runs: z.number().int().min(1).max(100).optional().describe("至少通过几次；不低于判据"),
  }),
  http: { method: "POST", path: "/api/verify/register" },
  async handler(ctx, i) {
    const data = await registerVerify(ctx, i);
    // r2 G11：版本级登记只剩人能做（智能体已在 registerVerify 里报 frozen）；回执不再引导智能体去调已从 MCP 下架的 release_check_fetch
    if (data.release)
      return {
        data,
        next: { text: `已登记 ${data.registration}（版本 ${data.release} ${data.check}）：在候选包上跑 ${data.min_runs} 次（run.start 带上断言）；发版已冻结，跑完由人在命令行 / 界面把登记号 + debugId + runId 交给 GIX`, waiting_on: "human" },
      };
    return {
      data,
      next: { text: `已登记 ${data.registration}：驱动 Remote 跑 ${data.min_runs} 次（run.start 带上断言），跑完把 ${data.registration} + debugId + runId 交给 GIX（evidence_fetch 或 round_report）`, waiting_on: "agent" },
    };
  },
});

export const module = defineModule({ name: "evidence", owner: "W2", tools: [evidenceFetch, verifyRegister, adaptersSelftest] });
