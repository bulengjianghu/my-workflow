import type { Command } from "./types.ts";

/** gix3 project add <key> <gitlab_path> [--branch main] [--repo <本机仓库路径>] [--name 名字]；gix3 project list（W3-D11） */
export const project: Command = {
  name: "project",
  summary: "登记 / 列出项目：gix3 project add <key> <gitlab_path> [--branch main] [--repo 路径] [--forge gitlab|local] | gix3 project list",
  async run(args, { client, out }) {
    const [sub, ...rest] = args;
    const flag = (n: string) => {
      const i = rest.indexOf(`--${n}`);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    if (sub === "add") {
      const [key, gitlabPath] = rest;
      if (!key || !gitlabPath || key.startsWith("--") || gitlabPath.startsWith("--")) return out("用法：gix3 project add <key> <gitlab_path> [--branch main] [--repo <本机仓库路径>] [--name 名字] [--forge gitlab|local]"), 1;
      const env = await client.call("project_register", {
        key, gitlab_path: gitlabPath,
        ...(flag("branch") ? { default_branch: flag("branch") } : {}),
        ...(flag("repo") ? { local_repo_path: flag("repo") } : {}),
        ...(flag("name") ? { name: flag("name") } : {}),
        ...(flag("forge") ? { forge: flag("forge") } : {}),
      });
      if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
      const d = env.data as { key: string; gitlab_path: string; default_branch: string; local_repo_path: string | null; created: boolean; forge: string };
      out(`${d.created ? "已登记" : "已更新"} ${d.key} → ${d.gitlab_path}（${d.forge === "local" ? "本地托管，" : ""}默认分支 ${d.default_branch}${d.local_repo_path ? `，本机仓库 ${d.local_repo_path}` : "，没给本机仓库：在途对账不查未推送 / 可能过期"}）`);
      return 0;
    }
    if (sub === undefined || sub === "list") {
      const env = await client.call("project_list", {});
      if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
      const d = env.data as { projects: Array<{ key: string; gitlab_path: string; default_branch: string; local_repo_path: string | null; forge: string; local_forbidden: boolean }> };
      if (!d.projects.length) return out("还没有登记项目，先 gix3 project add <key> <gitlab_path>"), 0;
      // GitLab 项目保持原来的四列；本地托管 / 禁止本地的多一列
      for (const p of d.projects) out(`${p.key}\t${p.gitlab_path}\t${p.default_branch}\t${p.local_repo_path ?? "-"}${p.forge === "local" ? "\t本地托管" : p.local_forbidden ? "\t禁止本地托管" : ""}`);
      return 0;
    }
    return out("用法：gix3 project add <key> <gitlab_path> [...] | gix3 project list"), 1;
  },
};
