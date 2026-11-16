import { createHash } from "node:crypto";

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/**
 * H5 包指纹（决策 M-1）：sha256(按 path 排序的 `path:sha256` 行，`\n` 连接)。
 * 与 h5player scripts/lib/deliver-core.mjs 的 buildHashOf 一致（拷改，不 import）。
 */
export function buildHashOf(artifacts: ReadonlyArray<{ path: string; sha256: string }>): string {
  const lines = [...artifacts].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((a) => `${a.path}:${a.sha256}`);
  return sha256Hex(lines.join("\n"));
}

/** 键排序后的 JSON（判据哈希、场景哈希用，字段顺序不影响哈希）。 */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

export const stableHash = (v: unknown): string => sha256Hex(stableJson(v));

/** 包指纹 / 提交号的短写（MR 备注「GIX 通过 · 版本 <短指纹>」用） */
export const shortFp = (fp: string): string => fp.slice(0, 8);
