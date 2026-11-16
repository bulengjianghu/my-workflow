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
}

export interface RemotePort {
  getSealedReport(runId: string): Promise<SealedReport | null>;
}
