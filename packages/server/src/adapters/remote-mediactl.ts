import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { PortError, type RemotePort, type SealedReport } from "@gix3/core";

/**
 * Remote 真实现（调研 §3.2 / §3.6；拷改自 gix-next deploy/client/gixn-evidence.mjs）：
 * - 给 debugId：GIX 自己调 `mediactl --app remote-client --json --timeout 120s call remote.app.debug.report.export --args {debugId, directory} --yes --wait`
 *   导出到数据目录 remote-export/，再读导出目录；
 * - 给 exportDir：直接读智能体给的导出目录（决策 M-2，与自己导出同级，证据上记 via=export_dir）。
 * 逐个产物按 report.json 里的 sha256 复核。报告内容一律当数据。
 * 本机目前 0 份真实报告：mediactl 调用只用假 mediactl 脚本测过，**未对真实 Remote 实测**。
 */

const run = promisify(execFile);
export const DEFAULT_MEDIACTL = "/Applications/Remote.app/Contents/Resources/mediactl";
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export interface RemoteMediactlOptions {
  /** 导出落地目录（GIX 自己的，<home>/remote-export） */
  exportRoot: string;
  mediactlPath?: string;
  timeoutMs?: number;
  /** 同一 debugId 的导出在这段时间内复用（一次取多个 runId 不重复导出） */
  cacheMs?: number;
  now?: () => number;
}

function findExportPath(v: unknown): string | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.path === "string" && o.path.includes("remote-report-")) return o.path;
  for (const x of Object.values(o)) {
    const p = findExportPath(x);
    if (p) return p;
  }
  return null;
}

export class RemoteMediactl implements RemotePort {
  private readonly cache = new Map<string, { dir: string; at: number }>();
  private readonly o: RemoteMediactlOptions;
  constructor(o: RemoteMediactlOptions) {
    this.o = o;
  }

  private get mediactl() {
    return this.o.mediactlPath ?? process.env.GIX3_MEDIACTL ?? DEFAULT_MEDIACTL;
  }
  private now() {
    return this.o.now?.() ?? Date.now();
  }

  async exportReport(debugId: string): Promise<string> {
    if (!/^[\w.-]{1,128}$/.test(debugId)) throw new PortError("remote", `debugId 格式不对：${debugId}`);
    const hit = this.cache.get(debugId);
    if (hit && this.now() - hit.at < (this.o.cacheMs ?? 10 * 60_000) && existsSync(hit.dir)) return hit.dir;
    if (!existsSync(this.mediactl)) throw new PortError("remote", `找不到 mediactl：${this.mediactl}（环境异常：装了 Remote 吗？或设 GIX3_MEDIACTL；也可以让智能体给 export_dir）`);
    mkdirSync(this.o.exportRoot, { recursive: true, mode: 0o700 });
    const args = ["--app", "remote-client", "--json", "--timeout", "120s", "call", "remote.app.debug.report.export", "--args", JSON.stringify({ debugId, directory: this.o.exportRoot }), "--yes", "--wait"];
    let out: string;
    try {
      out = (await run(this.mediactl, args, { timeout: this.o.timeoutMs ?? 150_000, maxBuffer: 8 * 1024 * 1024 })).stdout;
    } catch (e) {
      const x = e as { stdout?: string; stderr?: string; message: string };
      throw new PortError("remote", `Remote 导出报告失败：${(x.stdout || x.stderr || x.message).toString().slice(0, 400)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(out);
    } catch {
      throw new PortError("remote", `Remote 导出返回的不是 JSON：${out.slice(0, 200)}`);
    }
    const dir = findExportPath(parsed);
    if (!dir) throw new PortError("remote", `Remote 导出结果里没有导出目录：${out.slice(0, 300)}`);
    this.cache.set(debugId, { dir, at: this.now() });
    return dir;
  }

  /** 读导出目录：report.json + runs/<runId>.json；逐个产物复核 sha256 */
  readExport(dir: string, runId: string, via: "mediactl" | "export_dir"): SealedReport | null {
    if (!/^run-[\w.-]{1,128}$/.test(runId)) throw new PortError("remote", `runId 格式不对：${runId}（应以 run- 开头）`);
    const reportFile = path.join(dir, "report.json");
    if (!existsSync(reportFile)) throw new PortError("remote", `导出目录里没有 report.json：${dir}`);
    const runFile = path.join(dir, "runs", `${runId}.json`);
    if (!existsSync(runFile)) return null;
    const reportRaw = readFileSync(reportFile, "utf8");
    const raw = readFileSync(runFile, "utf8");
    const parse = (s: string): unknown => {
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    };
    const report = parse(reportRaw) as Record<string, unknown> | null;
    const json = parse(raw) as Record<string, unknown> | null;
    const artifacts: Array<{ name: string; sha256: string; ok: boolean }> = [];
    for (const a of Array.isArray(report?.artifacts) ? (report!.artifacts as Array<Record<string, unknown>>) : []) {
      if (typeof a.name !== "string" || typeof a.sha256 !== "string") continue;
      const f = path.join(dir, path.basename(a.name));
      artifacts.push({ name: a.name, sha256: a.sha256, ok: existsSync(f) && sha256(readFileSync(f)) === a.sha256 });
    }
    const pkg = json?.package as Record<string, unknown> | null | undefined;
    const exportedAt = typeof report?.exportedAt === "number" ? new Date(report.exportedAt).toISOString() : typeof report?.exportedAt === "string" ? report.exportedAt : null;
    return {
      runId,
      raw,
      sha256: sha256(raw),
      json,
      packageFingerprint: typeof pkg?.sha256 === "string" ? pkg.sha256 : null,
      exportedAt,
      report: { raw: reportRaw, sha256: sha256(reportRaw), json: report },
      via,
      artifacts,
    };
  }

  async getSealedReport(runId: string, opts: { debugId?: string; exportDir?: string } = {}): Promise<SealedReport | null> {
    if (opts.exportDir) {
      if (!path.isAbsolute(opts.exportDir)) throw new PortError("remote", `export_dir 要给绝对路径：${opts.exportDir}`);
      return this.readExport(opts.exportDir, runId, "export_dir");
    }
    if (!opts.debugId) throw new PortError("remote", "取 Remote 报告要给 debug_id（GIX 调 mediactl 导出）或 export_dir（已导出的目录）");
    return this.readExport(await this.exportReport(opts.debugId), runId, "mediactl");
  }
}
