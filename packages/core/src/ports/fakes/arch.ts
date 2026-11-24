import type { ArchApplyRecord, ArchApplyRequest, ArchPort, ArchStaleRecord, ArchStaleRequest } from "../arch.ts";

/** 假执行机调架构台：记下调用；stale 默认「没有过期」（count 0），测试可用 staleResult / applyResult 换结果。 */
export class FakeArch implements ArchPort {
  readonly applied: ArchApplyRequest[] = [];
  readonly staled: ArchStaleRequest[] = [];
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
  async stale(req: ArchStaleRequest): Promise<ArchStaleRecord> {
    this.staled.push(req);
    return this.staleResult(req);
  }
}
