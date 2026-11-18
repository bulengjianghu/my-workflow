#!/usr/bin/env node
// GIX 合入门 CI 检查（K3，X8 过渡方案）：读 MR 头提交上 GIX 写的提交状态 `gix/gate`。
//   这次作业的 success          → 退出 0
//   这次作业的 failed / canceled → 退出 1（打印 GIX 的一句话和合入审阅页链接）
//   pending / running / 还没有这次的判定 → 每 GIX_GATE_POLL_SECONDS 秒再查，超过 GIX_GATE_TIMEOUT_SECONDS 退出 1
// 只用 Node 内置 fetch（Node ≥18），不装任何依赖。说明见 deploy/ci/README.md。
//
// 「这次的判定」（Codex 审核 r5 J1）：gix/gate 挂在源头 SHA 上，同一源头 SHA 上别的合并结果流水线、别的 MR 的判定也在那里。
// GIX 在状态描述末尾写身份标记 `[gix mr=<iid> pipeline=<所选流水线 id> tested=<受测 SHA 前 12 位>]`；
// 合入请求流水线里只认 mr = CI_MERGE_REQUEST_IID、pipeline = CI_PIPELINE_ID、tested 是 CI_COMMIT_SHA 前缀的终态状态，
// 其余（别的流水线 / 别的 MR / 没标记的旧状态）当「还没有这次的判定」继续等。
//
// 环境变量（GitLab CI 自动给的）：CI_API_V4_URL、CI_PROJECT_ID、CI_COMMIT_SHA、CI_PIPELINE_ID、
//   CI_MERGE_REQUEST_IID（合入请求流水线才有）、CI_MERGE_REQUEST_SOURCE_BRANCH_SHA（合并结果流水线才有）
// 需要配置的：GIX_GATE_TOKEN —— 项目 CI/CD 变量（Masked，不要勾 Protected），只读令牌（read_api，Reporter 及以上）
// 可选：GIX_GATE_STATUS_NAME（默认 gix/gate）、GIX_GATE_TIMEOUT_SECONDS（默认 600）、GIX_GATE_POLL_SECONDS（默认 20）

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RUNNING = new Set(["created", "pending", "running", "waiting_for_resource", "preparing", "scheduled"]);

/** 解析 GIX 写在描述末尾的身份标记；没有 / 格式不对返回 null。pipeline / tested 为 "-" 时是 null（GIX 那次没选出流水线） */
export function parseGateMarker(description) {
  const m = /\[gix mr=(\d+) pipeline=(\d+|-) tested=([0-9a-f]{7,40}|-)\]\s*$/i.exec(String(description ?? ""));
  if (!m) return null;
  return { mr: Number(m[1]), pipeline: m[2] === "-" ? null : Number(m[2]), tested: m[3] === "-" ? null : m[3].toLowerCase() };
}

/**
 * 这条状态是不是这次作业的判定。job = { mrIid, pipelineId, commitSha }（合入请求流水线里 mrIid 有值）。
 * 合入请求流水线：标记必须在，且 mr、pipeline 相等、tested 是 CI_COMMIT_SHA 的前缀（合并结果流水线里 CI_COMMIT_SHA 就是受测的临时合并提交）。
 * 不是合入请求流水线（模板只在合入请求流水线里跑，手动接入时才会这样）：没有 MR 身份可核，按旧行为认最新一条。
 * 返回 null = 是；否则返回不是的原因。
 */
export function markerMismatch(description, job) {
  if (!job.mrIid) return null;
  const k = parseGateMarker(description);
  if (!k) return "状态描述里没有 GIX 身份标记（旧版 GIX 写的或别的来源）";
  if (k.mr !== Number(job.mrIid)) return `是 MR !${k.mr} 的判定，不是本 MR !${job.mrIid}`;
  if (k.pipeline === null || k.tested === null) return "GIX 那次没选出流水线，不是对这条流水线的判定";
  if (String(k.pipeline) !== String(job.pipelineId)) return `判的是流水线 #${k.pipeline}，不是本流水线 #${job.pipelineId}`;
  if (!String(job.commitSha || "").toLowerCase().startsWith(k.tested)) return `受测提交 ${k.tested} 不是本流水线的 ${String(job.commitSha || "").slice(0, 12)}`;
  return null;
}

/**
 * 从提交状态列表里挑这次作业该看的那条（纯函数）：按 id 从新到旧——
 * 先遇到判定中（pending / running）→ 返回它（GIX 正在判，不管是哪次，先等）；
 * 终态且是这次作业的 → 返回它；终态但不是这次的 → 跳过看更旧的。都没有 → status = null，skipped 记跳过的原因。
 */
export function pickStatus(list, name, job) {
  const xs = list.filter((s) => s.name === name).sort((a, b) => b.id - a.id);
  const skipped = [];
  for (const s of xs) {
    if (RUNNING.has(s.status)) return { status: s, skipped };
    const why = markerMismatch(s.description, job);
    if (!why) return { status: s, skipped };
    skipped.push(`#${s.id} ${s.status}：${why}`);
  }
  return { status: null, skipped };
}

async function main() {
  const env = process.env;
  const api = (env.CI_API_V4_URL || "").replace(/\/+$/, "");
  const project = env.CI_PROJECT_ID;
  // 合并结果流水线里 CI_COMMIT_SHA 是 GitLab 临时生成的合并提交，GIX 判的是 MR 的头提交（源分支最新提交）
  const sha = env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA || env.CI_COMMIT_SHA;
  const job = { mrIid: env.CI_MERGE_REQUEST_IID || "", pipelineId: env.CI_PIPELINE_ID || "", commitSha: env.CI_COMMIT_SHA || "" };
  const token = env.GIX_GATE_TOKEN || "";
  const name = env.GIX_GATE_STATUS_NAME || "gix/gate";
  const timeout = Number(env.GIX_GATE_TIMEOUT_SECONDS || 600);
  const poll = Number(env.GIX_GATE_POLL_SECONDS || 20);

  const log = (s) => console.log(`[gix-gate] ${s}`);
  const fail = (s) => {
    console.error(`[gix-gate] ${s}`);
    process.exit(1);
  };

  if (!api || !project || !sha) fail("缺 CI_API_V4_URL / CI_PROJECT_ID / CI_COMMIT_SHA：这个脚本要在 GitLab CI 的合入请求流水线里跑");
  if (!token) fail("缺 GIX_GATE_TOKEN：在项目 设置 → CI/CD → 变量 里加一个只读令牌（read_api，勾 Masked，不要勾 Protected），见 deploy/ci/README.md");
  if (job.mrIid && !job.pipelineId) fail("缺 CI_PIPELINE_ID：合入请求流水线里要靠它核对 GIX 判的是不是这条流水线");

  async function latest() {
    const url = `${api}/projects/${encodeURIComponent(project)}/repository/commits/${sha}/statuses?name=${encodeURIComponent(name)}&all=true&per_page=100`;
    let res;
    try {
      res = await fetch(url, { headers: { "PRIVATE-TOKEN": token }, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      return { error: `连不上 GitLab：${e.message}` };
    }
    if (res.status === 401 || res.status === 403) fail(`GitLab 拒绝了 GIX_GATE_TOKEN（${res.status}）：令牌要能读这个项目（read_api，Reporter 及以上），且没过期`);
    if (!res.ok) return { error: `GitLab 返回 ${res.status}` };
    return pickStatus(await res.json(), name, job);
  }

  const start = Date.now();
  log(`查提交 ${sha.slice(0, 8)} 上的提交状态 ${name}（最多等 ${timeout} 秒）${job.mrIid ? `，只认 MR !${job.mrIid} 流水线 #${job.pipelineId} 的判定` : ""}`);
  for (;;) {
    const r = await latest();
    const s = r.status;
    if (s && s.status === "success") {
      log(`通过：${s.description || ""}`);
      if (s.target_url) log(`合入审阅页：${s.target_url}`);
      process.exit(0);
    }
    if (s && (s.status === "failed" || s.status === "canceled")) {
      fail(`门还不能合：${s.description || s.status}${s.target_url ? `\n[gix-gate] 合入审阅页：${s.target_url}` : ""}\n[gix-gate] GIX 重判变绿后，点这个 job 的「重试」`);
    }
    const why = r.error
      ? r.error
      : s
        ? `GIX 判定中（${s.status}）`
        : r.skipped?.length
          ? `GIX 还没判这条流水线（提交上已有的 ${r.skipped.length} 条 ${name} 不是这次的：${r.skipped.slice(0, 3).join("；")}）`
          : "GIX 还没判这个提交";
    const waited = Math.round((Date.now() - start) / 1000);
    if (waited + poll > timeout) fail(`${why}，等了 ${waited} 秒仍没有结果：让智能体对这个合入请求跑 gate_check（或等 GIX 判完）后，点这个 job 的「重试」`);
    log(`${why}，${poll} 秒后再查`);
    await new Promise((ok) => setTimeout(ok, poll * 1000));
  }
}

// 直接 `node gix-gate.mjs` 跑时执行；被 import（测试解析逻辑）时不跑。argv[1] 取真实路径再比（import.meta.url 是解析过符号链接的）
const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) await main();
