import { defineModule } from "../../tools/define.ts";

/** 待确认卡：card_list / card_get / card_decide（G7，卡确认后推进阶段 G2）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "card", owner: "W1", tools: [] });
