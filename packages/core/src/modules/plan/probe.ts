import type { Queryable } from "../../db/pool.ts";
import type { Project } from "../../domain/entities.ts";
import { noCiOf } from "../../forge/index.ts";
import { hasRunSpec } from "../verdict/service.ts";
import { parseTestRef } from "../evidence/junit.ts";
import { listRows, type CapabilityKind } from "../capability/service.ts";
import type { CheckRow } from "../evidence/repo.ts";

/**
 * 可取证预检（gix#10002，线索 L-1 / L-18）：检查项建项时就回答「证据从哪来、能不能取到」，
 * 取不到当场告警（返回给调用方），改不了的（项目没这能力）提示转等人；提醒不拦着记。
 * 情形（criteria.cases）也在这时核一遍：用例名在本机仓库代码里找得到才算对上，找不到只提醒。
 */

export type ProbeStatus = "ok" | "warn" | "block";

export interface CheckProbe {
  check: string;
  name: string;
  /** 证据来源：runner 本机替跑 / ci 流水线 / remote 真机 / local_smoke 冒烟报告 / manual 人确认 */
  source: string;
  source_label: string;
  status: ProbeStatus;
  detail: string;
  hint: string;
}

const SOURCE_LABEL: Record<string, string> = {
  runner: "本机替跑",
  ci: "CI 自动测试",
  remote: "真机",
  local_smoke: "冒烟报告",
  manual: "人确认",
};

const sourceOf = (c: CheckRow): string => (hasRunSpec(c) || c.category === "architecture" ? "runner" : c.category === "unit" ? "ci" : c.category === "iphone" || c.category === "android" ? "remote" : c.category === "manual" ? "manual" : "local_smoke");

/** 有没有登记某类能力（指南读不到也算登记过——预检只管「有没有这条来源」） */
async function hasCapability(q: Queryable, projectId: string, kind: CapabilityKind): Promise<boolean> {
  return (await listRows(q, projectId, { kind })).length > 0;
}

/** 用例名在本机仓库的测试代码里找得到吗；找不到返回提醒文案，找得到 / 核不了返回 null */

export interface ProbeResult {
  probes: CheckProbe[];
  /** 取不到证据的（block）与有提醒的（warn）编号，按严重在前 */
  blocks: string[];
  warns: string[];
  /** 情形 ↔ 用例：没对上的 [情形, 原因] */
  cases_unmatched: Array<{ check: string; situation: string; reason: string }>;
}

/** 对本任务的全部 active 检查项做一遍预检；纯读（能力目录、本机仓库），不写库 */
export async function probeChecks(q: Queryable, ports: { gitLocal: { fileAt(repoPath: string, ref: string, file: string): Promise<Uint8Array | null> } }, project: Project, taskId: string): Promise<ProbeResult> {
  const checks = (
    await q.query<Record<string, unknown>>(
      `select code, name, category, required_level, criteria, scenario_id from "check" where task_id = $1 and status = 'active' order by code`,
      [taskId],
    )
  ).rows as unknown as CheckRow[];
  const [ci, remote, smoke] = await Promise.all([
    hasCapability(q, project.id, "ci"),
    hasCapability(q, project.id, "remote"),
    hasCapability(q, project.id, "local_smoke"),
  ]);
  const local = !!project.local_repo_path;
  const out: ProbeResult = { probes: [], blocks: [], warns: [], cases_unmatched: [] };
  const text = async (file: string): Promise<string | null> => {
    if (!local) return null;
    try {
      const buf = await ports.gitLocal.fileAt(project.local_repo_path!, "HEAD", file);
      return buf ? new TextDecoder().decode(buf) : null;
    } catch {
      return null; // 本机仓库读不到（端口错 / 文件不在）：当核过，不算提醒
    }
  };
  for (const c of checks) {
    const src = sourceOf(c);
    let status: ProbeStatus = "ok";
    let detail = "";
    let hint = "";
    if (src === "runner") {
      if (!hasRunSpec(c)) {
        // 架构检查（FX-D3）只有本机替跑一条来源：没登记命令就取不到证据
        [status, detail, hint] = ["block", "架构检查没登记执行命令，替跑跑不了，证据取不到", "checks_upsert 带 run：setup 放 arch gate --preflight，commands 放 arch gate --base <目标分支> --tap <文件> --schema 1（gix-claim 的 checks.md）"];
      } else if (!local) {
        [status, detail, hint] = ["block", "这条登记了替跑命令，但项目没登记本机仓库，替跑跑不了", "人在 GIX 上补登记本机仓库路径（gix3 project add … --repo …）"];
      } else detail = `在合入请求头提交的临时副本里替跑（命令 ${String((c.criteria.run as { commands?: string[] }).commands?.length ?? "?")} 条）`;
    } else if (src === "ci") {
      if (noCiOf(project)) {
        // LF-D6 / GH-D3：本地托管没有 CI；GitHub 托管本期没接 CI 取证——都改由本机 runner 替跑
        [status, detail, hint] = ["block", project.forge === "local" ? "这是本地托管项目，没有 CI 流水线，自动测试的证据取不到" : "这是 GitHub 托管项目，还没接 CI 取证，自动测试的证据取不到", "给这条检查项登记替跑命令（checks_upsert 带 run），或改由人确认"];
      } else if (!ci) {
        [status, detail, hint] = ["block", "项目没登记 CI 能力，流水线证据取不到", "登记 CI 能力（gix3 capability add …），或给这条检查项登记替跑命令（run）"];
      } else detail = "流水线跑完取它的逐用例报告";
    } else if (src === "remote") {
      if (!remote) {
        [status, detail, hint] = ["block", "项目没登记真机能力，真机证据取不到", "登记真机能力并按指南跑；或改成本机冒烟 / 由人确认；确认不需要就删这条"];
      } else detail = "先登记被测包，再驱动真机跑，交运行号取封存报告";
    } else if (src === "manual") {
      detail = "由人确认：人在对话里说结论，或人在页上勾选";
    } else {
      // local_smoke / regression
      if (!smoke && !remote) {
        [status, detail, hint] = ["block", "项目既没登记冒烟能力也没登记真机能力，这项的证据取不到", "登记能力，或改由人确认"];
      } else if (!smoke) {
        [status, detail, hint] = ["warn", "没登记本机冒烟指南：报告按什么格式出没人说，容易交了不算数", "登记本机冒烟能力（gix3 capability add … local_smoke …）"];
      } else detail = "跑完交冒烟报告（登记的指南写明格式）";
    }
    out.probes.push({ check: c.code, name: c.name, source: src, source_label: SOURCE_LABEL[src]!, status, detail, hint });
    if (status === "block") out.blocks.push(c.code);
    if (status === "warn") out.warns.push(c.code);
    // 情形 ↔ 用例（gix#10002）：用例名在本机仓库里找得到才算对上
    const cases = Array.isArray(c.criteria.cases) ? (c.criteria.cases as Array<{ situation: string; test?: string }>) : [];
    for (const kase of cases) {
      if (!kase.test) {
        out.cases_unmatched.push({ check: c.code, situation: kase.situation, reason: "没写用例名" });
        continue;
      }
      const { file, name } = parseTestRef(kase.test);
      if (!name) continue; // 只写文件：替跑 / 取证时按文件全对
      const files = file ? [file] : (c.criteria.tests ?? []).map((t) => parseTestRef(t).file).filter((f): f is string => !!f);
      if (!files.length) continue; // 定位不到文件：留到取证时按用例名对
      let missing: string | null = null;
      for (const f of new Set(files)) {
        const body = await text(f);
        if (body === null) {
          if (local) missing = `测试文件 ${f} 在本机仓库的当前代码里没有`;
          break; // 核不了（没仓库 / 端口错）就当核过，不算提醒
        }
        if (!body.includes(name)) missing = `用例名「${name}」在 ${f} 里没找到`;
        else {
          missing = null;
          break;
        }
      }
      if (missing) out.cases_unmatched.push({ check: c.code, situation: kase.situation, reason: missing });
    }
  }
  return out;
}
