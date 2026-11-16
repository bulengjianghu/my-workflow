/**
 * 费用估算（K2，X6）：按模型价目表本地算「约 ¥」。只用于展示和统计，不参与判定。
 * 价目单位：元 / 百万 token。默认表 = Anthropic 官方美元价（11-16 取自 claude-api 技能缓存的价目表）× 汇率 7.2；
 * 缓存写按 5 分钟缓存 = 输入价 × 1.25。config.yaml 的 `pricing` 可整体覆盖（K2-D5）。
 */

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface PricingConfig {
  /** 模型名匹配串 → 价格（元 / 百万 token）。按「模型名包含匹配串」取最长的那条 */
  models: Record<string, ModelPrice>;
  /** Remote 真机跑一次估多少钱（元），给「验证复用省下的花费」用；不给就只出次数 */
  remoteRunCny?: number | null;
}

const FX = 7.2;
const usd = (input: number, output: number, cacheRead: number): ModelPrice => ({
  input: input * FX,
  output: output * FX,
  cacheRead: cacheRead * FX,
  cacheWrite: input * 1.25 * FX,
});

export const DEFAULT_PRICING: PricingConfig = {
  models: {
    "fable-5-2": usd(8, 40, 0.2),
    "mythos-5-2": usd(8, 40, 0.2),
    fable: usd(10, 50, 1),
    mythos: usd(10, 50, 1),
    "opus-5-5": usd(4, 20, 0.2),
    opus: usd(5, 25, 0.5),
    "sonnet-5-5": usd(2, 10, 0.1),
    "sonnet-5": usd(2, 10, 0.2),
    sonnet: usd(3, 15, 0.3),
    "haiku-5-5": usd(0.1, 0.5, 0.01),
    haiku: usd(1, 5, 0.1),
  },
  remoteRunCny: null,
};

export interface TokenUse {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

export function priceOf(model: string | null | undefined, pricing: PricingConfig = DEFAULT_PRICING): ModelPrice | null {
  if (!model) return null;
  const m = model.toLowerCase();
  let best: string | null = null;
  for (const k of Object.keys(pricing.models)) if (m.includes(k.toLowerCase()) && (!best || k.length > best.length)) best = k;
  return best ? pricing.models[best]! : null;
}

/** 一个模型的花费（元）；不认识的模型返回 null */
export function costOf(model: string | null | undefined, u: TokenUse, pricing?: PricingConfig): number | null {
  const p = priceOf(model, pricing);
  if (!p) return null;
  const c = (u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_tokens * p.cacheRead + u.cache_write_tokens * p.cacheWrite) / 1e6;
  return Math.round(c * 10000) / 10000;
}

/** 按模型分开的用量求总花费：有一个模型不认识就把它排除，并在 unknown 里列出 */
export function costByModel(byModel: Record<string, TokenUse>, pricing?: PricingConfig): { cny: number | null; unknown: string[] } {
  let sum = 0;
  let known = 0;
  const unknown: string[] = [];
  for (const [m, u] of Object.entries(byModel)) {
    const c = costOf(m, u, pricing);
    if (c === null) unknown.push(m);
    else {
      sum += c;
      known++;
    }
  }
  return { cny: known ? Math.round(sum * 10000) / 10000 : null, unknown };
}
