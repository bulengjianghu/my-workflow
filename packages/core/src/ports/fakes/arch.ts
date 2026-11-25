import type { ArchApplyRecord, ArchApplyRequest, ArchArchiveRequest, ArchDiffRecord, ArchDiffRequest, ArchPort, ArchStaleRecord, ArchStaleRequest, ArchSummaryRecord, ArchSummaryRequest, ArchTaskCommitsRecord, ArchTaskCommitsRequest } from "../arch.ts";

/** 假执行机调架构台：记下调用；stale 默认「没有过期」（count 0），测试可用 staleResult / applyResult 换结果。 */
export class FakeArch implements ArchPort {
  readonly applied: ArchApplyRequest[] = [];
  readonly staled: ArchStaleRequest[] = [];
  readonly diffed: ArchDiffRequest[] = [];
  readonly archived: ArchArchiveRequest[] = [];
  readonly taskCommitted: ArchTaskCommitsRequest[] = [];
  /** 65 号 C-1：默认描述分支上什么也没有；测试往 deskCommits 里放「描述分支上的提交」（message 全文） */
  deskCommits: Array<{ sha: string; message: string; at?: string }> = [];
  taskCommitsResult: ((req: ArchTaskCommitsRequest) => ArchTaskCommitsRecord | Promise<ArchTaskCommitsRecord>) | null = null;
  /** 57 号 C-2：默认每个文件给一份假 diff */
  diffResult: (req: ArchDiffRequest) => ArchDiffRecord | Promise<ArchDiffRecord> = (req) => ({
    files: req.files.map((f) => ({ path: f.path, diff: `--- a/${f.path}\n+++ b/${f.path}\n@@ -1 +1 @@\n-old\n+new\n`, error: null })),
    error: null,
  });
  /** C-8：默认归档成功 */
  archiveResult: (req: ArchArchiveRequest) => ArchApplyRecord | Promise<ArchApplyRecord> = (req) => ({
    commands: [`npm run arch -- sketch archive ${req.design} --project ${req.archProject}`],
    steps: [],
    repo: "fake-arch-desk",
    branch: "fusion/main",
    commit: "a".repeat(40),
    exit: 0,
    files: [`model/${req.archProject}/designs/${req.design}/design.yaml`],
    error: null,
  });
  staleResult: (req: ArchStaleRequest) => ArchStaleRecord | Promise<ArchStaleRecord> = (req) => ({
    step: { command: `arch stale --project ${req.archProject}`, exit_code: 0, timed_out: false, spawn_error: null, duration_ms: 1, stdout: "", stderr: "" },
    json: { schemaVersion: 1, kind: "arch.stale", project: req.archProject, base: req.base, head: req.head, count: 0, modules: [] },
    arch_desk_commit: null,
    env_error: null,
  });
  applyResult: (req: ArchApplyRequest) => ArchApplyRecord | Promise<ArchApplyRecord> = (req) => ({
    commands: req.after.map((c) => `npm run arch -- ${c} --project ${req.archProject}`),
    steps: [],
    repo: "fake-arch-desk",
    branch: "fusion/main",
    commit: "f".repeat(40),
    exit: 0,
    files: req.files.map((f) => `model/${req.archProject}/${f.path}`),
    error: null,
  });

  async apply(req: ArchApplyRequest): Promise<ArchApplyRecord> {
    this.applied.push(req);
    return this.applyResult(req);
  }
  async diff(req: ArchDiffRequest): Promise<ArchDiffRecord> {
    this.diffed.push(req);
    return this.diffResult(req);
  }
  async archive(req: ArchArchiveRequest): Promise<ArchApplyRecord> {
    this.archived.push(req);
    return this.archiveResult(req);
  }
  async taskCommits(req: ArchTaskCommitsRequest): Promise<ArchTaskCommitsRecord> {
    this.taskCommitted.push(req);
    if (this.taskCommitsResult) return this.taskCommitsResult(req);
    const want = `GIX-Task: ${req.task}`;
    const has = (m: string) => m.split("\n").some((l) => l.trim() === want);
    const of = (c: { sha: string; message: string; at?: string }) => ({ sha: c.sha, subject: c.message.split("\n")[0] ?? "", at: c.at ?? null, runner: /^\s*GIX-(Card|Design):/m.test(c.message) });
    if (!req.commits?.length) return { repo: "fake-arch-desk", branch: "fusion/main", commits: this.deskCommits.filter((c) => has(c.message)).map(of).reverse(), rejected: [], error: null };
    const commits = [];
    const rejected = [];
    for (const x of req.commits) {
      const c = this.deskCommits.find((d) => d.sha.startsWith(x));
      if (!c) rejected.push({ commit: x, why: "描述分支上没有这个提交" });
      else if (!has(c.message)) rejected.push({ commit: x, why: `提交说明里没有「${want}」这一行` });
      else commits.push(of(c));
    }
    return { repo: "fake-arch-desk", branch: "fusion/main", commits, rejected, error: null };
  }
  /** 第三轮 S2：默认「架构台没接」（图例只显示名字）；测试往 summaryResult 里放假数据 */
  readonly summarized: ArchSummaryRequest[] = [];
  summaryResult: (req: ArchSummaryRequest) => ArchSummaryRecord | Promise<ArchSummaryRecord> = () => ({ modules: [], error: "假架构台：没接" });
  async summary(req: ArchSummaryRequest): Promise<ArchSummaryRecord> {
    this.summarized.push(req);
    return this.summaryResult(req);
  }
  async stale(req: ArchStaleRequest): Promise<ArchStaleRecord> {
    this.staled.push(req);
    return this.staleResult(req);
  }
}
