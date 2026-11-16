/* ════════════ 状态 ════════════ */
const REVIEW_WAIT={505:120,501:230,498:70,511:30,496:1260};
function hydrate(t){
  t.ref=t.repo==="h5player"?"#"+t.num:t.repo+"#"+t.num;
  if(t.xf){
    const x=EXPLAIN[t.xf];
    t.x={size:x.size,version:x.version,words:x.words,limit:x.limit,audit:x.audit,auditWhy:x.auditWhy,summary:x.summary,file:t.xf};
    t.title=x.title;
    t.agentAttn=x.attention||[];
    t.scope=x.scope_files||[];
    const ids=new Set(x.checks.map(c=>c.id));
    t.checks.forEach(c=>{const e=x.checks.find(k=>k.id===c.id);if(!e){console.error("检查项不在图解里",t.ref,c.id);return}c.name=e.name;c.kind=e.kind;if(e.when)c.when=e.when;ids.delete(c.id)});
    if(ids.size)console.error("图解里的检查项没有证据行",t.ref,[...ids]);
  }else t.agentAttn=[];
  t.checks.forEach(c=>{if(c.when==="合入后"&&c.st==="post")c.st="post"});
  return t;
}
function seed(){
  return {tasks:seedTasks().map(hydrate),asks:seedAsks(),pol:seedPolicy(),leads:seedLeads(),rules:seedRules(),rel:seedReleases(),
    answers:{},polDone:{},handled:[],offline:false,recheck:null,nextLead:42,nextIssue:522,lastGitlab:null,serverMode:"local",
    conn:{gitlab:true,remote:true,ci:true},notify:{ask:true,review:true,intake:true,policy:true,remind30:true,cap:5},copyNodes:{}};
}
let S=seed();
const T=key=>S.tasks.find(t=>t.key===key);
const TN=num=>S.tasks.find(t=>String(t.num)===String(num)&&t.repo==="h5player")||S.tasks.find(t=>String(t.num)===String(num));
const isTest=p=>/(^|\/)test\//.test(p)||/\.test\./.test(p);
const L=id=>S.leads.find(l=>l.id===id);

/* ════════════ 检查项、还缺、门 ════════════ */
const preChecks=t=>t.checks.filter(c=>c.when!=="合入后"&&c.st!=="post");
const postChecks=t=>t.checks.filter(c=>c.when==="合入后"||c.st==="post");
function checkCount(t){const pre=preChecks(t);const miss=(t.ruleMiss||[]).length;return {ok:pre.filter(c=>c.st==="ok").length,n:pre.length+miss,fail:pre.filter(c=>c.st==="fail").length}}
function outScope(t){if(!t.files||!t.scope)return [];return t.files.filter(f=>!isTest(f[0])&&!t.scope.includes(f[0]))}
const askOpen=t=>{const a=S.asks[t.num];return a&&a.task===t.key&&!S.answers[a.id]?a:null};
function missing(t){
  const out=[];
  preChecks(t).forEach(c=>{if(c.st!=="ok")out.push({k:c.st==="fail"?"fail":"miss",lab:ST[c.st][2],text:`${c.id} ${c.kind} · ${c.why||c.from}`,ev:c.id,id:c.id})});
  (t.ruleMiss||[]).forEach(r=>out.push({k:"rule",lab:"规则要求",text:`没有${r.cat}`,go:"rmiss"}));
  (t.comments||[]).forEach((c,i)=>{if(c.c==="没结论")out.push(c.who==="你"?{k:"yours",lab:"你的意见",text:`「${c.t}」`,go:"cmt-"+i}:{k:"cmt",lab:"意见没结论",text:`审核意见「${c.t}」还没结论`,go:"cmt-"+i})});
  (t.deps||[]).forEach(d=>{const dt=T(d);if(dt&&!dt.merged)out.push({k:"dep",lab:"依赖",text:`依赖 ${dt.ref} 还没合入`,dep:d})});
  if(t.x&&!t.x.audit)out.push({k:"audit",lab:"图解核对",text:`图解没通过核对：${t.x.auditWhy.join(" · ")} · 已退回智能体`,go:"explain"});
  return out;
}
function gate(t){
  if(t.bypass)return {k:"bypass"};
  if(t.merged)return {k:"merged"};
  if(!t.mr)return {k:"none"};
  if(S.recheck&&S.recheck.key===t.key)return {k:"re"};
  const m=missing(t);
  if(!m.length)return {k:"green"};
  if(m.some(x=>x.k==="yours"))return {k:"red",why:"等智能体处理你的意见",r:"yours",m};
  if(m.every(x=>x.k==="dep"))return {k:"red",why:"等依赖",r:"dep",m};
  return {k:"red",why:"智能体在补",r:"agent",m};
}
/* 任务事实态（Y4：等你合入 > 等你回答 > 还不能合 > 进行中） */
const STATUS={merge:"等你合入",answer:"等你回答",red:"还不能合 · 智能体在补",dep:"还不能合 · 等依赖",doing:"进行中",accept:"已合入 · 验收中",done:"完成",shelf:"先放着",no:"不做"};
function status(t){
  if(t.shelf)return "shelf"; if(t.dropped)return "no";
  if(t.merged)return t.done?"done":"accept";
  const g=gate(t);
  if(g.k==="green"||g.k==="re")return "merge";
  if(askOpen(t))return "answer";
  if(g.k==="red")return g.r==="dep"?"dep":"red";
  return "doing";
}
function judgeLine(t){
  const g=gate(t);
  if(g.k==="none")return "还没有合入请求";
  if(g.k==="merged"){const p=postChecks(t);return `已合入 ${t.mr} · ${t.merged.at} · `+(p.length?`合入后检查项 ${p.filter(c=>c.st==="ok").length}/${p.length}`:"合入后检查项全过")}
  const c=checkCount(t),post=(g.k==="green"||g.k==="re")?postChecks(t).length:0,parts=[];
  if(!t.checks.length&&!(t.ruleMiss||[]).length)parts.push("规则不要求检查");
  else parts.push(`${post?"合入前":""}检查项 ${c.ok}/${c.n} 通过`);
  if(post)parts.push(`合入后 ${post} 项由人看`);
  const m=g.m||[];
  if(c.fail)parts.push(`${c.fail} 项未通过`);
  const nc=m.filter(x=>x.k==="cmt").length; if(nc)parts.push(`${nc} 条审核意见没结论`);
  if(t.x&&!t.x.audit)parts.push("图解没通过核对");
  else if(g.k==="green"||g.k==="re"||g.r==="dep"||g.r==="yours")parts.push("图解核对通过");
  if(g.r==="yours")parts.push("你的意见还没结论");
  const dep=m.find(x=>x.k==="dep");
  if(dep)parts.push(dep.text);
  else if(g.k==="green"||g.k==="re")parts.push(t.checks.length?`验的就是最新提交 ${t.commit}`:`最新提交 ${t.commit}`);
  else parts.push(`最新提交 ${t.commit}`);
  return parts.join(" · ");
}
/* 要你留意（0–3 条；GIX 算的 + 智能体写的） */
function attention(t){
  const g=gate(t); if(g.k==="merged"||g.k==="none")return [];
  const out=[];
  t.agentAttn.forEach(a=>out.push({src:"智能体写的",text:a,link:"看问答 ›",act:"to-process"}));
  t.checks.filter(c=>c.changed).forEach(c=>out.push({src:"GIX 算的",text:`${c.id} 这条测试第一次失败后被改过`,link:"看改了什么 ›",act:"ev-changed",id:c.id}));
  outScope(t).forEach(f=>out.push({src:"GIX 算的",text:`改到了图解没提的地方：${f[0]}（+${f[1]} −${f[2]}）`,link:"看这个文件的改动 ›",act:"to-file",path:f[0]}));
  (t.comments||[]).forEach(c=>{if(c.c==="不改")out.push({src:"GIX 算的",text:`有一条审核意见不改：「${c.t}」· 理由「${c.why}」`})});
  const a=askOpen(t); if(a&&a.mode==="go")out.push({src:"GIX 算的",text:`智能体先按建议做的发问你还没回答：「${a.q.replace(/？$/,"")}」（按建议 ${a.opts[a.recIdx].t} 在做）`,link:"去回答 ›",href:"#/waiting/ask-"+a.id});
  return out.slice(0,3);
}
function procLine(t){const ask=t.asked?`问过你 ${t.asked} 次`:"问过你 0 次";return `${t.dur} · 约 ${yuan(t.cost)} · ${t.tok} · ${ask} · ${t.rounds}`}

/* ════════════ 等你队列（Z2：按「谁在等」排） ════════════ */
function queue(){
  const it=[];
  Object.values(S.asks).forEach(a=>{if(S.answers[a.id]||a.hidden)return;const t=T(a.task);if(!t)return;it.push({id:"ask-"+a.id,kind:a.mode==="stop"?"ask-stop":"ask-go",grp:a.mode==="stop"?1:3,t,a,waited:a.waited,lab:a.mode==="stop"?"发问 · 停着等你":"发问 · 先按建议做",one:a.q+(a.mode==="go"?`（按建议 ${a.opts[a.recIdx].t} 在做）`:""),href:"#/waiting/ask-"+a.id,f:"ask"})});
  S.tasks.forEach(t=>{const g=gate(t);if(g.k==="green"||g.k==="re")it.push({id:"rv-"+t.key,kind:"review",grp:2,t,waited:REVIEW_WAIT[t.num]??(t.waited||0),lab:"合入审阅",one:t.x?t.x.summary:t.title,href:`#/tasks/${t.key}?from=waiting`,f:"review",re:g.k==="re"})});
  Object.values(S.pol).forEach(p=>{if(S.polDone[p.id])return;const lab={intake:"立项",rule:"审批 · 规则变更",waiver:"审批 · 发版豁免",bypass:"绕过"}[p.kind];it.push({id:p.id,kind:p.kind,grp:p.kind==="intake"?4:5,p,waited:p.waited,lab,one:p.one,href:"#/waiting/"+p.id,f:p.kind==="intake"?"intake":"policy"})});
  it.sort((a,b)=>a.grp-b.grp||b.waited-a.waited);
  return it;
}
function qcounts(){const q=queue();return {all:q.length,review:q.filter(x=>x.f==="review").length,ask:q.filter(x=>x.f==="ask").length,intake:q.filter(x=>x.f==="intake").length,policy:q.filter(x=>x.f==="policy").length}}
function taskCounts(){
  const c={all:S.tasks.length,req:S.tasks.filter(t=>t.type==="req").length,bug:S.tasks.filter(t=>t.type==="bug").length};
  Object.keys(STATUS).forEach(k=>c[k]=0);S.tasks.forEach(t=>c[status(t)]++);
  c.redAll=c.red+c.dep; c.moving=S.tasks.filter(t=>!t.merged&&!t.done&&!t.shelf&&!t.dropped).length;
  c.watch=S.tasks.filter(t=>t.watch&&!t.merged).length;
  return c;
}
/* 发版阻塞（未合入任务 + 待批豁免 + 版本级检查缺 / 未过） */
function blockers(ver){
  const r=S.rel[ver]; if(!r||r.planning||r.shipped)return [];
  const out=[];
  r.tasks.filter(k=>!r.moved.includes(k)).forEach(k=>{const t=T(k);if(!t||t.merged)return;const g=gate(t);
    out.push({k:"task",task:k,text:`${t.ref} 未合入`,why:g.k==="green"||g.k==="re"?"可以合，等你合入":g.k==="red"?(t.x&&!t.x.audit?"还不能合 · 图解没通过核对":g.m.some(x=>x.k==="fail")?`还不能合 · ${g.m.filter(x=>x.k==="fail").length} 项未通过`:`还不能合 · 缺 ${g.m.length} 项`):"还没到"})});
  r.waivers.forEach(w=>{if(w.st==="pending")out.push({k:"waiver",text:`豁免待批 · ${w.text}`,id:w.id})});
  r.vchk.forEach(v=>{if(v.st!=="ok")out.push({k:"vchk",text:`版本级检查 ${v.name} — ${ST[v.st][2]}`,id:v.id})});
  return out;
}
function blockSplit(ver){const b=blockers(ver);return {n:b.length,task:b.filter(x=>x.k==="task").length,waiver:b.filter(x=>x.k==="waiver").length,vchk:b.filter(x=>x.k==="vchk").length}}
function blockSentence(ver){const s=blockSplit(ver);if(!s.n)return "没有阻塞";const p=[];if(s.task)p.push(`${s.task} 个任务未合入`);if(s.waiver)p.push(`${s.waiver} 个豁免待你批`);if(s.vchk)p.push(`版本级检查 ${s.vchk} 项缺证据`);return `还有 ${s.n} 项阻塞：${p.join("，")}`}

/* ════════════ 路由 ════════════ */
let CUR={page:"waiting",parts:[],qs:new URLSearchParams(),anchor:""};
function parseHash(){
  let h=decodeURIComponent(location.hash.replace(/^#/,""))||"/waiting";
  let anchor=""; const ai=h.indexOf("#"); if(ai>=0){anchor=h.slice(ai+1);h=h.slice(0,ai)}
  const [path,qs]=h.split("?"); const parts=path.split("/").filter(Boolean);
  return {page:parts[0]||"waiting",parts,qs:new URLSearchParams(qs||""),anchor,path};
}
function go(h,replace){if(!h.startsWith("#"))h="#"+h;if(replace)history.replaceState(null,"",h);else if(location.hash!==h)location.hash=h;else route();if(replace)route()}
function setQ(k,v,replace=true){const q=new URLSearchParams(CUR.qs);if(v==null||v==="")q.delete(k);else q.set(k,v);const s=q.toString();history[replace?"replaceState":"pushState"](null,"","#"+CUR.path+(s?"?"+s:"")+(CUR.anchor?"#"+CUR.anchor:""));CUR.qs=q}
