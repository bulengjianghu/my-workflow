import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestEnv } from "../../src/testing/index.ts";

/** W2 测试夹具：W1 的任务 / 检查项 / 轮次 / MR 登记直接用 SQL 插（不依赖 W1 模块）。 */

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
export const GL_PATH = "lsst/lss/frontend/h5player";
export const TEST_FILE = "src/fhls/__tests__/foreground.test.ts";
export const TEST_NAME = "回前台 > 切后台 20 秒回来画面继续走";
export const TEST_REF = `${TEST_FILE} › 切后台 20 秒回来画面继续走`;
export const REMOTE_REG = JSON.parse(readFileSync(path.join(FIXTURES, "remote-b17-registration.json"), "utf8")) as { fingerprint: string; assertions: Array<Record<string, unknown>> };
export const REMOTE_DIR = path.join(FIXTURES, "remote-report-dbg-b17");
export const L3_FILE = path.join(FIXTURES, "l3-f4d-safari-trimmed.json");
export const L3_BUILD_HASH = "bdf5d62e50a5bc2818474b2d89a76949718c06f520d0eadc7e5996bde60dedba";

export const sha = (c: string) => c.repeat(40).slice(0, 40);
export const hex64 = (c: string) => c.repeat(64).slice(0, 64);

export interface Seeded {
  projectId: string;
  taskId: string;
  checks: Record<string, string>;
}

export async function seedTask(
  env: TestEnv,
  o: {
    project?: string;
    task?: string;
    stage?: string;
    mrIid?: number;
    impactPaths?: string[];
    /** 档位；不给时没有合入前检查项 = 极小档（F1：非极小档零合入前检查项门判不过），否则中档 */
    tier?: string;
    /** 是否插一版已锁定的验证设计（F1：门判要求已锁定验证设计），默认 true */
    verifyLocked?: boolean;
    checks?: Array<{ code: string; category: string; criteria?: unknown; needs_red_first?: boolean; required_level?: string; run_when?: string }>;
  } = {},
): Promise<Seeded> {
  const db = env.db;
  const key = o.project ?? "h5player";
  const p = await db.query(
    `insert into project(key, name, gitlab_path) values ($1, $1, $2) on conflict (key) do update set gitlab_path = excluded.gitlab_path returning id`,
    [key, GL_PATH],
  );
  const projectId = p.rows[0].id as string;
  const code = o.task ?? "B-17";
  const list = o.checks ?? [
    { code: "C1", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] }, needs_red_first: true },
    { code: "C2", category: "iphone", criteria: { text: "iPhone 切后台 20 秒 ×5 都恢复", expect: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, required_level: "sealed" },
  ];
  const tier = o.tier ?? (list.some((c) => (c.run_when ?? "pre_merge") === "pre_merge") ? "medium" : "tiny");
  const t = await db.query(
    `insert into task(project_id, no, code, kind, title, stage, impact_paths, tier, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,'human:qingkong') returning id`,
    [projectId, Number(code.split("-")[1]), code, code.startsWith("B") ? "defect" : "requirement", "iPhone 切后台 20 秒回来，画面卡住", o.stage ?? "implement", o.impactPaths ?? [], tier],
  );
  const taskId = t.rows[0].id as string;
  if (o.verifyLocked !== false)
    await db.query(`insert into verify_design(task_id, version, checks, status, locked_at, locked_by, created_by) values ($1, 1, $2, 'locked', now(), 'human:qingkong', 'agent:sess-b17')`, [
      taskId,
      JSON.stringify(list.map((c) => ({ code: c.code, category: c.category }))),
    ]);
  const checks: Record<string, string> = {};
  for (const c of list) {
    const r = await db.query(
      `insert into "check"(task_id, code, name, category, criteria, needs_red_first, required_level, run_when) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [taskId, c.code, `${c.code} ${c.category}`, c.category, c.criteria ?? {}, c.needs_red_first ?? false, c.required_level ?? "independent", c.run_when ?? "pre_merge"],
    );
    checks[c.code] = r.rows[0].id;
  }
  await db.query(`insert into round(task_id, n, kind, actor, expires_at) values ($1, 1, 'implement', 'agent:sess-b17', now() + interval '2 hours')`, [taskId]);
  if (o.mrIid) await db.query(`insert into task_mr(project_id, mr_iid, task_id) values ($1,$2,$3)`, [projectId, o.mrIid, taskId]);
  return { projectId, taskId, checks };
}

/** vitest junit：一个用例，可选失败种类 */
export function junit(kind: "pass" | "assertion" | "compile" | "runtime", file = TEST_FILE, name = TEST_NAME): string {
  const fail =
    kind === "assertion"
      ? `<failure message="expected 12000 to be greater than 12000" type="AssertionError">AssertionError: expected 12000 to be greater than 12000\n ❯ ${file}:42:7</failure>`
      : kind === "runtime"
        ? `<failure message="Cannot read properties of undefined (reading 'resume')" type="TypeError">TypeError …</failure>`
        : "";
  if (kind === "compile")
    return `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="1" failures="1"><testsuite name="${file}" tests="1" failures="1"><testcase classname="${file}" name="${file}" time="0"><failure message="Transform failed with 1 error: ${file}:3:9: ERROR: Expected &quot;;&quot;" type="Error">Plugin: vite:esbuild</failure></testcase></testsuite></testsuites>`;
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="2"><testsuite name="${file}" tests="2"><testcase classname="${file}" name="${name}" time="0.031">${fail}</testcase><testcase classname="${file}" name="回前台 &gt; 其他" time="0.002"></testcase></testsuite></testsuites>`;
}

/** 在假 GitLab 上灌一条流水线 + test job + junit + 测试文件哈希 */
export function seedCi(env: TestEnv, o: { mrIid: number; head: string; pipelineId: number; jobId: number; junit: string | null; testFileSha: string; status?: string; failureReason?: string | null }) {
  const gl = env.deps.ports.gitlab;
  const failed = o.junit !== null && /<failure/.test(o.junit);
  gl.seedMr(GL_PATH, { iid: o.mrIid, sha: o.head, source_branch: "fix/b17-foreground" });
  gl.seedPipeline(
    GL_PATH,
    { id: o.pipelineId, sha: o.head, ref: `refs/merge-requests/${o.mrIid}/head`, status: failed ? "failed" : (o.status ?? "success"), web_url: "", created_at: "2026-11-16T09:00:00Z" },
    [
      {
        id: o.jobId,
        name: "test",
        stage: "test",
        status: o.status ?? (failed || o.junit === null ? "failed" : "success"),
        pipeline_id: o.pipelineId,
        sha: o.head,
        web_url: "",
        finished_at: "2026-11-16T09:05:00Z",
        failure_reason: o.failureReason !== undefined ? o.failureReason : failed || o.junit === null ? "script_failure" : null,
      },
    ],
  );
  if (o.junit !== null) gl.seedArtifact(GL_PATH, o.jobId, "reports/junit.xml", o.junit);
  gl.seedFile(GL_PATH, o.head, TEST_FILE, o.testFileSha);
}

/**
 * 把夹具 Remote 报告的 5 次运行换一套 runId 放进假 Remote（F2-3：同一 runId 只许挂一个登记，同一测试库里多个登记各用各的）。
 * 报告的运行列表跟着改名；返回新 runId。
 */
export function putRemoteRunsAs(env: TestEnv, prefix: string, fp: string | null = null): string[] {
  const report0 = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
  const ids = [1, 2, 3, 4, 5].map((i) => `${prefix}-${i}`);
  const report = { ...report0, runs: (report0.runs as Array<Record<string, unknown>>).map((r, k) => ({ ...r, runId: ids[k] })) };
  ids.forEach((id, k) => {
    const run = JSON.parse(readFileSync(path.join(REMOTE_DIR, "runs", `run-b17-${k + 1}.json`), "utf8"));
    env.deps.ports.remote.put(id, { ...run, runId: id }, { report, packageFingerprint: fp });
  });
  return ids;
}
