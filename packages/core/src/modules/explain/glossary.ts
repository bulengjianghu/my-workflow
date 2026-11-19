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

/**
 * GIX 自己（项目 gix）的词表（IQ-D4）：任务模型 / 图解里常冒出来、人不一定懂的实现词，use 写人话解释。
 * 图解核对把它们当用词建议（advice，不影响 ok）；任务模型核对要求出现时带人话（括号）。界面上点词看 use。
 */
export const GIX_GLOSSARY: readonly GlossaryEntry[] = [
  { word: "离线队列", use: "GIX 连不上时，命令行先把调用存在本机、等连上再发出去的那份清单" },
  { word: "入队", use: "先存进离线清单，等连上再发" },
  { word: "补发", use: "连上以后把存着的调用再发一遍" },
  { word: "只读标记", use: "标明这个调用只看不改；断线时不用存起来补发" },
  { word: "标只读", use: "标明这个调用只看不改；断线时不用存起来补发" },
  { word: "路径转义", use: "git 把中文文件名输出成一串带引号的编码" },
  { word: "八进制编码", use: "像 \\345\\206\\263 这样一串数字，是中文文件名被 git 改写后的样子" },
  { word: "幂等", use: "同一个请求重复做几次，结果和做一次一样" },
  { word: "事务", use: "一组改动要么全成、要么全不成" },
  { word: "加锁", use: "同一时刻只让一个人改，其他人排队" },
  { word: "竞态", use: "两件事同时发生、先后不定，结果就可能错" },
  { word: "迁移", use: "改数据库表结构的脚本，升级时自动跑" },
  { word: "回填", use: "给旧数据补上新加的那一项" },
  { word: "降级", use: "出问题时退一步、用简单的办法先顶上" },
  { word: "兜底", use: "前面都不行时最后的那个做法" },
  { word: "缓存", use: "存一份副本，下次直接用，不再重新取" },
  { word: "轮询", use: "隔一会儿问一次" },
  { word: "鉴权", use: "核对是谁、能不能做这件事" },
  { word: "序列化", use: "把数据写成一段文字（如 JSON）存起来或发出去" },
  { word: "正则", use: "按模式匹配文字的写法" },
  { word: "回调", use: "事情做完后自动通知的那一步" },
  { word: "MR", use: "合入请求" },
];

/** 按项目 key 的预置表（没配过时用；配过以库里为准） */
export const GLOSSARY_PRESETS: Readonly<Record<string, readonly GlossaryEntry[]>> = { gix: GIX_GLOSSARY };
export const presetGlossary = (key: string | null | undefined): readonly GlossaryEntry[] => (key && GLOSSARY_PRESETS[key]) || DEFAULT_GLOSSARY;

/** 项目的名词表：没配过用预置表（项目 gix 用 GIX_GLOSSARY，其余用默认表） */
export async function glossaryOf(q: Queryable, projectId: string): Promise<{ entries: GlossaryEntry[]; is_default: boolean }> {
  const r = await q.query<{ glossary: GlossaryEntry[] | null; key: string }>("select glossary, key from project where id = $1", [projectId]);
  const g = r.rows[0]?.glossary ?? null;
  return g ? { entries: g, is_default: false } : { entries: [...presetGlossary(r.rows[0]?.key)], is_default: true };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 编译成匹配器：长词优先（「解码器」先于「解码」，同一处只报一次）；纯字母数字的词按整词匹配 */
export function compileGlossary(entries: readonly GlossaryEntry[]): Array<GlossaryEntry & { re: RegExp }> {
  return [...entries]
    .sort((a, b) => b.word.length - a.word.length)
    .map((e) => ({ ...e, re: new RegExp(/^[\w-]+$/.test(e.word) ? `(?<![A-Za-z0-9_])${esc(e.word)}(?![A-Za-z0-9_])` : esc(e.word), "g") }));
}
