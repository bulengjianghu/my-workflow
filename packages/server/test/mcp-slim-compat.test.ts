import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { allTools, type AnyToolDef } from "@gix3/core";
import { toMcpTool } from "../src/routes/mcp.ts";

/**
 * 瘦身 S1（82 号方案 §3「输入兼容」）：只改 MCP 公布给智能体的入参定义，服务端接受什么不变。
 *
 * 样本 fixtures/mcp-input-samples.json（2,284 条，改动前在 27db7ae 上生成）：
 * - test：全量 vitest 跑一遍时经 invokeTool 的每一份入参（去重）；
 * - walk：走查环境 .fx-walk steps/01–11 里智能体发的每一份入参；
 * - legacy：手写的旧写法（criteria.run、start_back 里嵌整份检查项、intent 带 GIX 写的 human / revisions、deviations 的旧 impact）。
 * 每条记着改动前的两个判定：zodOk（服务端 zod 收不收）、pubOk（当时 MCP 公布的定义收不收，工具不在 MCP 上为 null）。
 * 超过 1000 字的字符串存成 { $repeat, $len }，用时展开成同样长度。
 */
interface Sample {
  tool: string;
  src: "test" | "walk" | "legacy";
  zodOk: boolean | null;
  pubOk: boolean | null;
  input: Record<string, unknown>;
}

const samples: Sample[] = JSON.parse(readFileSync(new URL("./fixtures/mcp-input-samples.json", import.meta.url), "utf8"));
const expand = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(expand)
    : v && typeof v === "object"
      ? "$repeat" in v
        ? (v as unknown as { $repeat: string; $len: number }).$repeat.repeat((v as unknown as { $len: number }).$len)
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]))
      : v;

const tools = new Map<string, AnyToolDef>(allTools().map((t) => [t.name, t]));
const onMcp = (t: AnyToolDef) => t.expose?.mcp !== false;
const validator = new AjvJsonSchemaValidator();
const pubCache = new Map<string, (x: unknown) => { valid: boolean }>();
const published = (t: AnyToolDef) => {
  if (!pubCache.has(t.name)) pubCache.set(t.name, validator.getValidator(toMcpTool(t).inputSchema as never) as never);
  return pubCache.get(t.name)!;
};
/** 同 invokeTool：schema 没声明 sessionId 的工具，sessionId 在校验前拿掉 */
const zodAccepts = (t: AnyToolDef, raw: Record<string, unknown>) => {
  const shape = (t.input as unknown as { shape?: Record<string, unknown> }).shape;
  const x = { ...raw };
  if (!(shape && "sessionId" in shape)) delete x.sessionId;
  return t.input.safeParse(x).success;
};

describe("瘦身 S1：MCP 公布的入参定义改了，服务端接受的输入不变", () => {
  it("样本覆盖到改动的几个工具，且有旧写法", () => {
    expect(samples.length).toBeGreaterThan(2000);
    for (const n of ["plan_submit", "intake_draft", "checks_upsert", "start_back"]) expect(samples.filter((s) => s.tool === n).length).toBeGreaterThan(0);
    expect(samples.filter((s) => s.src === "legacy").length).toBeGreaterThanOrEqual(8);
  });

  it("服务端 zod 对每条样本的判定和改动前一样", () => {
    const diff = samples.filter((s) => tools.has(s.tool) && zodAccepts(tools.get(s.tool)!, expand(s.input) as Record<string, unknown>) !== s.zodOk);
    expect(diff.map((s) => `${s.tool}(${s.src})`)).toEqual([]);
  });

  it("服务端收的，MCP 公布的定义也收（公布的定义不比服务端严）", () => {
    const bad = samples.filter((s) => {
      const t = tools.get(s.tool);
      return t && onMcp(t) && s.zodOk && !published(t)(expand(s.input)).valid;
    });
    expect(bad.map((s) => `${s.tool}(${s.src})`)).toEqual([]);
  });

  it("改动前公布的定义收的，现在也收（只放宽不收紧）", () => {
    const bad = samples.filter((s) => {
      const t = tools.get(s.tool);
      return t && onMcp(t) && s.pubOk === true && !published(t)(expand(s.input)).valid;
    });
    expect(bad.map((s) => `${s.tool}(${s.src})`)).toEqual([]);
  });

  it("旧写法照样被服务端接受：criteria.run、start_back 嵌整份检查项、intent 带 human / revisions", () => {
    const legacy = samples.filter((s) => s.src === "legacy" && s.zodOk);
    expect(legacy.map((s) => s.tool).sort()).toEqual(expect.arrayContaining(["checks_upsert", "start_back", "plan_submit", "intake_draft"]));
    for (const s of legacy) expect(zodAccepts(tools.get(s.tool)!, expand(s.input) as Record<string, unknown>)).toBe(true);
  });
});

describe("瘦身 S1：公布的定义里去掉的重复", () => {
  const def = (n: string) => toMcpTool(tools.get(n)!).inputSchema as unknown as Record<string, any>;
  it("checks_upsert：执行命令只公布顶层 run 一处", () => {
    const item = def("checks_upsert").properties.checks.items;
    expect(item.properties.run).toBeDefined();
    expect(item.properties.criteria.properties.run).toBeUndefined();
  });
  it("start_back：选项里的检查项不再整份嵌一遍", () => {
    const up = def("start_back").properties.options.items.properties.checks.properties.upsert;
    expect(up).toMatchObject({ type: "array", items: { type: "object" } });
    expect(JSON.stringify(up).length).toBeLessThan(300);
  });
  it("plan_submit / intake_draft：intent 不公布 GIX 写的字段，两边一样", () => {
    const a = def("plan_submit").properties.intent;
    const b = def("intake_draft").properties.intent;
    expect(a.properties.structure.properties.revisions).toBeUndefined();
    expect(a.properties.structure.properties.modules.items.properties.human).toBeUndefined();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it("架构台用的 7 个工具不挂在 MCP 上，HTTP 照旧（D3）", () => {
    const arch = ["arch_decision_request", "arch_decision_get", "task_history_by_paths", "arch_sketch_get", "arch_lead_record", "arch_lead_get", "arch_pending"];
    for (const n of arch) {
      expect(tools.get(n), n).toBeDefined();
      expect(onMcp(tools.get(n)!), n).toBe(false);
      expect(tools.get(n)!.expose?.http, n).not.toBe(false);
    }
  });
  it("每个工具的瘦身规则都对得上它的定义（路径改名会在这里报）", () => {
    for (const t of allTools().filter(onMcp)) expect(() => toMcpTool(t), t.name).not.toThrow();
  });
});
