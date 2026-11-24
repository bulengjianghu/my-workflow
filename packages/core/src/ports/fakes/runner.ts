import type { RunnerPort, RunnerRecord, RunnerRequest, RunnerStep } from "../runner.ts";

/** 每条命令的假结果 */
export interface FakeStepOutcome {
  exit_code?: number | null;
  timed_out?: boolean;
  spawn_error?: string | null;
  stdout?: string;
  stderr?: string;
}

/**
 * 内存假 runner：不碰磁盘、不起进程。`script(fn)` 决定每条命令的结果（默认退出码 0）；`envError` 模拟前提不满足；
 * `calls` 记每次请求（测试核对传进去的命令只来自检查项）。
 */
export class FakeRunner implements RunnerPort {
  readonly calls: RunnerRequest[] = [];
  private fn: (cmd: string, phase: "setup" | "run", req: RunnerRequest) => FakeStepOutcome = () => ({ exit_code: 0 });
  private envError: string | null = null;
  /** 让 run 卡住直到 release()（测「在跑」状态） */
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;
  testFileSha: Record<string, string> = {};
  junitXml: string | null = null;
  tapContent: string | null = null;
  /** 融合 W2 G7：spec.sketch_check 指的文件内容（arch sketch-check --json 的输出） */
  sketchCheckContent: string | null = null;
  /** 融合 W1 收尾 G-8：目标分支解析出的提交（null = 本机仓库里解析不到） */
  targetSha: string | null = null;
  /** 融合 W1 收尾 G-6：requires.env 变量 → 检出提交 */
  envRefs: Record<string, string> = {};

  script(fn: (cmd: string, phase: "setup" | "run", req: RunnerRequest) => FakeStepOutcome): this {
    this.fn = fn;
    return this;
  }
  failEnv(reason: string | null): this {
    this.envError = reason;
    return this;
  }
  hold(): this {
    this.gate = new Promise((r) => (this.open = r));
    return this;
  }
  release(): void {
    this.open?.();
    this.gate = null;
  }
  reset(): void {
    this.calls.length = 0;
    this.fn = () => ({ exit_code: 0 });
    this.envError = null;
    this.testFileSha = {};
    this.junitXml = null;
    this.tapContent = null;
    this.sketchCheckContent = null;
    this.targetSha = null;
    this.envRefs = {};
    this.release();
  }

  async run(req: RunnerRequest): Promise<RunnerRecord> {
    this.calls.push(req);
    if (this.gate) await this.gate;
    const t = new Date().toISOString();
    const rec: RunnerRecord = {
      commit: req.commit,
      started_at: t,
      finished_at: t,
      fetch: { needed: false, ok: true, detail: null },
      worktree: { path: `${req.workRoot}/${req.runId}`, created: !this.envError, head: this.envError ? null : req.commit, clean_before: this.envError ? null : true, dirty_after: [], removed: true },
      linked: [],
      env: { node: "v22.18.0", git: "git version 2.45.0", os: "fake" },
      steps: [],
      test_files: [...new Set([...(req.spec.test_files ?? []), ...req.testFiles])].sort().map((p) => ({ path: p, sha256: this.testFileSha[p] ?? null })),
      junit: req.spec.junit ? { path: req.spec.junit, xml: this.junitXml, truncated: false } : null,
      tap: req.spec.tap ? { path: req.spec.tap, content: this.tapContent, truncated: false } : null,
      sketch_check: req.spec.sketch_check ? { path: req.spec.sketch_check, content: this.sketchCheckContent, truncated: false } : null,
      target: req.targetRef ? { ref: req.targetRef, sha: this.targetSha } : null,
      env_refs: Object.fromEntries((req.spec.requires?.env ?? []).filter((k) => k in this.envRefs).map((k) => [k, this.envRefs[k]!])),
      env_error: this.envError,
    };
    if (this.envError) return rec;
    const step = (phase: "setup" | "run", command: string): RunnerStep => {
      const o = this.fn(command, phase, req);
      return {
        phase,
        command,
        exit_code: o.timed_out || o.spawn_error ? (o.exit_code ?? null) : (o.exit_code ?? 0),
        signal: o.timed_out ? "SIGKILL" : null,
        timed_out: !!o.timed_out,
        spawn_error: o.spawn_error ?? null,
        started_at: t,
        finished_at: t,
        duration_ms: 1,
        stdout: o.stdout ?? "",
        stderr: o.stderr ?? "",
        stdout_truncated: false,
        stderr_truncated: false,
      };
    };
    const ok = (s: RunnerStep) => s.exit_code === 0 && !s.timed_out && !s.spawn_error;
    for (const c of req.spec.setup ?? []) {
      const s = step("setup", c);
      rec.steps.push(s);
      if (!ok(s)) return rec;
    }
    for (const c of req.spec.commands) {
      const s = step("run", c);
      rec.steps.push(s);
      if (!ok(s)) break;
    }
    return rec;
  }
}
