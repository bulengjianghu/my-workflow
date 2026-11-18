import { z } from "zod";
import { getProject } from "../../repo/project.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { resolveExplain } from "../plan/explain.ts";
import { resolveTask, taskById } from "../task/repo.ts";
import { DEFAULT_GLOSSARY, GlossaryEntry, glossaryOf } from "./glossary.ts";
import { lintExplain, lintSummary, ONE_SCREEN_MAX, LIMITS } from "./lint.ts";
import { activeCheckCodes, openMrChanges } from "./service.ts";

/**
 * 图解核对（K3，X7）：explain_lint 单独试跑；项目技术名词表 glossary_get / glossary_set。
 * plan_submit 时 GIX 自动跑同一套核对，结果存进方案档案；合入门里「图解」缺项按最新一版 + MR 实际改动规模再核一次。
 */

export const explainLintTool = defineTool({
  name: "explain_lint",
  description: [
    "试跑图解核对（不存档、不改任何东西）：结构要素（按篇幅的固定结构，认 data-part 标记与数据块 #gix-explain 的 size）、",
    `正文字数（一屏版 ≤${LIMITS.one_screen} / 标准版 ≤${LIMITS.standard} / 大版 ≤${LIMITS.large}，汉字每个 1、字母数字每串 1；图里的字、代码、可点引用不计）、`,
    "项目技术名词表（命中会给「改用：」）、可点引用（检查项编号存在、代码位置格式 code:路径:行）、篇幅下限",
    `（改动超过 ${ONE_SCREEN_MAX.files} 个文件或 ${ONE_SCREEN_MAX.lines} 行不能交一屏版）。`,
    "给 task 时按任务的检查项、项目名词表、开着的合入请求的改动规模核；不给 task 时给 project（用项目名词表）或都不给（默认名词表）。plan_submit 会自动跑同一套核对。",
  ].join(""),
  input: z.object({
    project: z.string().optional().describe("项目 key；task 写成 项目#号 时可省"),
    task: z.string().optional().describe("任务：项目#issue号 / #号 + project；给了按任务上下文核"),
    explain_html: z.string().optional().describe("图解 HTML；与 explain_path 二选一"),
    explain_path: z.string().optional().describe("图解 HTML 本机文件绝对路径"),
    changes: z.object({ files: z.number().int().min(0), lines: z.number().int().min(0).nullable().optional() }).optional().describe("改动规模（不给时有开着的合入请求就取它的）"),
  }),
  readOnly: true,
  http: { method: "POST", path: "/api/explain/lint" },
  async handler(ctx, i) {
    const ex = await resolveExplain(i);
    if (!ex) throw new GixError("bad_input", "没给图解", "给 explain_path（本机文件绝对路径）或 explain_html");
    let glossary = [...DEFAULT_GLOSSARY];
    let checks: string[] | undefined;
    let changes: { files: number; lines: number | null } | null = i.changes ? { files: i.changes.files, lines: i.changes.lines ?? null } : null;
    if (i.task) {
      const t = await taskById(ctx.deps.db, (await resolveTask(ctx.deps.db, i.task, i.project)).id);
      glossary = (await glossaryOf(ctx.deps.db, t.project_id)).entries;
      checks = await activeCheckCodes(ctx.deps.db, t.id);
      changes ??= await openMrChanges(ctx.deps, t.id);
    } else if (i.project) glossary = (await glossaryOf(ctx.deps.db, (await getProject(ctx.deps.db, i.project)).id)).entries;
    const r = lintExplain(ex.html, { glossary, checks, changes });
    return {
      data: r,
      next: r.ok ? { text: `图解${lintSummary(r)}`, waiting_on: "agent" } : { text: `图解${lintSummary(r)}：按 problems 逐条改，改完再试跑或直接 plan_submit`, waiting_on: "agent" },
    };
  },
});

export const glossaryGet = defineTool({
  name: "glossary_get",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: "看项目技术名词表（图解正文和图里都不该用的词 + 改用的大白话）。没配过返回默认表（is_default=true）。",
  input: z.object({ project: z.string() }),
  readOnly: true,
  http: { method: "GET", path: "/api/projects/:project/glossary" },
  async handler(ctx, i) {
    const p = await getProject(ctx.deps.db, i.project);
    const g = await glossaryOf(ctx.deps.db, p.id);
    return { data: { project: p.key, ...g, count: g.entries.length } };
  },
});

export const glossarySet = defineTool({
  name: "glossary_set",
  description: "改项目技术名词表（只给人 / system）：entries 整表替换，或 add / remove 增删单个词，或 reset 回默认表。",
  input: z.object({
    project: z.string(),
    entries: z.array(GlossaryEntry).optional().describe("整表替换"),
    add: z.array(GlossaryEntry).optional().describe("加词（同名覆盖「改用」）"),
    remove: z.array(z.string()).optional().describe("删词"),
    reset: z.boolean().optional().describe("回到默认表"),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "PUT", path: "/api/projects/:project/glossary" },
  async handler(ctx, i) {
    const p = await getProject(ctx.deps.db, i.project);
    if (!i.reset && !i.entries && !i.add && !i.remove) throw new GixError("bad_input", "没说要怎么改", "给 entries（整表）/ add / remove / reset 之一");
    const cur = (await glossaryOf(ctx.deps.db, p.id)).entries;
    let next: GlossaryEntry[] | null;
    if (i.reset) next = null;
    else {
      next = i.entries ? [...i.entries] : [...cur];
      for (const e of i.add ?? []) next = [...next.filter((x) => x.word !== e.word), e];
      const rm = new Set(i.remove ?? []);
      next = next.filter((x) => !rm.has(x.word));
    }
    await runWrite(ctx.deps.db, ctx.actor, { action: "project.glossary", projectId: p.id, requestId: ctx.requestId }, async (w) => {
      await w.tx.query("update project set glossary = $2, updated_at = now() where id = $1", [p.id, next === null ? null : JSON.stringify(next)]);
      w.emit({ action: "project.glossary", projectId: p.id, subjectType: "project", subjectId: p.id, payload: { reset: !!i.reset, count: next?.length ?? DEFAULT_GLOSSARY.length, added: (i.add ?? []).map((x) => x.word), removed: i.remove ?? [] } });
    });
    const g = await glossaryOf(ctx.deps.db, p.id);
    return { data: { project: p.key, ...g, count: g.entries.length }, next: { text: `${p.key} 技术名词表已${i.reset ? "回到默认表" : "更新"}（${g.entries.length} 个词）`, waiting_on: "none" } };
  },
});

export const module = defineModule({ name: "explain", owner: "W2", tools: [explainLintTool, glossaryGet, glossarySet] });
