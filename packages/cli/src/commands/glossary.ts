import type { Command } from "./types.ts";

const USAGE = "用法：gix3 glossary <项目> [list] | add <词> [改用的大白话] | rm <词> | reset";

/** gix3 glossary：看 / 改项目技术名词表（K3，图解核对用；规则页「图解标准」同一份） */
export const glossary: Command = {
  name: "glossary",
  summary: "技术名词表（图解核对）：gix3 glossary <项目> [list | add <词> [改用] | rm <词> | reset]",
  async run(args, { client, out }) {
    const [proj, sub = "list", word, ...use] = args;
    if (!proj || proj.startsWith("-")) return out(USAGE), 1;
    let env;
    if (sub === "list") env = await client.call("glossary_get", { project: proj });
    else if (sub === "add" && word) env = await client.call("glossary_set", { project: proj, add: [{ word, ...(use.length ? { use: use.join(" ") } : {}) }] });
    else if (sub === "rm" && word) env = await client.call("glossary_set", { project: proj, remove: [word] });
    else if (sub === "reset") env = await client.call("glossary_set", { project: proj, reset: true });
    else return out(USAGE), 1;
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const d = env.data as { project: string; is_default: boolean; entries: Array<{ word: string; use?: string }> };
    out(`${d.project} 技术名词表（${d.entries.length} 个词${d.is_default ? "，默认表" : ""}）`);
    if (sub === "list") for (const e of d.entries) out(`${e.word}${e.use ? `\t改用：${e.use}` : ""}`);
    return 0;
  },
};
