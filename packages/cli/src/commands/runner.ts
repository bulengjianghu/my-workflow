import type { Command } from "./types.ts";

/**
 * gix3 runner：副作用常驻授权（精简改造 B3），只给人。
 *   gix3 runner allow <项目> --effect 出声 [--task '#104' [--check C5]] --reason "…"
 *   gix3 runner list <项目> [--all]            （也认 gix3 runner allow list <项目>）
 *   gix3 runner revoke <RG-…> [--reason "…"]
 * 授权后智能体调 check_run 遇到被全部覆盖的副作用直接跑（consent.via = standing），不再出发问卡。
 */
const USAGE = [
  "用法：gix3 runner allow <项目> --effect <副作用> [--task '#104' [--check C5]] --reason \"…\"",
  "      gix3 runner list <项目> [--all]",
  "      gix3 runner revoke <RG-…> [--reason \"…\"]",
].join("\n");

const FLAGS = ["--effect", "--task", "--check", "--reason"];
/** 取参数值：没出现 → undefined；出现了但没给值（在末尾、后面紧跟另一个 --参数、或是空串）→ MISSING，调用方报错，不当成没给（否则授权范围会静默扩大） */
const MISSING = Symbol("missing");
const opt = (args: string[], k: string): string | undefined | typeof MISSING => {
  const i = args.indexOf(k);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") || !v.trim() ? MISSING : v;
};

interface Grant {
  grant: string;
  task: string | null;
  check: string | null;
  effect: string;
  reason: string;
  granted_by: string;
  created_at: string;
  revoked_at: string | null;
  check_exists?: boolean | null;
}

const scope = (g: Grant) => (g.task ? `${g.task}${g.check ? ` ${g.check}` : ""}` : "全项目");
const line = (g: Grant) => `${g.grant}\t${scope(g)}\t「${g.effect}」\t${g.granted_by} ${g.created_at.slice(0, 16)}\t${g.reason}${g.revoked_at ? `\t已撤销 ${g.revoked_at.slice(0, 16)}` : ""}`;

export const runner: Command = {
  name: "runner",
  summary: "副作用常驻授权：gix3 runner allow <项目> --effect 出声 [--task '#104' --check C5] --reason \"…\" | list <项目> [--all] | revoke <RG-…>",
  async run(args, { client, out }) {
    let pos = args.filter((x, i) => !x.startsWith("--") && !FLAGS.includes(args[i - 1] ?? ""));
    if (pos[0] === "allow" && pos[1] === "list") pos = ["list", ...pos.slice(2)];
    const [sub, target] = pos;
    if (!target || !["allow", "list", "revoke"].includes(sub ?? "")) return out(USAGE), 1;
    const fail = (env: { code?: string; message?: string; hint?: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    if (sub === "list") {
      const env = await client.call("runner_grant_list", { project: target, ...(args.includes("--all") ? { include_revoked: true } : {}) });
      if (!env.ok) return fail(env);
      const gs = (env.data as { grants: Grant[] }).grants;
      if (!gs.length) return out("没有常驻授权"), 0;
      for (const g of gs) out(line(g));
      return 0;
    }
    const missing = FLAGS.filter((k) => opt(args, k) === MISSING);
    if (missing.length) return out(`失败：${missing.join("、")} 没给值\n${USAGE}`), 1;
    const val = (k: string) => opt(args, k) as string | undefined;
    if (sub === "revoke") {
      const reason = val("--reason");
      const env = await client.call("runner_revoke", { grant: target, ...(reason ? { reason } : {}) });
      if (!env.ok) return fail(env);
      const g = env.data as Grant;
      out(`已撤销 ${g.grant}：${scope(g)}「${g.effect}」`);
      return 0;
    }
    const effect = val("--effect");
    const reason = val("--reason");
    const task = val("--task");
    const check = val("--check");
    if (!effect || !reason || (check && !task)) return out(USAGE), 1;
    const env = await client.call("runner_allow", { project: target, effect, reason, ...(task ? { task } : {}), ...(check ? { check } : {}) });
    if (!env.ok) return fail(env);
    const g = env.data as Grant;
    out(`已授权 ${g.grant}：${scope(g)} 允许「${g.effect}」；智能体再调 check_run 直接跑。撤销：gix3 runner revoke ${g.grant}`);
    if (g.check_exists === false) out(`注意：${g.task} 现在没有检查项 ${g.check}，登记后才生效`);
    return 0;
  },
};
