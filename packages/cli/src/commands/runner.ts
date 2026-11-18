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

/** 各子命令认的参数：取值参数（--k v 或 --k=v）与开关参数 */
const VALUE_FLAGS: Record<string, string[]> = { allow: ["--effect", "--task", "--check", "--reason"], revoke: ["--reason"], list: [] };
const SWITCH_FLAGS: Record<string, string[]> = { allow: [], revoke: [], list: ["--all"] };
const ALL_VALUE_FLAGS = ["--effect", "--task", "--check", "--reason"];

interface Parsed {
  pos: string[];
  vals: Map<string, string>;
  switches: Set<string>;
  errors: string[];
}

/**
 * 完整解析参数（r2 F7）：支持 `--task '#104'` 与 `--task=#104` 两种写法；
 * 出现了但没给值（在末尾、后面紧跟另一个 --参数、空串、`--task=`）→ 报错，不当成没给（否则授权范围会静默扩大）；
 * 重复的取值参数、未知参数、本子命令不认的参数、多余的位置参数 → 报错。
 */
function parse(args: string[]): Parsed {
  const pos: string[] = [];
  const raw: { k: string; v: string | undefined }[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq >= 0) {
      raw.push({ k: a.slice(0, eq), v: a.slice(eq + 1) });
      continue;
    }
    if (ALL_VALUE_FLAGS.includes(a)) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) raw.push({ k: a, v: undefined });
      else {
        raw.push({ k: a, v });
        i++;
      }
      continue;
    }
    raw.push({ k: a, v: undefined });
  }
  if (pos[0] === "allow" && pos[1] === "list") pos.splice(0, 2, "list");
  const sub = pos[0] ?? "";
  const valueFlags = VALUE_FLAGS[sub] ?? [];
  const switchFlags = SWITCH_FLAGS[sub] ?? [];
  const vals = new Map<string, string>();
  const switches = new Set<string>();
  const errors: string[] = [];
  const missing: string[] = [];
  for (const { k, v } of raw) {
    if (valueFlags.includes(k)) {
      if (vals.has(k) || missing.includes(k)) errors.push(`${k} 重复给了`);
      else if (v === undefined || !v.trim()) missing.push(k);
      else vals.set(k, v);
    } else if (switchFlags.includes(k)) {
      if (v !== undefined) errors.push(`${k} 不带值`);
      else if (switches.has(k)) errors.push(`${k} 重复给了`);
      else switches.add(k);
    } else errors.push(VALUE_FLAGS[sub] ? `gix3 runner ${sub} 不认 ${k}` : `不认的参数 ${k}`);
  }
  if (missing.length) errors.unshift(`${missing.join("、")} 没给值`);
  if (VALUE_FLAGS[sub] && pos.length > 2) errors.push(`多余的参数 ${pos.slice(2).join(" ")}`);
  return { pos, vals, switches, errors };
}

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
    const { pos, vals, switches, errors } = parse(args);
    const [sub, target] = pos;
    if (!target || !["allow", "list", "revoke"].includes(sub ?? "")) return out(USAGE), 1;
    if (errors.length) return out(`失败：${errors.join("；")}\n${USAGE}`), 1;
    const fail = (env: { code?: string; message?: string; hint?: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    if (sub === "list") {
      const env = await client.call("runner_grant_list", { project: target, ...(switches.has("--all") ? { include_revoked: true } : {}) });
      if (!env.ok) return fail(env);
      const gs = (env.data as { grants: Grant[] }).grants;
      if (!gs.length) return out("没有常驻授权"), 0;
      for (const g of gs) out(line(g));
      return 0;
    }
    const val = (k: string) => vals.get(k);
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
