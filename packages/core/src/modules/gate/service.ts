import { actorText, type Actor } from "../../domain/actor.ts";
import { GateDecision, type Project, type Task } from "../../domain/entities.ts";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import { allocNo } from "../../db/numbering.ts";
import { getProject } from "../../repo/project.ts";
import { getTaskByCode } from "../../repo/task.ts";
import type { Queryable } from "../../db/pool.ts";
import { TIER_LABEL, TIER_RANK } from "../task/repo.ts";
import { ruleHitsFor, ruleTierOf } from "../rule/service.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { shortFp } from "../evidence/hash.ts";
import { w2Hooks, type MissingRuleItem } from "../evidence/hooks.ts";
import { listChecks } from "../evidence/repo.ts";
import { fetchCi, fetchFromRoundReports, noteTestChanged, testFilesOf, testFingerprintAt, type FetchResult } from "../evidence/service.ts";
import { openFindings } from "../review/service.ts";
import { criteriaHashOf, judgeCheck, persistVerdict, subjectKindOf, type CheckVerdict } from "../verdict/service.ts";

/** 合入门（G8）与绕过核对。 */

export interface GateMissing {
  kind: "check" | "rule" | "review_finding" | "dependency" | "stage" | "card" | "verify_design" | "no_checks" | "env" | "tier";
  ref: string;
  state?: string;
  reason: string;
  hint: string;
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

/** 合入门能判的阶段（F1-1）：实现 / 审核与验证；merge 只为兼容旧数据（门判通过曾推进到 merge） */
const GATE_STAGES = ["implement", "review_verify", "merge"];
const CLOSED_STAGES = ["done", "dropped", "shelved"];
const HUMAN_GATE_CARDS = ["intake", "plan", "verify", "plan_verify"];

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
  if (taskCode && taskCode.trim().toUpperCase() !== code)
    throw new GixError("bad_input", `MR !${mrIid} 登记在 ${code}，不是 ${taskCode}`, `合入门按登记的任务判；不要给 task，或给 ${code}`);
  const task = await getTaskByCode(deps.db, project.id, code);
  if (CLOSED_STAGES.includes(task.stage)) throw new GixError("bad_stage", `${task.code} 已是「${task.stage}」，不再判合入门`, "已完成 / 不做 / 先放着的任务不能合入");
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

const RULE_HINT = "验证设计缺这类检查项（项目规则要求）：补进验证设计并取到证据；确实不需要走豁免";

export async function gateCheck(ctx: ToolCtx, i: GateInput) {
  const { deps } = ctx;
  const project = await getProject(deps.db, i.project);
  const mr = await deps.ports.gitlab.getMr(project.gitlab_path, i.mr_iid);
  if (!mr) throw notFound(`MR !${i.mr_iid}`, "核对 MR 编号");
  if (mr.state !== "opened") throw new GixError("bad_input", `MR !${i.mr_iid} 状态是 ${mr.state}，不是待合入`, "合入门只判开着的 MR");
  const task = await taskForMr(deps, project, i.mr_iid, i.task);
  const head = mr.sha;

  // 先取证：汇报里的证据位置 + 头提交的 CI（取不到不挡，按缺证据判）
  let auto: FetchResult | null = null;
  const autoErrors: Array<{ what: string; message: string }> = [];
  if (i.auto_fetch !== false) {
    try {
      auto = await fetchFromRoundReports(ctx, project, task, { auto: true });
    } catch (e) {
      autoErrors.push({ what: "round_report", message: (e as Error).message });
    }
    const units = (await listChecks(deps.db, task.id)).filter((c) => c.category === "unit" && c.run_when === "pre_merge");
    // F1-4：判据变了，旧判据下取的 CI 不算，要按当前判据重取
    const stale = [];
    for (const c of units) {
      const have = await deps.db.query(`select 1 from evidence where check_id = $1 and commit_sha = $2 and source = 'ci' and criteria_hash = $3 limit 1`, [c.id, head, criteriaHashOf(c)]);
      if (!have.rows.length) stale.push(c);
    }
    if (stale.length)
      try {
        await fetchCi(ctx, project, task, { mr_iid: i.mr_iid });
      } catch (e) {
        autoErrors.push({ what: "ci", message: (e as Error).message });
      }
  }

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

  // G5：已锁的测试指纹在头提交上重算（不依赖有没有新 CI）
  const curFp = new Map<string, Awaited<ReturnType<typeof testFingerprintAt>>>();
  for (const c of checks)
    if (c.category === "unit" && c.test_fingerprint) {
      const files = testFilesOf(c);
      if (files.length) curFp.set(c.id, await testFingerprintAt(ctx, project, files, head));
    }

  const verdicts: CheckVerdict[] = [];
  for (const c of checks) verdicts.push(await judgeCheck(deps.db, c, { headSha: head, packageFp }, curFp.has(c.id) ? { currentTestFp: curFp.get(c.id)?.fingerprint ?? null } : {}));

  // F1-5：规则缺项按 MR 实际改动 ∪ 影响范围算；取不到改动 → 环境异常，不放行
  const structural: GateMissing[] = [];
  let changedPaths: string[] = [];
  try {
    const ch = await deps.ports.gitlab.getMrChanges(project.gitlab_path, i.mr_iid);
    if (ch === null) throw new Error(`GitLab 没返回 MR !${i.mr_iid} 的改动`);
    changedPaths = ch;
  } catch (e) {
    structural.push({ kind: "env", ref: `!${i.mr_iid} 改动`, state: "env_error", reason: `取不到合入请求的改动文件，规则缺项没法核对：${(e as Error).message}`, hint: "环境恢复（切内网 / GitLab 可达）后重跑 gate_check" });
  }
  const missingRule: MissingRuleItem[] = await w2Hooks().missingByRule(deps.db, task.id, { changedPaths });

  // F1-1：阶段、待确认卡、已锁验证设计、零检查项
  if (!GATE_STAGES.includes(task.stage))
    structural.push({ kind: "stage", ref: task.code, state: task.stage, reason: `${task.code} 在「${task.stage}」，还没到合入的时候`, hint: "方案 / 验证设计确认、进入实现后再建合入请求过门" });
  const cards = await deps.db.query(`select code, type from card where task_id = $1 and status = 'pending' and type = any($2) order by no`, [task.id, HUMAN_GATE_CARDS]);
  for (const c of cards.rows)
    structural.push({ kind: "card", ref: c.code, state: "pending", reason: `${task.code} 在等人确认 ${c.code}（${c.type}）`, hint: `等人确认 ${c.code} 后再判（gix3 card ${c.code}）` });
  // F2-4：按 MR 实际改动算规则档位，高于任务档位 → 先上调档位走对应的卡（与 plan_submit 自动升档同一算法）
  if (changedPaths.length) {
    const hits = await ruleHitsFor(deps.db, project.id, changedPaths);
    const rt = hits.length ? ruleTierOf(hits) : null;
    if (rt && TIER_RANK[rt.tier] > TIER_RANK[task.tier])
      structural.push({
        kind: "tier",
        ref: task.code,
        state: rt.tier,
        reason: `合入请求实际改动命中更高档规则：${rt.reason}；任务是${TIER_LABEL[task.tier]}档`,
        hint: `先上调档位到${TIER_LABEL[rt.tier]}档：plan_submit 把改动路径（${hits.flatMap((h) => h.matched).slice(0, 5).join("、")}）写进 impact_paths，GIX 自动升档并出方案 / 验证卡，人确认后再判`,
      });
  }
  const vd = await deps.db.query(`select version, locked_by from verify_design where task_id = $1 and status = 'locked' limit 1`, [task.id]);
  if (!vd.rows[0]) structural.push({ kind: "verify_design", ref: task.code, state: "missing", reason: `${task.code} 没有已锁定的验证设计`, hint: "先 verify_submit 并等人确认验证卡（极小档自动锁定）" });
  // F2-4：极小档时自动锁定的验证设计，升档后要人确认
  else if (task.tier !== "tiny" && String(vd.rows[0].locked_by).startsWith("system:"))
    structural.push({ kind: "verify_design", ref: task.code, state: "auto_locked", reason: `${task.code} 已是${TIER_LABEL[task.tier]}档，验证设计 v${vd.rows[0].version} 却是极小档时自动锁定的，没经人确认`, hint: "重交 verify_submit（沿用检查项编号），等人确认验证卡后再判" });
  if (checks.length === 0 && task.tier !== "tiny")
    structural.push({ kind: "no_checks", ref: task.code, state: "missing", reason: `${task.code} 是${TIER_LABEL[task.tier]}档，却没有任何「合入前」检查项`, hint: "验证设计补合入前检查项（只有极小档允许零检查项）" });

  const findings = await openFindings(deps.db, task.id);
  // F1-6：依赖「已合入」只认 task_mr.state = 'merged'
  const deps0 = await deps.db.query(
    `select t.code, t.stage, exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') as merged
       from task_dependency d join task t on t.id = d.depends_on where d.task_id = $1`,
    [task.id],
  );

  const missing: GateMissing[] = [
    ...structural,
    ...verdicts.filter((v) => v.state !== "pass").map((v) => ({ kind: "check" as const, ref: v.code, state: v.state, reason: v.reason, hint: v.hint })),
    ...missingRule.map((m) => ({ kind: "rule" as const, ref: m.scenario ? `${m.category} ↺${m.scenario.replace(/^↺/, "")}` : m.category, state: "missing", reason: `项目规则要求：${m.reason}`, hint: RULE_HINT })),
    ...findings.map((f) => ({ kind: "review_finding" as const, ref: f.id, reason: `审核意见未下结论：${f.text.slice(0, 120)}`, hint: "用 review_finding_conclude 下结论（已改 / 不改 + 理由 / 范围外转线索）" })),
    ...deps0.rows
      .filter((d) => !d.merged)
      .map((d) => ({ kind: "dependency" as const, ref: d.code, reason: `依赖 ${d.code} 还没合入（${d.stage}，没有已合入的合入请求）`, hint: `先让 ${d.code} 过合入门并合入` })),
  ];
  const pass = missing.length === 0;
  const usesPackage = checks.some((c) => subjectKindOf(c.category) === "package");
  const version = usesPackage && packageFp ? shortFp(packageFp) : shortFp(head);

  // 过 → MR 备注（先查重；写失败不改判定结果，记在返回与事件里）
  let noteId: string | null = null;
  let noteError: string | null = null;
  if (pass) {
    const body = `${NOTE_PREFIX}${version}`;
    try {
      const existing = (await deps.ports.gitlab.listMrNotes(project.gitlab_path, i.mr_iid)).find((n) => n.body.trim() === body);
      noteId = String(existing ? existing.id : (await deps.ports.gitlab.addMrNote(project.gitlab_path, i.mr_iid, body)).id);
    } catch (e) {
      noteError = (e as Error).message;
    }
  }

  const decision = await runWrite(deps.db, ctx.actor, { action: "gate.check", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    for (const c of checks) {
      const fp = curFp.get(c.id);
      if (fp && fp.fingerprint !== c.test_fingerprint) await noteTestChanged(w, project, task, c, fp, head);
    }
    for (const v of verdicts) await persistVerdict(w, v, deps.now());
    const r = await w.tx.query(
      `insert into gate_decision(project_id, task_id, mr_iid, head_sha, package_fingerprint, result, missing, mr_note_id, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [project.id, task.id, i.mr_iid, head, usesPackage ? packageFp : null, pass ? "pass" : "fail", JSON.stringify(missing), noteId, actorText(ctx.actor), deps.now().toISOString()],
    );
    const d = GateDecision.parse(r.rows[0]);
    w.emit({
      action: "gate.check",
      projectId: project.id,
      subjectType: "gate_decision",
      subjectId: d.id,
      payload: { task: task.code, mr_iid: i.mr_iid, head_sha: head, package_fingerprint: d.package_fingerprint, result: d.result, missing_count: missing.length, missing_kinds: missing.map((m) => m.kind), note_id: noteId, note_error: noteError, changed_paths: changedPaths.length },
    });
    // F1-6：门判通过只记 gate_decision，不推进阶段；MR 真合入后由对账推进到 merge（F1-8）
    return d;
  });

  return { decision, task: task.code, head_sha: head, package_fingerprint: packageFp, version, verdicts, missing, note: { id: noteId, error: noteError }, auto_fetch: auto, auto_fetch_errors: autoErrors };
}

/* ───────── 绕过核对 ───────── */

export interface BypassScanInput {
  project: string;
  /** ISO 时间；默认 7 天前 */
  since?: string;
  target_branch?: string;
}

/**
 * 扫项目近期已合入的 MR：用 MR 的 sha（头提交，不是 merge_commit_sha）匹配 gate_decision 的通过记录，
 * 没匹配的出绕过卡（card.type = bypass，同一 MR@头提交只出一张）。定时任务（W3 jobs/）与 HTTP 手动触发都调它。
 */
export async function scanBypass(deps: ServiceDeps, actor: Actor, i: BypassScanInput) {
  const project = await getProject(deps.db, i.project);
  const since = i.since ?? new Date(deps.now().getTime() - 7 * 24 * 3600 * 1000).toISOString();
  const mrs = await deps.ports.gitlab.listMergedMrs(project.gitlab_path, { since, targetBranch: i.target_branch });
  const bypassed: Array<{ mr_iid: number; sha: string; card: string; task: string | null }> = [];
  let ok = 0;
  let known = 0;
  await runWrite(deps.db, actor, { action: "gate.bypass_scan", projectId: project.id }, async (w) => {
    for (const mr of mrs) {
      const pass = await w.tx.query(`select 1 from gate_decision where project_id = $1 and mr_iid = $2 and head_sha = $3 and result = 'pass' limit 1`, [project.id, mr.iid, mr.sha]);
      if (pass.rows.length) {
        ok++;
        continue;
      }
      const subject = `!${mr.iid}@${mr.sha}`;
      const exists = await w.tx.query(`select 1 from card where project_id = $1 and type = 'bypass' and subject_id = $2 limit 1`, [project.id, subject]);
      if (exists.rows.length) {
        known++;
        continue;
      }
      const tm = await w.tx.query(`select t.id, t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2`, [project.id, mr.iid]);
      const lastGate = await w.tx.query(`select result, head_sha from gate_decision where project_id = $1 and mr_iid = $2 order by created_at desc limit 1`, [project.id, mr.iid]);
      const why = lastGate.rows[0]
        ? lastGate.rows[0].result === "pass"
          ? `合入门通过的是 ${String(lastGate.rows[0].head_sha).slice(0, 8)}，合入的头提交是 ${mr.sha.slice(0, 8)}（通过后又推了提交）`
          : `合入门最后一次判的是不通过（${String(lastGate.rows[0].head_sha).slice(0, 8)}）`
        : "从没调过合入门";
      const { no, code } = await allocNo(w.tx, project.id, "K");
      await w.tx.query(
        `insert into card(project_id, task_id, no, code, type, subject_type, subject_id, reason, reason_text, title, questions, created_by)
         values ($1,$2,$3,$4,'bypass','merge_request',$5,'other',$6,$7,$8,$9)`,
        [
          project.id,
          tm.rows[0]?.id ?? null,
          no,
          code,
          subject,
          why,
          `!${mr.iid} 没过合入门就合入了${tm.rows[0] ? `（${tm.rows[0].code}）` : ""}`,
          JSON.stringify([
            {
              id: "handle",
              text: `!${mr.iid}（${mr.title}）合入时头提交 ${mr.sha.slice(0, 8)} 没有「GIX 通过」记录：${why}。怎么处理？`,
              options: [
                { id: "backfill", label: "补证据：让智能体对这个头提交补跑合入前检查项" },
                { id: "accept", label: "接受：记下原因，不补" },
                { id: "revert", label: "回滚这次合入" },
              ],
            },
          ]),
          actorText(actor),
        ],
      );
      w.emit({ action: "gate.bypass", projectId: project.id, subjectType: "merge_request", subjectId: subject, payload: { card: code, mr_iid: mr.iid, sha: mr.sha, merged_at: mr.merged_at, task: tm.rows[0]?.code ?? null, why } });
      bypassed.push({ mr_iid: mr.iid, sha: mr.sha, card: code, task: tm.rows[0]?.code ?? null });
    }
  });
  return { project: project.key, since, scanned: mrs.length, passed: ok, already_carded: known, bypassed };
}
