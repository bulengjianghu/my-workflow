import type { EvidenceOutcome } from "../../domain/enums.ts";
import type { RunnerRecord, RunnerStep } from "../../ports/runner.ts";

/**
 * 本机 runner 判定（决策 R-D5），只看退出码与前提：
 * - 前提不满足（端口报 env_error：仓库 / 提交 / worktree / 软链 / shell_init / 缺命令 / 缺环境变量 / 缺文件）→ 环境异常；
 * - setup 失败或超时 → 环境异常（命令还没开始跑）；
 * - command 进程没起来、退出码 126 / 127（不可执行 / 命令不存在）→ 环境异常；
 * - command 超时 → 未通过（命令已经在跑，没在时限内结束）；
 * - command 退出码非 0 → 未通过；全部 0 → 通过。
 * junit 等结构化输出只作展示，不参与判定。
 */
export interface RunnerJudge {
  outcome: EvidenceOutcome;
  reason: string;
  /** 决定结果的那一步（没有为 null） */
  step: RunnerStep | null;
}

const tail = (s: string, n = 300) => {
  const t = s.trim();
  return t.length > n ? `…${t.slice(-n)}` : t;
};

/** R-D10：调度等级不是正常（同终端）时在原因后面注明，时间敏感的结果要打折看；不改结果 */
export function schedNote(rec: Pick<RunnerRecord, "env">): string {
  const c = rec.env.sched_class;
  if (!c || c === "normal") return "";
  return `（runner 调度等级 ${c}，PRI ${rec.env.sched_pri ?? "?"}：时间敏感的用例可能因此变慢 / 抖动）`;
}

export function judgeRunner(rec: RunnerRecord): RunnerJudge {
  const j = judgeRunner0(rec);
  const note = schedNote(rec);
  return note ? { ...j, reason: `${j.reason}${note}` } : j;
}

function judgeRunner0(rec: RunnerRecord): RunnerJudge {
  if (rec.env_error) return { outcome: "env_error", reason: `前提不满足：${rec.env_error}`, step: null };
  const setupBad = rec.steps.find((s) => s.phase === "setup" && (s.spawn_error || s.timed_out || s.exit_code !== 0));
  if (setupBad)
    return {
      outcome: "env_error",
      reason: setupBad.spawn_error
        ? `准备步骤没起来：${setupBad.spawn_error}`
        : setupBad.timed_out
          ? `准备步骤超时（${Math.round(setupBad.duration_ms / 1000)} 秒）：${setupBad.command}`
          : `准备步骤退出码 ${setupBad.exit_code}：${setupBad.command}${setupBad.stderr ? `（${tail(setupBad.stderr, 200)}）` : ""}`,
      step: setupBad,
    };
  const runs = rec.steps.filter((s) => s.phase === "run");
  if (!runs.length) return { outcome: "incomplete", reason: "没有跑任何命令", step: null };
  for (const s of runs) {
    if (s.spawn_error) return { outcome: "env_error", reason: `命令没起来：${s.spawn_error}`, step: s };
    if (s.timed_out) return { outcome: "fail", reason: `命令超时未结束（${Math.round(s.duration_ms / 1000)} 秒）：${s.command}`, step: s };
    if (s.exit_code === 126 || s.exit_code === 127)
      return { outcome: "env_error", reason: `命令不存在或不可执行（退出码 ${s.exit_code}）：${s.command}${s.stderr ? `（${tail(s.stderr, 200)}）` : ""}`, step: s };
    if (s.exit_code !== 0) return { outcome: "fail", reason: `退出码 ${s.exit_code ?? `信号 ${s.signal}`}：${s.command}`, step: s };
  }
  return { outcome: "pass", reason: `${runs.length} 条命令退出码都是 0`, step: runs[runs.length - 1]! };
}
