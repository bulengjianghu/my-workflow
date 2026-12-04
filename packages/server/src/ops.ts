#!/usr/bin/env node
import { createPool, migrate, runWrite, upsertProject } from "@gix3/core";
import { archiveProject, unarchiveProject } from "@gix3/core";
import { loadConfig } from "./config.ts";

/**
 * 装机运维入口（deploy/gix3.sh 调；直接连库，不经 HTTP）：
 *   node src/ops.ts migrate                     跑迁移，打印 {applied, skipped}
 *   node src/ops.ts project <key> <路径> [--branch main] [--repo <本机仓库路径>] [--forge gitlab|local|github]   登记 / 更新项目
 *                                               路径：GitLab 如 lsst/lss/frontend/h5player；GitHub 是 owner/repo（GH-D1）
 *   node src/ops.ts projects [--all]            列已登记项目（默认不含已归档的）
 *   node src/ops.ts archive <key> | unarchive <key>   归档 / 恢复项目（PA-D1：只打标记不删数据）
 * 读 GIX3_HOME/config.yaml（databaseUrl、schema），GIX3_DATABASE_URL 可覆盖。
 */
const FORGES = ["gitlab", "local", "github"] as const;
const [cmd, ...args] = process.argv.slice(2);
const config = loadConfig(process.env);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main(): Promise<number> {
  if (cmd === "migrate") {
    const r = await migrate(config.databaseUrl, config.schema);
    console.log(JSON.stringify({ applied: r.applied, skipped: r.skipped.length, schema: config.schema }));
    return 0;
  }
  const db = createPool({ connectionString: config.databaseUrl, schema: config.schema === "public" ? undefined : config.schema });
  try {
    if (cmd === "project") {
      const [key, gitlabPath] = args;
      if (!key || !gitlabPath || key.startsWith("--")) {
        console.error("用法：ops.ts project <key> <路径> [--branch main] [--repo <本机仓库路径>] [--forge gitlab|local|github]");
        return 2;
      }
      const forge = flag("forge");
      if (forge && !(FORGES as readonly string[]).includes(forge)) {
        console.error(`--forge 只能是 ${FORGES.join(" | ")}，现在是「${forge}」`);
        return 2;
      }
      const p = await runWrite(db, { kind: "system", id: "deploy" }, { action: "project.upsert" }, (w) =>
        upsertProject(w, {
          key, gitlab_path: gitlabPath, default_branch: flag("branch") ?? "main", local_repo_path: flag("repo") ?? null,
          forge: (forge as (typeof FORGES)[number] | undefined) ?? undefined,
        }),
      );
      console.log(JSON.stringify({ key: p.key, gitlab_path: p.gitlab_path, default_branch: p.default_branch, local_repo_path: p.local_repo_path, forge: p.forge, local_forbidden: p.local_forbidden, archived_at: p.archived_at }));
      return 0;
    }
    if (cmd === "projects") {
      const r = await db.query(`select key, gitlab_path, default_branch, local_repo_path, forge, local_forbidden, archived_at from project${args.includes("--all") ? "" : " where archived_at is null"} order by created_at`);
      for (const row of r.rows) console.log(`${row.key}\t${row.gitlab_path}\t${row.default_branch}\t${row.local_repo_path ?? "-"}\t${row.forge}${row.local_forbidden ? "（禁止本地）" : ""}${row.archived_at ? "\t已归档" : ""}`);
      return 0;
    }
    if (cmd === "archive" || cmd === "unarchive") {
      const key = args[0];
      if (!key || key.startsWith("--")) {
        console.error(`用法：ops.ts ${cmd} <key>`);
        return 2;
      }
      const r = await runWrite(db, { kind: "system", id: "deploy" }, { action: `project.${cmd}`, allowArchived: true, quiet: true }, (w) => (cmd === "archive" ? archiveProject(w, key) : unarchiveProject(w, key)));
      console.log(JSON.stringify({ key: r.project.key, changed: r.changed, archived_at: r.project.archived_at, archived_by: r.project.archived_by }));
      return 0;
    }
    console.error("用法：ops.ts migrate | project <key> <路径> [--branch b] [--repo p] [--forge gitlab|local|github] | projects [--all] | archive <key> | unarchive <key>");
    return 2;
  } finally {
    await db.end();
  }
}

process.exit(await main());
