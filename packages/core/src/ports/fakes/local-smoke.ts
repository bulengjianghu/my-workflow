import { createHash } from "node:crypto";
import type { LocalSmokePort, SmokeReportFile } from "../local-smoke.ts";

/** 内存假本机冒烟：put(路径, 报告) 模拟磁盘上的封存报告文件。 */
export class FakeLocalSmoke implements LocalSmokePort {
  private readonly files = new Map<string, SmokeReportFile>();

  put(path: string, report: unknown, packageFingerprint: string | null = null): SmokeReportFile {
    const raw = typeof report === "string" ? report : JSON.stringify(report);
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const v = { path, raw, sha256: createHash("sha256").update(raw).digest("hex"), json, packageFingerprint };
    this.files.set(path, v);
    return v;
  }

  async readReport(path: string) {
    return this.files.get(path) ?? null;
  }
}
