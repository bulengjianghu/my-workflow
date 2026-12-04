import type { Command } from "./types.ts";

const FORGES = ["gitlab", "local", "github"] as const;
const USAGE = "gix3 project add <key> <路径> [--branch main] [--repo <本机仓库路径>] [--name 名字] [--forge gitlab|local|github] | list [--all] | archive <key> [--reason …] | unarchive <key>";

type Row = { key: string; gitlab_path: string; default_branch: string; local_repo_path: string | null; forge: string; local_forbidden: boolean; archived_at?: string | null; archived_by?: string | null };

/** 托管端一列：只有不是默认的 GitLab 才写 */
const forgeCol = (p: Row) => (p.forge === "local" ? "\t本地托管" : p.forge === "github" ? "\tGitHub 托管" : p.local_forbidden ? "\t禁止本地托管" : "");

/**
 * gix3 project add <key> <路径> [--branch main] [--repo <本机仓库路径>] [--name 名字] [--forge gitlab|local|github]；
 * gix3 project list [--all]；gix3 project archive <key>；gix3 project unarchive <key>（W3-D11、GH-D1、PA-D1）
 * 路径：GitLab 如 lsst/lss/frontend/h5player；GitHub 是 owner/repo。
 */
export const project: Command = {
  name: "project",
  summary: "登记 / 列出 / 归档项目：" + USAGE,
  async run(args, { client, out }) {
    const [sub, ...rest] = args;
    const flag = (n: string) => {
      const i = rest.indexOf(`--${n}`);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    if (sub === "add") {
      const [key, gitlabPath] = rest;
      if (!key || !gitlabPath || key.startsWith("--") || gitlabPath.startsWith("--")) return out("用法：" + USAGE), 1;
      const forge = flag("forge");
      if (forge && !(FORGES as readonly string[]).includes(forge)) return out(`--forge 只能是 gitlab | local | github，现在是「${forge}」`), 1;
      const env = await client.call("project_register", {
        key, gitlab_path: gitlabPath,
        ...(flag("branch") ? { default_branch: flag("branch") } : {}),
        ...(flag("repo") ? { local_repo_path: flag("repo") } : {}),
        ...(flag("name") ? { name: flag("name") } : {}),
        ...(forge ? { forge } : {}),
      });
      if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
      const d = env.data as Row & { created: boolean };
      const forgeNote = d.forge === "local" ? "本地托管，" : d.forge === "github" ? "GitHub 托管，" : "";
      // 本地托管靠本机仓库合入、GitHub 托管靠它替跑和交叉审核；GitLab 项目缺它是在途对账查不了
      const repoNote = d.local_repo_path ? `，本机仓库 ${d.local_repo_path}` : d.forge === "github" ? "，没给本机仓库：执行机替跑、交叉审核用不上，取证只剩人工和真机" : "，没给本机仓库：在途对账不查未推送 / 可能过期";
      out(`${d.created ? "已登记" : "已更新"} ${d.key} → ${d.gitlab_path}（${forgeNote}默认分支 ${d.default_branch}${repoNote}）`);
      return 0;
    }
    if (sub === undefined || sub === "list") {
      const env = await client.call("project_list", rest.includes("--all") ? { include_archived: true } : {});
      if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
      const d = env.data as { projects: Row[] };
      if (!d.projects.length) return out(rest.includes("--all") ? "还没有登记项目" : "没有未归档的项目（gix3 project list --all 连归档的一起看）"), 0;
      // GitLab 项目保持原来的四列；本地托管 / GitHub 托管 / 禁止本地的多一列；--all 时归档的再标一行
      for (const p of d.projects) out(`${p.key}\t${p.gitlab_path}\t${p.default_branch}\t${p.local_repo_path ?? "-"}${forgeCol(p)}${p.archived_at ? "\t已归档" : ""}`);
      return 0;
    }
    if (sub === "archive" || sub === "unarchive") {
      const key = rest[0];
      if (!key || key.startsWith("--")) return out(`用法：gix3 project ${sub} <key>${sub === "archive" ? " [--reason …]" : ""}`), 1;
      const env = await client.call(sub === "archive" ? "project_archive" : "project_unarchive", { project: key, ...(sub === "archive" && flag("reason") ? { reason: flag("reason") } : {}) });
      if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
      const d = env.data as Row & { changed: boolean };
      if (!d.changed) return out(`${d.key} ${sub === "archive" ? "本来就是归档状态" : "没有归档"}`), 0;
      out(sub === "archive" ? `${d.key} 已归档（${d.archived_at}，${d.archived_by}）。列表和对账不再管它，写操作会报 project_archived；历史照常查。恢复：gix3 project unarchive ${d.key}` : `${d.key} 已恢复，回到项目列表和流程`);
      return 0;
    }
    return out("用法：" + USAGE), 1;
  },
};
