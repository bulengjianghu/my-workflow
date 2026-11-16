import picomatch from "picomatch";
import type { CheckCategory, Tier } from "../../domain/enums.ts";
import type { MustHave, Rule } from "../../domain/entities.ts";
import { maxTier, TIER_LABEL } from "../task/repo.ts";

/** 命中计算（纯函数）：改动路径 ∪ 方案影响范围 对规则 paths 的 glob 匹配；命中多条取并集、档位取最高。 */

export const CATEGORY_LABEL: Record<CheckCategory, string> = {
  unit: "单测",
  local_smoke: "本机冒烟",
  iphone: "iPhone 真机",
  android: "Android 真机",
  manual: "人工看",
  regression: "回归场景",
};

export const normScenario = (s: string): string => s.replace(/^\s*↺\s*/, "").trim().toUpperCase();

const opts = { dot: true };

/**
 * 一条路径（或影响范围 glob）与一条规则 glob 是否相交：
 * 规则匹配该路径；或该路径本身是 glob，匹配规则的字面串 / 规则的固定前缀。
 */
export function pathHits(ruleGlob: string, p: string): boolean {
  if (picomatch(ruleGlob, opts)(p)) return true;
  if (!picomatch.scan(p).isGlob) return false;
  const m = picomatch(p, opts);
  if (m(ruleGlob)) return true;
  const base = picomatch.scan(ruleGlob).base;
  return base !== "" && m(base);
}

export interface RuleHit {
  rule: Rule;
  matched: string[];
}

export function hitRules(rules: readonly Rule[], paths: readonly string[]): RuleHit[] {
  const out: RuleHit[] = [];
  for (const rule of rules) {
    if (rule.status !== "active") continue;
    const matched = paths.filter((p) => rule.paths.some((g) => pathHits(g, p)));
    if (matched.length) out.push({ rule, matched });
  }
  return out;
}

/** 规则档：命中规则里最高的档；一条没命中（或命中的都没写档）= 中档（默认） */
export function ruleTierOf(hits: readonly RuleHit[]): { tier: Tier; reason: string } {
  const withTier = hits.filter((h) => h.rule.tier);
  if (!withTier.length) return { tier: "medium", reason: hits.length ? "命中的规则没定档位，默认中档" : "没有规则命中，默认中档" };
  let tier: Tier = withTier[0]!.rule.tier!;
  for (const h of withTier) tier = maxTier(tier, h.rule.tier!);
  const top = withTier.filter((h) => h.rule.tier === tier).map((h) => h.rule.paths.join(" "));
  return { tier, reason: `规则 ${top.join("、")} 定${TIER_LABEL[tier]}档` };
}

/** 检查项里与「必须有」对照用的字段 */
export interface CheckLike {
  code?: string | null;
  category: CheckCategory;
  scenario_ref?: string | null;
}

export interface MissingItem {
  rule_id: string;
  rule_paths: string[];
  category: CheckCategory;
  scenario: string | null;
  run_when: string;
  text: string;
  /** = text（与 W2 MissingRuleItem.reason 对齐） */
  reason: string;
}

export interface CoveredItem {
  rule_id: string;
  category: CheckCategory;
  scenario: string | null;
  by: string[];
}

const covers = (c: CheckLike, m: MustHave): boolean =>
  c.category === m.category && (!m.scenario || (!!c.scenario_ref && normScenario(c.scenario_ref) === normScenario(m.scenario)));

/** G3 守下限：命中规则的每个「必须有」对照检查项清单；缺的不拦，只标红。 */
export function compareMustHave(hits: readonly RuleHit[], checks: readonly CheckLike[]): { missing: MissingItem[]; covered: CoveredItem[] } {
  const missing: MissingItem[] = [];
  const covered: CoveredItem[] = [];
  const seen = new Set<string>();
  for (const h of hits)
    for (const m of h.rule.must_have) {
      const key = `${m.category}|${m.scenario ? normScenario(m.scenario) : ""}`;
      const by = checks.filter((c) => covers(c, m)).map((c) => c.code ?? "?");
      if (by.length) {
        covered.push({ rule_id: h.rule.id, category: m.category, scenario: m.scenario ? normScenario(m.scenario) : null, by });
        continue;
      }
      if (seen.has(key)) continue; // 多条规则要同一项，只报一次（取并集）
      seen.add(key);
      const what = m.scenario ? `↺${normScenario(m.scenario)}` : CATEGORY_LABEL[m.category];
      missing.push({
        rule_id: h.rule.id,
        rule_paths: h.rule.paths,
        category: m.category,
        scenario: m.scenario ? normScenario(m.scenario) : null,
        run_when: h.rule.run_when,
        text: `规则要求 · 清单里没有：${what}（规则 ${h.rule.paths.join(" ")}）`,
        reason: `规则要求 · 清单里没有：${what}（规则 ${h.rule.paths.join(" ")}）`,
      });
    }
  return { missing, covered };
}

/** 检查项该挂哪条规则（第一条要求同类别的命中规则） */
export function fromRuleOf(hits: readonly RuleHit[], c: CheckLike): string | null {
  for (const h of hits) if (h.rule.must_have.some((m) => covers(c, m))) return h.rule.id;
  return null;
}
