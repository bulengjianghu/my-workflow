import { z } from "zod";
import type { Queryable } from "../../db/pool.ts";

/**
 * 项目技术名词表（X7 / 原型 Z8「规则 → 图解标准」）：图解正文和图里的字都不该出现的词，每个词可写「改用：」的大白话。
 * 存 project.glossary（jsonb）；为 null 时用下面的默认表（来自图解模板第 4 版第 5 节，h5player / media-platform 通用）。
 */

export const GlossaryEntry = z.object({
  word: z.string().min(1).max(60).describe("技术名词，如「解码器」；英文按整词匹配（buffer 不会命中 buffering 以外的词）"),
  use: z.string().max(120).optional().describe("改用的大白话，如「把画面解出来的那部分」"),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntry>;

const T = (words: string, use: string): GlossaryEntry[] => words.split("、").map((word) => ({ word, use }));

/** 默认表（TEMPLATE.md 第 5 节，同 check.js TERMS） */
export const DEFAULT_GLOSSARY: readonly GlossaryEntry[] = [
  ...T("写死", "固定只取… / 定死了"),
  ...T("解码器、解码", "把画面解出来的那部分 / 播放器"),
  ...T("缓冲区、缓冲", "攒着的画面（存货）"),
  ...T("回调", "不写，直接说「到时候播放器会…」"),
  ...T("时间戳", "画面的时间 / 第几秒的画面"),
  ...T("轨道", "画面那一路 / 声音那一路"),
  ...T("状态机", "播放器记的状态"),
  ...T("码率", "清晰度 / 要多快的网"),
  ...T("分片、切片", "一段（视频）"),
  ...T("解复用、封装格式", "读文件 / 文件格式"),
  ...T("关键帧", "能单独显示的那一帧"),
  ...T("线程、进程、异步", "不写实现方式，说先后"),
  ...T("函数、变量、字段、枚举、布尔、实例、句柄", "用「…的地方」指代，并写成可点引用"),
  ...T("接口", "对外提供的功能 / 设置项"),
  ...T("参数", "设置项 / 数值"),
  ...T("监听", "留意 / 等着"),
  ...T("渲染", "画到屏幕上"),
  ...T("组件", "界面上的一块"),
  ...T("正则、哈希、内存、堆栈", "换成大白话"),
  ...T("断言", "判断条件"),
  ...T("指纹", "验的是哪一版"),
  ...T("API、SDK、MSE、SourceBuffer、buffer、Buffer、callback、Callback、timestamp、Timestamp、decoder、Decoder、demux、demuxer", "换成大白话"),
  ...T("moov、trak、avcC、box、Box、HLS、FLV、fMP4、ABR、PTS、DTS、GOP", "文件内部名称不写，说「文件头」「画面信息」"),
  ...T("null、undefined、JSON、HTTP", "换成大白话"),
  ...T("MR", "合入请求"),
  ...T("L2、L3", "本机冒烟"),
  ...T("档位、确认强度", "不再分档，只分图解篇幅"),
  ...T("方案图解、验证图解", "图解"),
  ...T("待确认", "等你"),
  ...T("关口", "门"),
  ...T("轮次", "阶段 / 过程"),
  ...T("剧本", "不出现"),
];

/** 项目的名词表：没配过用默认表 */
export async function glossaryOf(q: Queryable, projectId: string): Promise<{ entries: GlossaryEntry[]; is_default: boolean }> {
  const r = await q.query<{ glossary: GlossaryEntry[] | null }>("select glossary from project where id = $1", [projectId]);
  const g = r.rows[0]?.glossary ?? null;
  return g ? { entries: g, is_default: false } : { entries: [...DEFAULT_GLOSSARY], is_default: true };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 编译成匹配器：长词优先（「解码器」先于「解码」，同一处只报一次）；纯字母数字的词按整词匹配 */
export function compileGlossary(entries: readonly GlossaryEntry[]): Array<GlossaryEntry & { re: RegExp }> {
  return [...entries]
    .sort((a, b) => b.word.length - a.word.length)
    .map((e) => ({ ...e, re: new RegExp(/^[\w-]+$/.test(e.word) ? `(?<![A-Za-z0-9_])${esc(e.word)}(?![A-Za-z0-9_])` : esc(e.word), "g") }));
}
