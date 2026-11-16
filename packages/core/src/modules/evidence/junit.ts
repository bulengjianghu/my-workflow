/**
 * vitest junit.xml 解析与失败归类（取证数据源调研 §1.5）。
 * 只用正则读 testsuite / testcase / failure / error / skipped，不引 XML 依赖；原文一律当数据，不执行、不解释其中文字。
 */

export type FailureKind = "assertion" | "load" | "runtime";

export interface JunitCase {
  classname: string;
  name: string;
  time: number;
  status: "passed" | "failed" | "skipped";
  failure?: { kind: FailureKind; type: string; message: string };
}

const decode = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]!] = decode(m[3] ?? m[4] ?? "");
  return out;
}

const LOAD_PATTERNS = [/Transform failed/i, /ERR_MODULE_NOT_FOUND/, /Failed to load url/i, /SyntaxError/, /Cannot find module/i, /Failed to resolve import/i];

/**
 * 归类：AssertionError → 断言红（可锁测试指纹）；
 * 文件级加载失败（用例名 = 文件名且耗时 0，或正文是编译 / 找不到模块）→ load（编译错，不算改前红）；
 * 其他（TypeError 等运行时错）→ runtime（默认不算断言红）。
 */
export function classifyFailure(c: { classname: string; name: string; time: number }, type: string, message: string, body: string): FailureKind {
  if (/AssertionError/.test(type)) return "assertion";
  const text = `${message}\n${body}`;
  if ((c.name === c.classname && c.time === 0) || LOAD_PATTERNS.some((p) => p.test(text)) || /SyntaxError/.test(type)) return "load";
  return "runtime";
}

export function parseJunit(xml: string): JunitCase[] {
  const out: JunitCase[] = [];
  // 属性值里可能有未转义的 >（容错），按引号成对跳过
  const re = /<testcase\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const a = attrs(m[1]!);
    const inner = m[3] ?? "";
    const base = { classname: a.classname ?? "", name: a.name ?? "", time: Number(a.time ?? "0") || 0 };
    const f = /<(failure|error)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/\1>)/.exec(inner);
    if (f) {
      const fa = attrs(f[2]!);
      const type = fa.type ?? (f[1] === "error" ? "Error" : "");
      const message = fa.message ?? "";
      out.push({ ...base, status: "failed", failure: { kind: classifyFailure(base, type, message, decode(f[4] ?? "")), type, message: message.slice(0, 500) } });
    } else if (/<skipped\b/.test(inner)) out.push({ ...base, status: "skipped" });
    else out.push({ ...base, status: "passed" });
  }
  return out;
}

/** 判据里的用例写法：`<测试文件> › <用例名>`（也认 ` > `）；只写文件 = 该文件全部用例。 */
export function parseTestRef(ref: string): { file: string; name: string | null } {
  const m = /^(.*?)\s+(?:›|>)\s+(.+)$/.exec(ref.trim());
  return m ? { file: m[1]!.trim(), name: m[2]!.trim() } : { file: ref.trim(), name: null };
}

/** classname 与判据文件匹配：相等，或一方是另一方带目录前缀的形式（多 project 前缀，待 live 核对）。 */
const fileMatches = (classname: string, file: string): boolean => classname === file || classname.endsWith(`/${file}`) || file.endsWith(`/${classname}`);
/** vitest 用例名带 describe 链（`a > b > c`），判据可只写末段。 */
const nameMatches = (caseName: string, name: string): boolean => caseName === name || caseName.endsWith(` > ${name}`);

export function matchCases(cases: JunitCase[], ref: string): JunitCase[] {
  const { file, name } = parseTestRef(ref);
  return cases.filter((c) => fileMatches(c.classname, file) && (name === null || nameMatches(c.name, name) || c.name === c.classname));
}
