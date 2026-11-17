import type { FailureKind, JunitCase } from "./junit.ts";

/**
 * TAP 逐用例解析（gix#10002）：node --test 与 vitest --reporter=tap 的输出（跑完重定向成的文件）。
 * 输出统一成 junit 的 JunitCase 形状：classname = 顶层（文件 / 套件）名，子测试名用 ` > ` 链（和 junit 的 describe 链一致）。
 * 缩进更深的下一行 = 当前行是套件（只进父链，不当用例）；平铺的 TAP（无缩进）每行都是用例。
 * 只读行文，不执行、不解释其中的文字；解析不了的行原样丢掉，不抛错（runner 只拿它做展示与情形对应，判定仍看退出码）。
 */

const SKIP_RE = /\s+#\s*(?:skip|todo)\b/i;
const DUR_RE = /\s+\(\d+(?:\.\d+)?(?:ms|s)\)(?=\s|$)/; // node --test 套件名尾部的 (12ms)
const TIME_RE = /\s+#\s*time=[\d.]+m?s(?=\s|$)/i; // vitest 的 # time=121.02ms（后面可能还有子测试块的开括号）
const indentOf = (s: string) => s.length - s.trimStart().length;

interface TapLine {
  indent: number;
  ok: boolean;
  name: string;
  skip: boolean;
}

/** 「ok 1 - 名字」/「not ok 2 - 名字 # SKIP」；返回 null = 不是用例行 */
function parseLine(line: string): { indent: number; ok: boolean; name: string; skip: boolean } | null {
  const m = /^(\s*)(not\s+)?ok\s+\d+(?:\s+-\s+)?(.*)$/.exec(line);
  if (!m) return null;
  let rest = m[3] ?? "";
  const skip = SKIP_RE.test(rest);
  rest = rest.replace(SKIP_RE, "").replace(TIME_RE, "").replace(DUR_RE, "").trim();
  if (rest.endsWith("{")) rest = rest.slice(0, -1).trim(); // vitest 子测试块的开括号
  return { indent: indentOf(line), ok: !m[2], name: rest, skip };
}

export function parseTap(text: string): JunitCase[] {
  const lines: TapLine[] = [];
  /** 失败用例的 YAML 块按顺序挂在它后面的第一个失败上 */
  const yamlByFailure = new Map<number, string>();
  let inYaml = false;
  let yamlMessage: string | null = null;
  let lastFailure = -1;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\t/g, "    ");
    if (inYaml) {
      if (/^\s*\.\.\.\s*$/.test(line)) {
        if (lastFailure >= 0 && yamlMessage !== null) yamlByFailure.set(lastFailure, yamlMessage);
        inYaml = false;
        yamlMessage = null;
      } else {
        const m = /^\s*message:\s*(.*)$/.exec(line);
        if (m && yamlMessage === null) yamlMessage = m[1]!.trim().replace(/^['"]|['"],?$/g, "");
      }
      continue;
    }
    if (/^\s*---\s*$/.test(line)) {
      inYaml = true;
      continue;
    }
    const p = parseLine(line);
    if (!p || !p.name) continue;
    lines.push(p);
    if (!p.ok) lastFailure = lines.length - 1;
  }
  // 套件判定：下一行用例缩进比它深 = 它是父套件（只进父链）；平铺 TAP 每行都是用例
  const isSuite = lines.map((l, i) => i + 1 < lines.length && lines[i + 1]!.indent > l.indent);
  const out: JunitCase[] = [];
  const stack: Array<{ indent: number; name: string }> = [];
  lines.forEach((l, i) => {
    while (stack.length && stack[stack.length - 1]!.indent >= l.indent) stack.pop();
    const full = [...stack.map((x) => x.name), l.name].join(" > ");
    const item: JunitCase = {
      classname: stack[0]?.name ?? l.name,
      name: full,
      time: 0,
      status: !l.ok ? "failed" : l.skip ? "skipped" : "passed",
    };
    if (!l.ok) {
      const msg = yamlByFailure.get(i) ?? "";
      const kind: FailureKind = /AssertionError/i.test(msg) ? "assertion" : "runtime";
      item.failure = { kind, type: "TestFailure", message: msg.slice(0, 500) };
    }
    if (isSuite[i]) {
      stack.push({ indent: l.indent, name: l.name }); // 套件：只进父链，不单独算用例
    } else {
      out.push(item);
    }
  });
  return out;
}
