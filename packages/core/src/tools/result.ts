import { z } from "zod";

/** G13 下一步：一句话 + 等谁 + 可复制的指令 */
export const Next = z.object({
  text: z.string(),
  waiting_on: z.enum(["human", "agent", "evidence", "none"]),
  command: z.string().optional(),
});
export type Next = z.infer<typeof Next>;

/** 工具成功返回：{ ok: true, data, next? } */
export interface OkEnvelope<T = unknown> {
  ok: true;
  data: T;
  next?: Next;
}
/**
 * 错误分类（精简改造 D1）：input = 输入不对，改了重试；unsupported = 能力不支持，需要人定；transient = 服务 / 网络故障，可重试。
 */
export type ErrorClass = "input" | "unsupported" | "transient";

/** 工具失败返回：{ ok: false, code, message, hint, class }；hint 写清该怎么办 */
export interface ErrEnvelope {
  ok: false;
  code: string;
  message: string;
  hint: string;
  class: ErrorClass;
  /** 第二轮 R2：少数错误带结构化的现状（如 lead_not_pending 带占着线索的那张卡），智能体不用再查一次 */
  details?: unknown;
}
export type Envelope<T = unknown> = OkEnvelope<T> | ErrEnvelope;

/**
 * 通用错误码（模块可自加，如 not_claimable / awaiting_card；HTTP 状态按 statusOf 映射，未知码按 409）。
 */
export const ERROR_STATUS: Record<string, number> = {
  bad_input: 400,
  /** 融合 W4：架构台请求的 schemaVersion 不支持（55 号 §0） */
  unsupported_version: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  port_error: 502,
  internal: 500,
};
export const statusOf = (code: string): number => ERROR_STATUS[code] ?? 409;

/** 错误码 → 分类：端口 / 内部错是 transient；unsupported 是能力不支持；其余业务错默认 input（改了输入或补了前提再调） */
const CLASS_OF: Record<string, ErrorClass> = { port_error: "transient", internal: "transient", unsupported: "unsupported", no_ci: "unsupported", frozen: "unsupported" };
export const classOf = (code: string): ErrorClass => CLASS_OF[code] ?? "input";

/** 服务层抛的业务错误；会被包成 ErrEnvelope。 */
export class GixError extends Error {
  readonly code: string;
  readonly hint: string;
  readonly details?: unknown;
  /** 不给按错误码推（classOf） */
  readonly cls: ErrorClass;
  constructor(code: string, message: string, hint: string, details?: unknown, cls?: ErrorClass) {
    super(message);
    this.name = "GixError";
    this.code = code;
    this.hint = hint;
    this.details = details;
    this.cls = cls ?? classOf(code);
  }
  /** details 是否放进失败信封（默认不放：旧错误的 details 只给服务内部用） */
  get exposeDetails(): boolean {
    return false;
  }
}

/** 第二轮 R2：details 要放进失败信封的业务错误 */
export class GixErrorWithDetails extends GixError {
  override get exposeDetails(): boolean {
    return true;
  }
}

export const notFound = (what: string, hint = "先用对应的 list 工具查一下编号") => new GixError("not_found", `找不到${what}`, hint);
