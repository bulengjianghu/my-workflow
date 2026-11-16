import { defineModule } from "../../tools/define.ts";

/** 立项：intake_draft（合并拆分线索、档位、按 G1 出立项卡或跳过）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "intake", owner: "W1", tools: [] });
