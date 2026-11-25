#!/usr/bin/env node
import { httpClient, loadClientConfig } from "./client.ts";
import { exitAfterFlush } from "./exit.ts";
import { run } from "./run.ts";

const code = await run(process.argv.slice(2), { client: httpClient(loadClientConfig()), out: (l) => console.log(l) });
// 第二轮 R4（L-91）：走管道时等输出写完再退出，不截断
await exitAfterFlush(code);
