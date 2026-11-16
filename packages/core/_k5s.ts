import { z } from "zod";
import { allTools } from "./src/modules/registry.ts";
const want = process.argv.slice(2);
function brief(s:any, d=0):string{ if(!s) return "?"; if(s.anyOf) return s.anyOf.map((x:any)=>brief(x,d)).join("|"); if(s.enum) return s.enum.join("|"); if(s.type==="object"&&s.properties&&d<2){ const req=new Set(s.required||[]); return "{"+Object.entries(s.properties).map(([k,v]:any)=>k+(req.has(k)?"":"?")+":"+brief(v,d+1)).join(", ")+"}";} if(s.type==="array") return brief(s.items,d)+"[]"; return s.type||"any"; }
for (const t of allTools()) if (!want.length||want.includes(t.name)) { const js:any = z.toJSONSchema(t.input as any,{io:"input",target:"draft-7",unrepresentable:"any"}); console.log("## "+t.name+"\n"+brief(js)+"\n"); }
