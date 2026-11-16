import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { sha256Hex } from "./hash.ts";

/**
 * 原始记录归档：数据目录 evidence/<前两位>/<sha256>，按内容寻址（同内容只存一份，取到就归档，不只存链接）。
 * 返回 raw_ref（相对数据目录）与 sha256。
 */
export function archiveRaw(dataDir: string, data: string | Uint8Array): { rawRef: string; sha256: string } {
  const sha256 = sha256Hex(data);
  const rel = path.join("evidence", sha256.slice(0, 2), sha256);
  const abs = path.join(dataDir, rel);
  if (!existsSync(abs)) {
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, data, { mode: 0o600 });
  }
  return { rawRef: rel, sha256 };
}
