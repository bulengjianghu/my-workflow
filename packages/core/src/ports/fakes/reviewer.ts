import { DEFAULT_REVIEWER_OPTIONS, type ReviewerOptions, type ReviewerPort, type ReviewerRecord, type ReviewerRequest } from "../reviewer.ts";

/**
 * 假审核者：不起进程。`script(fn)` 决定这次审核做什么（可在里面经工具记意见，模拟审核者经 MCP 落账）、返回什么。
 * 默认：没有意见、退出码 0。
 */
export class FakeReviewer implements ReviewerPort {
  readonly calls: ReviewerRequest[] = [];
  private fn: (req: ReviewerRequest) => Promise<Partial<ReviewerRecord>> | Partial<ReviewerRecord> = () => ({ output: "没有阻塞问题" });

  /** gix#10016：假的本机可选项（测试可改） */
  opts: ReviewerOptions = { ...DEFAULT_REVIEWER_OPTIONS, glm: { models: ["glm-5.3"], efforts: [], default_model: "glm-5.3" } };
  options(): ReviewerOptions {
    return this.opts;
  }

  script(fn: (req: ReviewerRequest) => Promise<Partial<ReviewerRecord>> | Partial<ReviewerRecord>): this {
    this.fn = fn;
    return this;
  }

  async review(req: ReviewerRequest): Promise<ReviewerRecord> {
    this.calls.push(req);
    const at = new Date().toISOString();
    const r = await this.fn(req);
    return {
      started_at: at,
      finished_at: new Date().toISOString(),
      command: [req.reviewer, "(fake)"],
      exit_code: 0,
      timed_out: false,
      output: "",
      stdout: "",
      stderr: "",
      worktree: { path: "", created: false, removed: true },
      env_error: null,
      ...r,
    };
  }
}
