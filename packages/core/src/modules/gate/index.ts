import { defineModule } from "../../tools/define.ts";

/** 合入门：gate_check（G8）+ 绕过核对与绕过卡（W2）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "gate", owner: "W2", tools: [] });
