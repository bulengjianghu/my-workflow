#!/usr/bin/env node
import { httpClient, loadClientConfig } from "./client.ts";
import { run } from "./run.ts";

const code = await run(process.argv.slice(2), { client: httpClient(loadClientConfig()), out: (l) => console.log(l) });
process.exit(code);
