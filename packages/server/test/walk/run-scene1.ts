import { runWalk } from "./scene1.ts";

/** 手动跑场景一走查：node test/walk/run-scene1.ts [端口，默认 7339] */
const port = Number(process.argv[2] ?? 7339);
const r = await runWalk({ port, log: (l) => console.log(l) });
console.log(`\n服务 ${r.base}，共 ${r.steps.length} 步，意外失败 ${r.steps.filter((s) => !s.ok && !s.probe && !s.expectedFail).length} 步`);
console.log(r.findings.length ? `发现：\n${r.findings.map((f) => `- ${f}`).join("\n")}` : "发现：无");
process.exit(0);
