import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeSnippet, type entities, type GixError, type Ports } from "@gix3/core";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { GitLocalCli } from "../src/adapters/git-local-cli.ts";

/** code_snippet 在真 git 仓库上：读主干提交里的对象，软链 / 目录 / 越界路径都拒（立项卡证据下钻） */

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } }).trim();

let env: TestEnv;
let repo: string;
let project: entities.Project;
let head: string;
beforeAll(async () => {
  env = await createTestEnv("code_snippet_git");
  (env.deps.ports as unknown as Ports).gitLocal = new GitLocalCli({ timeoutMs: 30_000 });
  repo = mkdtempSync(path.join(tmpdir(), "gix3-snippet-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  mkdirSync(path.join(repo, "src"));
  writeFileSync(path.join(repo, "src/a.ts"), Array.from({ length: 30 }, (_, k) => `const v${k + 1} = ${k + 1};`).join("\n") + "\n");
  symlinkSync("/etc/hosts", path.join(repo, "escape.ts"));
  symlinkSync("..", path.join(repo, "src/up"));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  head = git(repo, "rev-parse", "HEAD");
  // 工作区改了但没提交：片段只认主干提交
  writeFileSync(path.join(repo, "src/a.ts"), "dirty\n");
  project = { key: "snip", default_branch: "main", local_repo_path: repo } as entities.Project;
});
afterAll(() => env.cleanup());

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as GixError;
  }
  throw new Error("应当报错");
};

describe("code_snippet（真 git）", () => {
  it("读主干提交上的内容（不读工作区），标明提交", async () => {
    const s = await codeSnippet(env.deps, project, { path: "src/a.ts", line: 12, end: 13, context: 2 });
    expect(s).toMatchObject({ commit: head, ref: "main", from: 10, to: 15, total_lines: 30 });
    expect(s.lines.find((l) => l.n === 12)).toEqual({ n: 12, text: "const v12 = 12;", hit: true });
  });

  it("软链（指到仓库外）、穿过软链目录、目录、.. 都拒；不存在给 not_found", async () => {
    expect(await err(codeSnippet(env.deps, project, { path: "escape.ts", line: 1 }))).toMatchObject({ code: "bad_input", message: expect.stringContaining("符号链接") });
    expect((await err(codeSnippet(env.deps, project, { path: "src/up/src/a.ts", line: 1 }))).code).toBe("not_found");
    expect(await err(codeSnippet(env.deps, project, { path: "src", line: 1 }))).toMatchObject({ code: "bad_input", message: expect.stringContaining("目录") });
    expect((await err(codeSnippet(env.deps, project, { path: "../etc/hosts", line: 1 }))).code).toBe("bad_input");
    expect((await err(codeSnippet(env.deps, project, { path: path.join(repo, "src/a.ts"), line: 1 }))).code).toBe("bad_input");
    expect((await err(codeSnippet(env.deps, project, { path: "src/none.ts", line: 1 }))).code).toBe("not_found");
    // 缩写路径在真 git 上也按后缀唯一匹配
    expect(await codeSnippet(env.deps, project, { path: "a.ts", line: 1, context: 0 })).toMatchObject({ path: "src/a.ts", asked: "a.ts" });
  });
});
