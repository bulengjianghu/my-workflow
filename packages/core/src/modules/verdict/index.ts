import { defineModule } from "../../tools/define.ts";

/** 判定：check_status（六状态）（W2）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "verdict", owner: "W2", tools: [] });
