import { defineModule } from "../../tools/define.ts";

/** 我关心的新动静：updates（读 event）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "updates", owner: "W1", tools: [] });
