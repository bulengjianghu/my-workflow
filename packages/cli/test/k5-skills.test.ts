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

  it.each(SKILLS)("%s：frontmatter 完整、版本 4.x（runner 起 gix-claim / gix-verify / gix-report 为 4.1.0）", (s) => {
    const text = readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8");
    const fm = /^---\n([\s\S]*?)\n---/.exec(text)![1]!;
    const y = YAML.parse(fm) as { name: string; version: string; description: string };
    expect(y.name).toBe(s);
    expect(y.version).toMatch(/^4\.\d+\.\d+$/);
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
});
