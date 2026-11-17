#!/usr/bin/env node
import { createPool, migrate, runWrite, upsertProject } from "@gix3/core";
import { loadConfig } from "./config.ts";

/**
 * 装机运维入口（deploy/gix3.sh 调；直接连库，不经 HTTP）：
 *   node src/ops.ts migrate                     跑迁移，打印 {applied, skipped}
 *   node src/ops.ts project <key> <gitlab_path> [--branch main] [--repo <本机仓库路径>] [--forge gitlab|local]   登记 / 更新项目
 *   node src/ops.ts projects                    列已登记项目
 * 读 GIX3_HOME/config.yaml（databaseUrl、schema），GIX3_DATABASE_URL 可覆盖。
 */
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
        console.error("用法：ops.ts project <key> <gitlab_path> [--branch main] [--repo <本机仓库路径>]");
        return 2;
      }
      const p = await runWrite(db, { kind: "system", id: "deploy" }, { action: "project.upsert" }, (w) =>
        upsertProject(w, {
          key, gitlab_path: gitlabPath, default_branch: flag("branch") ?? "main", local_repo_path: flag("repo") ?? null,
          forge: (flag("forge") as "gitlab" | "local" | undefined) ?? undefined,
        }),
      );
      console.log(JSON.stringify({ key: p.key, gitlab_path: p.gitlab_path, default_branch: p.default_branch, local_repo_path: p.local_repo_path, forge: p.forge, local_forbidden: p.local_forbidden }));
      return 0;
    }
    if (cmd === "projects") {
      const r = await db.query("select key, gitlab_path, default_branch, local_repo_path, forge, local_forbidden from project order by created_at");
      for (const row of r.rows) console.log(`${row.key}\t${row.gitlab_path}\t${row.default_branch}\t${row.local_repo_path ?? "-"}\t${row.forge}${row.local_forbidden ? "（禁止本地）" : ""}`);
      return 0;
    }
    console.error("用法：ops.ts migrate | project <key> <gitlab_path> [--branch b] [--repo p] | projects");
    return 2;
  } finally {
    await db.end();
  }
}

process.exit(await main());
