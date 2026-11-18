import path from "node:path";
import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Project } from "../../domain/entities.ts";
import { PortError } from "../../ports/index.ts";
import { GixError } from "../../tools/result.ts";

/**
 * 代码片段（立项卡证据下钻）：从项目登记的本机仓库（project.local_repo_path）当前主干上取几行代码，只读。
 * - 读的是 git 对象（git show <提交>:<路径>），不读工作区文件，不会跟着软链读到仓库外；
 * - 路径只认仓库内相对路径：拒绝绝对路径、`..`、反斜杠、空字节；树条目是符号链接 / 目录 / 子模块也拒；
 * - 出处里写的缩写路径（lead/index.ts）在主干上按后缀找，唯一命中才用，多个命中报 bad_input；
 * - 一次最多 SNIPPET_MAX_LINES 行（含上下文）；文件不存在、仓库没登记都返回清楚的错误。
 */

export const SNIPPET_MAX_LINES = 200;
export const SNIPPET_CONTEXT = 4;
const MAX_BYTES = 2 * 1024 * 1024;

export const CodeSnippetInput = z.object({
  project: z.string().optional().describe("项目 key；只登记一个项目时可省"),
  path: z.string().min(1).describe("仓库内相对路径，如 packages/core/src/modules/lead/index.ts"),
  line: z.coerce.number().int().positive().describe("起始行（1 起）"),
  end: z.coerce.number().int().positive().optional().describe("结束行（含）；不给 = 只看 line 一行"),
  context: z.coerce.number().int().min(0).max(20).optional().describe(`上下各多带几行，默认 ${SNIPPET_CONTEXT}`),
});
export type CodeSnippetInput = z.infer<typeof CodeSnippetInput>;

export interface CodeSnippet {
  project: string;
  path: string;
  /** 请求里写的路径（缩写路径按后缀唯一匹配后 path 是完整路径） */
  asked: string;
  ref: string;
  commit: string;
  /** 命中区间 */
  start: number;
  end: number;
  /** 实际返回的区间（含上下文，截在文件内） */
  from: number;
  to: number;
  total_lines: number;
  lines: Array<{ n: number; text: string; hit: boolean }>;
}

/** 仓库内相对路径规整：不合法抛 bad_input */
export function safeRepoPath(p: string): string {
  const bad = (why: string) => new GixError("bad_input", `路径不能用：${why}（${p}）`, "给仓库内的相对路径，如 src/a/b.ts；不能是绝对路径、不能带 ..");
  if (p.includes("\0")) throw bad("含空字节");
  if (p.includes("\\")) throw bad("含反斜杠");
  if (path.posix.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith("~")) throw bad("是绝对路径");
  const segs = p.split("/");
  if (segs.some((s) => s === "..")) throw bad("带 ..，会跑到仓库外");
  const norm = path.posix.normalize(p).replace(/^(\.\/)+/, "");
  if (!norm || norm === "." || norm.endsWith("/")) throw bad("不是文件路径");
  return norm;
}

export async function codeSnippet(deps: ServiceDeps, project: Project, i: CodeSnippetInput): Promise<CodeSnippet> {
  const asked = safeRepoPath(i.path);
  const start = i.line;
  const end = i.end ?? i.line;
  if (end < start) throw new GixError("bad_input", `行号区间不对：${start}-${end}`, "结束行要不小于起始行");
  const ctxN = i.context ?? SNIPPET_CONTEXT;
  if (end - start + 1 + ctxN * 2 > SNIPPET_MAX_LINES)
    throw new GixError("bad_input", `一次最多看 ${SNIPPET_MAX_LINES} 行（含上下文），这次要 ${end - start + 1 + ctxN * 2} 行`, "缩小行号区间，或去仓库里看整个文件");
  const repo = project.local_repo_path;
  if (!repo) throw new GixError("not_found", `项目 ${project.key} 没登记本机仓库`, "代码片段从本机仓库读：在项目登记里填 local_repo_path；或去 GitLab 看");
  const git = deps.ports.gitLocal;
  const wrap = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof PortError) throw new GixError("port_error", `读本机仓库失败：${e.message}`, `确认 ${repo} 还在、是 git 仓库`);
      throw e;
    }
  };
  const branch = project.default_branch || "main";
  let ref = branch;
  let commit = await wrap(git.revParse(repo, branch));
  if (!commit) {
    ref = "HEAD";
    commit = await wrap(git.revParse(repo, "HEAD"));
  }
  if (!commit) throw new GixError("not_found", `本机仓库 ${repo} 上找不到主干 ${branch}`, "确认本机仓库登记对了、主干分支名对了");
  let file = asked;
  let mode = await wrap(git.entryMode(repo, commit, file));
  if (!mode) {
    // 出处里常写缩写路径（如 lead/index.ts:32）：按后缀在主干上找，唯一命中就用它
    const hits = (await wrap(git.listFiles(repo, commit))).filter((f) => f.endsWith(`/${asked}`));
    if (hits.length > 1)
      throw new GixError("bad_input", `${asked} 能对上 ${hits.length} 个文件：${hits.slice(0, 5).join("、")}${hits.length > 5 ? " 等" : ""}`, "出处里写仓库内的完整相对路径");
    if (!hits[0]) throw new GixError("not_found", `${branch}（${commit.slice(0, 8)}）上没有文件 ${asked}`, "文件可能改名或删了；核对路径，或去仓库里搜");
    file = hits[0];
    mode = await wrap(git.entryMode(repo, commit, file));
    if (!mode) throw new GixError("not_found", `${branch}（${commit.slice(0, 8)}）上没有文件 ${file}`, "核对路径");
  }
  if (mode === "120000") throw new GixError("bad_input", `${file} 是符号链接，不跟着读`, "给链接指向的真实文件路径");
  if (mode === "040000" || mode === "160000") throw new GixError("bad_input", `${file} 是${mode === "040000" ? "目录" : "子模块"}，不是文件`, "给具体文件路径");
  const buf = await wrap(git.fileAt(repo, commit, file));
  if (!buf) throw new GixError("not_found", `${branch}（${commit.slice(0, 8)}）上没有文件 ${file}`, "核对路径");
  if (buf.byteLength > MAX_BYTES) throw new GixError("bad_input", `${file} 太大（${buf.byteLength} 字节）`, "去仓库里看");
  if (buf.subarray(0, 8000).includes(0)) throw new GixError("bad_input", `${file} 是二进制文件`, "只能看文本文件");
  const all = new TextDecoder().decode(buf).split("\n");
  if (all.length > 1 && all[all.length - 1] === "") all.pop();
  if (start > all.length) throw new GixError("bad_input", `${file} 只有 ${all.length} 行，没有第 ${start} 行`, "行号可能过时了：代码改过，核对一下");
  const to = Math.min(all.length, end + ctxN);
  const from = Math.max(1, start - ctxN);
  const lines = [];
  for (let n = from; n <= to; n++) lines.push({ n, text: all[n - 1]!, hit: n >= start && n <= Math.min(end, all.length) });
  return { project: project.key, path: file, asked, ref, commit, start, end: Math.min(end, all.length), from, to, total_lines: all.length, lines };
}
