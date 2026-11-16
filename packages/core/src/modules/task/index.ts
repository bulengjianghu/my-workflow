import { defineModule } from "../../tools/define.ts";

/** 任务：task_list / task_get（八格、关口、下一步）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "task", owner: "W1", tools: [] });
