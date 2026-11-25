import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

/** K5：仓库技能 6 个、版本 4.0.0、frontmatter 能被 YAML 完整读出（「做 #104」的 # 不能把描述截断）、不再出现已删的工具和旧流程词。 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../skills");
const SKILLS = readdirSync(ROOT).filter((d) => statSync(path.join(ROOT, d)).isDirectory()).sort();
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));

describe("K5 技能", () => {
  it("6 个技能，没有 gix-merge", () => {
    expect(SKILLS).toEqual(["gix-claim", "gix-decide", "gix-intake", "gix-lead", "gix-report", "gix-verify"]);
  });

  it.each(SKILLS)("%s：frontmatter 完整、版本 4.x 或以上（gix-lead 在 gix#10011 升到 5.0.0）", (s) => {
    const text = readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8");
    const fm = /^---\n([\s\S]*?)\n---/.exec(text)![1]!;
    const y = YAML.parse(fm) as { name: string; version: string; description: string };
    expect(y.name).toBe(s);
    expect(y.version).toMatch(/^([4-9]|[1-9]\d+)\.\d+\.\d+$/);
    const raw = /^description: (.*)$/m.exec(fm)![1]!.replace(/^'(.*)'$/, "$1");
    expect(y.description).toBe(raw);
  });

  it("gix-claim 描述含触发词", () => {
    const d = (YAML.parse(/^---\n([\s\S]*?)\n---/.exec(readFileSync(path.join(ROOT, "gix-claim/SKILL.md"), "utf8"))![1]!) as { description: string }).description;
    for (const w of ["做 media-platform#104", "做 #104", "继续做 #104", "继续做 media-platform#104"]) expect(d).toContain(w);
  });

  it("不再出现已删的工具与旧流程词", () => {
    const bad = /verify_submit|defect_update|gix-merge|方案卡|验证卡|档位|八格|\b[RB]-n\b|\b[RB]-\d+\b/;
    const hits = walk(ROOT).filter((f) => /\.(md|html)$/.test(f)).filter((f) => bad.test(readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f));
    expect(hits).toEqual([]);
  });

  it("精简改造：不再引导已下架（只给人）的工具，description 不再有版本级检查触发词", () => {
    const bad = /\btrace\b|attribution_propose|rule_match|rule_list|glossary_get|review_batch_finalize|review_batch_get|review_config|reminder_list|release_[a-z]+|`stats`/;
    const hits = walk(ROOT).filter((f) => /\.(md|html)$/.test(f)).filter((f) => bad.test(readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f));
    expect(hits).toEqual([]);
    for (const s of SKILLS) expect(/^description: (.*)$/m.exec(readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8"))![1]).not.toContain("版本级检查");
  });

  it("gix#10021：gix-claim 主文件不超过 1.2 万字符；同目录参考文件都在主文件里点了名、点了名的都在；示例图只留一份（瘦身 S2：多了 intake-model.md）", () => {
    const dir = path.join(ROOT, "gix-claim");
    const main = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    expect(main.length).toBeLessThanOrEqual(12000);
    const refs = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "SKILL.md").sort();
    expect(refs).toEqual(["arch.md", "back.md", "checks.md", "evidence.md", "explain.md", "intake-model.md", "plan.md", "review.md", "start.md"]);
    // 「走到哪一步先读」表里逐个点名
    const table = main.slice(main.indexOf("| 走到哪一步 | 先读 |"), main.indexOf("工具在 MCP 服务"));
    for (const r of refs) expect(table).toContain(`\`${r}\``);
    // 主文件和参考文件里提到的参考文件都真有
    const named = new Set([...walk(dir).filter((f) => f.endsWith(".md")).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/`([a-z-]+\.md)`/g)].map((m) => m[1]!))]);
    for (const n of named) if (n !== "SKILL.md" && n !== "TEMPLATE.md") expect(refs).toContain(n);
    expect(readdirSync(path.join(dir, "explain")).filter((f) => f.endsWith(".html"))).toEqual(["505.html"]);
    // 其他技能引用 gix-claim 的参考文件时文件要在
    for (const s of SKILLS) for (const m of readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8").matchAll(/`gix-claim` 的 `([a-z-]+\.md)`/g)) expect(refs).toContain(m[1]!);
  });
});
