import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_GLOSSARY } from "../../src/modules/explain/glossary.ts";
import { countWords, lintExplain, lintSummary } from "../../src/modules/explain/lint.ts";
import { minimalExplainHtml } from "../../src/testing/index.ts";

/**
 * K3（X7）图解核对，S5 去模板化后：只核「真不真」（ref）和「能不能看」（template），term 只作建议。
 * 不再核字数、篇幅下限、固定结构；数据块 #gix-explain 可选。夹具沿用原型第 4 版的三种篇幅样例。
 */

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const html = (f: string) => readFileSync(path.join(FIX, `${f}.html`), "utf8");
const G = { glossary: DEFAULT_GLOSSARY };
const kinds = (r: { problems: Array<{ kind: string }> }) => [...new Set(r.problems.map((p) => p.kind))].sort();
const HEIGHT = "<script>parent.postMessage({type:'gix-height',h:1},'*');</script>";
/** 不照模板写的自由图解：没有数据块、没有 data-part、没有 .wrap */
const free = (body: string, head = HEIGHT) => `<!doctype html><html><head><meta charset="utf-8"><title>图解</title>${head}</head><body>${body}</body></html>`;

describe("不再核字数、篇幅、结构", () => {
  it("三份合格样例照样通过；limit 恒为 null，size 只取数据块自报", () => {
    for (const [f, size] of [["one_screen-ok", "one_screen"], ["standard-ok", "standard"], ["large-ok", "large"]] as const) {
      const r = lintExplain(html(f), G);
      expect(r).toMatchObject({ ok: true, size, limit: null, problems: [] });
      expect(r.words).toBeGreaterThan(30);
    }
  });

  it("大版超过原来的 750 字不再报：只回显字数", () => {
    const r = lintExplain(html("large-bad"), G);
    expect(r.ok).toBe(true);
    expect(r.limit).toBeNull();
    expect(r.words).toBeGreaterThan(750);
    expect(kinds(r)).toEqual(["term"]);
    expect(r.problems).toContainEqual(expect.objectContaining({ kind: "term", word: "解码器", use: expect.stringContaining("把画面解出来"), advice: true }));
  });

  it("一屏版缺「怎么证明的」、数据块声明的检查项没写成引用：都不再报；技术名词只给建议", () => {
    const r = lintExplain(html("one_screen-bad"), G);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([{ kind: "term", word: "缓冲区", use: "攒着的画面（存货）", detail: "用了技术名词「缓冲区」，可以改用：攒着的画面（存货）", advice: true }]);
  });

  it("改动规模只回显：改了 30 个文件交一屏版也不报篇幅", () => {
    const r = lintExplain(html("one_screen-ok"), { ...G, changes: { files: 30, lines: 900 } });
    expect(r).toMatchObject({ ok: true, problems: [], changes: { files: 30, lines: 900 } });
    expect(lintExplain(html("one_screen-ok"), { ...G, changes: { files: 6 } }).changes).toEqual({ files: 6, lines: null });
  });

  it("按钮、表单不再算问题（只要不引外部资源）", () => {
    const r = lintExplain(free("<p>改了一下。</p><button>看看</button><form><input></form>"), G);
    expect(r).toMatchObject({ ok: true, problems: [] });
  });
});

describe("ref：引用真实存在", () => {
  it("有任务上下文：引用的检查项要在任务里存在", () => {
    const r = lintExplain(html("one_screen-ok"), { ...G, checks: ["C1", "C2"] });
    expect(r.ok).toBe(false);
    expect(r.problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: "引用了任务里不存在的检查项 C3（先 checks_upsert 加上，或改引用）" }));
    expect(lintExplain(html("one_screen-ok"), { ...G, checks: ["C1", "C2", "C3"] }).ok).toBe(true);
  });

  it("同一个不存在的检查项引用多次只报一次；数据块里声明但任务里没有的也报", () => {
    const r = lintExplain(html("standard-ok"), { ...G, checks: ["C1", "C2", "C3"] });
    expect(r.problems.filter((p) => p.kind === "ref")).toEqual([expect.objectContaining({ detail: expect.stringContaining("不存在的检查项 C4") })]);
    const h = html("one_screen-ok").replace(/"checks":\s*\[/, '"checks": [{"id":"C7"},');
    expect(h).toContain('{"id":"C7"}');
    expect(lintExplain(h, { ...G, checks: ["C1", "C2", "C3"] }).problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: "数据块 checks 里的 C7 在任务里不存在" }));
  });

  it("没有任务上下文：对数据块 checks 核", () => {
    const r = lintExplain(html("standard-bad"), G);
    expect(r.ok).toBe(false);
    expect(r.problems.filter((p) => p.kind === "ref")).toEqual([expect.objectContaining({ detail: "引用了数据块 checks 里没有的检查项 C9" })]);
    // 正文里的代码路径只是建议
    expect(r.problems).toContainEqual(expect.objectContaining({ kind: "term", advice: true, detail: expect.stringContaining("正文里出现代码路径「src/abr/rule.ts」") }));
  });

  it("引用格式不对 → ref 问题", () => {
    const h = minimalExplainHtml().replace("只改文档", '<a href="#" data-ref="code:src/a.ts">那里</a>只改文档');
    const r = lintExplain(h, G);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.objectContaining({ kind: "ref", detail: expect.stringContaining('引用格式不对：data-ref="code:src/a.ts"') })]);
  });

  it("显示文字与数据块不一致、数据块 refs 有页面上没有、键盘点不了：都不再报", () => {
    const h = minimalExplainHtml({ checks: ["C1"] })
      .replace('<a href="#" data-ref="check:C1">C1</a>', '<span data-ref="check:C1">第一项检查</span>')
      .replace('"refs":[', '"refs":[{"ref":"code:src/x.ts:1","label":"x"},');
    expect(lintExplain(h, { ...G, checks: ["C1"] })).toMatchObject({ ok: true, problems: [] });
  });
});

describe("数据块可选", () => {
  it("没有数据块、没有 data-part：自由写法也能过", () => {
    const r = lintExplain(free("<h1>设置里加了版本号</h1><p>点「关于」能看到版本号。</p><svg viewBox='0 0 10 10'><text>改前</text></svg>"), G);
    expect(r).toMatchObject({ ok: true, size: null, size_label: null, limit: null, problems: [] });
    expect(r.words).toBeGreaterThan(5);
  });

  it("没有数据块时跳过依赖它的引用核对；给了任务上下文照样核检查项存在", () => {
    const body = '<p>证明：<a href="#" data-ref="check:C9">C9</a> 自动测试。</p>';
    expect(lintExplain(free(body), G).ok).toBe(true);
    expect(lintExplain(free(body), { ...G, checks: ["C1"] }).problems).toEqual([expect.objectContaining({ kind: "ref", detail: expect.stringContaining("不存在的检查项 C9") })]);
  });

  it("数据块写了却不是合法 JSON → 页面问题（免得引用核对悄悄失效）", () => {
    const r = lintExplain(free("<p>改了一下。</p>", HEIGHT + '<script type="application/json" id="gix-explain">{size:</script>'), G);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.objectContaining({ kind: "template", detail: expect.stringContaining("不是合法 JSON") })]);
  });
});

describe("template：能不能看", () => {
  it("外部资源：脚本、图片、样式表、样式里的 url / @import 都报", () => {
    const r = lintExplain(
      free(
        '<p style="background:url(https://x.cdn/bg.png)">改了一下。</p><img src="//x.cdn/a.png">',
        HEIGHT + '<script src="https://x.cdn/a.js"></script><link rel="stylesheet" href="https://x.cdn/a.css"><style>@import "https://x.cdn/b.css"; .a{background:url("http://x.cdn/c.png")}</style>',
      ),
      G,
    );
    expect(r.ok).toBe(false);
    expect(kinds(r)).toEqual(["template"]);
    const d = r.problems[0]!.detail;
    for (const s of ["script src=https://x.cdn/a.js", "img src=//x.cdn/a.png", "link href=https://x.cdn/a.css", "样式 url(https://x.cdn/bg.png)", "样式 @import https://x.cdn/b.css", "样式 url(http://x.cdn/c.png)"]) expect(d).toContain(s);
  });

  it("内联的资源不算外部：data: 图片、页内锚点", () => {
    const r = lintExplain(free('<p><a href="#x">跳</a>改了。</p><img src="data:image/png;base64,AAAA"><style>.a{background:url(data:image/png;base64,AA)}</style>'), G);
    expect(r).toMatchObject({ ok: true, problems: [] });
  });

  it("缺高度回报、页面空白 → 页面问题", () => {
    const r = lintExplain("<html><head><title>只有标题</title></head><body>  </body></html>", G);
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.detail)).toEqual([expect.stringContaining("没有能看的内容"), expect.stringContaining("gix-height")]);
    // 只有一张图也算有内容
    expect(lintExplain(free("<svg viewBox='0 0 1 1'></svg>"), G).ok).toBe(true);
  });
});

describe("term：只作建议，不影响 ok", () => {
  it("项目名词表：自定义的词命中给「改用」，ok 不变；不在表里的词不报", () => {
    const r = lintExplain(minimalExplainHtml({ summary: "起播更快了，缓冲区也小了。" }), { glossary: [{ word: "起播", use: "开始播放" }] });
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([{ kind: "term", word: "起播", use: "开始播放", detail: "用了技术名词「起播」，可以改用：开始播放", advice: true }]);
  });

  it("英文词按整词匹配：box 不会命中 boxes 里的一段；MR 命中", () => {
    const r = lintExplain(minimalExplainHtml({ summary: "toolboxes 里的 MR 改了。" }), G);
    expect(r.ok).toBe(true);
    expect(r.problems.map((p) => p.word)).toEqual(["MR"]);
  });

  it("一句话摘要：通过时带建议条数；没过时只数引用 / 页面问题", () => {
    expect(lintSummary(lintExplain(minimalExplainHtml({ summary: "MR 改了。" }), G))).toBe(`一屏版 · ${lintExplain(minimalExplainHtml({ summary: "MR 改了。" }), G).words} 字 · 核对通过，1 条用词建议`);
    const bad = lintExplain(free('<p>MR <a href="#" data-ref="check:C9">C9</a></p>'), { ...G, checks: [] });
    expect(lintSummary(bad)).toMatch(/^\d+ 字 · 核对没过（1 处：引用，1 条用词建议）$/);
  });
});

describe("字数只作展示", () => {
  it("中文按字计；代码与可点引用的显示文字不计", () => {
    expect(countWords("改前 iPhone 0.5 秒，Wi-Fi 下 C1。")).toBe(2 + 1 + 1 + 1 + 1 + 1 + 1);
    const base = lintExplain(minimalExplainHtml({ summary: "一二三四五。" }), G).words;
    const withCode = lintExplain(minimalExplainHtml({ summary: '一二三四五。<code>foo bar baz</code><a href="#" data-ref="code:src/a.ts:1">回前台判断的地方</a>' }), G);
    expect(withCode.words).toBe(base);
    // 代码引用不在数据块 refs 里也不再报
    expect(withCode).toMatchObject({ ok: true, problems: [] });
  });
});
