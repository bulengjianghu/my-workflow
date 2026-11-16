import { createHash } from "node:crypto";
import type { RemotePort, SealedReport } from "../remote.ts";

/** 内存假 Remote：put(runId, 报告对象或原文) 后可按 runId 取。 */
export class FakeRemote implements RemotePort {
  private readonly reports = new Map<string, SealedReport>();

  put(runId: string, report: unknown, opts: { packageFingerprint?: string | null; exportedAt?: string } = {}): SealedReport {
    const raw = typeof report === "string" ? report : JSON.stringify(report);
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const v: SealedReport = {
      runId,
      raw,
      sha256: createHash("sha256").update(raw).digest("hex"),
      json,
      packageFingerprint: opts.packageFingerprint ?? null,
      exportedAt: opts.exportedAt ?? null,
    };
    this.reports.set(runId, v);
    return v;
  }

  async getSealedReport(runId: string) {
    return this.reports.get(runId) ?? null;
  }
}
