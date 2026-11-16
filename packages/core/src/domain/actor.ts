import { z } from "zod";

/** 请求方身份：人 / 智能体会话 / 系统任务（定时对账等）。不防伪造（一期威胁模型只防出错）。 */
export const Actor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("human"), id: z.string().min(1) }),
  z.object({ kind: z.literal("agent"), id: z.string().min(1) }),
  z.object({ kind: z.literal("system"), id: z.string().min(1) }),
]);
export type Actor = z.infer<typeof Actor>;

export const actorText = (a: Actor): string => `${a.kind}:${a.id}`;

/** 解析 `human:<名>` / `agent:<会话 id>` / `system:<名>`；不合法返回 null。 */
export function parseActor(s: string | undefined | null): Actor | null {
  if (!s) return null;
  const m = /^(human|agent|system):(.+)$/.exec(s.trim());
  if (!m) return null;
  return { kind: m[1] as Actor["kind"], id: m[2]! };
}
