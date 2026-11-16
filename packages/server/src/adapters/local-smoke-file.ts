import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PortError, w2, type LocalSmokePort, type SmokeReportFile } from "@gix3/core";

/**
 * 本机冒烟报告文件（决策 M-3：判定只认 L3 `l3-report/v1`，其他格式照样读回、由 core 记为自述）。
 * 读到即算 sha256（之后只认 GIX 归档件）；包指纹按决策 M-1 从 sdk.artifacts 算 buildHash。
 */
const MAX_BYTES = 64 * 1024 * 1024;

export class LocalSmokeFile implements LocalSmokePort {
  async readReport(p: string): Promise<SmokeReportFile | null> {
    if (!path.isAbsolute(p)) throw new PortError("localSmoke", `冒烟报告要给绝对路径：${p}`);
    if (!p.endsWith(".json")) throw new PortError("localSmoke", `冒烟报告应是 .json 文件：${p}`);
    if (!existsSync(p)) return null;
    const st = statSync(p);
    if (!st.isFile()) throw new PortError("localSmoke", `不是文件：${p}`);
    if (st.size > MAX_BYTES) throw new PortError("localSmoke", `报告太大（${st.size} 字节）：${p}`);
    const raw = readFileSync(p, "utf8");
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const arts = (json as { sdk?: { artifacts?: unknown } } | null)?.sdk?.artifacts;
    const list = Array.isArray(arts) ? arts.filter((a): a is { path: string; sha256: string } => typeof a?.path === "string" && typeof a?.sha256 === "string") : [];
    return { path: p, raw, sha256: w2.sha256Hex(raw), json, packageFingerprint: list.length ? w2.buildHashOf(list) : null };
  }
}
