/**
 * Remote 真机平台接口：按 runId 取封存报告（GIX 自己读原始记录判定，智能体只给 runId）。
 * 真实现（W2）：本机 `mediactl --app remote-client --json call remote.app.debug.report.export`，
 * 找不到 mediactl 时从导出目录读。放 packages/server/src/adapters/remote-mediactl.ts。
 */
export interface SealedReport {
  runId: string;
  /** 原始报告文本（原样归档） */
  raw: string;
  sha256: string;
  /** 解析后的 JSON（解析失败为 null，判定按「证据不完整」） */
  json: unknown;
  /** 报告里声明的包指纹（H5 = build.json 哈希） */
  packageFingerprint: string | null;
  exportedAt: string | null;
  /** 所属报告 report.json 原文（remote.debug.report/1；W2 核 run 属于该报告、取设备信息） */
  report?: { raw: string; sha256: string; json: unknown } | null;
  /** 取法：GIX 自己调 mediactl 导出 / 读智能体给的导出目录（决策 M-2，两者同级） */
  via?: "mediactl" | "export_dir";
  /** 报告产物逐个复核 sha256 的结果 */
  artifacts?: Array<{ name: string; sha256: string; ok: boolean }>;
}

export interface RemotePort {
  /** opts.debugId：调 mediactl 导出时必须；opts.exportDir：直接读这个导出目录 */
  getSealedReport(runId: string, opts?: { debugId?: string; exportDir?: string }): Promise<SealedReport | null>;
}
