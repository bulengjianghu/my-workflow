import { actorText, type Actor } from "../../domain/actor.ts";
import { recordRunScope } from "../task/run-scope.ts";
import { GateDecision, type Project, type Task } from "../../domain/entities.ts";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import { allocNo } from "../../db/numbering.ts";
import { assertProjectActive, getProject } from "../../repo/project.ts";
import { getTaskByCode } from "../../repo/task.ts";
import type { Queryable } from "../../db/pool.ts";
import { lockTask, parseIssueRef } from "../task/repo.ts";
import { syncIssueNote } from "../task/create.ts";
import { ensureRuleChecks } from "../plan/checks.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { shortFp } from "../evidence/hash.ts";
import { w2Hooks, type MissingRuleItem } from "../evidence/hooks.ts";
import { listChecks } from "../evidence/repo.ts";
import { fetchCi, fetchFromRoundReports, noteTestChanged, testFilesOf, testFingerprintAt, type FetchResult } from "../evidence/service.ts";
import { openFindings } from "../review/service.ts";
import { startContractOf } from "../plan/contract.ts";
import { hasRunSpec, judgeCheck, persistVerdict, subjectKindOf, type CheckVerdict } from "../verdict/service.ts";
import { latestPlanDoc } from "../plan/service.ts";
import { attentionFor, deviationNudge } from "../task/release.ts";
import { sketchCheckOf } from "../evidence/sketch.ts";
import { pathHits } from "../rule/match.ts";
import { lintForTask, readExplainFile } from "../explain/service.ts";
import { blocking, lintSummary, type LintResult } from "../explain/lint.ts";
import { publishGate, reviewPageUrl, writePending, type GitlabSync } from "./gitlab.ts";
import { headNote, resolveMrHead } from "./head.ts";
import { forgeHasCi, forgeName, forgeOf, mergeWhere, mrRef, noCiOf, resolveMrPipeline, targetRefFor, type MrPipelinePick } from "../../forge/index.ts";
import type { GlPipeline, MrMergeability } from "../../ports/index.ts";

/** 合入门（G8）与绕过核对。 */

/** 缺项归谁补（精简改造 D1）：agent = 智能体能补；human = 需要人定；gix = GIX 不支持或环境问题（等环境 / 找人修 GIX） */
export type GateWho = "agent" | "human" | "gix";

export interface GateMissing {
  /**
   * K1：门只问证据——检查项、规则下限、审核意见、交叉审核、依赖、环境、MR 流水线。
   * 精简改造：图解（explain）、审核者原始输出（review_batch）不再是缺项；新增 pipeline（MR 头提交流水线失败 / 未知）。
   */
  kind: "check" | "rule" | "review_finding" | "review_run" | "dependency" | "env" | "pipeline" | "merge";
  ref: string;
  state?: string;
  reason: string;
  hint: string;
  who: GateWho;
}

/** 不拦门、只提醒的事项（如头提交在最近一次交叉审核之后又改了） */
export interface GateAttention {
  kind: string;
  ref: string;
  text: string;
}

export interface GateInput {
  project: string;
  mr_iid: number;
  task?: string;
  package_fingerprint?: string;
  /** 判之前先按轮次汇报的证据位置去取、并取 MR 头提交的 CI（默认 true） */
  auto_fetch?: boolean;
}

export const NOTE_PREFIX = "GIX 通过 · 版本 ";

/**
 * 门判规则版本（Codex 审核 r2 F11）：写进 gate_decision.rules_version（迁移 1004）。
 * 2 = 精简改造后的规则（读 MR 流水线、缺项带 who、图解只提示）；库里为 null 的是这之前的旧规则门判，读取侧按过期处理。
 */
export const GATE_RULES_VERSION = 2;

const CLOSED = ["done", "dropped", "shelved"];

/**
 * F1-2：MR ↔ 任务只认 task_mr 登记（round_report 带 mr_iid 时写）。给了 task 只做核对：
 * 已登记则必须一致；没登记一律要求先汇报，不接受调用方指定任意任务。
 */
async function taskForMr(deps: ServiceDeps, project: Project, mrIid: number, taskCode?: string): Promise<Task> {
  const r = await deps.db.query(`select t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2`, [project.id, mrIid]);
  if (!r.rows[0])
    throw new GixError(
      "mr_not_reported",
      `MR !${mrIid} 还没登记到任何任务`,
      `先 round_report 汇报这个合入请求（带 mr_iid: ${mrIid}${taskCode ? `，task: ${taskCode}` : ""}），GIX 据此登记 MR ↔ 任务后再 gate_check`,
    );
  const code = r.rows[0].code as string;
  const given = taskCode ? ((p) => (p ? `#${p.iid}` : taskCode.trim().toUpperCase()))(parseIssueRef(taskCode)) : null;
  if (given && given !== code)
    throw new GixError("bad_input", `MR !${mrIid} 登记在 ${code}，不是 ${taskCode}`, `合入门按登记的任务判；不要给 task，或给 ${code}`);
  const task = await getTaskByCode(deps.db, project.id, code);
  if (CLOSED.includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」，不再判合入门`, "已完成 / 不做 / 先放着的任务不能合入");
  return task;
}

/** F1-3：判定用的包指纹只认绑在头提交上的——登记里 commit = 头提交的包，或证据声明的构建提交 = 头提交的包 */
export async function headBoundPackageFp(q: Queryable, taskId: string, head: string): Promise<string | null> {
  const r = await q.query(
    `select vr.subject_fingerprint from verify_registration vr join "check" c on c.id = vr.check_id
      where c.task_id = $1 and vr.expect->>'commit' = $2 order by vr.created_at desc limit 1`,
    [taskId, head],
  );
  if (r.rows[0]) return r.rows[0].subject_fingerprint;
  const e = await q.query(
    `select e.subject_fingerprint from evidence e join "check" c on c.id = e.check_id
      where c.task_id = $1 and e.commit_sha = $2 and e.subject_fingerprint is not null and e.source in ('remote','local_smoke') order by e.fetched_at desc limit 1`,
    [taskId, head],
  );
  return e.rows[0]?.subject_fingerprint ?? null;
}

/**
 * LF-D6、GH-D3：没有 CI 的托管端（本地托管 / GitHub）里，没登记执行命令的单测项缺证据 → 提示改用本机 runner（不给 CI 的提示）
 */
function noCiHint(project: Project, checks: Array<Parameters<typeof hasRunSpec>[0] & { id: string; category: string }>, v: CheckVerdict): string | null {
  if (forgeHasCi(project) || v.category !== "unit" || v.state !== "missing") return null;
  const c = checks.find((x) => x.id === v.check_id);
  return c && !hasRunSpec(c) ? noCiOf(project)!.hint : null;
}

const RULE_HINT = "项目规则要求这类检查项：GIX 会自动补成「规则要求」检查项，取到证据即可；确实不需要走豁免";

export async function gateCheck(ctx: ToolCtx, i: GateInput) {
  const { deps } = ctx;
  const project = await getProject(deps.db, i.project);
  // PA-D1：归档项目只读，门判是写操作（提交状态、备注、门判记录）
  assertProjectActive(project);
  // R-D12：GitLab 不通时退回 GIX 记录的头提交（门判结果标明「未经 GitLab 实时核对」）
  const mr = await resolveMrHead(deps, project, i.mr_iid);
  const headSource = mr.source.source === "gitlab" ? null : mr.source;
  if (mr.state !== "opened") throw new GixError("bad_input", `${project.forge === "github" ? "PR" : "MR"} ${mrRef(project, i.mr_iid)} 状态是 ${mr.state}，不是待合入`, "合入门只判开着的合入请求");
  const task = await taskForMr(deps, project, i.mr_iid, i.task);
  const head = mr.sha;
  // K3（X8）：先给头提交写 pending（判定中），CI job 看到会等；写失败不挡
  const url = reviewPageUrl(deps, project.key, task);
  const pending = await writePending(deps, project, head, url);
  // L-40：能不能干净合进目标分支（本地托管 git merge-tree；GitLab 读冲突状态字段）。判门时记下目标分支头，之后目标分支前进 → 这次门判过期
  const merge = await mergeCheckOf(deps, project, i.mr_iid, !!headSource);

  // 精简改造 D1：GitLab 项目读 MR 头提交的整条流水线；没有 CI 的托管端（本地托管 / GitHub，forgeHasCi）没有流水线，不出这一项。
  // Codex 审核 r2 G3：头提交来自回退记录 → 不读流水线，明确缺 pipeline（env_error / gix）；G2：优先用 MR 详情里的 head_pipeline
  // r3 G2：判流水线前重读一次 MR 详情：用它实时返回的 sha 与门绑定的头提交分开比，head_pipeline 也取这次的
  // r4 H2：流水线在取证之前选一次，CI 自动取证与门判共用这一次的选择（ciPick），门判只认受测 SHA 对得上这条流水线的 CI 证据
  const hasCi = forgeHasCi(project);
  const pipeline = !hasCi ? null : headSource ? unverifiedHeadPipeline(head, headSource.reason) : await pipelineOf(deps, project, head, { mrIid: i.mr_iid, liveMr: true });
  const ciPick = pipeline && "pick" in pipeline ? pipeline.pick : null;
  /** 门判核 CI 证据用的受测 SHA：没有 CI 的托管端不核；没选出流水线 = null（CI 证据一律不算） */
  const ciTestedSha: string | null | undefined = !hasCi ? undefined : ciPick?.pipeline ? ciPick.tested_sha : null;
  /** r5 H2：门判核 CI 证据还要来自这条流水线（重跑 = 新流水线 id、受测 SHA 不变）；取值规则同 ciTestedSha */
  const ciPipelineId: number | null | undefined = !hasCi ? undefined : ciPick?.pipeline ? ciPick.pipeline.id : null;
  /** GitLab 不通 / 头提交走回退 → 流水线读不到（不是「确实没有流水线」）：走 CI 的单测缺证据归 gix */
  const ciUnavailable = hasCi && (pipeline?.missing as { state?: string } | undefined)?.state === "env_error";

  // 先取证：汇报里的证据位置 + 这次选中流水线的 CI（取不到不挡，按缺证据判）
  let auto: FetchResult | null = null;
  const autoErrors: Array<{ what: string; message: string }> = [];
  if (i.auto_fetch !== false) {
    try {
      auto = await fetchFromRoundReports(ctx, project, task, { auto: true, ...(ciPick ? { ci: { mrIid: i.mr_iid, head, pick: ciPick } } : {}) });
    } catch (e) {
      autoErrors.push({ what: "round_report", message: (e as Error).message });
    }
    const units = (await listChecks(deps.db, task.id)).filter((c) => c.category === "unit" && c.run_when === "pre_merge");
    // LF-D6、GH-D3：没有 CI 的托管端不去取；登记了执行命令的单测项靠本机 runner，没登记的按缺证据判并提示改用 runner
    if (!hasCi) {
      const noRun = units.filter((c) => !hasRunSpec(c));
      if (noRun.length) autoErrors.push({ what: "ci", message: `${project.forge === "local" ? "本地托管项目没有 CI" : "GitHub 托管项目还没接 CI 取证"}：${noRun.map((c) => c.code).join("、")} 没登记执行命令，取不到证据（${noCiOf(project)!.hint}）` });
    } else if (units.length) {
      // r4 I6：不再按「同源头同判据有没有任意 CI 证据」决定要不要取——一律按这次选中的流水线取，
      // fetchCi 只跳过同一流水线同一作业已完成（不是 incomplete、作业已终态）、同判据（F1-4）的记录
      if (!ciPick) autoErrors.push({ what: "ci", message: `这次门判没选出 MR 流水线，没取 CI：${pipeline?.missing?.reason ?? "流水线不可用"}` });
      else
        try {
          await fetchCi(ctx, project, task, { mr_iid: i.mr_iid }, { head, pick: ciPick, skipIfExists: true });
        } catch (e) {
          autoErrors.push({ what: "ci", message: (e as Error).message });
        }
    }
  }

  // F1-5：规则缺项按 MR 实际改动 ∪ 影响范围算；取不到改动 → 环境异常，不放行
  const structural: GateMissing[] = [];
  let changedPaths: string[] = [];
  let changesFrom: "gitlab" | "local" = "gitlab";
  try {
    const ch = await forgeOf(deps, project).getMrChanges(project.gitlab_path, i.mr_iid).catch(async (e) => {
      // R-D12：GitLab 不通且头提交已回退到本机存在的提交 → 改动文件按本机 git diff <目标分支>...<头提交> 算
      if (!headSource || !project.local_repo_path) throw e;
      changesFrom = "local";
      // 目标分支的引用和执行机注入的 $GIX_TARGET_REF 同一个口径（本地托管用分支名，GitLab 用 origin/<分支>）
      return deps.ports.gitLocal.changedFiles(project.local_repo_path, targetRefFor(project, merge.view?.target_branch || project.default_branch || "main")!, head);
    });
    if (ch === null) throw new Error(`${forgeName(project)} 没返回合入请求 ${mrRef(project, i.mr_iid)} 的改动`);
    changedPaths = ch;
  } catch (e) {
    structural.push({ kind: "env", ref: `${mrRef(project, i.mr_iid)} 改动`, state: "env_error", reason: `取不到合入请求的改动文件，规则缺项没法核对：${(e as Error).message}`, hint: `环境恢复（${project.forge === "github" ? "GitHub 可达 / 令牌有效" : "切内网 / GitLab 可达"}）后重跑 gate_check`, who: "gix" });
  }
  // K1（X4）：改动命中的规则下限自动补成「规则要求」检查项，再逐项判
  // K3（X7）：图解核对按最新一版 + MR 实际改动规模再核一次（篇幅下限要实际改动）
  let diffStat: { files: number; lines: number | null } | null = null;
  if (!structural.length && changesFrom === "gitlab")
    try {
      diffStat = await forgeOf(deps, project).getMrDiffStat(project.gitlab_path, i.mr_iid);
    } catch {
      diffStat = null;
    }
  if (!diffStat && !structural.length) diffStat = { files: changedPaths.length, lines: null };
  // L-74：真补了规则检查项才记事件（ensureRuleChecks 逐条 emit），没补不补记空事件
  const ruleAdded = await runWrite(deps.db, { kind: "system", id: "gate" }, { action: "check.rule_added", projectId: project.id, requestId: ctx.requestId, quiet: true }, (w) => ensureRuleChecks(w, task, changedPaths));

  const checks = (await listChecks(deps.db, task.id)).filter((c) => c.run_when === "pre_merge");
  // F1-3：包指纹只认登记 / 证据里绑头提交的；调用方给的只做核对
  const boundFp = await headBoundPackageFp(deps.db, task.id, head);
  if (i.package_fingerprint && i.package_fingerprint.trim().toLowerCase() !== boundFp)
    throw new GixError(
      "bad_input",
      `给的包指纹 ${i.package_fingerprint.slice(0, 12)} 不是绑在头提交 ${head.slice(0, 8)} 上的包（${boundFp ? boundFp.slice(0, 12) : "没有登记"}）`,
      "不要给 package_fingerprint；GIX 只认 verify_register 里 commit = MR 头提交的包",
    );
  const packageFp = boundFp;

  // G5：已锁的测试指纹在头提交上重算（不依赖有没有新 CI）。K1（X11）起指纹只作提示，不进判定。
  // Codex 审核 r4 I3：头提交来自回退记录（GitLab 不通）→ 不去远端重算；元数据读取出错也只记提示，不中断门判（照样落下 pipeline env_error 等约定缺项）
  const curFp = new Map<string, Awaited<ReturnType<typeof testFingerprintAt>>>();
  const fpAttention: GateAttention[] = [];
  for (const c of checks)
    if (c.category === "unit" && c.test_fingerprint) {
      const files = testFilesOf(c);
      if (!files.length) continue;
      if (headSource) {
        fpAttention.push({ kind: "test_fingerprint", ref: c.code, text: `头提交未经 ${forgeName(project)} 实时核对，没在头提交上重算测试指纹（测试文件改没改过这次没核对，只提示，不挡门）` });
        continue;
      }
      try {
        curFp.set(c.id, await testFingerprintAt(ctx, project, files, head));
      } catch (e) {
        fpAttention.push({ kind: "test_fingerprint", ref: c.code, text: `读测试文件元数据失败，没在头提交上重算测试指纹：${(e as Error).message}（只提示，不挡门；环境恢复后重跑 gate_check 再核）` });
      }
    }

  const verdicts: CheckVerdict[] = [];
  for (const c of checks) verdicts.push(await judgeCheck(deps.db, c, { headSha: head, packageFp, ciTestedSha, ciPipelineId }, curFp.has(c.id) ? { currentTestFp: curFp.get(c.id)?.fingerprint ?? null } : {}));

  const missingRule: MissingRuleItem[] = await w2Hooks().missingByRule(deps.db, task.id, { changedPaths });

  const attention: GateAttention[] = [...fpAttention];
  // F1-6：依赖「已合入」只认 task_mr.state = 'merged'
  const deps0 = await deps.db.query(
    `select t.code, t.status, exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') as merged
       from task_dependency d join task t on t.id = d.depends_on where d.task_id = $1`,
    [task.id],
  );

  // 精简改造 B1：图解核对只作提示（explain_check），不进缺项
  const explain = await explainCheckFor(deps, task, diffStat);
  if (explain.note) attention.push({ kind: "explain", ref: explain.check ? `图解 v${explain.check.plan_version}` : "图解", text: explain.note });

  // gix#10019：偏离说明缺什么只告诉智能体（放行门页面上不再出现格式提示）；只提示、不挡门
  const nudge = await deviationNudgeFor(deps.db, task, checks, changedPaths, head).catch(() => null);
  if (nudge) attention.push({ kind: "deviation_brief", ref: "偏离说明", text: nudge });

  // 流水线已在取证前选好（见上，r4 H2）

  // Codex 审核 r3 H1：审核状态与开放意见在落门判的事务里、锁住最新一次审核后一起读（见 reviewMissingInTx），这里先算其余缺项
  const before: GateMissing[] = [
    ...(merge.missing ? [merge.missing] : []),
    ...structural,
    ...(pipeline?.missing ? [pipeline.missing] : []),
    ...verdicts.filter((v) => v.state !== "pass").map((v) => ({ kind: "check" as const, ref: v.code, state: v.state, reason: v.reason, hint: noCiHint(project, checks, v) ?? v.hint, who: checkWho(v.state, v.category, ciUnavailable && v.category === "unit" && !hasRunSpec(checks.find((c) => c.code === v.code)!)) })),
    ...missingRule.map((m) => ({ kind: "rule" as const, ref: m.scenario ? `${m.category} ↺${m.scenario.replace(/^↺/, "")}` : m.category, state: "missing", reason: `项目规则要求：${m.reason}`, hint: RULE_HINT, who: "agent" as const })),
  ];
  const depMissing: GateMissing[] = deps0.rows
    .filter((d) => !d.merged)
    .map((d) => ({ kind: "dependency" as const, ref: d.code, reason: `依赖 ${d.code} 还没合入（${d.status}，没有已合入的合入请求）`, hint: `先让 ${d.code} 过合入门并合入`, who: "agent" as const }));
  const usesPackage = checks.some((c) => subjectKindOf(c) === "package");
  const version = usesPackage && packageFp ? shortFp(packageFp) : shortFp(head);

  const { decision, missing, pass } = await runWrite(deps.db, ctx.actor, { action: "gate.check", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    // r3 H1：先锁任务行（与 review_waive / review_run 开审同序：任务 → 审核），再在 reviewMissingInTx 里锁最新一次审核、同一事务读状态与开放意见
    await lockTask(w.tx, task.id);
    // 验收项 b：这次运行开始时的验收集合（同一运行只记第一次，之后的增删不改写）
    if (head) await recordRunScope(w.tx, task.id, head, ciPipelineId ? `流水线 #${ciPipelineId}` : "合入门", "gate", deps.now().toISOString());
    const review = await reviewMissingInTx(w.tx, project, task, head);
    attention.unshift(...review.attention);
    const missing: GateMissing[] = [...before, ...review.findings, ...review.run, ...depMissing];
    const pass = missing.length === 0;
    for (const c of checks) {
      const fp = curFp.get(c.id);
      if (fp && fp.fingerprint !== c.test_fingerprint) await noteTestChanged(w, project, task, c, fp, head);
    }
    for (const v of verdicts) await persistVerdict(w, v, deps.now());
    // Codex 审核 r5 I2：门判先后只看 created_at（发布时「是否最新」、读最近有效门判都按它比）——在任务锁内取
    // max(现在, 该任务 / 该 MR + 头提交上一条门判 created_at + 1ms)，同毫秒落库的两条也严格有先后，不会并列
    const r = await w.tx.query(
      `insert into gate_decision(project_id, task_id, mr_iid, head_sha, package_fingerprint, result, missing, explain_check, created_by, created_at, head_source, rules_version, pipeline, merge_check)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,
         greatest($10::timestamptz, coalesce((select max(g.created_at) + interval '1 millisecond' from gate_decision g where g.task_id = $2 or (g.project_id = $1 and g.mr_iid = $3 and g.head_sha = $4)), $10::timestamptz)),
         $11,$12,$13,$14) returning *`,
      [
        project.id,
        task.id,
        i.mr_iid,
        head,
        usesPackage ? packageFp : null,
        pass ? "pass" : "fail",
        JSON.stringify(missing),
        explain.check ? JSON.stringify(explain.check) : null,
        actorText(ctx.actor),
        deps.now().toISOString(),
        headSource ? JSON.stringify({ ...headSource, changes_from: changesFrom }) : null,
        GATE_RULES_VERSION,
        pipeline ? JSON.stringify(pipelineRecord(pipeline.view)) : null,
        merge.view ? JSON.stringify(merge.view) : null,
      ],
    );
    const d = GateDecision.parse(r.rows[0]);
    w.emit({
      action: "gate.check",
      projectId: project.id,
      subjectType: "gate_decision",
      subjectId: d.id,
      payload: { task: task.code, mr_iid: i.mr_iid, head_sha: head, package_fingerprint: d.package_fingerprint, result: d.result, missing_count: missing.length, missing_kinds: missing.map((m) => m.kind), missing_who: missing.map((m) => m.who), pipeline: pipeline?.view.state ?? null, pipeline_id: pipeline?.view.pipeline_id ?? null, pipeline_via: pipeline?.view.via ?? null, merge: merge.view?.state ?? null, merge_target_sha: merge.view?.target_sha ?? null, rules_version: GATE_RULES_VERSION, explain_ok: explain.check?.ok ?? null, changed_paths: changedPaths.length, head_note: headNote(headSource, forgeName(project)) || null },
    });
    // F1-6：门判通过只记 gate_decision，不改任务事实；合入请求真合入后由对账记 merged（F1-8）
    await syncIssueNote(w, deps, project, await lockTask(w.tx, task.id), `${pass ? `门：通过（${mrRef(project, i.mr_iid)} @ ${head.slice(0, 8)}），等人看审阅页后${mergeWhere(project, i.mr_iid)}` : `门：还不能合（${mrRef(project, i.mr_iid)} 缺 ${missing.length} 项），智能体在补`}${headSource ? `；${headNote(headSource, forgeName(project))}` : ""}`);
    return { decision: d, missing, pass };
  });

  // K3（X8）：判完回写 GitLab（commit status gix/gate + MR 上同一条 GIX 备注）；写失败不改判定，记事件
  const gitlab = await publishGate(deps, project, { taskId: task.id, decisionId: decision.id, mrIid: i.mr_iid, head, pass, version, missing, url, pending, pipelineId: ciPick?.pipeline?.id ?? null, testedSha: ciPick?.pipeline ? ciPick.tested_sha : null });

  return {
    decision,
    task: task.code,
    rule_added: ruleAdded,
    head_sha: head,
    /** R-D12：null = GitLab 实时核对；否则头提交来自 GIX 记录（GitLab 不通） */
    head_source: headSource ? { ...headSource, changes_from: changesFrom } : null,
    head_note: headNote(headSource, forgeName(project)) || null,
    package_fingerprint: packageFp,
    version,
    verdicts,
    missing,
    explain_check: explain.check,
    /** 不拦门的提示：图解核对没过 / 头提交在最近一次交叉审核之后又改了 */
    attention,
    /** MR 头提交流水线（本地托管为 null） */
    pipeline: pipeline?.view ?? null,
    /** L-40：能不能干净合进目标分支（托管端不支持 / 头提交走回退时为 null） */
    merge_check: merge.view,
    gitlab,
    note: { id: gitlab.note.id, error: gitlab.note.error ?? null },
    review_url: url,
    /** LF-D1：托管端；门绿后人在哪里合入 */
    forge: project.forge,
    merge_where: mergeWhere(project, i.mr_iid),
    auto_fetch: auto,
    auto_fetch_errors: autoErrors,
  };
}

/**
 * L-40：合入请求能不能干净合进目标分支。冲突 → 缺项归智能体（先同步目标分支：把目标分支合进来或 rebase，解决后重判）；
 * 托管端还在算 / 取不到 → 归 gix（等环境），都不放行。头提交走回退（GitLab 不通）时不核：流水线那项已经 env_error 挡住。
 * 托管端没实现 getMrMergeability → 不核（记 null）。
 */
export async function mergeCheckOf(deps: ServiceDeps, project: Project, mrIid: number, headFallback: boolean): Promise<{ view: MrMergeability | null; missing: GateMissing | null }> {
  const forge = forgeOf(deps, project);
  if (!forge.getMrMergeability || headFallback) return { view: null, missing: null };
  const where = forgeName(project);
  const fail = (detail: string): { view: MrMergeability; missing: GateMissing } => ({
    view: { state: "unknown", target_branch: project.default_branch, target_sha: null, files: [], detail },
    missing: { kind: "merge", ref: "能否干净合入", state: "env_error", reason: `取不到合入请求能不能干净合进目标分支：${detail}`, hint: "环境恢复后重跑 gate_check", who: "gix" },
  });
  let m: MrMergeability | null;
  try {
    m = await forge.getMrMergeability(project.gitlab_path, mrIid);
  } catch (e) {
    return fail((e as Error).message);
  }
  if (!m) return fail(`${where} 没返回合入请求 !${mrIid}`);
  const t = m.target_branch;
  if (m.state === "clean") return { view: m, missing: null };
  if (m.state === "conflict")
    return {
      view: m,
      missing: {
        kind: "merge",
        ref: `和 ${t} 冲突`,
        state: "conflict",
        reason: `和目标分支 ${t} 有冲突${m.files.length ? `：${m.files.join("、")}` : `（${where} 没给出冲突文件）`}`,
        hint: `先同步目标分支：在自己的分支里把 ${t} 合进来（或 rebase）解决冲突，提交后重跑 gate_check`,
        who: "agent",
      },
    };
  if (m.state === "checking")
    return { view: m, missing: { kind: "merge", ref: "能否干净合入", state: "checking", reason: `${where} 还在算能不能干净合进 ${t}（目标分支刚动过）`, hint: "稍后重跑 gate_check", who: "gix" } };
  return { view: m, missing: { kind: "merge", ref: "能否干净合入", state: "unknown", reason: `${where} 没说清能不能干净合进 ${t}${m.detail ? `（${m.detail}）` : ""}`, hint: "稍后重跑 gate_check", who: "gix" } };
}

/**
 * 交叉审核与审核意见的缺项（gix#10006 / L-25 + 精简改造 B2；Codex 审核 r3 H1）。只在落门判的写事务里调：
 * 先 `for share` 锁住该任务最新一次 review_run——审核者写意见（review_finding_add 关联到 GIX 拉起的审核）、交回执、GIX 收尾
 * 都先 `for update` 锁这一行，于是它们要么在门判之前整体提交（这里读到新状态和新意见），要么等门判提交后才写；
 * 锁到之后在同一事务里读审核状态和开放意见，不会出现「旧的空意见列表 + 新的 done 状态」。
 * 拉起过交叉审核的任务：在审 → 缺项；最近一次没审成 → 缺项归人（人可决定不审）；头提交在最近一次审核之后又改了只提示，不拦。
 */
async function reviewMissingInTx(q: Queryable, project: Project, task: Task, head: string): Promise<{ findings: GateMissing[]; run: GateMissing[]; attention: GateAttention[] }> {
  const lastRun = (
    await q.query<{ id: string; status: string; n: number | null; commit_sha: string; error: string | null; kind: string; finished_at: string | null; converge: { converged: boolean; repeat: Array<{ file: string; category: string }> } | null }>(
      `select id, status, n, commit_sha, error, kind, finished_at, converge from review_run where task_id = $1 order by created_at desc limit 1 for share`,
      [task.id],
    )
  ).rows[0];
  const open = await openFindings(q, task.id);
  const findings = open.map((f) => ({ kind: "review_finding" as const, ref: f.id, reason: `审核意见未下结论：${f.text.slice(0, 120)}`, hint: "用 review_finding_conclude 下结论（已改 / 不改 + 理由 / 范围外转线索）", who: "agent" as const }));
  const run: GateMissing[] = [];
  const attention: GateAttention[] = [];
  // gix#10016（审核 RV-1731e6dc 第 3 条）：按当前生效的审法判——约定定了免审（含回开始门授权改成免审），以前没审成的那次不再挡门；
  // 已记下的意见仍各自要结论（上面 findings 不受影响）
  // 审核 RV-eafd8693 第 1 条：只有经人确认 / 授权的免审才放过以前没审成的那次；没人看过的预填免审不行
  const cNow = await startContractOf(q, task.id);
  const skipNow = cNow?.review?.mode === "skip" && !!cNow.review_locked;
  if (lastRun && !(skipNow && (lastRun.status === "failed" || lastRun.status === "aborted"))) {
    const code = `RV-${lastRun.id.slice(0, 8)}`;
    if (lastRun.status === "running") run.push({ kind: "review_run", ref: code, state: "running", reason: "交叉审核还在进行", hint: `等它审完：review_run_status run=${code} wait_seconds=…`, who: "agent" });
    else if (lastRun.status === "failed" || lastRun.status === "aborted")
      run.push({
        kind: "review_run",
        ref: code,
        state: lastRun.status,
        reason: `最近一次交叉审核没审成：${lastRun.error ?? lastRun.status}`,
        hint: `请人决定：修好环境后重调 review_run 再审（可换审核者）；或人决定这次不审：gix3 call review_waive '{"project":"${project.key}","task":"${task.code}","reason":"…"}'`,
        who: "human",
      });
    // gix#10023 s13：收敛后又提交了修复 → 缺一次只看修复的收尾复核（不再只是提示）；只有经人确认 / 授权的免审才不要求（审核 RV-03d4c8ef 第 1 条）
    else if (lastRun.status === "done" && lastRun.converge?.converged && head && lastRun.commit_sha !== head && !skipNow) {
      // 没人确认过的预填免审：智能体拉不起审核（review_skipped），只能人定
      const unconfirmedSkip = cNow?.review?.mode === "skip";
      run.push({
        kind: "review_run",
        ref: code,
        state: "recheck",
        reason: `审核已收敛（${code} 审的是 ${lastRun.commit_sha.slice(0, 8)}），之后又提交了修复（头提交 ${head.slice(0, 8)}），这段修复还没复核`,
        hint: unconfirmedSkip
          ? "约定里的免审是预填的、你没确认过：请你确认免审（开始门）或让智能体回开始门改成要审，之后补收尾复核"
          : "调 review_run：GIX 只拉起看这段修复的收尾复核（不算轮数），复核完这一项消失",
        who: unconfirmedSkip ? "human" : "agent",
      });
    }
    // gix#10023 s12：没收敛、同一文件同一类挡门意见连续两次 → 设计问题，交人定（人放行再审一轮 review_allow 即视为「接着修」）
    else if (lastRun.status === "done" && lastRun.converge && !lastRun.converge.converged && lastRun.converge.repeat?.length && !(await allowedAfter(q, task.id, lastRun.finished_at)))
      run.push({
        kind: "review_run",
        ref: code,
        state: "repeat",
        reason: `同一处同一类问题连续两轮出现（${lastRun.converge.repeat.map((x) => `${x.file} · ${x.category}`).join("；")}），可能是设计问题，不建议接着往下审`,
        hint: `请你决定是否回开始门：要改做法 → 让智能体回开始门（start_back）；接着修 → gix3 call review_allow '{"project":"${project.key}","task":"${task.code}","reason":"…"}'`,
        who: "human",
      });
    else if (lastRun.status === "done" && head && lastRun.commit_sha !== head)
      attention.push({ kind: "review_run", ref: code, text: `第 ${lastRun.n} 轮交叉审核审的是 ${lastRun.commit_sha.slice(0, 8)}，头提交已是 ${head.slice(0, 8)}（之后又改过）；需要时再调 review_run（只提示，不挡门）` });
  }
  return { findings, run, attention };
}

/** gix#10023：这次审完之后人有没有放行再审（review_allow）——有就视为人决定「接着修」 */
async function allowedAfter(q: Queryable, taskId: string, at: string | null): Promise<boolean> {
  if (!at) return false;
  const r = await q.query("select 1 from review_allowance where task_id = $1 and created_at >= $2 limit 1", [taskId, at]);
  return !!r.rows[0];
}

/** 门里的图解核对结果（K3；S5 只核引用与页面）：最新方案档案那一版图解按当前检查项重核；changes 只回显实际改动规模 */
export interface ExplainCheck extends LintResult {
  plan_version: number;
  /** plan_submit 时的核对是否通过（门判前智能体看到的结果） */
  submitted_ok: boolean | null;
}

/** gix#10019：按最新方案、开工约定和这次实际改动，算放行门上会出现的偏离卡，缺解释的告诉智能体去补 */
async function deviationNudgeFor(q: Queryable, task: Task, checks: Array<{ code: string; name: string }>, changedPaths: string[], head: string | null): Promise<string | null> {
  const plan = await latestPlanDoc(q, task.id);
  // 融合 W2 G7：头提交上架构检查证据里的草图核对结果，结构偏离和别的偏离一样进卡、提醒智能体说明（只提示，不进缺项）
  const sketch = await sketchCheckOf(q, task.id, head);
  // 融合 W3（W2 联调 G-4）：还没交方案档案时也提醒草图对不上几处
  if (!plan) return sketchNudge(sketch);
  const { startOf } = await import("../task/view.ts");
  const start = await startOf(q, task.id);
  const outside = changedPaths.filter((f) => !plan.impact_paths.some((g) => pathHits(g, f)));
  const att = attentionFor({ plan, intentHistory: start.intent_history, checksDiff: start.checks_diff, checkNames: new Map(checks.map((c) => [c.code, c.name])), outside, sketch });
  return deviationNudge(plan, att.cards);
}

/** 没有方案档案时的结构偏离提醒：草图对不上 N 处（没认可的 error / warning），列出键，交方案档案时在 deviations 里说明 */
export function sketchNudge(sc: { error: string | null; deviations: Array<{ key: string; severity: string; planned_new?: unknown }> } | null): string | null {
  if (!sc || sc.error) return null;
  // 第二轮 R3：约定新建、代码已落的模块不算对不上
  const open = sc.deviations.filter((d) => d.severity !== "info" && !d.planned_new);
  if (!open.length) return null;
  return `草图对不上 ${open.length} 处（结构偏离，只提示，不挡门）：${open.map((d) => `sketch:${d.key}`).join(" ")}——还没交方案档案；交的时候在 deviations 里逐处说明（covers 写上这些键），或改代码对上约定`;
}

/** 精简改造 B1：图解核对只作提示——没交 / 读不到 / 没过都不进缺项，只给 note */
async function explainCheckFor(deps: ServiceDeps, task: Task, changes: { files: number; lines: number | null } | null): Promise<{ check: ExplainCheck | null; note: string | null }> {
  const plan = await latestPlanDoc(deps.db, task.id);
  if (!plan || !plan.explain_path) return { check: null, note: null };
  const html = await readExplainFile(plan.explain_path);
  if (html === null) return { check: null, note: `图解文件读不到：${plan.explain_path}` };
  const r = await lintForTask(deps.db, task, html, changes);
  const submitted = (plan.explain_lint ?? null) as LintResult | null;
  const check: ExplainCheck = { ...r, plan_version: plan.version, submitted_ok: submitted ? submitted.ok : null };
  if (r.ok) return { check, note: null };
  // S5：用词建议（term）不进 note，只列影响 ok 的引用 / 页面问题
  const bad = r.problems.filter(blocking);
  const head = bad.slice(0, 3).map((p) => p.detail).join("；");
  return { check, note: `图解核对没过（${lintSummary(r)}）：${head}${bad.length > 3 ? ` 等 ${bad.length} 处` : ""}（只提示，不挡门）` };
}

/** 门判记录里留的流水线：取作业的流水线 id 与找法（与绑定的源头 SHA head_sha 分开） */
const pipelineRecord = (v: PipelineView) => ({ state: v.state, pipeline_id: v.pipeline_id, via: v.via, pipeline_sha: v.pipeline_sha, web_url: v.web_url, ...(v.head_pipeline_skipped ? { head_pipeline_skipped: v.head_pipeline_skipped } : {}) });

/**
 * 检查项缺项归谁：环境异常 → gix；人工检查项（manual，不能登记执行命令）缺证据 → human（要人勾选，或人在对话里给原话后智能体代登记；Codex 审核 r4 I4）；
 * 其余（缺证据 / 不通过 / 不完整 / 判据被改）智能体补
 */
const checkWho = (state: string, category: string, ciUnavailable = false): GateWho =>
  state === "env_error" ? "gix"
    : state === "missing" && category === "manual" ? "human"
    // r4 H2：GitLab 项目选不出流水线（GitLab 不通 / 头提交走回退）时，走 CI 的单测缺证据不是智能体能补的
    : state === "missing" && ciUnavailable ? "gix"
    : "agent";

/* ───────── MR 流水线（精简改造 D1） ───────── */

/** 合入门自己在 CI 里的 job（deploy/ci/gix-gate.gitlab-ci.yml）：它在等门，不算进流水线状态，否则互相等 */
export const GATE_JOB_NAME = "gix-gate";
/** 作业 / 流水线状态分组（GitLab status）；不在这几组里的一律当「不认识」，不放行（Codex 审核 F2） */
const JOB_PASSED = new Set(["success", "skipped"]);
const JOB_FAILED = new Set(["failed", "canceled", "canceling"]);
const JOB_RUNNING = new Set(["created", "waiting_for_resource", "preparing", "pending", "running", "scheduled"]);
const JOB_MANUAL = "manual";

export interface PipelineView {
  /** success / failed / running / blocked（必需的手动作业没点）/ none（头提交没有流水线）/ unknown（取不到、头提交未实时核对或有不认识的状态） */
  state: "success" | "failed" | "running" | "blocked" | "none" | "unknown";
  /** 取作业的那条流水线（合并结果流水线时是临时合并提交上的那条，不是源头提交的） */
  id: number | null;
  /** 同 id（门判记录里与绑定的源头 SHA 分开保留；Codex 审核 r2 G2） */
  pipeline_id: number | null;
  /** 流水线怎么找到的：head_pipeline = MR 详情里的 head_pipeline（含合并结果流水线）；sha = 按头提交 sha 列流水线 */
  via: "head_pipeline" | "sha" | null;
  /** 流水线自己的 sha（合并结果流水线 = 临时合并提交） */
  pipeline_sha: string | null;
  web_url: string | null;
  failed_jobs: string[];
  error?: string;
  /** MR 详情里有 head_pipeline 却没用它的原因（旧头的流水线 / 不是由头提交合出来的；Codex 审核 r3 G2） */
  head_pipeline_skipped?: string;
}

/** 门判按流水线判的一项：普通作业、下游触发作业，或触发作业的下游流水线 */
interface PipelineItem {
  name: string;
  status: string;
  /** Codex 审核 r5 J2：下游流水线按流水线分类（只有 success 算过，整条 skipped 不放行），作业 / 触发作业按作业分类 */
  kind: "job" | "pipeline";
}

const classify = (st: string): "passed" | "failed" | "running" | "manual" | "unknown" =>
  JOB_PASSED.has(st) ? "passed" : JOB_FAILED.has(st) ? "failed" : JOB_RUNNING.has(st) ? "running" : st === JOB_MANUAL ? "manual" : "unknown";

/** 流水线自身状态（Codex 审核 r4 G1）：与作业分开判——只有 success 是过；skipped 单列（整条流水线被跳过，不放行） */
const pipelineClass = (st: string): "passed" | "skipped" | "failed" | "running" | "manual" | "unknown" =>
  st === "success" ? "passed" : st === "skipped" ? "skipped" : JOB_FAILED.has(st) ? "failed" : JOB_RUNNING.has(st) ? "running" : st === JOB_MANUAL ? "manual" : "unknown";

/**
 * 被排除的作业（gix-gate、allow_failure）里，哪些的状态能解释流水线自身的非 success 状态（Codex 审核 r3 G1）：
 * 流水线 failed ← 有被排除作业 failed；canceled / canceling ← 有被排除作业 canceled / canceling；
 * created / pending / running 等在跑类 ← 有被排除作业仍在跑（典型是 gix-gate 自己在等门）。
 * 跳过 / 成功的被排除作业解释不了任何非 success；manual、不认识的流水线状态一律解释不了。
 */
export function excludedExplaining(pipelineStatus: string, excluded: Array<{ name: string; status: string }>): string[] {
  const hit = (pred: (st: string) => boolean) => excluded.filter((j) => pred(j.status)).map((j) => j.name);
  if (pipelineStatus === "failed") return hit((st) => st === "failed");
  if (pipelineStatus === "canceled" || pipelineStatus === "canceling") return hit((st) => st === "canceled" || st === "canceling");
  if (JOB_RUNNING.has(pipelineStatus)) return hit((st) => JOB_RUNNING.has(st));
  return [];
}

/**
 * 读 MR 头提交的流水线（SL-P1-D4、SL-R1-D1、Codex 审核 r2 G1 / G2）：
 * - 选流水线：见 forge/mr-pipeline.ts resolveMrPipeline（与 CI 自动取证共用）——head_pipeline 的 sha = 头提交，或它是合并结果且父提交里有头提交才用；
 *   否则取头提交上最新一条非 external 流水线（external = 提交状态挂出来的，含 GIX 自己写的 gix/gate）。
 * - 算状态：普通作业 + 下游触发作业（bridge）一起，先去掉 gix-gate 自己和所有 allow_failure 作业（不管什么状态），同名重试只看最新；
 *   触发作业的下游流水线不是 success 时按下游流水线的状态再算一项（按流水线分类：整条 skipped 不算过，r5 J2）。其余项——
 *   有 failed / canceled → 失败（agent）；有必需 manual → 阻塞（human，优先于在跑：人不点，后面的作业永远不跑）；
 *   有在跑 / 排队 → 在跑（agent）；有不认识的状态 → 不放行（gix）；全部 success / skipped → 再看流水线自身状态：
 *   流水线自身非 success 时，只有被排除作业（gix-gate、allow_failure）的状态能解释流水线状态（见 excludedExplaining）才照样过；
 *   否则按流水线自身状态判（在跑 → running / agent；失败 → failed / agent；manual → blocked / human；其余 → unknown / gix），不当作过。
 * 只有成功读到流水线列表且确认没有流水线才是 none、不出缺项（项目没配 CI）；列表读不到 / 读不全由适配层抛错 → env_error（gix）。
 */
export async function pipelineOf(
  deps: ServiceDeps,
  project: Project,
  head: string,
  opts: { mrIid?: number; liveMr?: boolean; mrSha?: string | null; headPipeline?: GlPipeline | null } = {},
): Promise<{ view: PipelineView; missing: GateMissing | null; pick: MrPipelinePick | null }> {
  const gl = forgeOf(deps, project);
  const ref = `流水线 @${head.slice(0, 8)}`;
  const nothing = { id: null, pipeline_id: null, via: null, pipeline_sha: null, web_url: null, failed_jobs: [] as string[] };
  try {
    if (opts.liveMr) {
      if (opts.mrIid === undefined) throw new Error("pipelineOf：liveMr 要给 mrIid");
      const live = await gl.getMr(project.gitlab_path, opts.mrIid);
      if (!live) throw new Error(`GitLab 没返回 MR !${opts.mrIid} 的详情`);
      opts = { ...opts, mrSha: live.sha, headPipeline: live.head_pipeline ?? null };
    }
    // Codex 审核 r3 G2：head_pipeline 要证明对应当前源头（sha = 头提交，或合并结果的父提交里有头提交），否则按头提交 sha 列
    // r4 G2：合并结果流水线还要确认属于这个 MR（合并引用 / MR 流水线列表）
    const pick = await resolveMrPipeline(gl, project.gitlab_path, { head, mrSha: opts.mrSha ?? null, headPipeline: opts.headPipeline ?? null, mrIid: opts.mrIid ?? null });
    const pl = pick.pipeline;
    const via = pick.via;
    const skipped = pick.head_pipeline_skipped ? { head_pipeline_skipped: pick.head_pipeline_skipped } : {};
    if (!pl) return { view: { ...nothing, state: "none", ...skipped }, missing: null, pick };
    const base = { id: pl.id, pipeline_id: pl.id, via, pipeline_sha: pl.sha ?? null, web_url: pl.web_url, ...skipped };
    const where = pick.merged_result ? `MR 的流水线 #${pl.id}（合并结果，@${pl.sha.slice(0, 8)}）` : `MR 头提交的流水线 #${pl.id}`;
    const miss = (state: string, reason: string, hint: string, who: GateWho): GateMissing => ({ kind: "pipeline", ref, state, reason: `${where}${reason}`, hint, who });
    if (pl.yaml_errors) {
      const view: PipelineView = { ...base, state: "failed", failed_jobs: [], error: `.gitlab-ci.yml 有错：${pl.yaml_errors}` };
      return { view, missing: miss("failed", ` 配置有错：${pl.yaml_errors}`, "修 .gitlab-ci.yml 后推提交，再 gate_check", "agent"), pick };
    }
    const [jobs0, bridges0] = await Promise.all([gl.listPipelineJobs(project.gitlab_path, pl.id), gl.listPipelineBridges(project.gitlab_path, pl.id)]);
    // 同名重试只看最新（普通作业与触发作业各自按名字）
    const latestOf = <T extends { id: number; name: string }>(xs: T[]) => {
      const m = new Map<string, T>();
      for (const x of xs) if (!m.has(x.name) || m.get(x.name)!.id < x.id) m.set(x.name, x);
      return [...m.values()];
    };
    const jobs = latestOf(jobs0);
    const bridges = latestOf(bridges0);
    const excludedOf = (j: { name: string; allow_failure?: boolean }) => j.name === GATE_JOB_NAME || !!j.allow_failure;
    const items: PipelineItem[] = [];
    for (const j of jobs) if (!excludedOf(j)) items.push({ name: j.name, status: j.status, kind: "job" });
    for (const b of bridges) {
      if (excludedOf(b)) continue;
      items.push({ name: b.name, status: b.status, kind: "job" });
      const d = b.downstream_pipeline;
      if (d && d.status !== "success") items.push({ name: `${b.name}（下游流水线 #${d.id}）`, status: d.status, kind: "pipeline" });
    }
    const itemClass = (x: PipelineItem) => (x.kind === "pipeline" ? pipelineClass(x.status) : classify(x.status));
    const named = (c: ReturnType<typeof pipelineClass>) => items.filter((x) => itemClass(x) === c).map((x) => x.name);
    const failed = named("failed");
    /** r5 J2：必需触发作业的下游流水线整条被跳过——必需的下游验证一次都没跑，不能当通过 */
    const skippedDown = named("skipped");
    const manual = named("manual");
    const running = named("running");
    const unknown = items.filter((x) => itemClass(x) === "unknown").map((x) => `${x.name}（${x.status}）`);
    if (failed.length) {
      const view: PipelineView = { ...base, state: "failed", failed_jobs: failed };
      return { view, missing: miss("failed", ` 有作业失败 / 被取消：${failed.join("、")}`, `看 ${pl.web_url} 修好后推提交（或在 GitLab 重试 job），再 gate_check`, "agent"), pick };
    }
    if (skippedDown.length) {
      const view: PipelineView = { ...base, state: "failed", failed_jobs: skippedDown };
      return { view, missing: miss("skipped", ` 必需触发作业的下游流水线整条被跳过：${skippedDown.join("、")}，下游验证没跑，不能当通过`, `看 ${pl.web_url}：让下游流水线的必需作业真正跑起来（检查下游 CI 规则 / 重新触发），跑过后再 gate_check`, "agent"), pick };
    }
    if (manual.length) {
      const view: PipelineView = { ...base, state: "blocked", failed_jobs: [] };
      return {
        view,
        missing: miss("blocked", ` 有必需的手动作业没点：${manual.join("、")}${running.length ? `（之后还有 ${running.join("、")} 等着）` : ""}`, `人在 ${pl.web_url} 点这些手动作业跑完（或把它们在 CI 里改成 allow_failure / 不需要手动），再 gate_check`, "human"),
        pick,
      };
    }
    if (running.length) {
      const view: PipelineView = { ...base, state: "running", failed_jobs: [] };
      return { view, missing: miss("running", ` 还在跑：${running.join("、")}`, "等流水线跑完再 gate_check", "agent"), pick };
    }
    if (unknown.length) {
      const view: PipelineView = { ...base, state: "unknown", failed_jobs: [], error: `不认识的作业状态：${unknown.join("、")}` };
      return { view, missing: miss("unknown", ` 有 GIX 不认识的作业状态：${unknown.join("、")}，不放行`, `看 ${pl.web_url}；报给 GIX 维护者补这个状态的判法`, "gix"), pick };
    }
    // 必需项全过了：流水线自身不是 success 时，要能确认是被排除的作业拖着，否则按流水线自身状态判（Codex 审核 r2 G1 / r3 G1）
    // r4 G1：流水线自身状态单独分类——只有 success 算过；skipped 对作业算过，对流水线不算（被排除作业解释不了「整条被跳过」）
    const plState = pipelineClass(pl.status);
    if (plState !== "passed") {
      const explainedBy = excludedExplaining(pl.status, [...jobs, ...bridges].filter(excludedOf));
      if (!explainedBy.length) {
        const why = items.length ? `必需作业都过了，但流水线自身状态是 ${pl.status}，被排除的作业（gix-gate、allow_failure）也解释不了` : `流水线自身状态是 ${pl.status}，却读不到要判的作业`;
        if (plState === "skipped")
          return { view: { ...base, state: "failed", failed_jobs: [] }, missing: miss("skipped", ` 整条流水线被跳过（${why}），不能当通过`, `看 ${pl.web_url}：让必需作业真正跑起来（检查 CI 规则 / 推提交触发），跑过后再 gate_check`, "agent"), pick };
        if (plState === "running") return { view: { ...base, state: "running", failed_jobs: [] }, missing: miss("running", ` 还在跑（${why}）`, "等流水线跑完再 gate_check", "agent"), pick };
        if (plState === "failed") return { view: { ...base, state: "failed", failed_jobs: [] }, missing: miss("failed", ` 失败了（${why}）`, `看 ${pl.web_url} 修好后推提交（或在 GitLab 重试），再 gate_check`, "agent"), pick };
        if (plState === "manual") return { view: { ...base, state: "blocked", failed_jobs: [] }, missing: miss("blocked", ` 在等手动操作（${why}）`, `人在 ${pl.web_url} 看要点什么，再 gate_check`, "human"), pick };
        const view: PipelineView = { ...base, state: "unknown", failed_jobs: [], error: `不认识的流水线状态：${pl.status}` };
        return { view, missing: miss("unknown", ` 状态 ${pl.status} GIX 不认识（${why}），不放行`, `看 ${pl.web_url}；报给 GIX 维护者补这个状态的判法`, "gix"), pick };
      }
    }
    return { view: { ...base, state: "success", failed_jobs: [] }, missing: null, pick };
  } catch (e) {
    const msg = (e as Error).message;
    return {
      view: { ...nothing, state: "unknown", error: msg },
      missing: { kind: "pipeline", ref, state: "env_error", reason: `取不到 MR 头提交的流水线：${msg}`, hint: "环境恢复（切内网 / GitLab 可达）后重跑 gate_check", who: "gix" },
      pick: null,
    };
  }
}

/** 头提交来自 GIX 记录（GitLab 读 MR 失败回退，R-D12）时不读流水线，明确缺 pipeline（env_error / gix），直到能实时核对 MR 头（SL-P1-D6；Codex 审核 r2 G3） */
export function unverifiedHeadPipeline(head: string, reason: string | undefined): { view: PipelineView; missing: GateMissing } {
  const msg = `MR 头提交没能从 GitLab 实时核对（${reason ?? "GitLab 不通"}），用的是 GIX 记录的 ${head.slice(0, 8)}，不按它的流水线判`;
  return {
    view: { state: "unknown", id: null, pipeline_id: null, via: null, pipeline_sha: null, web_url: null, failed_jobs: [], error: msg },
    missing: { kind: "pipeline", ref: `流水线 @${head.slice(0, 8)}`, state: "env_error", reason: msg, hint: "等 GitLab 能读到 MR（切内网 / GitLab 可达）后重跑 gate_check", who: "gix" },
  };
}

/**
 * 证据 / 图解变化后的重判（K3，X8）：任务有开着的合入请求、且这个合入请求门判过，就按现在的头提交再判一次（不再自动取证），
 * commit status 与 MR 备注跟着更新。没判过不重判（等智能体自己 gate_check）。出错只返回 error，不抛。
 */
export async function rejudgeIfJudged(ctx: ToolCtx, taskId: string): Promise<{ result?: string; mr_iid: number; missing?: number; error?: string } | null> {
  const r = await ctx.deps.db.query<{ mr_iid: number; key: string }>(
    `select m.mr_iid, p.key from task_mr m join project p on p.id = m.project_id
      where m.task_id = $1 and m.state = 'opened' and exists (select 1 from gate_decision g where g.task_id = m.task_id and g.mr_iid = m.mr_iid)
      order by m.mr_iid desc limit 1`,
    [taskId],
  );
  const m = r.rows[0];
  if (!m) return null;
  try {
    const g = await gateCheck({ ...ctx, actor: { kind: "system", id: "gate-rejudge" } }, { project: m.key, mr_iid: m.mr_iid, auto_fetch: false });
    return { result: g.decision.result, mr_iid: m.mr_iid, missing: g.missing.length };
  } catch (e) {
    return { mr_iid: m.mr_iid, error: (e as Error).message };
  }
}

/* ───────── 绕过核对 ───────── */

export interface BypassScanInput {
  project: string;
  /** ISO 时间；默认 7 天前（不早于项目「门已强制」时间） */
  since?: string;
  target_branch?: string;
}

/**
 * 人设置 / 清除项目「门已强制」时间（精简改造 B6）。at 不给 = 现在；clear = 清除（之后不扫绕过）。
 */
export async function setGateEnforced(deps: ServiceDeps, actor: Actor, i: { project: string; at?: string; clear?: boolean }) {
  const project = await getProject(deps.db, i.project);
  const at = i.clear ? null : new Date(i.at ?? deps.now()).toISOString();
  await runWrite(deps.db, actor, { action: "gate.enforce", projectId: project.id }, async (w) => {
    await w.tx.query("update project set gate_enforced_at = $2, updated_at = now() where id = $1", [project.id, at]);
    w.emit({ action: "gate.enforce", projectId: project.id, subjectType: "project", subjectId: project.id, payload: { gate_enforced_at: at } });
  });
  return { project: project.key, gate_enforced_at: at };
}

/**
 * 扫项目近期已合入的 MR（精简改造 B6）：
 * - 项目没设「门已强制」时间（project.gate_enforced_at）→ 不扫；
 * - 只看这之后合入、且登记到 GIX 任务（task_mr）的 MR：按 MR + sha（头提交，不是 merge_commit_sha）取合入时间之前最近一次门判，
 *   只有它是 pass 才算过（同一 sha 先过后又判红再被合入，算绕过；Codex 审核 F9）；
 * - 没登记到 GIX 任务的合入记「未纳管合入」事件（gate.unmanaged_merge，同一 MR@头提交只记一次），不出卡；
 * - 一次扫出的绕过合成一张汇总绕过卡（card.type = bypass），每个 MR@头提交记一条 gate.bypass 事件，以后不再重复出卡。
 * 定时任务（对账）与 HTTP 手动触发都调它；查重、写卡、写事件在同一事务里，事务开头按项目加 advisory 锁串行化，
 * 两边并发扫同一项目不会重复出卡（Codex 审核 F10）。
 */
export async function scanBypass(deps: ServiceDeps, actor: Actor, i: BypassScanInput) {
  const project = await getProject(deps.db, i.project);
  const enforced = (await deps.db.query<{ at: Date | string | null }>("select gate_enforced_at as at from project where id = $1", [project.id])).rows[0]?.at ?? null;
  // Codex 审核 r2 G4：起点、强制时间、合入时间一律按时间戳比（不按字符串），发给 GitLab 的起点规范化为 UTC ISO
  const enforcedMs = enforced ? new Date(enforced).getTime() : null;
  const enforcedAt = enforcedMs !== null ? new Date(enforcedMs).toISOString() : null;
  const empty = { project: project.key, gate_enforced_at: enforcedAt, scanned: 0, passed: 0, already_carded: 0, unmanaged: 0, bypassed: [] as Array<{ mr_iid: number; sha: string; task: string | null; why: string }>, card: null as string | null };
  if (enforcedMs === null) return { ...empty, since: null as string | null, skipped: "not_enforced" as "not_enforced" | null };
  const since0Ms = i.since !== undefined ? Date.parse(i.since) : deps.now().getTime() - 7 * 24 * 3600 * 1000;
  if (Number.isNaN(since0Ms)) throw new GixError("bad_input", `since 不是合法时间：${i.since}`, "给 ISO 时间，如 2026-11-18T10:00:00+08:00");
  const since = new Date(Math.max(since0Ms, enforcedMs)).toISOString();
  const mrs = (await forgeOf(deps, project).listMergedMrs(project.gitlab_path, { since, targetBranch: i.target_branch })).filter((m) => m.merged_at && new Date(m.merged_at).getTime() >= enforcedMs);
  const out = { ...empty, since: since as string | null, skipped: null as "not_enforced" | null, scanned: mrs.length };
  await runWrite(deps.db, actor, { action: "gate.bypass_scan", projectId: project.id }, async (w) => {
    // 按项目串行：后到的事务等前一个提交后再查重（读已提交级别，锁后的查询能看到前一个写的卡和 gate.bypass 事件）
    await w.tx.query("select pg_advisory_xact_lock(hashtext($1))", [`gix3:gate_bypass:${project.id}`]);
    const found: Array<{ mr: (typeof mrs)[number]; subject: string; task: { id: string; code: string }; why: string }> = [];
    for (const mr of mrs) {
      const subject = `!${mr.iid}@${mr.sha}`;
      const tm = await w.tx.query<{ id: string; code: string }>(`select t.id, t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2`, [project.id, mr.iid]);
      if (!tm.rows[0]) {
        out.unmanaged++;
        const seen = await w.tx.query(`select 1 from event where project_id = $1 and action = 'gate.unmanaged_merge' and subject_id = $2 limit 1`, [project.id, subject]);
        if (!seen.rows.length)
          w.emit({ action: "gate.unmanaged_merge", projectId: project.id, subjectType: "merge_request", subjectId: subject, payload: { mr_iid: mr.iid, sha: mr.sha, merged_at: mr.merged_at, title: mr.title } });
        continue;
      }
      // 合入前、这个头提交上最近一次门判；同一时刻有过有不过按不过算
      const atMerge = await w.tx.query<{ result: string }>(
        `select result from gate_decision where project_id = $1 and mr_iid = $2 and head_sha = $3 and created_at <= $4::timestamptz
          order by created_at desc, (result = 'pass') limit 1`,
        [project.id, mr.iid, mr.sha, mr.merged_at],
      );
      if (atMerge.rows[0]?.result === "pass") {
        out.passed++;
        continue;
      }
      // 出过卡的不再出：老的单张卡按 subject_id，汇总卡按每个 MR 记的 gate.bypass 事件
      const known = await w.tx.query(
        `select 1 from card where project_id = $1 and type = 'bypass' and subject_id = $2
          union all select 1 from event where project_id = $1 and action = 'gate.bypass' and subject_id = $2 limit 1`,
        [project.id, subject],
      );
      if (known.rows.length) {
        out.already_carded++;
        continue;
      }
      const lastGate = await w.tx.query(
        `select result, head_sha from gate_decision where project_id = $1 and mr_iid = $2 and created_at <= $3::timestamptz order by created_at desc, (result = 'pass') limit 1`,
        [project.id, mr.iid, mr.merged_at],
      );
      const why = lastGate.rows[0]
        ? lastGate.rows[0].result === "pass"
          ? `合入门通过的是 ${String(lastGate.rows[0].head_sha).slice(0, 8)}，合入的头提交是 ${mr.sha.slice(0, 8)}（通过后又推了提交）`
          : `合入前最后一次门判是不通过（${String(lastGate.rows[0].head_sha).slice(0, 8)}）`
        : "合入前从没调过合入门";
      found.push({ mr, subject, task: tm.rows[0], why });
    }
    if (!found.length) return;
    const { no, code } = await allocNo(w.tx, project.id, "K");
    const one = found.length === 1 ? found[0]! : null;
    const tasks = [...new Set(found.map((f) => f.task.id))];
    const list = found.map((f) => `!${f.mr.iid}（${f.task.code}，${f.mr.title}）头提交 ${f.mr.sha.slice(0, 8)}：${f.why}`);
    await w.tx.query(
      `insert into card(project_id, task_id, no, code, type, subject_type, subject_id, reason, reason_text, title, questions, created_by)
       values ($1,$2,$3,$4,'bypass','merge_request',$5,'other',$6,$7,$8,$9)`,
      [
        project.id,
        tasks.length === 1 ? tasks[0] : null,
        no,
        code,
        one ? one.subject : `汇总 ${found.map((f) => f.subject).join(" ")}`.slice(0, 1000),
        list.join("\n"),
        one ? `!${one.mr.iid} 没过合入门就合入了（${one.task.code}）` : `${found.length} 个合入请求没过合入门就合入了`,
        JSON.stringify([
          {
            id: "handle",
            text: `${one ? "这个合入请求" : `这 ${found.length} 个合入请求`}合入时头提交没有「GIX 通过」记录：\n${list.join("\n")}\n怎么处理？`,
            options: [
              { id: "backfill", label: "补证据：让智能体对这些头提交补跑合入前检查项" },
              { id: "accept", label: "接受：记下原因，不补" },
              { id: "revert", label: "回滚这些合入" },
            ],
          },
        ]),
        actorText(actor),
      ],
    );
    out.card = code;
    for (const f of found) {
      w.emit({ action: "gate.bypass", projectId: project.id, subjectType: "merge_request", subjectId: f.subject, payload: { card: code, mr_iid: f.mr.iid, sha: f.mr.sha, merged_at: f.mr.merged_at, task: f.task.code, why: f.why } });
      out.bypassed.push({ mr_iid: f.mr.iid, sha: f.mr.sha, task: f.task.code, why: f.why });
    }
  });
  return out;
}
