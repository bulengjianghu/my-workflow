import { clearQueue, dropQueued, flushQueue, queueDirPath, readQueue, QUEUE_LIMIT } from "../queue.ts";
import { loadClientConfig } from "../client.ts";
import { postQueued } from "./call.ts";
import type { Command } from "./types.ts";

const usage = [
  "用法：gix3 queue list            看离线写操作队列",
  "      gix3 queue flush           按序补发（服务不可达时自动停）",
  "      gix3 queue drop <id>       丢掉一条",
  "      gix3 queue clear           清空队列",
].join("\n");



export const queue: Command = {
  name: "queue",
  summary: "离线写操作队列：断线时入队的操作在这里看 / 补发 / 清理",
  async run(args, { out, config }) {
    const cfg = config ?? loadClientConfig(process.env);
    const post = (item: Parameters<typeof postQueued>[1]) => postQueued(cfg, item);
    const dir = queueDirPath();
    const [sub, id] = args;
    if (!sub || sub === "list") {
      const items = readQueue(dir);
      if (!items.length) {
        out("队列是空的");
        return 0;
      }
      for (const it of items) out(`${it.id}  ${it.queued_at}  ${it.tool}  ${it.actor}  ${JSON.stringify(it.input).slice(0, 120)}`);
      out(`共 ${items.length} 条（上限 ${QUEUE_LIMIT}）`);
      return 0;
    }
    if (sub === "flush") {
      const r = await flushQueue(dir, post, out);
      const dropped = r.dropped ? `、丢弃 ${r.dropped}` : "";
      out(`补发完成：发出 ${r.sent}（其中 GIX 拒收 ${r.rejected}、结果未知 ${r.unknown}）${dropped}、剩 ${r.left} 条${r.networkDown ? "（服务不可达，剩余下次再试）" : ""}`);
      return r.networkDown ? 1 : 0;
    }
    if (sub === "drop") {
      if (!id) {
        out(usage);
        return 2;
      }
      out(dropQueued(dir, id) ? `已丢弃 ${id}` : `没有 id=${id} 这条（gix3 queue list 看）`);
      return 0;
    }
    if (sub === "clear") {
      clearQueue(dir);
      out("已清空");
      return 0;
    }
    out(usage);
    return 2;
  },
};
