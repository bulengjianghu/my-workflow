"use strict";
/* ════════════ 数据（真实界面） ════════════
   原型 03-data.js 的示例数据换成空壳：S 的形状与原型一致，由 11-live.js 从服务端（/api/tools/*）读来填充。
   这里只留各页共用的常量。 */
const DEMO_FILES={plan:{},verify:{}};   // 任务 → 图解地址（相对 /ui/，由 11-live.js 按任务填）
const PATHG={core:"src/core/fhls/**",bg:"src/fhls/background*",stats:"src/stats/**",ui:"src/ui/**",other:"其他"};
const PATHG_LV={core:"M",bg:"L",stats:"M",ui:"S",other:null};
/* 线索来源（单色图标 + 文字） */
const SRC={chat:["💬","对话"],meet:["◎","会议"],doc:["▤","文档"],issue:["#","GitLab issue"],cust:["☏","客户反馈"],review:["⑂","合入请求审核"],found:["✦","执行中发现"]};
const SCEN_DEF={};
function seed(){
  return {tasks:{},cards:[],handled:[],escapes:[],leads:[],rules:[],scen:{},suggestions:[],bypasses:[],releases:{},WAITH:{lx:0,pv:0},
    answers:{},inboxFilter:"all",offline:false,frameFail:false,conn:{gitlab:true,remote:true,ci:true},serverMode:"local",
    notify:{inbox:true,blocked:true,round:false,cap:5,merge:true},views:[],seq:{R:0,B:0,L:0,issue:0},lastSrc:null,gen:[],loading:true,project:null,stats:null};
}
let S=seed();
