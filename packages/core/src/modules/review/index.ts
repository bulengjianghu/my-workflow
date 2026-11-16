import { defineModule } from "../../tools/define.ts";

/** 审核意见：review_finding_add / review_finding_conclude（W2）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "review", owner: "W2", tools: [] });
