import type { FastifyInstance } from "fastify";
import { entities, LocalForge, type ServiceDeps } from "@gix3/core";

/**
 * 本地托管的 issue / 合入请求页面（决策 LF-D7）：地址形状照 GitLab（/local/<项目>/-/issues/<iid>、/-/merge_requests/<iid>[/diffs]），
 * 界面里「从 issue 地址推合入请求地址」的逻辑不用改。只读、免令牌（服务只监听 127.0.0.1，同图解托管）。
 */

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const shell = (title: string, body: string) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}body{font:14px/1.6 -apple-system,"PingFang SC",sans-serif;max-width:920px;margin:24px auto;padding:0 16px}
.tag{display:inline-block;padding:0 8px;border-radius:10px;background:#8882;font-size:12px}.mono{font-family:ui-monospace,Menlo,monospace}
pre{white-space:pre-wrap;background:#8881;padding:12px;border-radius:6px}table{border-collapse:collapse}td{padding:2px 12px 2px 0;vertical-align:top}
.note{border-left:3px solid #8886;padding:4px 12px;margin:12px 0}.muted{opacity:.7}</style></head><body>${body}
<p class="muted">GIX 本地托管：这些数据存在本机 GIX 库里，还没同步到 GitLab。</p></body></html>`;

export function registerLocalForgeRoutes(app: FastifyInstance, deps: ServiceDeps): void {
  const projectOf = async (key: string) => {
    const r = await deps.db.query("select * from project where key = $1", [key]);
    if (!r.rows[0]) return null;
    const p = entities.Project.parse(r.rows[0]);
    return p.forge === "local" ? p : null;
  };
  const page = (reply: { code(c: number): { type(t: string): { send(b: string): unknown } } }, code: number, title: string, body: string) =>
    reply.code(code).type("text/html; charset=utf-8").send(shell(title, body));
  const notes = async (projectId: string, target: "issue" | "mr", iid: number) =>
    (await deps.db.query<{ body: string; updated_at: string }>("select body, updated_at from local_note where project_id = $1 and target = $2 and target_iid = $3 order by id", [projectId, target, iid])).rows
      .map((n) => `<div class="note"><div class="muted">${esc(n.updated_at)}</div><pre>${esc(n.body)}</pre></div>`)
      .join("");

  app.get<{ Params: { project: string; iid: string } }>("/local/:project/-/issues/:iid", async (req, reply) => {
    const p = await projectOf(req.params.project);
    if (!p) return page(reply, 404, "没有这个本地托管项目", "<p>没有这个本地托管项目</p>");
    const i = (await deps.db.query("select * from local_issue where project_id = $1 and iid = $2", [p.id, Number(req.params.iid)])).rows[0];
    if (!i) return page(reply, 404, "没有这个 issue", `<p>${esc(p.key)} 没有本地 issue #${esc(req.params.iid)}</p>`);
    const base = (deps.config.reviewBaseUrl ?? deps.config.publicUrl).replace(/\/$/, "");
    return page(
      reply,
      200,
      `${p.key}#${i.iid} ${i.title}`,
      `<h1>${esc(p.key)}#${i.iid} ${esc(i.title)}</h1><p><span class="tag">${i.state === "opened" ? "开着" : "已关闭"}</span> <span class="tag">${esc((i.labels as string[]).join(" · "))}</span> <span class="tag">${i.sync_state === "synced" ? `已同步 GitLab #${esc(i.remote_iid)}` : "未同步"}</span></p>
<p><a href="${esc(`${base}/ui/#/tasks/${p.key}-${i.iid}`)}">GIX 任务页</a></p><pre>${esc(i.description)}</pre><h3>评论</h3>${await notes(p.id, "issue", i.iid)}`,
    );
  });

  const mrPage = async (key: string, iidS: string, diffs: boolean) => {
    const p = await projectOf(key);
    if (!p) return { code: 404, title: "没有这个本地托管项目", body: "<p>没有这个本地托管项目</p>" };
    const forge = new LocalForge(deps, p);
    const m = await forge.getMrRow(Number(iidS));
    if (!m) return { code: 404, title: "没有这个合入请求", body: `<p>${esc(p.key)} 没有本地合入请求 !${esc(iidS)}</p>` };
    const head = await forge.liveHead(m).catch(() => m.head_sha);
    const files = await forge.getMrChanges(p.gitlab_path, m.iid).catch((e: Error) => e);
    const stat = await forge.getMrDiffStat(p.gitlab_path, m.iid).catch(() => null);
    const t = (await deps.db.query("select t.code, t.issue_iid from task_mr x join task t on t.id = x.task_id where x.project_id = $1 and x.mr_iid = $2", [p.id, m.iid])).rows[0];
    const st = (await deps.db.query("select state, description, updated_at from local_commit_status where project_id = $1 and sha = $2 and name = 'gix/gate'", [p.id, head])).rows[0];
    const base = (deps.config.reviewBaseUrl ?? deps.config.publicUrl).replace(/\/$/, "");
    const fileList = files === null ? "<p>—</p>" : files instanceof Error ? `<p>取不到改动文件：${esc(files.message)}</p>` : `<ul class="mono">${files.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`;
    const body = `<h1>${esc(p.key)} !${m.iid} ${esc(m.title)}</h1>
<p><span class="tag">${m.state === "opened" ? "开着" : m.state === "merged" ? "已合入" : "已关闭"}</span> <span class="tag">${m.sync_state === "synced" ? "已同步" : "未同步"}</span></p>
<table><tr><td>分支</td><td class="mono">${esc(m.source_branch)} → ${esc(m.target_branch)}</td></tr>
<tr><td>头提交</td><td class="mono">${esc(head)}</td></tr>
${m.merge_commit_sha ? `<tr><td>合入提交</td><td class="mono">${esc(m.merge_commit_sha)}（${esc(m.merged_at)}，${esc(m.merged_by)}）</td></tr>` : ""}
<tr><td>任务</td><td>${t ? `<a href="${esc(`${base}/ui/#/tasks/${p.key}-${t.issue_iid ?? t.code}`)}">${esc(p.key)}${esc(t.code)}</a>` : "—"}</td></tr>
<tr><td>合入门</td><td>${st ? `${esc(st.state)} · ${esc(st.description)}` : "还没判"}</td></tr>
<tr><td>改动</td><td>${stat ? `${stat.files} 个文件，${stat.lines ?? "—"} 行` : "—"}</td></tr></table>
${m.state === "opened" ? `<p>合入：门绿后人在任务审阅页点合入，或运行 <span class="mono">gix3 mr merge ${esc(p.key)} ${m.iid}</span>。看完整改动：<span class="mono">git -C ${esc(p.local_repo_path)} diff ${esc(m.target_branch)}...${esc(m.source_branch)}</span></p>` : ""}
<h3>改动文件</h3>${fileList}${diffs ? "" : `<h3>备注</h3>${await notes(p.id, "mr", m.iid)}`}`;
    return { code: 200, title: `${p.key} !${m.iid}`, body };
  };
  app.get<{ Params: { project: string; iid: string } }>("/local/:project/-/merge_requests/:iid", async (req, reply) => {
    const r = await mrPage(req.params.project, req.params.iid, false);
    return page(reply, r.code, r.title, r.body);
  });
  app.get<{ Params: { project: string; iid: string } }>("/local/:project/-/merge_requests/:iid/diffs", async (req, reply) => {
    const r = await mrPage(req.params.project, req.params.iid, true);
    return page(reply, r.code, r.title, r.body);
  });
}
