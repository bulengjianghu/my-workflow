import { capability } from "./capability.ts";
import { call } from "./call.ts";
import { card, cards } from "./cards.ts";
import { decide } from "./decide.ts";
import { doctor } from "./doctor.ts";
import { glossary } from "./glossary.ts";
import { ping } from "./ping.ts";
import { project } from "./project.ts";
import { queue } from "./queue.ts";
import { run } from "./run.ts";
import { runner } from "./runner.ts";
import { review } from "./review.ts";
import { mr } from "./mr.ts";
import { question } from "./question.ts";
import { reject } from "./reject.ts";
import { calibrate } from "./calibrate.ts";
import { wait } from "./wait.ts";
import type { Command } from "./types.ts";

/** 全部子命令；新增命令各写一个文件再登记到这里。 */
export const COMMANDS: readonly Command[] = [ping, call, queue, cards, card, decide, doctor, project, capability, glossary, run, runner, review, mr, question, reject, calibrate, wait];
