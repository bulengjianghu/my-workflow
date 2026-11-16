import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_GLOSSARY } from "../../src/modules/explain/glossary.ts";
import { countWords, lintExplain } from "../../src/modules/explain/lint.ts";
import { minimalExplainHtml } from "../../src/testing/index.ts";

/**
 * K3（X7）图解核对：三种篇幅各一份合格 / 不合格夹具（合格的拷自原型第 4 版 explain/498 / 505 / 501 / 507，不合格的一屏版 / 标准版在合格版上改坏）。
 */

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const html = (f: string) => readFileSync(path.join(FIX, `${f}.html`), "utf8");
const G = { glossary: DEFAULT_GLOSSARY };
const kinds = (r: { problems: Array<{ kind: string }> }) => [...new Set(r.problems.map((p) => p.kind))].sort();

describe("三种篇幅：合格的过、不合格的给清单", () => {
  it("一屏版", () => {
    const ok = lintExplain(html("one_screen-ok"), G);
    expect(ok).toMatchObject({ ok: true, size: "one_screen", limit: 150, problems: [] });
    expect(ok.words).toBeGreaterThan(30);
    expect(ok.words).toBeLessThanOrEqual(150);

    const bad = lintExplain(html("one_screen-bad"), G);
    expect(bad.ok).toBe(false);
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "structure", detail: expect.stringContaining("缺「怎么证明的」") }));
    // 名词表命中带「改用」
    expect(bad.problems).toContainEqual({ kind: "term", word: "缓冲区", use: "攒着的画面（存货）", detail: "用了技术名词「缓冲区」，改用：攒着的画面（存货）" });
    // 长词优先：「缓冲区」不会再被「缓冲」报一次
    expect(bad.problems.filter((p) => p.kind === "term")).toHaveLength(1);
    // 数据块声明的检查项在「怎么证明的」里没有可点引用
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: "检查项 C1 没在「怎么证明的」里写成可点引用" }));
  });

  it("标准版", () => {
    expect(lintExplain(html("standard-ok"), G)).toMatchObject({ ok: true, size: "standard", limit: 600, problems: [] });
    const bad = lintExplain(html("standard-bad"), G);
    expect(kinds(bad)).toEqual(["ref", "structure", "term"]);
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "structure", detail: expect.stringContaining("「影响范围」没有矩阵") }));
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: "引用了数据块 checks 里没有的检查项 C9" }));
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "term", detail: expect.stringContaining("正文里出现代码路径「src/abr/rule.ts」") }));
  });

  it("大版：字数三个数都查（总 750、关键流程 150、其余 600），正文用了「解码器」", () => {
    expect(lintExplain(html("large-ok"), G)).toMatchObject({ ok: true, size: "large", limit: 750, problems: [] });
    const bad = lintExplain(html("large-bad"), G);
    expect(bad.ok).toBe(false);
    expect(bad.words).toBeGreaterThan(750);
    expect(bad.problems.filter((p) => p.kind === "words").map((p) => p.detail)).toEqual([expect.stringMatching(/^正文 \d+ 字，超过大版上限 750$/), expect.stringMatching(/^除「关键流程」外 \d+ 字，超过 600$/)]);
    expect(bad.problems).toContainEqual(expect.objectContaining({ kind: "term", word: "解码器", use: expect.stringContaining("把画面解出来") }));
  });
});

describe("任务上下文", () => {
  it("引用的检查项要在任务里存在", () => {
    const r = lintExplain(html("one_screen-ok"), { ...G, checks: ["C1", "C2"] });
    expect(r.problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "ref", detail: "引用了任务里不存在的检查项 C3（先 checks_upsert 加上，或改引用）" })]));
    expect(lintExplain(html("one_screen-ok"), { ...G, checks: ["C1", "C2", "C3"] }).ok).toBe(true);
  });

  it("篇幅下限：改动大却交一屏版 → 问题；标准版不受限", () => {
    expect(lintExplain(html("one_screen-ok"), { ...G, changes: { files: 2, lines: 40 } }).ok).toBe(true);
    const many = lintExplain(html("one_screen-ok"), { ...G, changes: { files: 6, lines: null } });
    expect(many.problems).toEqual([{ kind: "size_floor", detail: "改动 6 个文件，超过一屏版的范围（≤3 个文件且 ≤80 行）：至少写标准版" }]);
    expect(lintExplain(html("one_screen-ok"), { ...G, changes: { files: 1, lines: 200 } }).problems.map((p) => p.kind)).toEqual(["size_floor"]);
    expect(lintExplain(html("standard-ok"), { ...G, changes: { files: 30, lines: 900 } }).ok).toBe(true);
  });

  it("项目名词表：自定义的词命中给「改用」；不在表里的词不报", () => {
    const h = minimalExplainHtml({ summary: "起播更快了，缓冲区也小了。" });
    const r = lintExplain(h, { glossary: [{ word: "起播", use: "开始播放" }] });
    expect(r.problems).toEqual([{ kind: "term", word: "起播", use: "开始播放", detail: "用了技术名词「起播」，改用：开始播放" }]);
  });

  it("英文词按整词匹配：box 不会命中 boxes 里的一段；MR 命中", () => {
    const r = lintExplain(minimalExplainHtml({ summary: "toolboxes 里的 MR 改了。" }), G);
    expect(r.problems.map((p) => p.word)).toEqual(["MR"]);
  });
});

describe("字数与结构识别只认标记", () => {
  it("中文按字计；代码与可点引用的显示文字不计", () => {
    expect(countWords("改前 iPhone 0.5 秒，Wi-Fi 下 C1。")).toBe(2 + 1 + 1 + 1 + 1 + 1 + 1);
    const base = lintExplain(minimalExplainHtml({ summary: "一二三四五。" }), G).words;
    const withCode = lintExplain(minimalExplainHtml({ summary: '一二三四五。<code>foo bar baz</code><a href="#" data-ref="code:src/a.ts:1">回前台判断的地方</a>' }), G);
    expect(withCode.words).toBe(base);
    expect(withCode.problems.filter((p) => p.kind === "ref")).toEqual([expect.objectContaining({ detail: 'data-ref="code:src/a.ts:1" 在数据块 refs 里没有' })]);
  });

  it("没有数据块 / 没有 data-part → 结构问题；按钮、外部资源、缺高度回报 → 模板问题", () => {
    const r = lintExplain('<html><body><p>改了一下。</p><button>x</button><script src="https://x.cdn/a.js"></script></body></html>', G);
    expect(r.size).toBeNull();
    expect(kinds(r)).toEqual(["structure", "template"]);
    expect(r.problems.map((p) => p.detail)).toEqual(
      expect.arrayContaining([expect.stringContaining("没有数据块"), expect.stringContaining("没有任何 data-part"), "图解里不能有按钮或表单：button", expect.stringContaining("引了外部资源"), expect.stringContaining("gix-height")]),
    );
  });

  it("代码位置格式不对 → 引用问题", () => {
    const h = minimalExplainHtml().replace("只改文档", '<a href="#" data-ref="code:src/a.ts">那里</a>只改文档');
    expect(lintExplain(h, G).problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: expect.stringContaining('引用格式不对：data-ref="code:src/a.ts"') }));
  });
});
