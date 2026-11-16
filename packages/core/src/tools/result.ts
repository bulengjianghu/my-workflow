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
/** 工具失败返回：{ ok: false, code, message, hint }；hint 写清该怎么办 */
export interface ErrEnvelope {
  ok: false;
  code: string;
  message: string;
  hint: string;
}
export type Envelope<T = unknown> = OkEnvelope<T> | ErrEnvelope;

/**
 * 通用错误码（模块可自加，如 not_claimable / awaiting_card；HTTP 状态按 statusOf 映射，未知码按 409）。
 */
export const ERROR_STATUS: Record<string, number> = {
  bad_input: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  port_error: 502,
  internal: 500,
};
export const statusOf = (code: string): number => ERROR_STATUS[code] ?? 409;

/** 服务层抛的业务错误；会被包成 ErrEnvelope。 */
export class GixError extends Error {
  readonly code: string;
  readonly hint: string;
  readonly details?: unknown;
  constructor(code: string, message: string, hint: string, details?: unknown) {
    super(message);
    this.name = "GixError";
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

export const notFound = (what: string, hint = "先用对应的 list 工具查一下编号") => new GixError("not_found", `找不到${what}`, hint);
