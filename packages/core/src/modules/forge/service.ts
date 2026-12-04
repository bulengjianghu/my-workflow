import { actorText } from "../../domain/actor.ts";
import type { Project } from "../../domain/entities.ts";
import type { ToolCtx } from "../../context.ts";
import { LocalForge, forgeName, forgeOf, type LocalMrRow } from "../../forge/index.ts";
import type { GlMr } from "../../ports/gitlab.ts";
import { PortError } from "../../ports/index.ts";
import { assertProjectActive, getProject } from "../../repo/project.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { advanceMergedTasks } from "../release/acceptance.ts";
import { isLegacyGate, LEGACY_GATE_NOTE } from "../task/gate-legacy.ts";
import { taskPageUrl } from "../task/create.ts";
import { resolveTask, taskRef } from "../task/repo.ts";
import { schedulePostMerge } from "../arch/post-merge.ts";

/**
 * 本地托管的合入请求（决策 LF-D4 / LF-D5）与 GitHub 托管的建 PR（GH-D2）：
 * - mr_open：本地托管 = 智能体把自己 worktree 里的分支登记成本地合入请求（同时登记 MR ↔ 任务，等于 round_report 带 mr_iid）；
 *   GitHub 托管 = 智能体推送分支后，GIX 建 PR 并登记；
 * - mr_merge：人（或 system）在门绿、且门判的头提交 = 分支现在的头提交时，GIX 在本机仓库把分支合进目标分支；
 *   同一项目的合入串行（数据库 advisory lock + 进程内仓库锁 + update-ref 比较交换）。只有本地托管有。
 */

export async function localProject(ctx: ToolCtx, key: string): Promise<{ project: Project; forge: LocalForge; repo: string }> {
  const project = await getProject(ctx.deps.db, key);
  if (project.forge !== "local")
    throw new GixError(
      "bad_input",
      `项目 ${project.key} 是 ${forgeName(project)} 托管，不是本地托管`,
      project.forge === "github" ? "GitHub 项目推送分支后用 mr_open 建 PR，在 GitHub 点合入" : "GitLab 项目在 GitLab 上建合入请求、在 GitLab 点合入；建好后 round_report 带 mr_iid 登记",
    );
  if (!project.local_repo_path) throw new GixError("env_error", `本地托管项目 ${project.key} 没登记本机仓库`, `人用 gix3.sh project add ${project.key} <gitlab_path> <本机仓库> --forge local 登记`);
  return { project, forge: new LocalForge(ctx.deps, project), repo: project.local_repo_path };
}

export interface MrView {
  project: string;
  mr_iid: number;
  title: string;
  state: string;
  source_branch: string;
  target_branch: string;
  head_sha: string;
  web_url: string;
  task: string | null;
  merge_commit_sha: string | null;
  merged_at: string | null;
  merged_by: string | null;
  sync_state: string;
}

async function view(ctx: ToolCtx, project: Project, forge: LocalForge, m: LocalMrRow): Promise<MrView> {
  const t = (await ctx.deps.db.query<{ code: string }>("select t.code from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2", [project.id, m.iid])).rows[0];
  return {
    project: project.key, mr_iid: m.iid, title: m.title, state: m.state, source_branch: m.source_branch, target_branch: m.target_branch,
    head_sha: await forge.liveHead(m).catch(() => m.head_sha), web_url: forge.mrUrl(m.iid), task: t ? taskRef(project.key, t) : null,
    merge_commit_sha: m.merge_commit_sha, merged_at: m.merged_at, merged_by: m.merged_by, sync_state: m.sync_state,
  };
}

export interface MrOpenInput {
  project: string;
  task: string;
  source_branch: string;
  title?: string;
  description?: string;
}

export async function openLocalMr(ctx: ToolCtx, i: MrOpenInput): Promise<{ mr: MrView; created: boolean; commits: number }> {
  const { project, forge, repo } = await localProject(ctx, i.project);
  const g = ctx.deps.ports.gitLocal;
  const task = await resolveTask(ctx.deps.db, i.task, project.key);
  if (task.project_id !== project.id) throw new GixError("bad_input", `${i.task} 不是项目 ${project.key} 的任务`, "核对项目与任务");
  if (task.status !== "open") throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "只给进行中的任务建合入请求");
  const target = project.default_branch;
  const branch = i.source_branch.replace(/^refs\/heads\//, "").trim();
  if (!branch || branch === target) throw new GixError("bad_input", `源分支不能是目标分支 ${target}`, `在自己的 worktree 里新建分支（如 git worktree add <目录> -b gix/${task.issue_iid ?? task.no} ${target}），提交后再 mr_open`);
  const targetSha = await g.revParse(repo, `refs/heads/${target}`);
  if (!targetSha) throw new GixError("env_error", `本机仓库 ${repo} 没有目标分支 ${target}`, "核对项目的默认分支与本机仓库");
  const head = await g.revParse(repo, `refs/heads/${branch}`);
  if (!head) throw new GixError("bad_input", `本机仓库 ${repo} 里没有分支 ${branch}`, "本地托管不用推送：分支要在登记的本机仓库（或它的 worktree）里，提交后再 mr_open");
  const commits = await g.commitsBetween(repo, `refs/heads/${target}`, head);
  if (!commits.length) throw new GixError("bad_input", `分支 ${branch} 相对 ${target} 没有新提交`, "先提交改动");

  const ex = (await ctx.deps.db.query<LocalMrRow>("select * from local_mr where project_id = $1 and source_branch = $2 and state = 'opened'", [project.id, branch])).rows[0];
  if (ex) {
    const owner = (await ctx.deps.db.query<{ task_id: string }>("select task_id from task_mr where project_id = $1 and mr_iid = $2", [project.id, ex.iid])).rows[0];
    if (owner && owner.task_id !== task.id)
      throw new GixError("conflict", `分支 ${branch} 已是另一个任务的合入请求 !${ex.iid}`, "每个任务用自己的分支（如 gix/<issue号>-…），换个分支名");
    return { mr: await view(ctx, project, forge, ex), created: false, commits: commits.length };
  }

  const row = await runWrite(ctx.deps.db, ctx.actor, { action: "mr.open", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const iid = await LocalForge.allocIid(w.tx, project.id, "mr");
    const r = await w.tx.query<LocalMrRow>(
      `insert into local_mr(project_id, iid, title, description, source_branch, target_branch, head_sha, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [project.id, iid, i.title?.trim() || `${task.code} ${task.title}`, i.description ?? "", branch, target, head.toLowerCase(), actorText(ctx.actor)],
    ).catch((e) => {
      if (/local_mr_open_branch/.test((e as Error).message)) throw new GixError("conflict", `分支 ${branch} 刚被别人登记成合入请求`, "每个任务用自己的分支，换个分支名");
      throw e;
    });
    // 等于 round_report 带 mr_iid：登记 MR ↔ 任务（新编号，不会挂在别的任务上）
    await w.tx.query(
      `insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha) values ($1,$2,$3,$4,$5)`,
      [project.id, iid, task.id, branch, head.toLowerCase()],
    );
    w.emit({ action: "mr.open", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, mr_iid: iid, source_branch: branch, target_branch: target, head_sha: head, commits: commits.length, forge: "local" } });
    return r.rows[0]!;
  });
  return { mr: await view(ctx, project, forge, row), created: true, commits: commits.length };
}

/**
 * GitHub 托管项目建合入请求（决策 GH-D2）：智能体把分支推到 origin 后调这里，GIX 用服务端自己的令牌建 PR 并登记 PR ↔ 任务
 * （等于 round_report 带 mr_iid）。令牌不交给智能体，也不要求本机装 gh / glab。
 * 同一分支已经挂在别的任务的 PR 上 → conflict；挂在本任务上 → 不重复建，直接返回那个 PR。
 */
export async function openGithubMr(ctx: ToolCtx, i: MrOpenInput): Promise<{ mr: MrView; created: boolean; commits: number }> {
  const project = await getProject(ctx.deps.db, i.project);
  if (project.forge !== "github")
    throw new GixError("bad_input", `项目 ${project.key} 不是 GitHub 托管`, project.forge === "local" ? "本地托管项目照旧用 mr_open 登记本机分支" : "GitLab 项目在 GitLab 上建合入请求，建好后 round_report 带 mr_iid 登记");
  assertProjectActive(project);
  const forge = forgeOf(ctx.deps, project);
  if (!forge.createMr) throw new GixError("unsupported", `项目 ${project.key} 的托管端没接「建合入请求」`, "GitHub 适配器没装上：deploy/gix3.sh install 重装后再试");
  const task = await resolveTask(ctx.deps.db, i.task, project.key);
  if (task.project_id !== project.id) throw new GixError("bad_input", `${i.task} 不是项目 ${project.key} 的任务`, "核对项目与任务");
  if (task.status !== "open") throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "只给进行中的任务建合入请求");
  const target = project.default_branch;
  const branch = i.source_branch.replace(/^refs\/heads\//, "").trim();
  if (!branch || branch === target) throw new GixError("bad_input", `源分支不能是目标分支 ${target}`, `在自己的 worktree 里新建分支（任务包 package.forge.setup 给了命令），提交并推送后再 mr_open`);

  const ref = (await ctx.deps.db.query<{ mr_iid: number; task_id: string }>("select mr_iid, task_id from task_mr where project_id = $1 and source_branch = $2 order by updated_at desc limit 1", [project.id, branch])).rows[0];
  if (ref && ref.task_id !== task.id) throw new GixError("conflict", `分支 ${branch} 已经是另一个任务的合入请求 #${ref.mr_iid}`, "每个任务用自己的分支（<项目 key>/<issue 号>），换个分支名");
  if (ref) {
    const m = await forge.getMr(project.gitlab_path, ref.mr_iid);
    if (m)
      return {
        mr: githubMrView(project, m, task.code),
        created: false,
        commits: 0,
      };
  }

  const pageUrl = taskPageUrl({ publicUrl: ctx.deps.config.reviewBaseUrl ?? ctx.deps.config.publicUrl }, project.key, task);
  let mr: Awaited<ReturnType<typeof forge.createMr>>;
  try {
    mr = await forge.createMr(project.gitlab_path, {
      source_branch: branch,
      target_branch: target,
      title: i.title?.trim() || `${task.title}（${task.code}）`,
      description: i.description?.trim() || `关联 ${task.code}；GIX 任务页：${pageUrl}`,
    });
  } catch (e) {
    if (!(e instanceof PortError)) throw e;
    // GitHub 回 422 多半是分支没推上去、或和目标分支之间没有提交
    throw new GixError("port_error", `GitHub 没建成合入请求：${e.message}${/→ 422/.test(e.message) ? "（常见原因：分支还没推送到 origin，或它相对目标分支没有新提交）" : ""}`, "先 git push -u origin <分支>，确认有提交后再 mr_open；网络不通就稍后重试");
  }
  await runWrite(ctx.deps.db, ctx.actor, { action: "mr.open", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query(`insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha) values ($1,$2,$3,$4,$5)`, [project.id, mr.iid, task.id, branch, mr.sha.toLowerCase() || null]);
    w.emit({ action: "mr.open", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, mr_iid: mr.iid, source_branch: branch, target_branch: target, head_sha: mr.sha, forge: "github" } });
  });
  return { mr: githubMrView(project, mr, task.code), created: true, commits: 0 };
}

/** GitHub 的 PR → 本模块的合入请求视图（sync_state 对 GitHub 没有意义，记 remote） */
function githubMrView(project: Project, m: GlMr, taskCode: string): MrView {
  return {
    project: project.key,
    mr_iid: m.iid,
    title: m.title,
    state: m.state,
    source_branch: m.source_branch,
    target_branch: m.target_branch,
    head_sha: m.sha,
    web_url: m.web_url,
    task: taskRef(project.key, { code: taskCode }),
    merge_commit_sha: m.merge_commit_sha,
    merged_at: m.merged_at,
    merged_by: null,
    sync_state: "remote",
  };
}

export async function listLocalMrs(ctx: ToolCtx, i: { project: string; state?: "opened" | "merged" | "closed" }): Promise<MrView[]> {
  const { project, forge } = await localProject(ctx, i.project);
  const r = await ctx.deps.db.query<LocalMrRow>("select * from local_mr where project_id = $1 and ($2::text is null or state = $2) order by iid desc limit 200", [project.id, i.state ?? null]);
  return Promise.all(r.rows.map((m) => view(ctx, project, forge, m)));
}

export async function getLocalMr(ctx: ToolCtx, key: string, iid: number) {
  const { project, forge } = await localProject(ctx, key);
  const m = await forge.getMrRow(iid);
  if (!m) throw notFound(`本地合入请求 ${key}!${iid}`, "用 mr_list 看本地合入请求");
  return { project, forge, row: m, view: await view(ctx, project, forge, m) };
}

export interface MergeOutcome {
  mr: MrView;
  merge_sha: string;
  target_before: string;
  mode: "worktree_ff" | "ref_update";
  worktree: string | null;
  commits: number;
  advanced: Array<{ task: string; moved: string[] }>;
}

/**
 * 人点合入（LF-D4）：门判必须是这个合入请求最近一次、结果通过、判的头提交 = 分支现在的头提交，
 * 且是新规则下判的（Codex r3 F11：rules_version 为 null / 低于当前版本的旧绿灯没查流水线等新条件，不能直接合；与任务视图共用 isLegacyGate）
 */
export async function mergeLocalMr(ctx: ToolCtx, i: { project: string; mr_iid: number }): Promise<MergeOutcome> {
  const { project, forge, repo } = await localProject(ctx, i.project);
  // PA-D1：归档项目只读。放在动本机仓库之前——合入是先改 git 再记账，记账被兜底拒绝会留下「合了但 GIX 不知道」
  assertProjectActive(project);
  const db = ctx.deps.db;
  // 同一项目的合入串行：会话级 advisory lock（跨请求、跨服务进程都有效）
  const lockKey = `gix3:local-merge:${project.id}`;
  const client = await db.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext($1))", [lockKey]);
    const m = await forge.getMrRow(i.mr_iid);
    if (!m) throw notFound(`本地合入请求 ${project.key}!${i.mr_iid}`, "用 mr_list 看本地合入请求");
    if (m.state !== "opened") throw new GixError("bad_input", `!${m.iid} 已是「${m.state === "merged" ? "已合入" : "已关闭"}」`, "只能合入开着的合入请求");
    const tm = (await db.query<{ task_id: string; code: string; status: string }>("select m.task_id, t.code, t.status from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2", [project.id, m.iid])).rows[0];
    if (!tm) throw new GixError("mr_not_reported", `!${m.iid} 没登记到任务`, "先 round_report / mr_open 登记");
    if (["done", "dropped", "shelved"].includes(tm.status)) throw new GixError("task_closed", `${tm.code} 已是「${tm.status}」`, "已完成 / 不做 / 先放着的任务不能合入");
    const head = await forge.liveHead(m);
    const g = (
      await db.query<{ result: string; head_sha: string; created_at: string; missing: unknown; rules_version: number | null; merge_check: { target_branch: string; target_sha: string | null } | null }>(
        "select result, head_sha, created_at, missing, rules_version, merge_check from gate_decision where project_id = $1 and mr_iid = $2 order by created_at desc limit 1",
        [project.id, m.iid],
      )
    ).rows[0];
    if (!g) throw new GixError("gate_not_passed", `!${m.iid} 还没判过合入门`, `智能体先 gate_check（project: ${project.key}, mr_iid: ${m.iid}）`);
    if (isLegacyGate(g))
      throw new GixError("gate_not_passed", `!${m.iid} 最近一次门判是旧规则下判的（${LEGACY_GATE_NOTE}）`, `智能体重跑 gate_check（project: ${project.key}, mr_iid: ${m.iid}），新规则下门绿再合入`);
    if (g.result !== "pass") throw new GixError("gate_not_passed", `!${m.iid} 最近一次合入门是「还不能合」`, "看审阅页缺什么，智能体补齐后重跑 gate_check");
    if (g.head_sha.toLowerCase() !== head)
      throw new GixError("gate_not_passed", `门判通过的是 ${g.head_sha.slice(0, 8)}，分支 ${m.source_branch} 现在是 ${head.slice(0, 8)}（门绿后又有新提交）`, "重跑 gate_check 判新提交，门绿后再合入");

    // L-40：门判时记下的目标分支头不是现在的 → 目标分支前进了，那次「能干净合入」的结论过期
    const tgt = g.merge_check?.target_sha ? await forge.getBranchHead("", g.merge_check.target_branch) : null;
    if (g.merge_check?.target_sha && tgt && tgt !== g.merge_check.target_sha.toLowerCase())
      throw new GixError("gate_not_passed", `门判时 ${g.merge_check.target_branch} 在 ${g.merge_check.target_sha.slice(0, 8)}，现在是 ${tgt.slice(0, 8)}（目标分支前进了，门判过期）`, `智能体先把 ${g.merge_check.target_branch} 同步进 ${m.source_branch}，再重跑 gate_check，门绿后再合入`);
    const message = `Merge local MR !${m.iid}: ${m.title}\n\nGIX 本地托管合入（${taskRef(project.key, { code: tm.code })}，门通过 @ ${head.slice(0, 8)}）\nsource: ${m.source_branch}\ntarget: ${m.target_branch}`;
    const r = await ctx.deps.ports.gitLocal.mergeInto(repo, { sourceSha: head, targetBranch: m.target_branch, message });
    if (!r.ok) {
      const hint =
        r.reason === "conflict"
          ? `智能体在自己的 worktree 里把 ${m.target_branch} 合进 ${m.source_branch}（或 rebase）解决冲突，推新提交后重跑 gate_check，门绿再合入`
          : r.reason === "target_dirty"
            ? `先把 ${m.target_branch} 所在 worktree 的未提交改动提交或收起，再合入`
            : r.reason === "up_to_date"
              ? "分支内容已经在目标分支里了：人确认后关掉这个合入请求"
              : "目标分支被别的操作改了，重试一次";
      throw new GixError(r.reason === "conflict" ? "merge_conflict" : "conflict", r.message, hint, { files: r.files ?? [] });
    }

    const at = ctx.deps.now().toISOString();
    const row = await runWrite(db, ctx.actor, { action: "mr.merged", projectId: project.id, requestId: ctx.requestId }, async (w) => {
      const u = await w.tx.query<LocalMrRow>(
        `update local_mr set state = 'merged', head_sha = $3, merge_commit_sha = $4, merged_at = $5, merged_by = $6, commits = $7, updated_at = now(), sync_state = 'unsynced'
          where project_id = $1 and iid = $2 returning *`,
        [project.id, m.iid, head, r.merge_sha, at, actorText(ctx.actor), r.commits],
      );
      await w.tx.query("update task_mr set state = 'merged', head_sha = $3, merged_at = $4, updated_at = now() where project_id = $1 and mr_iid = $2", [project.id, m.iid, head, at]);
      await w.tx.query("insert into local_note(project_id, target, target_iid, body) values ($1, 'mr', $2, $3)", [
        project.id, m.iid, `已在本机仓库合入 ${m.target_branch}：合入提交 ${r.merge_sha.slice(0, 8)}（${r.mode === "worktree_ff" ? `在 ${r.worktree} 快进` : "改分支指针"}），合入人 ${actorText(ctx.actor)}`,
      ]);
      // 与对账发现 GitLab 合入同一个事件（统计、审阅页时间线都认它）
      w.emit({ action: "mr.merged", projectId: project.id, subjectType: "task", subjectId: tm.task_id, payload: { task_id: tm.task_id, mr_iid: m.iid, head_sha: head, merged_at: at, forge: "local", merge_sha: r.merge_sha, target_before: r.target_before, mode: r.mode } });
      return u.rows[0]!;
    });
    const advanced = await advanceMergedTasks(ctx.deps, project.id);
    // 融合 W4 G11：合入后让执行机判说明书过期（不等；同一合入只判一次）
    schedulePostMerge(ctx.deps, { projectId: project.id, mrIid: m.iid, taskId: tm.task_id, base: r.target_before, head: r.merge_sha });
    return { mr: await view(ctx, project, forge, row), merge_sha: r.merge_sha, target_before: r.target_before, mode: r.mode, worktree: r.worktree, commits: r.commits.length, advanced };
  } finally {
    await client.query("select pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => {});
    client.release();
  }
}
