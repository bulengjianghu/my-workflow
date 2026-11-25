import { z } from "zod";
import type { Actor } from "../domain/actor.ts";
import type { ToolCtx } from "../context.ts";
import type { Next } from "./result.ts";
import type { SchemaSlim } from "./publish.ts";

export interface ToolOk<O> {
  data: O;
  next?: Next;
}

/**
 * 一个工具定义同时生成：
 * - MCP 工具（名 = name，入参 JSON Schema 由 input 生成）；
 * - HTTP `POST /api/tools/<name>`（body = 入参）；
 * - 可选 HTTP 别名 http（给以后的 UI 用；入参 = path 参数 ∪ query ∪ body）。
 * handler 抛 GixError 得 { ok:false, code, message, hint }；返回 { data, next? } 得 { ok:true, ... }。
 * 写操作在 handler 里用 runWrite；只读的标 readOnly。
 */
export interface ToolDef<I extends z.ZodType = z.ZodType, O = unknown> {
  /** snake_case，带模块前缀，如 lead_record；全局唯一（registry 会查重） */
  name: string;
  /** 给智能体看的说明：何时用、前置条件、返回什么 */
  description: string;
  input: I;
  http?: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string };
  readOnly?: boolean;
  /** 断线时 CLI 不入离线队列、直接报「GIX 不通，稍后重试」：给按调用那一刻的合入请求 / 提交来判、来取的调用用（gate_check、evidence_fetch、check_run）——补发会拿旧提交判出新结果；它们会写记录，不能简单标只读（L-27） */
  noOfflineQueue?: boolean;
  /** 允许的调用方；默认全部 */
  actors?: ReadonlyArray<Actor["kind"]>;
  /** 暴露面；默认 MCP 与 HTTP 都有 */
  expose?: { mcp?: boolean; http?: boolean };
  /** 瘦身 S1：只改 MCP 公布给智能体的入参定义（删重复写法、压说明）；校验永远用 input，接受什么不变。见 publish.ts */
  mcpSchema?: SchemaSlim;
  /**
   * 瘦身 S3：只改 MCP 通道（调用方是智能体）拿到的 data——写调用不回显入参、读调用给摘要。
   * HTTP（界面、CLI、架构台）拿到的一个字段都不变（负责人 D2）。raw = 调用方原样传来的入参（含 zod 会丢掉的键，如 card_get 的 detail）。
   */
  mcpResult?: (data: O, raw: Record<string, unknown>, ctx: ToolCtx) => unknown | Promise<unknown>;
  handler(ctx: ToolCtx, input: z.output<I>): Promise<ToolOk<O>>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyToolDef = ToolDef<any, any>;

export const defineTool = <I extends z.ZodType, O>(def: ToolDef<I, O>): ToolDef<I, O> => def;

/** 一个服务模块：名字、归属工作包、工具清单。 */
export interface GixModule {
  name: string;
  owner: "W0" | "W1" | "W2" | "W3" | "W5";
  tools: AnyToolDef[];
}

export const defineModule = (m: GixModule): GixModule => m;
