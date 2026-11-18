import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { safeRepoPath } from "../../src/modules/view/code.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/** 立项卡 v2：intake_draft 附任务说明图（A）；code_snippet 只读代码片段（B） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("intake_v2");
  await seedProject(env);
});
afterAll(() => env.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation" }, agent("U"))).data.code as string;

describe("intake_draft 附任务说明图", () => {
  it("explain_html：存档、卡上写 explain_url（按卡号）与 payload.explain_path；card_get 带回", async () => {
    const l = await lead("线索到任务的入口");
    const html = minimalExplainHtml({ summary: "一张图讲整条流程。" });
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "入口", leads: [l], explain_html: html }, agent("U"))).data;
    expect(d.explain_url).toBe(`${env.deps.config.publicUrl.replace(/\/$/, "")}/explain/h5player/intake/${d.card}`);
    const c = (await call(env, "card_get", { card: d.card }, HUMAN)).data;
    expect(c.explain_url).toBe(d.explain_url);
    expect(readFileSync(c.payload.explain_path, "utf8")).toBe(html);
  });

  it("explain_path：读本机 .html 文件；与 explain_html 同时给报 bad_input；不带图 explain_url 为 null", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gix3-intake-ex-"));
    const f = path.join(dir, "flow.html");
    writeFileSync(f, minimalExplainHtml({ summary: "文件里的图。" }));
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "文件图", leads: [await lead("a")], explain_path: f }, agent("U"))).data;
    const c = (await call(env, "card_get", { card: d.card }, HUMAN)).data;
    expect(readFileSync(c.payload.explain_path, "utf8")).toContain("文件里的图");
    expect(await raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [await lead("b")], explain_path: f, explain_html: "<p>x</p>" }, agent("U"))).toMatchObject({ ok: false, code: "bad_input" });
    const n = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "无图", leads: [await lead("c")] }, agent("U"))).data;
    expect(n.explain_url).toBeNull();
    expect((await call(env, "card_get", { card: n.card }, HUMAN)).data.explain_url).toBeNull();
  });

  it("重写卡：新卡用新图，旧卡的图不带过去", async () => {
    const l = await lead("重写换图");
    const a = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "旧", leads: [l], explain_html: minimalExplainHtml({ summary: "旧图。" }) }, agent("U"))).data;
    await call(env, "card_decide", { card: a.card, decision: "revise", reason: "图不对", via: "cli" }, HUMAN);
    const b = (await call(env, "intake_draft", { ...intakeBase, card: a.card, kind: "requirement", title: "新", leads: [l], explain_html: minimalExplainHtml({ summary: "新图。" }) }, agent("U"))).data;
    const cb = (await call(env, "card_get", { card: b.card }, HUMAN)).data;
    expect(cb.explain_url).toContain(`/intake/${b.card}`);
    expect(readFileSync(cb.payload.explain_path, "utf8")).toContain("新图");
    const ca = (await call(env, "card_get", { card: a.card }, HUMAN)).data;
    expect(readFileSync(ca.payload.explain_path, "utf8")).toContain("旧图");
    await call(env, "card_decide", { card: b.card, decision: "revise", reason: "不要图", via: "cli" }, HUMAN);
    const c = (await call(env, "intake_draft", { ...intakeBase, card: b.card, kind: "requirement", title: "再改不带图", leads: [l] }, agent("U"))).data;
    expect(c.explain_url).toBeNull();
  });

  it("不出卡直接建任务：说明图不存（只给立项卡用）", async () => {
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "直接做", decided_reason: "就做吧", explain_html: minimalExplainHtml({ summary: "x。" }) })).data;
    expect(d).toMatchObject({ card: null, explain_url: null });
  });
});

describe("code_snippet：本机仓库主干上的几行代码", () => {
  const REPO = "/repo/h5player";
  const SHA = "a".repeat(40);
  beforeAll(async () => {
    await call(env, "project_register", { key: "h5player", gitlab_path: "web/h5player", local_repo_path: REPO }, HUMAN);
    const g = env.deps.ports.gitLocal as unknown as { repo(p: string): { refs: Map<string, string>; files: Map<string, string>; modes: Map<string, string> } };
    const r = g.repo(REPO);
    r.refs.set("main", SHA);
    r.files.set(`${SHA}:src/lead/index.ts`, Array.from({ length: 40 }, (_, k) => `line ${k + 1}`).join("\n") + "\n");
    r.files.set(`${SHA}:link.ts`, "../../etc/passwd");
    r.modes.set(`${SHA}:link.ts`, "120000");
  });

  it("取命中行与上下文，标明提交与命中行", async () => {
    const s = (await call(env, "code_snippet", { path: "src/lead/index.ts", line: 10, end: 12 }, HUMAN)).data;
    expect(s).toMatchObject({ project: "h5player", path: "src/lead/index.ts", ref: "main", commit: SHA, start: 10, end: 12, from: 6, to: 16, total_lines: 40 });
    expect(s.lines.filter((x: { hit: boolean }) => x.hit).map((x: { n: number }) => x.n)).toEqual([10, 11, 12]);
    expect(s.lines[0]).toEqual({ n: 6, text: "line 6", hit: false });
    const tail = (await call(env, "code_snippet", { path: "./src/lead/index.ts", line: 40 }, HUMAN)).data;
    expect(tail).toMatchObject({ from: 36, to: 40, path: "src/lead/index.ts" });
  });

  it("缩写路径按后缀唯一匹配；多个匹配报 bad_input 列出候选", async () => {
    const s = (await call(env, "code_snippet", { path: "lead/index.ts", line: 3, context: 0 }, HUMAN)).data;
    expect(s).toMatchObject({ path: "src/lead/index.ts", asked: "lead/index.ts", from: 3, to: 3 });
    const g = env.deps.ports.gitLocal as unknown as { repo(p: string): { files: Map<string, string> } };
    g.repo(REPO).files.set(`${SHA}:old/lead/index.ts`, "x\n");
    expect(await raw(env, "code_snippet", { path: "lead/index.ts", line: 1 }, HUMAN)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("能对上 2 个文件") });
    g.repo(REPO).files.delete(`${SHA}:old/lead/index.ts`);
    // 后缀要按整段路径对齐：ead/index.ts 不算 lead/index.ts
    expect(await raw(env, "code_snippet", { path: "ead/index.ts", line: 1 }, HUMAN)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("路径越界一律拒：..、绝对路径、反斜杠、软链", async () => {
    for (const p of ["../etc/passwd", "src/../../etc/passwd", "/etc/passwd", "C:/x.ts", "~/x.ts", "src\\..\\x.ts", "a\0b"])
      expect(await raw(env, "code_snippet", { path: p, line: 1 }, HUMAN), p).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "code_snippet", { path: "link.ts", line: 1 }, HUMAN)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("符号链接") });
    expect(() => safeRepoPath("a/./b/../c.ts")).toThrow(/\.\./);
    expect(safeRepoPath("./a/b.ts")).toBe("a/b.ts");
  });

  it("行数有上限；文件不存在 / 行号超出 / 没登记本机仓库都给清楚的错误", async () => {
    expect(await raw(env, "code_snippet", { path: "src/lead/index.ts", line: 1, end: 300 }, HUMAN)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("最多") });
    expect(await raw(env, "code_snippet", { path: "src/nope.ts", line: 1 }, HUMAN)).toMatchObject({ ok: false, code: "not_found", message: expect.stringContaining("没有文件 src/nope.ts") });
    expect(await raw(env, "code_snippet", { path: "src/lead/index.ts", line: 99 }, HUMAN)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("只有 40 行") });
    await call(env, "project_register", { key: "other", gitlab_path: "web/other" }, HUMAN);
    expect(await raw(env, "code_snippet", { project: "other", path: "a.ts", line: 1 }, HUMAN)).toMatchObject({ ok: false, code: "not_found", message: expect.stringContaining("没登记本机仓库") });
  });
});

