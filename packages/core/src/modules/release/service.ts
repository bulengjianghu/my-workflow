import type { ServiceDeps, ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { allocNo } from "../../db/numbering.ts";
import { actorText } from "../../domain/actor.ts";
import { Release, ReleaseWaiver, type Project } from "../../domain/entities.ts";
import type { DecideVia, EvidenceOutcome } from "../../domain/enums.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import { checkDecideCaller, type CardHandler } from "../card/decide.ts";
import { archiveRaw } from "../evidence/archive.ts";
import { stableHash, stableJson } from "../evidence/hash.ts";
import { judgeL3, L3_SCHEMA } from "../evidence/judge-l3.ts";
import { judgeRemote } from "../evidence/judge-remote.ts";
import { getRegistration, insertEvidence, regCode, toCheck, type CheckRow, type EvidenceInsert } from "../evidence/repo.ts";
import { assertCoversCriteria, assertRunsNotClaimed, runsBeforeRegistration } from "../evidence/service.ts";
import { criteriaHashOf, judgeCheck, persistVerdict, regCriteria, type CheckVerdict } from "../verdict/service.ts";
import { STATE_LABEL } from "../task/state.ts";
import { resolveTask } from "../task/repo.ts";
import { taskGateVerdicts } from "./acceptance.ts";

/** 发版（G12）：圈定候选包与任务集合、就绪判定、豁免、版本级检查（回归场景全集 + 发版冒烟，证据绑候选包指纹）、标记可发。 */

export type ReleaseRow = Release & { candidate_label: string | null; candidate_built_at: string | null };
const parseRelease = (r: Record<string, unknown>): ReleaseRow => ({
  ...Release.parse(r),
  candidate_label: (r.candidate_label as string | null) ?? null,
  candidate_built_at: r.candidate_built_at ? new Date(r.candidate_built_at as string).toISOString() : null,
});

const FP_RE = /^[0-9a-f]{12,64}$/;
export const SMOKE_NAME = "发版冒烟";

export async function getRelease(q: Queryable, projectId: string, version: string, forUpdate = false): Promise<ReleaseRow> {
  const r = await q.query(`select * from release where project_id = $1 and version = $2 ${forUpdate ? "for update" : ""}`, [projectId, version.trim()]);
  if (!r.rows[0]) throw notFound(`发版 ${version}`, "用 release_create 圈定，或 release_status 不带版本看全部");
  return parseRelease(r.rows[0]);
}

export async function releaseById(q: Queryable, id: string): Promise<ReleaseRow> {
  const r = await q.query("select * from release where id = $1", [id]);
  if (!r.rows[0]) throw notFound("发版");
  return parseRelease(r.rows[0]);
}

export async function listVersionChecks(q: Queryable, releaseId: string): Promise<Array<CheckRow & { scenario_code: string | null }>> {
  const r = await q.query(
    `select c.*, s.code as scenario_code from "check" c left join regression_scenario s on s.id = c.scenario_id
      where c.release_id = $1 and c.status = 'active' order by c.created_at, c.code`,
    [releaseId],
  );
  return r.rows.map((x) => ({ ...toCheck(x), scenario_code: (x.scenario_code as string | null) ?? null }));
}

/** 版本级检查与回归场景全集对齐：每个在用回归场景一条（V1..），外加一条发版冒烟；停用的场景作废其检查 */
export async function syncVersionChecks(w: WriteScope, rel: ReleaseRow): Promise<string[]> {
  const scenarios = await w.tx.query<{ id: string; code: string; name: string; remote_scenario: Record<string, unknown> | null; smoke_case: Record<string, unknown> | null; status: string }>(
    "select id, code, name, remote_scenario, smoke_case, status from regression_scenario where project_id = $1 order by code",
    [rel.project_id],
  );
  const have = await listVersionChecks(w.tx, rel.id);
  const added: string[] = [];
  const add = async (o: { name: string; category: "regression" | "local_smoke"; scenarioId: string | null; criteria: Record<string, unknown> }) => {
    const { no } = await allocNo(w.tx, rel.project_id, "C", `release:${rel.id}`);
    const code = `V${no}`;
    await w.tx.query(
      `insert into "check"(release_id, code, name, category, scenario_id, run_when, required_level, criteria) values ($1,$2,$3,$4,$5,'pre_merge','sealed',$6)`,
      [rel.id, code, o.name, o.category, o.scenarioId, JSON.stringify(o.criteria)],
    );
    added.push(code);
  };
  for (const s of scenarios.rows) {
    const cur = have.find((c) => c.scenario_id === s.id);
    if (s.status !== "active") {
      if (cur) await w.tx.query(`update "check" set status = 'void', updated_at = now() where id = $1`, [cur.id]);
      continue;
    }
    if (cur) continue;
    const rs = s.remote_scenario ?? {};
    const sm = s.smoke_case ?? {};
    await add({
      name: `↺${s.code} ${s.name}`,
      category: "regression",
      scenarioId: s.id,
      criteria: {
        text: `回归场景 ↺${s.code} ${s.name} 在候选包上通过`,
        tests: Array.isArray(sm.cases) ? sm.cases : [],
        expect: { assertions: Array.isArray(rs.assertions) ? rs.assertions : [], min_runs: typeof rs.min_runs === "number" ? rs.min_runs : 1, platform: rs.platform ?? null },
      },
    });
  }
  if (!have.some((c) => c.category === "local_smoke" && !c.scenario_id)) await add({ name: SMOKE_NAME, category: "local_smoke", scenarioId: null, criteria: { text: "发版冒烟全部通过", tests: [] } });
  if (added.length) w.emit({ action: "release.version_checks", projectId: rel.project_id, subjectType: "release", subjectId: rel.id, payload: { version: rel.version, added } });
  return added;
}

/* ───────── 圈定 / 改动 ───────── */

export interface CreateInput {
  version: string;
  candidate_fingerprint: string;
  candidate_label?: string;
  candidate_built_at?: string;
  tasks: string[];
}

const normFp = (fp: string) => {
  const v = fp.trim().toLowerCase();
  if (!FP_RE.test(v)) throw new GixError("bad_input", `候选包指纹格式不对：${fp}`, "H5 用交付 manifest 的 buildHash（64 位十六进制）；原生 App 用包 sha256");
  return v;
};

async function addTasks(w: WriteScope, rel: ReleaseRow, project: Project, codes: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const code of codes) {
    const t = await resolveTask(w.tx, code, project.key);
    const r = await w.tx.query("insert into release_task(release_id, task_id) values ($1,$2) on conflict do nothing returning task_id", [rel.id, t.id]);
    if (r.rows.length) out.push(t.code);
  }
  return out;
}

export async function createRelease(w: WriteScope, project: Project, i: CreateInput): Promise<ReleaseRow> {
  const r = await w.tx.query(
    `insert into release(project_id, version, candidate_fingerprint, candidate_label, candidate_built_at, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
    [project.id, i.version.trim(), normFp(i.candidate_fingerprint), i.candidate_label ?? null, i.candidate_built_at ?? null, actorText(w.actor)],
  );
  const rel = parseRelease(r.rows[0]);
  const tasks = await addTasks(w, rel, project, i.tasks);
  w.emit({ action: "release.create", projectId: project.id, subjectType: "release", subjectId: rel.id, payload: { version: rel.version, candidate_fingerprint: rel.candidate_fingerprint, candidate_label: rel.candidate_label, tasks } });
  await syncVersionChecks(w, rel);
  return rel;
}

export interface UpdateInput {
  add_tasks?: string[];
  remove_tasks?: string[];
  candidate_fingerprint?: string;
  candidate_label?: string;
  candidate_built_at?: string;
  reason: string;
}

export async function updateRelease(w: WriteScope, project: Project, rel0: ReleaseRow, i: UpdateInput): Promise<ReleaseRow> {
  const rel = await getRelease(w.tx, project.id, rel0.version, true);
  if (rel.status === "released") throw new GixError("release_closed", `${rel.version} 已发，不能再改`, "新开一个版本");
  const added = await addTasks(w, rel, project, i.add_tasks ?? []);
  const removed: string[] = [];
  for (const code of i.remove_tasks ?? []) {
    const t = await resolveTask(w.tx, code, project.key);
    const d = await w.tx.query("delete from release_task where release_id = $1 and task_id = $2 returning task_id", [rel.id, t.id]);
    if (d.rows.length) removed.push(t.code);
  }
  const fp = i.candidate_fingerprint ? normFp(i.candidate_fingerprint) : rel.candidate_fingerprint;
  const r = await w.tx.query(
    `update release set candidate_fingerprint = $2, candidate_label = coalesce($3, candidate_label), candidate_built_at = coalesce($4, candidate_built_at),
            status = case when status = 'ready' and ($5 or $2 is distinct from candidate_fingerprint) then 'preparing' else status end, updated_at = now()
      where id = $1 returning *`,
    [rel.id, fp, i.candidate_label ?? null, i.candidate_built_at ?? null, added.length + removed.length > 0],
  );
  const out = parseRelease(r.rows[0]);
  w.emit({
    action: "release.update",
    projectId: project.id,
    subjectType: "release",
    subjectId: rel.id,
    payload: { version: rel.version, added, removed, candidate_fingerprint: fp, candidate_changed: fp !== rel.candidate_fingerprint, reason: i.reason, status: out.status },
  });
  await syncVersionChecks(w, out);
  return out;
}

/* ───────── 就绪判定 ───────── */

export interface Blocker {
  kind: "task_unmerged" | "dependency" | "check" | "waiver_pending" | "version_check";
  ref: string;
  task: string | null;
  reason: string;
  state?: string;
  evidence_ids: string[];
  hint: string;
}

const listText = (xs: string[]) => xs.join("、");

export function rerunCommand(rel: ReleaseRow, v: { name: string; category: string }): string {
  const fp = rel.candidate_fingerprint?.slice(0, 6) ?? "?";
  return v.category === "regression" ? `在 ${rel.version} 候选包 ${fp} 上补跑回归场景 ${v.name}` : `在 ${rel.version} 候选包 ${fp} 上补跑${v.name}`;
}

export async function releaseStatus(q: Queryable, deps: ServiceDeps, rel: ReleaseRow) {
  const fp = rel.candidate_fingerprint;
  const taskRows = (
    await q.query<{ id: string; code: string; title: string; status: keyof typeof STATE_LABEL; kind: string; merged: boolean }>(
      `select t.id, t.code, t.title, t.status, t.kind, exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') as merged
         from release_task rt join task t on t.id = rt.task_id where rt.release_id = $1 order by t.code`,
      [rel.id],
    )
  ).rows;
  const waivers = (
    await q.query(
      `select w.*, t.code as task_code, c.code as check_code, k.code as card_code from release_waiver w
         left join task t on t.id = w.task_id left join "check" c on c.id = w.check_id left join card k on k.id = w.card_id
        where w.release_id = $1 order by w.created_at`,
      [rel.id],
    )
  ).rows.map((x) => ({ ...ReleaseWaiver.parse(x), task_code: x.task_code as string | null, check_code: x.check_code as string | null, card_code: x.card_code as string | null }));
  const approved = waivers.filter((w) => w.status === "approved");
  const waived = (taskId: string, checkId: string | null) => approved.some((w) => w.task_id === taskId && (w.check_id === null || w.check_id === checkId));

  const blockers: Blocker[] = [];
  const tasks = [];
  for (const t of taskRows) {
    const deps0 = (
      await q.query<{ code: string; status: string; merged: boolean }>(
        `select d2.code, d2.status, exists(select 1 from task_mr m where m.task_id = d2.id and m.state = 'merged') as merged
           from task_dependency d join task d2 on d2.id = d.depends_on where d.task_id = $1 order by d2.code`,
        [t.id],
      )
    ).rows;
    // F1-6：「已合入」只认 task_mr.state = 'merged'（门判通过 ≠ 合入）
    const depsUnmerged = deps0.filter((d) => !d.merged).map((d) => d.code);
    const merged = t.merged;
    const depNote = depsUnmerged.length ? `；依赖 ${listText(depsUnmerged)} 未合入` : "";
    const g = await taskGateVerdicts(q, deps, t.id, { packageFp: fp });
    const taskBlockers: Blocker[] = [];
    if (!merged) {
      taskBlockers.push({ kind: "task_unmerged", ref: t.code, task: t.code, reason: `${t.code} 未合入（${STATE_LABEL[t.status] ?? t.status}）${depNote}`, evidence_ids: [], hint: `等 ${t.code} 过合入门并合入；本版不等它就用 release_update 移出本版` });
    } else {
      if (depsUnmerged.length)
        taskBlockers.push({ kind: "dependency", ref: t.code, task: t.code, reason: `${t.code} 已合入，但依赖 ${listText(depsUnmerged)} 未合入`, evidence_ids: [], hint: `等 ${listText(depsUnmerged)} 合入，或把 ${t.code} 移出本版` });
      // 合入前：合入时的头提交有合入门通过记录就算过；否则逐项看六状态
      const passedGate = g.subject.head_sha
        ? (await q.query("select 1 from gate_decision where task_id = $1 and head_sha = $2 and result = 'pass' limit 1", [t.id, g.subject.head_sha])).rows.length > 0
        : false;
      const judged: CheckVerdict[] = [...(passedGate ? [] : g.pre_merge), ...g.post_merge];
      for (const v of judged) {
        if (v.state === "pass" || waived(t.id, v.check_id)) continue;
        taskBlockers.push({ kind: "check", ref: `${t.code} ${v.code}`, task: t.code, state: v.state, reason: `${t.code} ${v.code} ${v.name}：${v.reason}`, evidence_ids: [...v.evidence_ids, ...v.reference_ids], hint: v.hint || "补证据后重看" });
      }
    }
    if (approved.some((w) => w.task_id === t.id && w.check_id === null)) taskBlockers.length = 0;
    blockers.push(...taskBlockers);
    tasks.push({
      code: t.code,
      title: t.title,
      kind: t.kind,
      status: t.status,
      status_label: STATE_LABEL[t.status] ?? t.status,
      merged,
      dependencies_unmerged: depsUnmerged,
      accept_state: taskBlockers.length ? "blocked" : "accepted",
      subject: g.subject,
      checks: [...g.pre_merge, ...g.post_merge].map((v) => ({ code: v.code, name: v.name, category: v.category, run_when: v.run_when, state: v.state, waived: waived(t.id, v.check_id), evidence_ids: v.evidence_ids, reason: v.reason })),
      blockers: taskBlockers.length,
    });
  }
  for (const w of waivers.filter((x) => x.status === "pending"))
    blockers.push({
      kind: "waiver_pending",
      ref: w.card_code ?? w.id,
      task: w.task_code,
      reason: `豁免待批：${w.task_code ?? ""}${w.check_code ? ` ${w.check_code}` : ""} · ${w.reason}`,
      evidence_ids: [],
      hint: `等人批审批卡 ${w.card_code}（gix3 card ${w.card_code}）`,
    });

  const vchecks = [];
  for (const c of await listVersionChecks(q, rel.id)) {
    const v = await judgeCheck(q, c, { headSha: null, packageFp: fp });
    const ev = v.evidence_ids[0] ? (await q.query("select level, source, fetched_at, facts->>'reason' as reason from evidence where id = $1", [v.evidence_ids[0]])).rows[0] : null;
    const cmd = rerunCommand(rel, c);
    vchecks.push({ code: c.code, name: c.name, category: c.category, scenario: c.scenario_code, state: v.state, level: ev?.level ?? null, source: ev?.source ?? null, fetched_at: ev?.fetched_at ?? null, evidence_ids: v.evidence_ids, reason: v.reason, command: v.state === "pass" ? null : cmd });
    if (v.state !== "pass")
      blockers.push({ kind: "version_check", ref: c.code, task: null, state: v.state, reason: `版本级检查 ${c.code} ${c.name}：${v.state === "missing" ? "候选包上还没跑" : v.reason}`, evidence_ids: [...v.evidence_ids, ...v.reference_ids], hint: `${cmd}（做 ${rel.version} 版本级检查）` });
  }

  const count = (k: Blocker["kind"]) => blockers.filter((b) => b.kind === k).length;
  const parts = [
    count("task_unmerged") ? `${count("task_unmerged")} 个任务未合入` : null,
    count("dependency") ? `${count("dependency")} 个任务的依赖未合入` : null,
    count("check") ? `${count("check")} 项任务验收未过` : null,
    count("waiver_pending") ? `${count("waiver_pending")} 个豁免待你批` : null,
    count("version_check") ? `版本级检查 ${count("version_check")} 项${blockers.filter((b) => b.kind === "version_check").every((b) => b.state === "missing") ? "缺证据" : "未通过"}` : null,
  ].filter(Boolean);
  const vPass = vchecks.filter((v) => v.state === "pass").length;
  return {
    version: rel.version,
    status: rel.status,
    candidate: { fingerprint: fp, short: fp?.slice(0, 6) ?? null, label: rel.candidate_label, built_at: rel.candidate_built_at },
    ready: blockers.length === 0,
    blocker_count: blockers.length,
    summary: blockers.length ? `还有 ${blockers.length} 项阻塞：${parts.join("，")}` : `0 阻塞 · 版本级检查 ${vchecks.length} 项全部通过 · 发版包指纹 ${fp?.slice(0, 6)}`,
    blockers,
    tasks,
    waivers: waivers.map((w) => ({ id: w.id, task: w.task_code, check: w.check_code, reason: w.reason, status: w.status, card: w.card_code })),
    version_checks: vchecks,
    version_checks_summary: `${vPass} / ${vchecks.length} 通过`,
    marked: rel.marked_by ? { by: rel.marked_by, at: rel.marked_at } : null,
  };
}

/* ───────── 豁免 ───────── */

export async function requestWaiver(w: WriteScope, project: Project, rel: ReleaseRow, i: { task: string; check?: string; reason: string }) {
  const t = await resolveTask(w.tx, i.task, project.key);
  const inRel = await w.tx.query("select 1 from release_task where release_id = $1 and task_id = $2", [rel.id, t.id]);
  if (!inRel.rows.length) throw new GixError("bad_input", `${t.code} 不在 ${rel.version} 里`, "先 release_update 加进本版");
  let checkId: string | null = null;
  let checkName = "整个任务";
  if (i.check) {
    const c = await w.tx.query(`select id, code, name from "check" where task_id = $1 and code = $2 and status = 'active'`, [t.id, i.check.trim().toUpperCase()]);
    if (!c.rows[0]) throw notFound(`${t.code} 的检查项 ${i.check}`, "用 task_get 看检查项编号");
    checkId = c.rows[0].id;
    checkName = `${c.rows[0].code} ${c.rows[0].name}`;
  }
  const dup = await w.tx.query("select 1 from release_waiver where release_id = $1 and task_id = $2 and check_id is not distinct from $3 and status in ('pending','approved')", [rel.id, t.id, checkId]);
  if (dup.rows.length) throw new GixError("conflict", `${t.code} ${checkName} 已有待批或已批的豁免`, "用 release_status 看豁免清单");
  const wr = await w.tx.query("insert into release_waiver(release_id, task_id, check_id, reason, created_by) values ($1,$2,$3,$4,$5) returning id", [rel.id, t.id, checkId, i.reason, actorText(w.actor)]);
  const waiverId = wr.rows[0].id as string;
  const card = await createCard(w, {
    projectId: project.id,
    releaseId: rel.id,
    type: "approval",
    subjectType: "waiver",
    subjectId: waiverId,
    reason: "other",
    reasonText: i.reason,
    title: `审批 · 豁免 · ${rel.version} ${t.code} 不补 ${checkName}`,
    payload: { release: rel.version, task: t.code, task_id: t.id, check: i.check ?? null, check_id: checkId, waiver_id: waiverId, reason: i.reason },
  });
  await w.tx.query("update release_waiver set card_id = $2 where id = $1", [waiverId, card.id]);
  w.emit({ action: "release.waiver_request", projectId: project.id, subjectType: "release", subjectId: rel.id, payload: { version: rel.version, task: t.code, check: i.check ?? null, card: card.code, reason: i.reason } });
  return { waiver_id: waiverId, card: card.code };
}

/** 审批卡 · 豁免落实（registerCardHandler("waiver")） */
export const onWaiverDecided: CardHandler = async (w, _deps, card, input) => {
  const status = input.decision === "confirm" ? "approved" : input.decision === "reject" ? "rejected" : null;
  if (!status) return;
  const r = await w.tx.query("update release_waiver set status = $2 where id = $1 and status = 'pending' returning release_id", [card.subject_id, status]);
  if (!r.rows[0]) return;
  w.emit({ action: `release.waiver_${status}`, projectId: card.project_id, subjectType: "release", subjectId: r.rows[0].release_id, payload: { card: card.code, waiver_id: card.subject_id, task: card.payload.task, check: card.payload.check ?? null } });
};

/* ───────── 标记可发（只许人） ───────── */

export async function markReady(w: WriteScope, deps: ServiceDeps, project: Project, version: string, i: { via: DecideVia; humanQuote?: string | null }) {
  checkDecideCaller(w.actor, { decision: "confirm", via: i.via, humanQuote: i.humanQuote ?? null });
  const rel = await getRelease(w.tx, project.id, version, true);
  if (rel.status !== "preparing") throw new GixError("release_closed", `${rel.version} 已是「${rel.status}」`, "只有准备中的版本能标记可发");
  const st = await releaseStatus(w.tx, deps, rel);
  if (!st.ready) throw new GixError("not_ready", `${rel.version} ${st.summary}`, "阻塞清零后再标记可发；用 release_status 看阻塞清单", { blockers: st.blockers });
  const r = await w.tx.query("update release set status = 'ready', marked_by = $2, marked_at = $3, updated_at = now() where id = $1 returning *", [rel.id, actorText(w.actor), deps.now().toISOString()]);
  w.emit({
    action: "release.mark_ready",
    projectId: project.id,
    subjectType: "release",
    subjectId: rel.id,
    payload: { version: rel.version, candidate_fingerprint: rel.candidate_fingerprint, version_checks: st.version_checks.length, via: i.via, quote: i.humanQuote ?? null },
  });
  return parseRelease(r.rows[0]);
}

/* ───────── 版本级检查取证（绑候选包指纹） ───────── */

export interface ReleaseFetchInput {
  /** 版本级检查编号 V1..；remote 给了 registration 时可省（按登记找） */
  check?: string;
  source: "remote" | "local_smoke";
  /** remote：verify_register(release, check) 返回的登记号（F1-4 / F1-9：先登记后取，按登记的断言判） */
  registration?: string;
  run_ids?: string[];
  debug_id?: string;
  export_dir?: string;
  path?: string;
}

export async function fetchReleaseCheck(ctx: ToolCtx, project: Project, rel: ReleaseRow, i: ReleaseFetchInput) {
  const fp = rel.candidate_fingerprint;
  if (!fp) throw new GixError("bad_input", `${rel.version} 没有候选包指纹`, "release_update 补 candidate_fingerprint");
  const vchecks = await listVersionChecks(ctx.deps.db, rel.id);
  const dataDir = ctx.deps.config.dataDir;
  let ins: EvidenceInsert;
  let check: (typeof vchecks)[number] | undefined;
  if (i.source === "remote") {
    if (!i.registration)
      throw new GixError("bad_input", "版本级检查走真机要先登记", `先 verify_register(project, release: "${rel.version}", check: "V…", package_fingerprint: 候选包, commit)，拿登记号再取`);
    const reg = await getRegistration(ctx.deps.db, project.id, i.registration);
    check = vchecks.find((c) => c.id === reg.check_id);
    if (!check) throw new GixError("bad_input", `登记 ${regCode(reg.id)} 不是 ${rel.version} 的版本级检查`, "核对登记号与版本号");
    if (i.check && check.code !== i.check.trim().toUpperCase()) throw new GixError("bad_input", `登记 ${regCode(reg.id)} 是 ${check.code} 的，不是 ${i.check}`, "核对登记号与检查项编号");
    if (reg.subject_fingerprint !== fp) throw new GixError("bad_input", `登记 ${regCode(reg.id)} 的包 ${reg.subject_fingerprint.slice(0, 12)} 不是候选包 ${fp.slice(0, 12)}`, "候选包换了要重新登记、重跑");
    if (!i.run_ids?.length) throw new GixError("bad_input", "没给 runId", "把 Remote 的 runId 列在 run_ids 里");
    await assertRunsNotClaimed(ctx.deps.db, project.id, reg.id, i.run_ids); // F2-3
    const expect = (reg.expect ?? {}) as Record<string, unknown>;
    const assertions = Array.isArray(expect.assertions) ? expect.assertions : [];
    const minRuns = typeof expect.min_runs === "number" ? expect.min_runs : 1;
    assertCoversCriteria(check, assertions, minRuns, `登记 ${regCode(reg.id)} `);
    const sealed = [];
    for (const runId of i.run_ids) {
      const s = await ctx.deps.ports.remote.getSealedReport(runId, { debugId: i.debug_id, exportDir: i.export_dir });
      if (!s) throw notFound(`Remote 运行 ${runId}`, "运行要先 run.finish 封存；给 debug_id 或 export_dir");
      sealed.push(s);
    }
    const reportJson = (sealed.find((s) => s.report)?.report?.json ?? null) as Record<string, unknown> | null;
    const records = sealed.map((s) => (s.json && typeof s.json === "object" ? (s.json as Record<string, unknown>) : { runId: s.runId, schemaVersion: "unparsable" }));
    const j0 = judgeRemote(reportJson, records, { fingerprint: fp, assertions, minRuns });
    const early = runsBeforeRegistration(reg.created_at, records, reportJson); // F2-3
    const j = early.length && j0.outcome === "pass" ? { ...j0, outcome: "incomplete" as const, reason: `运行 ${early.join("、")} 开始早于登记 ${regCode(reg.id)}（${reg.created_at}）：先登记后跑，重跑 Remote` } : j0;
    const bundle = archiveRaw(dataDir, stableJson({ kind: "remote-bundle", release: rel.version, debug_id: i.debug_id ?? null, runs: sealed.map((s) => ({ runId: s.runId, ...archiveRaw(dataDir, s.raw) })) }));
    const scenario = reg.scenario ?? (check.scenario_code ? `↺${check.scenario_code}` : check.name);
    ins = {
      check_id: check.id,
      registration_id: reg.id,
      source: "remote",
      level: "sealed",
      subject_fingerprint: fp,
      commit_sha: typeof expect.commit === "string" ? expect.commit : null,
      scenario_hash: stableHash(scenario),
      criteria_hash: criteriaHashOf(check),
      env: { ...j.env, via: sealed[0]?.via ?? null },
      outcome: (j.outcome === "conflict" ? "incomplete" : j.outcome) as EvidenceOutcome,
      raw_ref: bundle.rawRef,
      raw_sha256: bundle.sha256,
      facts: { reason: j.reason, passed: j.passed, min_runs: j.minRuns, runs: j.runs, release: rel.version, registration: regCode(reg.id), reg_criteria_hash: stableHash(regCriteria(reg.expect)), conflict: j.outcome === "conflict" ? j.reason : null },
      job_ref: `remote:${i.debug_id ?? "-"}/${[...i.run_ids].sort().join(",")}`,
    };
  } else {
    if (!i.check) throw new GixError("bad_input", "没给版本级检查编号", "check 填 V1..");
    check = vchecks.find((c) => c.code === i.check!.trim().toUpperCase());
    if (!check) throw notFound(`${rel.version} 的版本级检查 ${i.check}`, "用 release_status 看版本级检查编号（V1..）");
    if (!i.path) throw new GixError("bad_input", "没给冒烟报告路径", "path 填 L3 报告（l3-report/v1）的绝对路径");
    const file = await ctx.deps.ports.localSmoke.readReport(i.path);
    if (!file) throw notFound(`冒烟报告 ${i.path}`, "给 L3 报告的绝对路径");
    const j = judgeL3(file.json, { caseIds: check.criteria.tests ?? [], expectedFingerprint: fp, requireDevice: false });
    const isL3 = (file.json as { schema?: unknown } | null)?.schema === L3_SCHEMA;
    const a = archiveRaw(dataDir, file.raw);
    ins = {
      check_id: check.id,
      source: "local_smoke",
      level: isL3 ? "sealed" : "self_report",
      subject_fingerprint: j.buildHash ?? file.packageFingerprint,
      commit_sha: j.sdkCommit,
      scenario_hash: j.scenarioHash,
      criteria_hash: criteriaHashOf(check),
      env: j.env,
      outcome: isL3 ? j.outcome : "incomplete",
      raw_ref: a.rawRef,
      raw_sha256: a.sha256,
      facts: { reason: j.reason, cases: j.cases.slice(0, 200), expected_fingerprint: fp, path: i.path, release: rel.version },
      job_ref: `smoke:${i.path}@${file.sha256.slice(0, 16)}`,
    };
  }
  const vc = check;
  return runWrite(ctx.deps.db, ctx.actor, { action: "evidence.fetch", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const ev = await insertEvidence(w, project.id, ins, ctx.deps.now(), actorText(ctx.actor));
    const v = await judgeCheck(w.tx, vc, { headSha: null, packageFp: fp });
    await persistVerdict(w, v, ctx.deps.now());
    w.emit({ action: "release.version_check_fetch", projectId: project.id, subjectType: "release", subjectId: rel.id, payload: { version: rel.version, check: vc.code, source: ins.source, outcome: ev.outcome, state: v.state, evidence_id: ev.id } });
    return { check: vc.code, name: vc.name, evidence_id: ev.id, source: ev.source, level: ev.level, outcome: ev.outcome, reason: String(ev.facts.reason ?? ""), verdict: { state: v.state, subject_ref: v.subject_ref, reason: v.reason } };
  });
}
