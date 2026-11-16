import { z } from "zod";
import type { ToolCtx } from "../context.ts";
import { PortError } from "../ports/index.ts";
import type { AnyToolDef } from "./define.ts";
import { GixError, type Envelope } from "./result.ts";

/** 把任意异常转成失败信封（pg 约束冲突 → conflict；端口错 → port_error；其他 → internal）。 */
export function toErrEnvelope(e: unknown): Envelope<never> & { ok: false } {
  if (e instanceof GixError) return { ok: false, code: e.code, message: e.message, hint: e.hint };
  if (e instanceof PortError) return { ok: false, code: "port_error", message: `${e.port}：${e.message}`, hint: "外部服务出错，稍后重试；持续失败请人看服务日志" };
  const pgCode = (e as { code?: unknown })?.code;
  if (pgCode === "23505") return { ok: false, code: "conflict", message: `重复：${(e as Error).message}`, hint: "对象已存在或已在途，先查询现状再决定" };
  if (pgCode === "23514" || pgCode === "23503" || pgCode === "22P02")
    return { ok: false, code: "bad_input", message: `数据不合约束：${(e as Error).message}`, hint: "检查入参取值与引用的编号" };
  return { ok: false, code: "internal", message: (e as Error)?.message ?? String(e), hint: "服务内部错误，请人看服务日志" };
}

/** HTTP 与 MCP 共用的调用入口：校验调用方 → 校验入参 → 执行 → 包信封。 */
export async function invokeTool(def: AnyToolDef, ctx: ToolCtx, raw: unknown): Promise<Envelope> {
  if (def.actors && !def.actors.includes(ctx.actor.kind))
    return { ok: false, code: "forbidden", message: `${def.name} 不允许 ${ctx.actor.kind} 调用`, hint: `只允许：${def.actors.join(" / ")}` };
  const parsed = (def.input as z.ZodType).safeParse(raw ?? {});
  if (!parsed.success)
    return { ok: false, code: "bad_input", message: `参数不合契约：${z.prettifyError(parsed.error)}`, hint: `按 ${def.name} 的入参说明改正后重试` };
  try {
    const out = await def.handler(ctx, parsed.data);
    if (!out.next) return { ok: true, data: out.data };
    const env = ctx.deps.config.cliEnv;
    // F3-D4：非默认实例时给 gix3 命令带上实例环境，免得人在终端看错库
    const next = env && out.next.command?.startsWith("gix3 ") ? { ...out.next, command: `${env} ${out.next.command}` } : out.next;
    return { ok: true, data: out.data, next };
  } catch (e) {
    return toErrEnvelope(e);
  }
}
