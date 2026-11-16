#!/usr/bin/env node
// GIX 合入门 CI 检查（K3，X8 过渡方案）：读 MR 头提交上 GIX 写的提交状态 `gix/gate`。
//   success          → 退出 0
//   failed / canceled → 退出 1（打印 GIX 的一句话和合入审阅页链接）
//   pending / running / 还没有 → 每 GIX_GATE_POLL_SECONDS 秒再查，超过 GIX_GATE_TIMEOUT_SECONDS 退出 1
// 只用 Node 内置 fetch（Node ≥18），不装任何依赖。说明见 deploy/ci/README.md。
//
// 环境变量（GitLab CI 自动给的）：CI_API_V4_URL、CI_PROJECT_ID、CI_COMMIT_SHA、CI_MERGE_REQUEST_SOURCE_BRANCH_SHA（合并结果流水线才有）
// 需要配置的：GIX_GATE_TOKEN —— 项目 CI/CD 变量（Masked，不要勾 Protected），只读令牌（read_api，Reporter 及以上）
// 可选：GIX_GATE_STATUS_NAME（默认 gix/gate）、GIX_GATE_TIMEOUT_SECONDS（默认 600）、GIX_GATE_POLL_SECONDS（默认 20）

const env = process.env;
const api = (env.CI_API_V4_URL || "").replace(/\/+$/, "");
const project = env.CI_PROJECT_ID;
// 合并结果流水线里 CI_COMMIT_SHA 是 GitLab 临时生成的合并提交，GIX 判的是 MR 的头提交（源分支最新提交）
const sha = env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA || env.CI_COMMIT_SHA;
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
  const list = (await res.json()).filter((s) => s.name === name);
  list.sort((a, b) => b.id - a.id);
  return { status: list[0] || null };
}

const start = Date.now();
log(`查提交 ${sha.slice(0, 8)} 上的提交状态 ${name}（最多等 ${timeout} 秒）`);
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
  const why = r.error ? r.error : s ? `GIX 判定中（${s.status}）` : "GIX 还没判这个提交";
  const waited = Math.round((Date.now() - start) / 1000);
  if (waited + poll > timeout) fail(`${why}，等了 ${waited} 秒仍没有结果：让智能体对这个合入请求跑 gate_check（或等 GIX 判完）后，点这个 job 的「重试」`);
  log(`${why}，${poll} 秒后再查`);
  await new Promise((ok) => setTimeout(ok, poll * 1000));
}
