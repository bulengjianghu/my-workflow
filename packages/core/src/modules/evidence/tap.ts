import type { FailureKind, JunitCase } from "./junit.ts";

/**
 * TAP 逐用例解析（gix#10002）：node --test 与 vitest --reporter=tap 的输出（跑完重定向成的文件）。
 * 输出统一成 junit 的 JunitCase 形状：classname = 顶层（文件 / 套件）名，子测试名用 ` > ` 链（和 junit 的 describe 链一致）。
 * 两种结构（RV 第 1 轮意见）：
 * - node --test：`# Subtest: 名` 声明节点，**子用例的结果先出、父套件的结果后出**（后序）；失败详情在结果行后的 YAML 块（error / name 字段）。
 * - vitest：ok 行自带名字与 `{` 子块，父先子后（前序）；失败详情在 YAML 块的 message 字段。
 * 统一模型：# Subtest 声明压栈；结果行先找同缩进的未决声明（node），找不到就按「自建节点 + 缩进栈定父子」处理（vitest / 平铺）。
 * 有子节点的节点是套件（只进父链不单独算用例）；平铺的 TAP（无声明无缩进）每行都是用例。
 * 只读行文，不执行、不解释其中的文字；解析不了的行原样丢掉，不抛错（runner 只拿它做展示与情形对应，判定仍看退出码）。
 */

const SKIP_RE = /\s+#\s*(?:skip|todo)\b/i;
const DUR_RE = /\s+\(\d+(?:\.\d+)?(?:ms|s)\)(?=\s|$)/; // vitest 套件名尾部的 (12ms)
const TIME_RE = /\s+#\s*time=[\d.]+m?s(?=\s|$)/i; // vitest 的 # time=121.02ms（后面可能还有子测试块的开括号）
const SUBTEST_RE = /^(\s*)#\s*Subtest:\s*(.+?)\s*$/;
const YAML_START_RE = /^\s*---\s*$/;
const YAML_END_RE = /^\s*\.\.\.\s*$/;
const indentOf = (s: string) => s.length - s.trimStart().length;
/** YAML 标量去引号：'…'（'' → '）、"…"（\" → "）；其余原样（兼容旧写法：尾部逗号也去掉） */
const unquote = (v: string): string => {
  const s = v.replace(/,$/, "");
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/\\"/g, '"');
  return v.replace(/^['"]|['"],?$/g, "");
};

interface ResultLine {
  indent: number;
  ok: boolean;
  name: string; // 结果行自带的名字（node：与声明同名；vitest：就是用例名）
  skip: boolean;
}

/** 「ok 1 - 名字」/「not ok 2 - 名字 # SKIP」；返回 null = 不是用例行 */
function parseLine(line: string): ResultLine | null {
  const m = /^(\s*)(not\s+)?ok\s+\d+(?:\s+-\s+)?(.*)$/.exec(line);
  if (!m) return null;
  let rest = m[3] ?? "";
  const skip = SKIP_RE.test(rest);
  rest = rest.replace(SKIP_RE, "").replace(TIME_RE, "").replace(DUR_RE, "").trim();
  if (rest.endsWith("{")) rest = rest.slice(0, -1).trim(); // vitest 子测试块的开括号
  return { indent: indentOf(line), ok: !m[2], name: rest, skip };
}

interface TapNode {
  indent: number;
  name: string;
  result: ResultLine | null;
  message: string | null;
  failName: string | null;
  parent: TapNode | null;
  children: TapNode[];
}

export function parseTap(text: string): JunitCase[] {
  const root: TapNode = { indent: -1, name: "", result: null, message: null, failName: null, parent: null, children: [] };
  const stack: TapNode[] = []; // 声明 / 已建节点的路径栈（栈顶 = 当前最深）
  let last: TapNode | null = null; // 最近出结果的节点（紧随其后的 YAML 块归它）
  let inYaml = false;
  let yamlMessage: string | null = null;
  let yamlErrorName: string | null = null;

  const declare = (m: RegExpExecArray) => {
    const indent = indentOf(m[1]!);
    while (stack.length && stack[stack.length - 1]!.indent >= indent && stack[stack.length - 1]!.result !== null) stack.pop();
    const node: TapNode = { indent, name: m[2]!.trim(), result: null, message: null, failName: null, parent: stack[stack.length - 1] ?? root, children: [] };
    node.parent!.children.push(node);
    stack.push(node);
  };

  const attach = (r: ResultLine) => {
    // node 风格：结果行与同缩进的未决声明配对（子先出、父后出，栈顶往下找）
    for (let i = stack.length - 1; i >= 0; i--) {
      const n = stack[i]!;
      if (n.indent === r.indent && n.result === null) {
        n.result = r;
        last = n;
        return;
      }
    }
    // vitest / 平铺：清掉更深的已决层，自建节点挂在栈顶下
    while (stack.length && stack[stack.length - 1]!.indent >= r.indent && stack[stack.length - 1]!.result !== null) stack.pop();
    const node: TapNode = { indent: r.indent, name: r.name, result: r, message: null, failName: null, parent: stack[stack.length - 1] ?? root, children: [] };
    node.parent!.children.push(node);
    stack.push(node);
    last = node;
  };

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\t/g, "    ");
    if (inYaml) {
      if (YAML_END_RE.test(line)) {
        const n = last as TapNode | null; // attach / declare 的闭包里赋的值，TS 流程分析看不到
        if (n) {
          if (yamlMessage !== null && n.message === null) n.message = yamlMessage;
          if (yamlErrorName !== null && n.failName === null) n.failName = yamlErrorName;
        }
        inYaml = false;
        yamlMessage = null;
        yamlErrorName = null;
      } else {
        const msg = /^\s*(?:message|error):\s*(.*)$/.exec(line);
        // 融合 W1 收尾 G-3：单引号 YAML 串里的 '' 还原成 '（arch gate 的原则原文用单引号写）
        if (msg && yamlMessage === null) yamlMessage = unquote(msg[1]!.trim());
        const name = /^\s*name:\s*(.*)$/.exec(line);
        if (name && yamlErrorName === null) yamlErrorName = name[1]!.trim().replace(/^['"]|['"],?$/g, "");
      }
      continue;
    }
    if (YAML_START_RE.test(line)) {
      inYaml = true;
      continue;
    }
    const sub = SUBTEST_RE.exec(line);
    if (sub) {
      declare(sub);
      continue;
    }
    const r = parseLine(line);
    if (!r || !r.name) continue;
    attach(r);
  }

  const out: JunitCase[] = [];
  const walk = (n: TapNode, chain: string[]) => {
    const full = [...chain, n.name].join(" > ");
    if (!n.children.length) {
      // 叶 = 用例；classname = 顶层祖先名（没有祖先就用例自身名）
      const top = (() => {
        let x: TapNode = n;
        while (x.parent && x.parent !== root) x = x.parent!;
        return x.name;
      })();
      const item: JunitCase = { classname: top, name: full, time: 0, status: n.result ? (!n.result.ok ? "failed" : n.result.skip ? "skipped" : "passed") : "skipped" };
      if (item.status === "failed") {
        const kind: FailureKind = /AssertionError/i.test(`${n.message ?? ""} ${n.failName ?? ""}`) ? "assertion" : "runtime";
        item.failure = { kind, type: n.failName ?? "TestFailure", message: (n.message ?? "").slice(0, 500) };
      }
      out.push(item);
      return;
    }
    for (const c of n.children) walk(c, [...chain, n.name]);
  };
  for (const c of root.children) walk(c, []);
  return out;
}
