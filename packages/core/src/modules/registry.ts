import type { AnyToolDef, GixModule } from "../tools/define.ts";
import { module as system } from "./system/index.ts";
// W1
import { module as lead } from "./lead/index.ts";
import { module as intake } from "./intake/index.ts";
import { module as task } from "./task/index.ts";
import { module as plan } from "./plan/index.ts";
import { module as card } from "./card/index.ts";
import { module as round } from "./round/index.ts";
import { module as rule } from "./rule/index.ts";
import { module as updates } from "./updates/index.ts";
// W2
import { module as evidence } from "./evidence/index.ts";
import { module as verdict } from "./verdict/index.ts";
import { module as review } from "./review/index.ts";
import { module as gate } from "./gate/index.ts";
// K3
import { module as explain } from "./explain/index.ts";
// W3
import { module as trace } from "./trace/index.ts";
import { module as reconcile } from "./reconcile/index.ts";
import { module as release } from "./release/index.ts";
import { module as stats } from "./stats/index.ts";
// W5
import { module as view } from "./view/index.ts";
// K2
import { module as trail } from "./trail/index.ts";
import { module as capability } from "./capability/index.ts";
// 本机 runner（决策 R-D2）
import { module as runner } from "./runner/index.ts";
// 本地托管（决策 LF-D4）
import { module as forge } from "./forge/index.ts";
// 放行门追问 / 打回 / 校准（S7、S8）
import { module as feedback } from "./feedback/index.ts";
// 架构台 × GIX 融合 W4（55 号）：说明书决定卡、履历、架构台记线索、合入后检查
import { module as arch } from "./arch/index.ts";

/**
 * 全部模块。W0 已把每个模块的 index.ts 建好并在这里登记，W1/W2/W3 只改各自模块目录，不改本文件。
 * 新增模块（极少）才改这里。
 */
export const MODULES: readonly GixModule[] = [
  system,
  lead, intake, task, plan, card, round, rule, updates,
  evidence, verdict, review, gate,
  trace, reconcile, release, stats,
  view,
  trail, capability,
  explain,
  runner,
  forge,
  feedback,
  arch,
];

/** 全部工具（查重：工具名、HTTP 别名都必须唯一）。 */
export function allTools(modules: readonly GixModule[] = MODULES): AnyToolDef[] {
  const out: AnyToolDef[] = [];
  const names = new Set<string>();
  const routes = new Set<string>();
  for (const m of modules)
    for (const t of m.tools) {
      if (!/^[a-z][a-z0-9_]*$/.test(t.name)) throw new Error(`工具名不合规（snake_case）：${t.name}（模块 ${m.name}）`);
      if (names.has(t.name)) throw new Error(`工具名重复：${t.name}（模块 ${m.name}）`);
      names.add(t.name);
      if (t.http) {
        const k = `${t.http.method} ${t.http.path}`;
        if (routes.has(k)) throw new Error(`HTTP 别名重复：${k}（工具 ${t.name}）`);
        routes.add(k);
      }
      out.push(t);
    }
  return out;
}
