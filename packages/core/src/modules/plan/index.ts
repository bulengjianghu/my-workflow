import { defineModule } from "../../tools/define.ts";

/** 方案与验证设计：plan_submit / verify_submit（版本、锁定、守下限 G3）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "plan", owner: "W1", tools: [] });
