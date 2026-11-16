import { defineModule } from "../../tools/define.ts";

/** 领取轮次：task_claim / task_renew / task_release / round_report（G4 handoff）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "round", owner: "W1", tools: [] });
