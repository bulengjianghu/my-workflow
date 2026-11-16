import { defineModule } from "../../tools/define.ts";

/** 项目规则与回归场景：命中计算、档位上调、守下限对照（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "rule", owner: "W1", tools: [] });
