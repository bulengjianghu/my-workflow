import { defineModule } from "../../tools/define.ts";

/** 证据：evidence_fetch / verify_register（证据三级、复用 G6、测试指纹 G5）（W2）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "evidence", owner: "W2", tools: [] });
