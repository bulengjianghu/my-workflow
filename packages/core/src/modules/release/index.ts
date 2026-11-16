import { defineModule } from "../../tools/define.ts";

/** 发版：release_create / release_status（G12）（W3）。工具在本目录写，service.ts 放业务逻辑，SQL 放 repo.ts；只改本目录。 */
export const module = defineModule({ name: "release", owner: "W3", tools: [] });
