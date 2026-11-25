import { z } from "zod";
import type { ToolCtx } from "../context.ts";
import { PortError } from "../ports/index.ts";
import { reviewerToolDenied } from "../modules/review/session.ts";
import type { AnyToolDef } from "./define.ts";
import { GixError, type Envelope } from "./result.ts";

/**
 * 把任意异常转成失败信封（pg 约束冲突 → conflict；端口错 → port_error；其他 → internal）。
 * 精简改造 D1：信封带 class——GixError 按码推或自带；PortError / internal 为 transient；约束冲突为 input。
 */
export function toErrEnvelope(e: unknown): Envelope<never> & { ok: false } {
  if (e instanceof GixError) return { ok: false, code: e.code, message: e.message, hint: e.hint, class: e.cls, ...(e.exposeDetails && e.details !== undefined ? { details: e.details } : {}) };
  if (e instanceof PortError) return { ok: false, code: "port_error", message: `${e.port}：${e.message}`, hint: "外部服务出错，稍后重试；持续失败请人看服务日志", class: "transient" };
  const pgCode = (e as { code?: unknown })?.code;
  if (pgCode === "23505") return { ok: false, code: "conflict", message: `重复：${(e as Error).message}`, hint: "对象已存在或已在途，先查询现状再决定", class: "input" };
  if (pgCode === "23514" || pgCode === "23503" || pgCode === "22P02")
    return { ok: false, code: "bad_input", message: `数据不合约束：${(e as Error).message}`, hint: "检查入参取值与引用的编号", class: "input" };
  return { ok: false, code: "internal", message: (e as Error)?.message ?? String(e), hint: "服务内部错误，请人看服务日志", class: "transient" };
}

/** GIX 分配的审核会话号前缀（review_run.session_id = review-<run 前 8 位>） */
const REVIEW_SESSION_PREFIX = "review-";

/** 会话号上限：够长且防滥用；轮次身份同量级 */
const SESSION_ID_MAX = 120;

/**
 * L10：agent 调用入参带 sessionId 时，记账身份记到该会话（`agent:<sessionId>`），不再落 anonymous。
 * schema 自己声明了 sessionId 的工具（round / task）不受影响，handler 照旧拿原入参自己处理。
 */
function takeSessionActor(def: AnyToolDef, ctx: ToolCtx, raw: unknown, pinned: boolean): unknown {
  if (ctx.actor.kind !== "agent" || !raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const shape = (def.input as unknown as { shape?: Record<string, unknown> }).shape;
  if (shape && "sessionId" in shape) return raw;
  const sid = (raw as { sessionId?: unknown }).sessionId;
  if (typeof sid !== "string" || !sid.trim()) return raw;
  // 审核第 2 轮 F5：连接上已绑定审核身份（x-gix3-actor: agent:review-…）时以它为准，入参 sessionId 不能改记账身份
  if (!pinned) ctx.actor = { kind: "agent", id: sid.trim().slice(0, SESSION_ID_MAX) };
  const rest = { ...(raw as Record<string, unknown>) };
  delete rest.sessionId;
  return rest;
}

/** HTTP 与 MCP 共用的调用入口：校验调用方 → 校验入参 → 执行 → 包信封。 */
export async function invokeTool(def: AnyToolDef, ctx: ToolCtx, raw: unknown): Promise<Envelope> {
  if (def.actors && !def.actors.includes(ctx.actor.kind))
    return { ok: false, code: "forbidden", message: `${def.name} 不允许 ${ctx.actor.kind} 调用`, hint: `只允许：${def.actors.join(" / ")}`, class: "unsupported" };
  const declaredSid = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { sessionId?: unknown }).sessionId : undefined;
  // 审核第 2 轮 F5：GIX 拉起审核者时在 MCP 连接上带 x-gix3-actor: agent:<审核会话号>（server 路由读成 ctx.actor）；
  // 这样漏传 sessionId 也认得出是审核者，带别的 sessionId 也洗不掉
  const headerSid = ctx.actor.kind === "agent" && ctx.actor.id.startsWith(REVIEW_SESSION_PREFIX) ? ctx.actor.id : "";
  raw = takeSessionActor(def, ctx, raw, !!headerSid);
  // F5：GIX 拉起的审核者（会话号属于某次 review_run）只许调只读工具和记意见 / 交回执；HTTP 与 MCP 同一处判
  const sids = [headerSid, ctx.actor.kind === "agent" ? ctx.actor.id : "", typeof declaredSid === "string" ? declaredSid.trim() : ""].filter((x) => x.startsWith(REVIEW_SESSION_PREFIX));
  if (sids.length) {
    try {
      const denied = await reviewerToolDenied(ctx.deps.db, sids, def);
      if (denied) return toErrEnvelope(denied);
    } catch (e) {
      return toErrEnvelope(e);
    }
  }
  const parsed = (def.input as z.ZodType).safeParse(raw ?? {});
  if (!parsed.success)
    return { ok: false, code: "bad_input", message: `参数不合契约：${z.prettifyError(parsed.error)}`, hint: `按 ${def.name} 的入参说明改正后重试`, class: "input" };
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
