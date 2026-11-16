import { defineModule } from "../../tools/define.ts";

/** 溯源与归因：trace / attribution_propose（G11）（W3）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "trace", owner: "W3", tools: [] });
