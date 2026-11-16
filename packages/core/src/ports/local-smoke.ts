/**
 * 本机冒烟报告接口：读 h5player 冒烟封存报告文件（路径 + sha256 + 包指纹）。
 * 真实现（W2）：packages/server/src/adapters/local-smoke-file.ts。
 */
export interface SmokeReportFile {
  path: string;
  raw: string;
  sha256: string;
  json: unknown;
  packageFingerprint: string | null;
}

export interface LocalSmokePort {
  readReport(path: string): Promise<SmokeReportFile | null>;
}
