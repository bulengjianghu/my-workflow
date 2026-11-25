import type { CardRow } from "../task/repo.ts";
import { structureEntries, type IntentStructure } from "./structure.ts";

/**
 * 第三轮 S3：按任务大小分档（89 号 §2 S3，裁决 D2）。GIX 按草稿自动判，智能体不能自己定；人在卡上可点「改成标准档」。
 * 小档判据（三条都满足）：
 * - 不改结构：没有结构约定条文（模块 add / change / remove、约定的连线），智能体也没按架构台判定写结构上难撤回的（新模块、跨层……）；
 * - 预计改动 ≤ 5 个文件：只改 import 路径或注释的文件不计（cost.files.trivial）；没写 cost.files 时按 paths 数（有通配符就说不清，按标准档）；
 * - 没有难撤回的动作（智能体写的 + GIX 按路径补的）。
 * 小档：三句人话、怎么验收、不做什么；不出范围题（除非真有要人选的）、不写三层任务模型、图解可省。放行门上超出只提示，不拦。
 */
export const SMALL_FILES_MAX = 5;

export interface Tier {
  level: "small" | "standard";
  /** 判成这一档的理由（标准档：哪一条没满足；小档：三条都满足的说法） */
  reasons: string[];
  /** 预计改几个文件：total 全部，trivial 只改 import 路径或注释的（不计），counted = total − trivial；说不清为 null */
  files: { total: number; trivial: number; counted: number } | null;
  /** 人在 K-n 上点了「改成标准档」 */
  by_human: string | null;
  /** 卡上一行 */
  text: string;
}

export interface TierInput {
  structure?: IntentStructure | null;
  /** 智能体写的难撤回 + GIX 按路径补的 */
  hard: string[];
  hard_arch?: string[];
  paths: string[];
  files?: { total: number; trivial?: number } | null;
  /** 人在上一张卡上点了「改成标准档」：那张卡的卡号 */
  forcedBy?: string | null;
}

const GLOB = /[*?[\]{}]/;

export function tierOf(i: TierInput): Tier {
  const why: string[] = [];
  const st = structureEntries(i.structure).length;
  if (st) why.push(`改结构（${st} 条结构约定）`);
  if ((i.hard_arch ?? []).length) why.push(`架构台判了结构上难撤回的：${i.hard_arch!.join("、")}`);
  const hard = [...new Set(i.hard)];
  if (hard.length) why.push(`会动难撤回的：${hard.join("、")}`);
  let files: Tier["files"] = null;
  if (i.files) {
    const trivial = Math.min(i.files.trivial ?? 0, i.files.total);
    files = { total: i.files.total, trivial, counted: i.files.total - trivial };
  } else if (i.paths.length && !i.paths.some((p) => GLOB.test(p))) files = { total: i.paths.length, trivial: 0, counted: i.paths.length };
  if (!files) why.push("预计改几个文件说不清（paths 有通配符或没写，也没写 cost.files）");
  else if (files.counted > SMALL_FILES_MAX) why.push(`预计改 ${files.counted} 个文件（超过 ${SMALL_FILES_MAX} 个${files.trivial ? `，只改 import 路径或注释的 ${files.trivial} 个已不计` : ""}）`);
  if (i.forcedBy) why.unshift(`你在 ${i.forcedBy} 上改成了标准档`);
  const fileText = files ? `预计改 ${files.total} 个文件${files.trivial ? `，其中 ${files.trivial} 个只改 import 路径或注释（不计）` : ""}` : "";
  if (why.length) return { level: "standard", reasons: why, files, by_human: i.forcedBy ?? null, text: `标准档：${why.join("；")}` };
  const reasons = ["不改结构", fileText, "没有难撤回动作"].filter(Boolean);
  return { level: "small", reasons, files, by_human: null, text: `小档 · GIX 判：${reasons.join(" · ")}` };
}

/** 上一张卡（重写 / 退回的那张）上人点过「改成标准档」吗；更早的卡上点过的一路带下来 */
export function tierForcedBy(prev: CardRow | null | undefined): string | null {
  if (!prev) return null;
  if ((prev.answers as Record<string, unknown> | null)?._tier === "standard") return prev.code;
  const t = prev.payload.tier as { by_human?: string | null } | undefined;
  return t?.by_human ?? null;
}
