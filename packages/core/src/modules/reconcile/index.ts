import { defineModule } from "../../tools/define.ts";

/** 在途对账：定时生成提醒（G10）（W3）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "reconcile", owner: "W3", tools: [] });
