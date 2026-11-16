import { defineModule } from "../../tools/define.ts";

/** 缺陷子步骤：defect_update（复现 / 根因 / 观测中）（W1）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "defect", owner: "W1", tools: [] });
