/**
 * gix 项目离线走查（决策 LF-D8）：GitLab 断开（真 GitLab 适配器连 127.0.0.1:9），走一遍
 * 立项 → 建任务 → 领任务 → 加检查项 → runner 取证 → 建合入请求 → 门绿 → 本地合入，逐步打印结果。
 * 用临时 git 仓库模拟 gix 仓库（feat/gix3 检出在另一个 worktree），数据库用 gix3_test 的独立 schema，不碰在用的服务与真仓库。
 *
 *   cd gix3/packages/server && node scripts/offline-walk.ts
 */
import { git, offlineFlow, startOffline, TARGET } from "../test/local-forge-flow.ts";

const t = await startOffline("offline_walk");
let failed = false;
try {
  console.log(`临时仓库：${t.repo}（${TARGET} 检出在 ${t.mainWt}）`);
  console.log(`GitLab：断开（适配器指向 http://127.0.0.1:9/api/v4）\n`);
  const r = await offlineFlow(t, (s) => console.log(`${s.ok ? "✓" : "✗"} ${s.step}：${s.detail}`));
  console.log(`\n${TARGET} 最新提交：${git(t.repo, "log", "-1", "--format=%h %s", TARGET)}`);
  console.log(`结果：gix#${r.iid}、!${r.mrIid} 已在本机合入（${r.mergeSha.slice(0, 8)}）`);
  console.log(`GitLab 端口调用合计：${t.gitlabCalls.length} 次`);
} catch (e) {
  failed = true;
  console.log(`\n✗ 走查中断：${(e as Error).message}`);
} finally {
  await t.close();
}
console.log(failed ? "\n走查：有不符" : "\n走查：全部符合");
process.exit(failed ? 1 : 0);
