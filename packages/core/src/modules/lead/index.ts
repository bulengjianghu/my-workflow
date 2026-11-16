import { defineModule } from "../../tools/define.ts";

/** 线索：lead_record / lead_amend / lead_withdraw / lead_list / lead_mark_duplicate（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "lead", owner: "W1", tools: [] });
