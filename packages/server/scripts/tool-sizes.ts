#!/usr/bin/env node
/** gix#10021：量 MCP 工具说明 + 参数（和 tools/list 返回同一份 JSON）有多少字符；node scripts/tool-sizes.ts [前 N 个] */
import { allTools, type AnyToolDef } from "@gix3/core";
import { z } from "zod";
const rows = (allTools() as readonly AnyToolDef[]).map((d) => {
  const js = z.toJSONSchema(d.input as z.ZodType, { io: "input", target: "draft-7", unrepresentable: "any" });
  return { name: d.name, desc: d.description.length, schema: JSON.stringify(js).length };
});
rows.sort((a, b) => b.desc + b.schema - a.desc - a.schema);
const sum = (k: "desc" | "schema") => rows.reduce((n, r) => n + r[k], 0);
console.log(`工具 ${rows.length} 个；说明 ${sum("desc")} 字符，参数 ${sum("schema")} 字符，合计 ${sum("desc") + sum("schema")}`);
for (const r of rows.slice(0, Number(process.argv[2] ?? 12))) console.log(`${r.name}\t说明 ${r.desc}\t参数 ${r.schema}`);
