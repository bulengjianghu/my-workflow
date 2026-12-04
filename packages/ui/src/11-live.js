"use strict";
/* ════════════ 11-live：接服务端（K4，界面第 4 版） ════════════
   原型第 4 版的渲染与交互原样保留；这里做三件事（沿用 W5-D1）：
   1. 数据层：调 /api/tools/<name>（同源，令牌与身份由服务端注入 window.GIX3_BOOT），用 10-map.js 换算成原型 S 的形状；
   2. 覆盖原型里绑死示例数据的函数（同名 function 声明在后面的脚本里覆盖前面的）；
   3. 写操作只调现有工具：card_decide via=ui（乐观移除 + 5 秒撤销，到期才提交，W5-D3）、review_reject（「打回」，服务端顺带记审核意见并重判门）、review_question（「追问」）、
      lead_record / lead_withdraw / lead_mark_duplicate、rule_upsert、release_mark_ready、task_open。合入由人在 GitLab 点，界面只跳链接。 */
const BOOT=window.GIX3_BOOT||{};
const ME=String(BOOT.actor||"human:me").replace(/^human:/,"");
const PENDING=new Set();      // 已在界面上处理、还没提交到服务端的卡（撤销窗口内）
const LV={projects:[],main:null,explain:{},stats:{},glossary:{},loaded:false,
  /* PA-D1：归档的项目。默认不列；设置里打开「显示已归档项目」才连它们的历史一起读（只读） */
  archived:new Set(),projPath:{},showArchived:store.get("gix-show-archived")==="1"};
let LOADING=null, OFFT=null;

/* ── 调工具 ── */
async function api(tool,body){
  let r;
  try{r=await fetch(`/api/tools/${tool}`,{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${BOOT.token||""}`,"x-gix3-actor":BOOT.actor||"human:me"},body:JSON.stringify(body||{})})}
  catch(e){const err=new Error("服务连不上");err.code="offline";throw err}
  let j=null;try{j=await r.json()}catch(e){}
  if(!j||!j.ok){const err=new Error((j&&j.message)||`HTTP ${r.status}`);err.code=j&&j.code;err.hint=j&&j.hint;throw err}
  return j;
}
const soft=p=>p.catch(()=>null);
async function explainBlock(url){
  const p=lvExplainPath(url); if(!p)return null;
  if(p in LV.explain)return LV.explain[p];
  try{const r=await fetch("/explain/"+p);LV.explain[p]=r.ok?lvExplainBlock(await r.text()):null}catch(e){LV.explain[p]=null}
  return LV.explain[p];
}

/* ════════ 读取并换算成原型 S ════════ */
async function loadAll(){
  if(LOADING)return LOADING;
  LOADING=(async()=>{
    try{
      const pl=await api("project_list",LV.showArchived?{include_archived:true}:{});
      const rows=pl.data.projects||[];
      LV.projects=rows.map(p=>p.key);
      LV.archived=new Set(rows.filter(p=>p.archived_at).map(p=>p.key));
      LV.projPath=Object.fromEntries(rows.map(p=>[String(p.gitlab_path||"").toLowerCase(),p.key]));
      // 默认项目只在没归档的里挑：归档的项目只读，不在这上面新建任务、录线索
      const active=LV.projects.filter(k=>!LV.archived.has(k));
      LV.main=BOOT.project&&active.includes(BOOT.project)?BOOT.project:active[0]||LV.projects[0]||null;
      const per=await Promise.all(LV.projects.map(async project=>{
        const P={project}, frozen=LV.archived.has(project);
        // C1：发版冻结，界面不再读 release_status；规则只读（rule_list 读不到不影响别的页）
        const [tl,cl,ll,rl,st,gl]=await Promise.all([api("task_list",{...P,include_closed:true}),api("card_list",P),api("lead_list",P),soft(api("rule_list",P)),soft(api("stats",P)),soft(api("glossary_get",P))]);
        const tasks=await Promise.all(tl.data.tasks.map(async row=>{
          const v=(await api("task_get",{...P,task:row.ref,detail:"full"})).data;
          const hasCk=((v.checks&&v.checks.rule)||[]).length+((v.checks&&v.checks.agent)||[]).length;
          const [ev,ex]=await Promise.all([hasCk?soft(api("evidence_list",{...P,task:row.ref})).then(x=>x?x.data.evidence:[]):[],v.plan?explainBlock(v.plan.explain_url):null]);
          return {v,ev,ex};
        }));
        // PA-D1：归档项目在途的卡不再进「等你」（只读历史），不取卡详情
        const cards=await Promise.all((frozen?[]:cl.data.cards).map(c=>api("card_get",{...P,card:c.code}).then(x=>x.data)));
        return {project,tasks,cards,leads:ll.data.leads,rules:rl?rl.data.rules:[],scen:rl?rl.data.scenarios||[]:[],rels:[],stats:st&&st.data,glossary:gl&&gl.data};
      }));
      const keep={answers:S.answers,polDone:S.polDone,handled:S.handled,notify:S.notify,serverMode:S.serverMode};
      const NS=Object.assign(seed(),keep,{offline:false});
      NS.tasks=[];NS.asks={};NS.askList=[];NS.pol={};NS.leads=[];NS.rules=[];NS.rel={};NS.startCards=[];NS.backCards=[];NS.archCards=[];
      SCENARIOS.splice(0,SCENARIOS.length);
      for(const k in REVIEW_WAIT)delete REVIEW_WAIT[k];
      let glOk=null, ghOk=null;
      for(const p of per){
        LV.stats[p.project]=p.stats;LV.glossary[p.project]=p.glossary||null;
        p.tasks.forEach(({v,ev,ex})=>{const t=lvTask(v,{me:ME,mainProject:LV.main,evidence:ev,explain:ex});if(LV.archived.has(p.project))t.archived=true;NS.tasks.push(t);
          // 连接状态按托管端分开看（GH-D1）：各自的项目取到 issue 才算通；本地托管的项目不算到 GitLab 头上
          if(v.issue){const got=!!v.issue.fetched;if(v.forge==="github")ghOk=(ghOk||false)||got;else if(v.forge!=="local")glOk=(glOk||false)||got}});
        const intakeOf={};
        p.cards.forEach(c=>{
          if(PENDING.has(c.code))return;
          if(c.type==="start"){NS.startCards.push(Object.assign({},c,{project:p.project}));return} // P1 开始门卡：12-start-gate.js 渲染
          if(c.type==="back"){NS.backCards.push(Object.assign({},c,{project:p.project}));return} // P2 回开始门：13-back-to-start.js 渲染
          if(c.type==="arch"){NS.archCards.push(Object.assign({},c,{project:p.project}));return} // 融合 W4 G10 说明书卡：14-board.js 渲染
          if(c.type==="ask"){const tk=c.task?lvRefKey(c.task.ref,p.project):null;const a=lvAsk(c,tk);NS.askList.push(a);
            const t=NS.tasks.find(x=>x.key===tk);if(t&&(!NS.asks[t.num]||(NS.asks[t.num].mode==="go"&&a.mode==="stop")))NS.asks[t.num]=a;return}
          const pol=lvPolicy(c,ME);pol.id={intake:"in-",bypass:"by-",waiver:"wv-",rule:"ap-"}[pol.kind]+c.code;pol.project=p.project;NS.pol[pol.id]=pol;
          if(pol.kind==="intake")(pol.draft.lead_codes||[]).forEach(l=>intakeOf[l]=pol.id);
        });
        p.leads.forEach(l=>NS.leads.push(Object.assign(lvLead(l,{me:ME,project:p.project,intakeCard:intakeOf[l.code]}),{repo:p.project})));
        const rules=p.rules.map(r=>lvRule(r,p.project));NS.rules.push(...rules);
        p.scen.forEach(s=>SCENARIOS.push(Object.assign(lvScenario(s,rules),{repo:p.project})));
        p.rels.forEach(r=>{const x=lvRelease(r,p.project);x.project=p.project;NS.rel[NS.rel[r.version]?`${p.project}:${r.version}`:r.version]=x});
      }
      NS.tasks.forEach(t=>t.deps.forEach(d=>{const o=NS.tasks.find(x=>x.key===d);if(o)o.depBy.push(t.key)}));
      NS.tasks.forEach(t=>{if((t._g.k==="green"||t._g.k==="re")&&!t.archived)REVIEW_WAIT[t.num]=lvMins(t.gateAt)});
      NS.askList.sort((a,b)=>(a.mode==="stop"?0:1)-(b.mode==="stop"?0:1)||b.waited-a.waited);
      NS.conn={gitlab:glOk,github:ghOk,remote:null,ci:null};
      S=NS;LV.loaded=true;
      if(OFFT){clearInterval(OFFT);OFFT=null}
    }catch(e){
      if(e.code==="offline"){S.offline=true;if(!OFFT)OFFT=setInterval(()=>reload(),10000)}
      else toast("读取失败："+e.message,{bad:true});
    }finally{LOADING=null}
  })();
  return LOADING;
}
async function reload(){await loadAll();if(LV.loaded)render()}

/* 卡的提交（撤销窗口到期后才发） */
function submitCard(code,body,what){
  return api("card_decide",Object.assign({via:"ui",card:code},body)).then(()=>{PENDING.delete(code);return reload()})
    .catch(e=>{PENDING.delete(code);toast(`${what||code} 没提交成功：${e.message}`,{bad:true});reload()});
}
function deferCard(code,project,body,text,apply,o){
  PENDING.add(code);
  const ok=withUndo(text,apply,Object.assign({},o||{},{onExpire:()=>submitCard(code,Object.assign({project},body),text),onUndo:()=>{PENDING.delete(code);setTimeout(reload,50)}}));
  if(!ok)PENDING.delete(code);
  return ok;
}

/* ════════ 覆盖：门、状态、留意、队列 ════════ */
function gate(t){return t._g||{k:"none"}}
/** 服务端标的旧规则门判（task/view.ts gateOf：rules_version 为 null / 过低时带 stale:true） */
function lvLegacyGate(t){const g=t&&t._v&&t._v.gate;return !!(g&&g.stale===true)}
function missing(t){return gate(t).m||[]}
/* 证据级别标签：在原型四种之外加「本机 runner」（决策 R-D3，低于 CI 的独立证据） */
function tierTag(k){
  if(k==="ind")return '<span class="tier ind"><span class="sq"></span>独立</span>';
  if(k==="seal")return `<span class="tier seal"><span class="sq"></span>工具封存</span>`;
  if(k==="runner")return '<span class="tier seal" title="GIX 在本机干净工作区跑登记的命令；低于 CI"><span class="sq"></span>本机 runner</span>';
  if(k==="self")return '<span class="tier self">自述 · 只作参考</span>';
  if(k==="hum")return '<span class="tier ind"><span class="sq"></span>人工勾选</span>';
  return '<span class="faint xs">—</span>';
}
function outScope(t){if(!t.files)return [];return t.files.filter(f=>f[4]===false&&!isTest(f[0]))}
function status(t){
  if(t.shelf)return "shelf"; if(t.dropped)return "no";
  if(t.merged)return t.done?"done":"accept";
  const g=gate(t);
  if(g.k==="green"||g.k==="re")return "merge";
  if(askOpen(t))return "answer";
  if(g.k==="red")return g.r==="dep"?"dep":"red";
  return "doing";
}
function auditTxt(x){return x.audit===true?"核对通过":x.audit===false?"核对没过":"核对 —"}
/* S5：不再显示字数 / 篇幅上限 */
function sizeTxt(x){return `方案 ${x.version} · ${x.audit===true?"引用核对通过":x.audit===false?"核对没过":"核对 —"}`}
function judgeLine(t){
  const g=gate(t);
  if(g.k==="none")return g.unjudged?`有合入请求 ${t.mr||""}，门还没判`:"还没有合入请求";
  if(g.k==="merged"||g.k==="bypass"){const p=postChecks(t);return `已合入 ${t.mr||""} · ${t.merged?t.merged.at:"—"} · `+(p.length?`合入后检查项 ${p.filter(c=>c.st==="ok").length}/${p.length}`:"合入后检查项全过")}
  const c=checkCount(t),green=g.k==="green"||g.k==="re",post=green?postChecks(t).length:0,parts=[];
  if(!t.checks.length&&!(t.ruleMiss||[]).length)parts.push(t.noRule?"规则不要求检查":"还没有检查项");
  else parts.push(`${post?"合入前":""}检查项 ${c.ok}/${c.n} 通过`);
  if(post)parts.push(`合入后 ${post} 项`);
  const m=g.m||[];
  if(c.fail)parts.push(`${c.fail} 项未通过`);
  const nc=m.filter(x=>x.k==="cmt").length; if(nc)parts.push(`${nc} 条审核意见没结论`);
  if(t.x)parts.push(t.x.audit===true?"图解核对通过":t.x.audit===false?"图解没通过核对":"图解核对 —");
  if(g.r==="yours")parts.push("你的意见还没结论");
  const dep=m.find(x=>x.k==="dep");
  if(dep)parts.push(dep.text);
  if(t.commit)parts.push(green&&t.checks.length?`验的就是最新提交 ${t.commit}`:`最新提交 ${t.commit}`);
  return parts.join(" · ");
}
/* 第 17 版 X1：「要你留意」不再在客户端另算——放行门首层的对照、证据、结论都读服务端 release_state / brief（10-x-release.js） */
function queue(){
  const it=[];
  (S.askList||[]).forEach(a=>{if(S.answers[a.id])return;const t=T(a.task);if(!t)return;
    it.push({id:"ask-"+a.id,kind:a.mode==="stop"?"ask-stop":"ask-go",grp:a.mode==="stop"?1:3,t,a,waited:a.waited,lab:a.mode==="stop"?"发问 · 停着等你":"发问 · 先按建议做",one:a.q+(a.mode==="go"&&a.hasRec?`（按建议 ${a.opts[a.recIdx].t} 在做）`:""),href:"#/waiting/ask-"+a.id,f:"ask"})});
  // Codex r3 F11：旧规则下的门判（服务端 gate.stale===true）不进合入审阅队列；lvGate 已把它判成红，这里再按服务端标志兜一层
  S.tasks.forEach(t=>{const g=gate(t);if((g.k==="green"||g.k==="re")&&!t.merged&&!t.archived&&!g.legacy&&!lvLegacyGate(t))it.push({id:"rv-"+t.key,kind:"review",grp:2,t,waited:REVIEW_WAIT[t.num]||0,lab:"合入审阅",one:g.rs?g.rs.line:t.title,href:`#/tasks/${t.key}?from=waiting`,f:"review",re:g.k==="re"})});
  Object.values(S.pol).forEach(p=>{if(S.polDone[p.id])return;const lab={intake:"立项",rule:"审批 · 规则变更",waiver:"审批 · 发版豁免",bypass:"绕过"}[p.kind];
    it.push({id:p.id,kind:p.kind,grp:p.kind==="intake"?4:5,p,waited:p.waited,lab,one:p.one,href:"#/waiting/"+p.id,f:p.kind==="intake"?"intake":"policy"})});
  lvSelfItems(S.tasks.filter(t=>!t.archived)).forEach(x=>{if(!S.polDone[x.id])it.push(x)});
  // P1 开始门卡（12-start-gate.js）：和立项同一组
  (S.startCards||[]).forEach(c=>{const id="st-"+c.code;if(S.polDone[id])return;const t=c.task?T(lvRefKey(c.task.ref,c.project)):null;
    it.push({id,kind:"start",grp:4,t,c,waited:c.waited_minutes||0,lab:c.payload&&c.payload.revoked_from?"开始门 · 撤销后重新确认":c.payload&&c.payload.rewrite?"开始门 · 重写回来":"开始门",one:(c.start&&c.start.line)||c.title,href:"#/waiting/"+id,f:"intake"})});
  // P2 回开始门待答的提案（13-back-to-start.js）：先加最小入口，和开始门同一组；分组重排是 P4
  (S.backCards||[]).forEach(c=>{const id="bk-"+c.code;if(S.polDone[id])return;const t=c.task?T(lvRefKey(c.task.ref,c.project)):null;if(!t)return;
    it.push({id,kind:"back",grp:4,t,c,waited:c.waited_minutes||0,lab:"回开始门 · "+((c.back&&c.back.case_label)||"重新授权"),one:c.title,href:`#/back/${t.key}/${c.code}`,f:"intake"})});
  it.sort((a,b)=>a.grp-b.grp||b.waited-a.waited);
  return it;
}
function railHTML(sel){
  const q=queue();
  return `<button class="rail-t" data-act="qopen" title="展开队列">≡<span class="count">${q.length}</span></button>${q.map(x=>{const ch={"ask-stop":"问","ask-go":"问",review:"审",intake:"项",start:"始",back:"回",self:"建",rule:"批",waiver:"批",bypass:"绕"}[x.kind];return `<a class="ri ${x.id===sel?"on":""} ${x.kind==="ask-stop"?"stop":""}" href="${x.href}" title="${esc(x.lab)} · ${esc(x.t?x.t.ref+" "+x.t.title:x.p.title)}"><b>${ch}</b><small>${esc(x.t?String(x.t.ref).replace("media-platform","mp"):x.p.code)}</small><i>${esc(x.waited>=1440?Math.round(x.waited/1440)+" 天":x.waited>=60?Math.floor(x.waited/60)+" 时":x.waited+" 分")}</i></a>`}).join("")}`;
}

/* ════════ 覆盖：审阅页 ════════ */
const extA=(label,url)=>url?`<a class="ext" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ${ICON.ext}</a>`:`<span class="faint">${esc(label)}</span>`;
function nudgeText(t){
  const g=gate(t);
  if(g.r==="dep")return `继续做 ${t.ref}：${g.m.filter(x=>x.k==="dep").map(x=>x.text.replace(/^依赖 (\S+) 还没合入$/,"$1")).join("、")} 合入后重新判定`;
  if(g.r==="yours"){const y=(t.comments||[]).filter(c=>c.who==="你"&&c.c==="没结论").pop();return `继续做 ${t.ref}：${y?y.t:"处理我的审核意见"}`}
  const m=g.m||[];return `继续做 ${t.ref}：${m.length?m.map(x=>x.text).join("；"):"补齐还缺的检查项"}`;
}
function conclHTML(t,from){
  const g=gate(t), re=g.k==="re";
  const yb=re?`<div class="ybar" role="status">↻ 你打开后又有新提交 <b>${esc(t.commit||"")}</b>，正在重新判定</div>`:"";
  const watch=(t.watch&&!t.merged?`<p class="watchl">${t.watch.ic} 需要留意 · ${esc(t.watch.t)}${t.watch.d?" · "+esc(t.watch.d):""}</p>`:"")+(t.glFail?`<p class="watchl">⚠ 门的结果没写到托管端：${esc(t.glFail)}（下次判定再写）</p>`:"")+(t.archived?`<p class="watchl">⛔ 项目 ${esc(t.repo)} 已归档：只读，历史照常查</p>`:"");
  const mr=t.mr?`合入请求 ${extA(t.mr,t.mrUrl)}`:"还没有合入请求";
  return `<section class="concl card" id="concl">
    <div class="cm">
      <div class="trow">${tyTag(t.type)}<h1><span class="ref">${esc(t.ref)}</span> ${esc(t.title)}</h1><span class="meta">${esc(t.repo)} · ${mr} · issue ${t.issueUrl?`<a class="ext" href="${esc(t.issueUrl)}" target="_blank" rel="noopener">↗</a>`:"—"}</span></div>
      ${yb}
      <div class="grow-row">${gateTag(g)}<span class="judge ${re?"struck":""}">${esc(judgeLine(t))}</span></div>
      ${watch}${modelHTML(t)}${missHTML(t,g)}${judgeHTML5(t)}
      ${mlinksHTML(t,g)}
    </div>
    <aside class="ca">${actionsHTML(t,from)}</aside>
  </section>`;
}
function mlinksHTML(t,g){
  if(g.k==="none"||g.k==="merged"||g.k==="bypass")return "";
  const dep=g.r==="dep"?g.m.find(x=>x.k==="dep"&&T(x.dep)):null;
  return `<div class="mlinks">${dep?`<a class="tlink" href="#/tasks/${dep.dep}">去 ${esc(T(dep.dep).ref)} →</a>`:""}${qBtn(t,"task:all","看不懂？追问")}</div>`;
}
function xslot(file,view,cls,embed){return `<div class="xslot ${cls||""}" data-src="/explain/${file}?view=${view}" data-embed="${embed?1:0}"></div>`}
function explainHTML(t){
  if(!t.x)return `<section class="xcard card" id="explain"><div class="xc-h"><h2>图解</h2></div><div class="xempty">智能体还没交方案<small>交了方案，这里显示最新一版图解；检查项和改动文件也会跟着出来</small></div></section>`;
  const x=t.x, big=x.size==="大版";
  const adv=(x.advice||[]).length?`<div class="xadv">用词建议（不挡门）：${esc(x.advice.join(" · "))}</div>`:"";
  const head=`<div class="xc-h"><h2>图解 <small class="faint">· 方案模型</small></h2><span class="xsz ${x.audit===false?"bad":""}">${esc(sizeTxt(x))}</span>${big&&x.audit!==false?`<a class="btn sm sp" href="#/explain/${t.key}">全屏 <kbd>F</kbd></a>`:""}</div>`;
  if(x.audit===false&&!UI.showFailed[t.key])return `<section class="xcard card" id="explain">${head}<div class="xfail">图解没通过核对：${esc(x.auditWhy.join(" · ")||"—")} · 已退回智能体</div>${adv}<div class="xfold"><button class="btn sm" data-act="show-failed" data-key="${t.key}">仍然看这一版</button><span class="faint xs">智能体按核对意见改完后，这里换成新的一版</span></div></section>`;
  const fail=(x.audit===false?`<div class="xfail">图解没通过核对：${esc(x.auditWhy.join(" · ")||"—")} · 已退回智能体</div>`:"")+adv;
  const body=x.file?xslot(x.file,big?"preview":"full","",true)+(big?`<div class="xmore"><a href="#/explain/${t.key}">看完整图解（含怎么证明的、关键流程图）→</a></div>`:""):`<div class="xnative"><p class="xn1">${esc(x.summary)}</p><p class="faint xs">这一版方案没有附图解文件</p></div>`;
  return `<section class="xcard card" id="explain">${head}${fail}${body}</section>`;
}
function filesHTML(t){
  if(!t.files)return `<section class="card fcard" id="files"><div class="fsum static"><b>改动文件</b><span class="muted">${t.unpushed?"还没推送":t.mr?"没取到改动":"还没有"}</span></div></section>`;
  const num=(f,i)=>f[i]==null?null:f[i];
  const known=t.files.every(f=>num(f,1)!=null);
  const add=known?t.files.reduce((a,f)=>a+f[1],0):null,del=known?t.files.reduce((a,f)=>a+f[2],0):null,out=outScope(t);
  const scopeKnown=t.files.some(f=>f[4]!=null);
  const sumTxt=`改了 ${t.files.length} 个文件${known?` +${add} −${del}`:""} · ${!scopeKnown?"还没有方案影响范围可比":out.length?`<b class="warnt">${out.length} 个图解没提</b>`:"都在方案写的影响范围里"}（测试文件不参与比对）`;
  const diff=t.mrUrl?t.mrUrl+"/diffs":null;
  const rows=t.files.map(f=>{const test=isTest(f[0]);
    const sc=test?'<span class="faint">测试 · 不参与比对</span>':f[4]===true?'<span class="okt">✓ 在影响范围里</span>':f[4]===false?'<span class="chg">图解没提</span>':'<span class="faint">—</span>';
    return `<tr class="${UI.hlFile===f[0]?"flash":""}" data-path="${esc(f[0])}"><td class="mono">${esc(f[0])}${f[3]?` <span class="faint xs">（${f[3]}）</span>`:""}</td><td class="r okt num">${f[1]==null?"—":"+"+f[1]}</td><td class="r badt num">${f[2]==null?"—":"−"+f[2]}</td><td>${sc}</td><td class="r">${extA("看改动",diff)}</td></tr>`}).join("");
  return `<section class="card fcard" id="files"><details class="fold" data-act="fold" data-k="files-${t.key}" ${UI.rvOpen["files-"+t.key]?"open":""}><summary class="fsum"><b>改动文件</b><span class="muted">${sumTxt}</span></summary>
    <div class="tw"><table class="tbl"><thead><tr><th>文件</th><th class="r">+</th><th class="r">−</th><th>影响范围（图解里写的）</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></details></section>`;
}
function nodeHTML(t,n,i){
  const k=NK[n.k]||NK.stage;
  let extra="";
  if(n.q)extra+=`<blockquote>${esc(n.q)}${n.opts?`<small>${esc(n.opts)}</small>`:""}${n.pending&&!S.answers[n.card]?` <a class="golink" href="#/waiting/ask-${esc(n.card)}">${n.title.includes("停着")?"停着等你回答 →":"等你回答 →"}</a>`:""}</blockquote>`;
  if(n.quote)extra+=`<blockquote class="you">${esc(n.quote)}</blockquote>`;
  if(n.cm&&n.cm.length){const open=UI.rvOpen["n-"+t.key+i];extra+=`<button class="tlink" data-act="node-cm" data-k="n-${t.key}${i}">${open?"收起意见 ▾":"展开意见 ▸"}</button>${open?`<ul class="ncm">${n.cm.map(j=>{const c=t.comments[j];return c?`<li>「${esc(c.t)}」→ ${esc(c.c)}${c.commit?" · 提交 "+esc(c.commit):""}${c.why?" · "+esc(c.why):""}${c.lead?" · 线索 "+esc(c.lead):""}</li>`:""}).join("")}</ul>`:""}`}
  if(n.old){const ok=t.key+"#"+i, open=UI.oldOpen[ok];extra+=`<button class="tlink" data-act="old-open" data-key="${esc(ok)}">${open?"收起这一版图解 ▾":"看这一版图解 ▸"}</button>${open?`<div class="oldx"><div class="oldbar">旧版 · 方案 v${n.ver} · ${esc(n.t)} · 已被后面的版本取代</div>${xslot(n.old,"full","old")}</div>`:""}`}
  const hide=UI.procQA[t.key]&&!["ask","ans","review","you"].includes(n.k);
  return `<li class="nd ${n.k} ${hide?"hide":""}"><span class="ni">${k[0]}</span><div class="nb"><div class="nl"><span class="nt">${esc(n.t)}</span><span class="nk">${k[1]}</span><b>${esc(n.title)}</b>${n.note?`<span class="muted"> · ${esc(n.note)}</span>`:""}</div>${extra}</div></li>`;
}
/* ════ D3 审阅页三层：结论层（30 秒：门能不能合、缺什么、谁来补、要你做什么）→ 理由层（3 分钟：关键决策、问答原话、审核结论、改动范围）→ 下钻（≤ 2 次点击：证据、历史 / 废弃方案、执行记录） ════ */
const cutT=(s,n)=>{s=String(s??"");return s.length>n?s.slice(0,n-1)+"…":s};
const slD=x=>x>0?lvDur(x):"0";
function whoTag(w){return w&&LV_WHO[w]?`<span class="who w-${w}">${esc(LV_WHO[w])}</span>`:""}
function missHTML(t,g){
  if(g.k!=="red")return "";
  const by={};g.m.forEach(m=>{if(m.who)by[m.who]=(by[m.who]||0)+1});
  const sumWho=Object.keys(by).length?` <small class="faint">${Object.entries(by).map(([w,n])=>`${LV_WHO[w]||w} ${n}`).join(" · ")}</small>`:"";
  return `<div class="missl"><h3>还缺 ${g.m.length} 项${sumWho}</h3>${g.m.map(m=>{
    const tag=`<span class="mtag m-${m.k}">${m.k==="miss"?"○ ":m.k==="fail"?"✕ ":m.k==="cmt"||m.k==="yours"?"◐ ":""}${esc(m.lab)}</span>`;
    const act=m.ev?`data-act="ev" data-key="${t.key}" data-id="${m.ev}"`:m.dep?`data-act="go" data-href="#/tasks/${m.dep}"`:m.go?`data-act="scroll" data-to="${m.go}"`:"";
    return `<button class="mi" ${act}>${tag}<span class="grow">${esc(cutT(m.text,140))}</span>${whoTag(m.who)}<span class="chev">›</span></button>`}).join("")}</div>`;
}
/* 理由层 */
function whyHTML(t){
  const parts=[];
  const lastDec=t.decisions.length?t.decisions.filter(d=>d.n===t.decisions[t.decisions.length-1].n):[];
  if(lastDec.length)parts.push(`<div class="why-b"><h3>关键决策 <small class="faint">第 ${lastDec[0].n} 段汇报${t.decisions.length>lastDec.length?` · 全部 ${t.decisions.length} 条在档案里`:""}</small></h3><ul class="bul2">${lastDec.slice(0,5).map(d=>`<li>${esc(cutT(d.text,160))}</li>`).join("")}</ul></div>`);
  if(t.rejected.length)parts.push(`<div class="why-b"><h3>没选的方案</h3><ul class="bul2">${t.rejected.slice(0,3).map(r=>`<li><b>${esc(cutT(r.option,60))}</b>：${esc(cutT(r.why,120))}</li>`).join("")}</ul></div>`);
  if(t.qa.length)parts.push(`<div class="why-b"><h3>问过你 ${t.qa.length} 次</h3>${t.qa.map(a=>`<div class="qa"><p class="q">问：${esc(a.q)}</p>${a.ans?`<p class="a">${esc(a.ans.by)}答：${a.ans.label?`<b>${esc(a.ans.label)}</b>`:""}${a.ans.quote&&a.ans.quote!==a.ans.label?` 「${esc(a.ans.quote)}」`:""}</p>`:`<p class="a pend">${a.mode==="proceeding"?"还没答（智能体先按建议做）":"还没答（停着等你）"} <a class="golink" href="#/waiting/ask-${esc(a.code)}">去回答 →</a></p>`}</div>`).join("")}</div>`);
  const cm=t.comments||[];
  if(cm.length){const cnt={};cm.forEach(c=>cnt[c.c]=(cnt[c.c]||0)+1);
    parts.push(`<div class="why-b"><h3>审核意见 ${cm.length} 条</h3><p class="sm">${Object.entries(cnt).map(([k,n])=>`${n} 条${k}`).join(" · ")} <a class="tlink" href="#" data-act="scroll" data-to="comments">看结论 ›</a></p></div>`)}
  if(t.files){const out=outScope(t);parts.push(`<div class="why-b"><h3>改动范围</h3><p class="sm">改了 ${t.files.length} 个文件 · ${out.length?`<b class="warnt">${out.length} 个方案没提</b>：${esc(out.slice(0,3).map(f=>f[0]).join("、"))}`:"都在方案写的影响范围里"} <a class="tlink" href="#" data-act="scroll" data-to="files">看文件 ›</a></p></div>`)}
  if(!parts.length)return "";
  return `<section class="card whycard" id="why"><div class="sec-h"><h2>为什么这样做</h2><small>决策、问答原话、审核结论、改动范围</small></div><div class="whyg">${parts.join("")}</div></section>`;
}
/* 耗时切片条（D2） */
function sliceBar(sl,cs){
  if(!sl||!sl.total_ms)return "";
  const seg=[["agent",sl.agent_ms,"智能体在干活"],["human",sl.human_ms,"等人"],["ext",sl.external_ms,"等外部"],["unk",sl.unclassified_ms,"未归类"]].filter(x=>x[1]>0);
  const pc=x=>Math.max(0.5,Math.round(x/sl.total_ms*1000)/10);
  const det=[sl.human&&sl.human.ask_ms?`等你回答 ${lvDur(sl.human.ask_ms)}`:"",sl.human&&sl.human.merge_wait_ms?`门绿等合入 ${lvDur(sl.human.merge_wait_ms)}`:"",sl.external&&sl.external.gap_ms?`断连 / 无会话空档 ${lvDur(sl.external.gap_ms)}`:"",sl.external&&sl.external.runner_ms?`runner 在跑 ${lvDur(sl.external.runner_ms)}`:"",sl.external&&sl.external.review_ms?`交叉审核在跑 ${lvDur(sl.external.review_ms)}`:""].filter(Boolean).join(" · ");
  const csZero=cs&&!(cs.read+cs.write+cs.cache_read+cs.cache_write);
  const cost=cs&&!csZero?`<p class="xs muted">花费拆分（按价目表估，可能和上报的合计不一致）：读 ${yuan(cs.read)} · 写 ${yuan(cs.write)} · 缓存读 ${yuan(cs.cache_read)} · 缓存写 ${yuan(cs.cache_write)}${cs.partial?" · 有模型不在价目表，不全":""}</p>`:"";
  return `<div class="slices"><div class="sbar">${seg.map(x=>`<i class="s-${x[0]}" style="width:${pc(x[1])}%" title="${x[2]} ${lvDur(x[1])}"></i>`).join("")}</div>
    <p class="sm">${seg.map(x=>`<span class="sl"><i class="s-${x[0]}"></i>${x[2]} ${lvDur(x[1])}</span>`).join("")}</p>${det?`<p class="xs muted">${esc(det)}</p>`:""}${cost}
    ${sl.note?`<p class="xs faint">口径：${esc(sl.note)}</p>`:""}</div>`;
}
function procLine(t){
  const sl=t.slices;
  if(sl&&sl.total_ms)return `总 ${lvDur(sl.total_ms)}（干活 ${slD(sl.agent_ms)} · 等人 ${slD(sl.human_ms)} · 等外部 ${slD(sl.external_ms)}${sl.unclassified_ms?` · 未归类 ${slD(sl.unclassified_ms)}`:""}）· ${t.cost!=null?"约 "+yuan(t.cost):"花费 —"} · 问过你 ${t.asked} 次 · ${t.rounds}`;
  if(t.headline)return t.headline;
  return `${t.dur} · ${t.cost!=null?"约 "+yuan(t.cost):"花费 —"}${t.tok?" · "+t.tok:""} · 问过你 ${t.asked} 次 · ${t.rounds}`;
}
/* 下钻：过程（时间线 + 执行记录）与档案（关键决策全部、废弃方案、历史版本） */
function processHTML(t){
  const open=UI.rvOpen["proc-"+t.key]||CUR.anchor==="process";
  const nodes=t.tl.map((n,i)=>nodeHTML(t,n,i)).join("")||'<li class="nd stage"><span class="ni">◆</span><div class="nb"><div class="nl"><span class="muted">还没有记录</span></div></div></li>';
  const recent=!open&&gate(t).k==="none"&&t.tl.length?`<ol class="tl recent">${t.tl.slice(-2).map((n,i)=>nodeHTML(t,n,t.tl.length-Math.min(2,t.tl.length)+i)).join("")}</ol>`:"";
  const deps=(t.depsInfo||[]).map(d=>`依赖 ${T(d.key)?`<a href="#/tasks/${d.key}">${esc(T(d.key).ref)}</a>`:esc(d.ref)}（${d.merged?"已合入":"还没合入"}）`).concat((t.depBy||[]).map(d=>`被 <a href="#/tasks/${d}">${esc(T(d).ref)}</a> 依赖`)).join("；")||"无";
  const sess=t.sessions.length?`<details class="fold sub" data-act="fold" data-k="sess-${t.key}" ${UI.rvOpen["sess-"+t.key]?"open":""}><summary class="sm">执行记录 · ${t.sessions.length} 个会话</summary>${t.sessions.map(x=>`<p class="sess">${esc(x.model)} · ${esc(x.at)} · ${esc(x.dur)} · ${x.cost!=null?"约 "+yuan(x.cost):"花费 —"}${x.summary?` · <span title="${esc(x.summary)}">${esc(cutT(x.summary,80))}</span>`:""}${x.path?`<br><span class="mono xs faint">${esc(x.path)}</span>`:""}</p>`).join("")}</details>`:`<p class="sess faint">还没有执行记录（执行端结束会话时自动上报）</p>`;
  const hist=t.planHist.length?`<ul class="bul2">${t.planHist.slice().reverse().map(h=>`<li>v${h.ver} · ${esc(h.at)}${h.current?' <span class="srcb">当前版</span>':""} · ${esc(cutT(h.summary,100))}${h.url?` · ${extA("图解",h.url)}`:""}</li>`).join("")}</ul>`:'<span class="faint">还没交方案</span>';
  const dec=t.decisions.length?`<ul class="bul2">${t.decisions.map(d=>`<li><span class="faint">第 ${d.n} 段</span> ${esc(d.text)}</li>`).join("")}</ul>`:'<span class="faint">汇报里没写决策</span>';
  const rej=t.rejected.length?`<ul class="bul2">${t.rejected.map(r=>`<li><b>${esc(r.option)}</b>：${esc(r.why)}</li>`).join("")}</ul>`:'<span class="faint">没有</span>';
  return `<section class="card pcard" id="process"><details class="fold" data-act="fold" data-k="proc-${t.key}" ${open?"open":""}><summary class="fsum"><b>过程与档案</b><span class="muted">${esc(procLine(t))}</span></summary>
    <div class="pbody">${sliceBar(t.slices,t.costSplit)}
    <div class="row xs"><button class="tlink" data-act="proc-qa" data-key="${t.key}">${UI.procQA[t.key]?"看全部节点":"只看问答与审核"}</button><span class="faint">从上往下是时间</span></div>
    <ol class="tl">${nodes}</ol>
    ${sess}
    <h3 class="arch-h">档案</h3>
    <dl class="kv"><dt>开始档案</dt><dd>${t.intent?`v${esc(t.intent.version)} · ${t.intent.readiness==="ready"?"信息齐备":"需要对齐"} · ${esc(lvMd(t.intent.at))} · ${readyWho(t.intent)}${t.intentH.length>1?` · 共 ${t.intentH.length} 版`:""}`:"—"}</dd><dt>关键决策</dt><dd>${dec}</dd><dt>没选的方案</dt><dd>${rej}</dd><dt>方案各版</dt><dd>${hist}</dd>
    <dt>线索来源</dt><dd>${esc(t.src)}</dd><dt>关联 issue</dt><dd>${esc(t.links)}</dd><dt>命中的规则</dt><dd>${t.rules.length?t.rules.map(r=>`<a class="mono" href="#/rules?q=${encodeURIComponent(r)}&repo=${encodeURIComponent(t.repo)}">${esc(r)}</a>`).join(" + "):"无"}</dd>
    <dt>依赖</dt><dd>${deps}</dd><dt>执行端</dt><dd>${esc(t.model)}</dd></dl></div></details>${recent}</section>`;
}
function commentsHTML(t){
  const cm=t.comments||[]; if(!cm.length)return t.mr?`<section class="card cmcard" id="comments"><div class="sec-h"><h2>审核意见</h2><small>没有审核意见</small></div></section>`:"";
  const has=cm.filter(c=>c.c!=="没结论").length, all=UI.cmtAll[t.key];
  const show=all?cm.map((c,i)=>[c,i]):cm.map((c,i)=>[c,i]).filter(([c])=>c.c!=="改了");
  const folded=cm.length-show.length;
  const concl=c=>c.c==="改了"?`<span class="cc ok">改了${c.commit?" · 提交 "+esc(c.commit):""}</span>`:c.c==="不改"?`<span class="cc warn">不改 · ${esc(cutT(c.why,80))}</span>`:c.c==="范围外"?`<span class="cc">范围外${c.lead?` → 线索 <a href="#/tasks/leads/${esc(c.lead)}">${esc(c.lead)}</a>`:""}</span>`:`<span class="cc bad">还没结论</span>`;
  const line=(c,i)=>{const long=String(c.t).length>120,k="cm-"+t.key+i,op=UI.rvOpen[k];
    return `<div class="cmt ${c.c==="没结论"?"open":""}" id="cmt-${i}"><span class="grow">「${esc(op||!long?c.t:cutT(lvPlain(c.t),120))}」${long?` <button class="tlink" data-act="node-cm" data-k="${k}">${op?"收起":"全文"}</button>`:""}<small class="faint"> · ${esc(c.who)}</small></span>${concl(c)}</div>`};
  return `<section class="card cmcard" id="comments"><div class="sec-h"><h2>审核意见 · ${cm.length} 条 · ${has} 条有结论</h2></div>
    ${show.map(([c,i])=>line(c,i)).join("")||'<p class="sm muted pad">都改了</p>'}
    ${folded?`<button class="tlink" data-act="cmt-all" data-key="${t.key}">另 ${folded} 条已改 ▸</button>`:""}</section>`;
}
function reviewHTML(t,from){
  /* 放行门四层（RG-D*，10-x-release.js）：顶部常驻条 → 结果 + 图解 + 要你看 → 可展开（动了哪里 / 检查项 / 审核）→ 证据 */
  return releaseGateHTML(t,from);
}
/* S6 三层版（RG 之前），留作对照，不再挂到路由上 */
function reviewHTMLv1(t,from){
  const ly=(n,title,sub)=>`<div class="lyh" id="layer${n}"><b>${title}</b><span>${sub}</span></div>`;
  return `<div class="rvp" data-key="${t.key}">${stickyHTML(t)}
    ${ly(1,"① 先看懂：任务和方案","这个任务要做什么、方案怎么做；要你判断的地方就地标出")}${conclHTML(t,from)}${explainHTML(t)}${whyHTML(t)}
    ${ly(2,"② 再对照：开始时约定的 vs 现在","检查项逐条（通过的折叠）、偏离清单、审核意见")}${checksHTML(t)}${deviationsHTML(t)}${commentsHTML(t)}
    ${ly(3,"③ 要细查：原始记录","改动文件、过程时间线；证据原文在检查项「›」里")}${filesHTML(t)}${processHTML(t)}${mbarHTML(t)}</div>`;
}
/* 证据抽屉：只摆服务端真有的东西（来源、级别、验的哪一版、作业号 / 原始记录、事实摘要、用例） */
function evHTML(t,c,focusChanged){
  const e=c.ev[0]||c.evAll[0]||null;
  const head=`<div class="dr-h"><div class="grow"><h3><span class="mono">${esc(c.id)}</span> ${esc(c.name)}</h3><div class="sub row wrap">${esc(c.kind)} · ${c.src==="rule"?"规则要求的":"智能体自己加的"} ${c.st==="post"?'<span class="st idle">合入后由人看</span>':stTag(c.st)}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>`;
  const crit=c.criteria&&(c.criteria.text||c.criteria.tests)?`<div class="evrow"><span class="k">判断条件</span><span>${esc(c.criteria.text||"")}${(c.criteria.tests||[]).length?`<br><span class="mono xs">${c.criteria.tests.map(esc).join("<br>")}</span>`:""}</span></div>`:"";
  /* 检查结果绑运行记录：当前提交没结果 → 先写「运行中 / 当前提交尚无验证记录」，下面的旧记录标明验的是哪个提交、不算当前提交 */
  const hr=c.headRun, noCur=!t.merged&&hr&&(hr.status==="none"||hr.status==="running"), old=noCur&&e&&!c.ev.length;
  const curB=noCur?`<div class="evcur bad">当前提交 <span class="mono">${esc(hr.commit||"—")}</span>：${hr.status==="running"?"运行中，这一项还没有结果":"尚无验证记录"}</div>`:"";
  const regB=c.reg?`<div class="evcur bad"><b>回归</b>：${c.reg.passed_commit?`<span class="mono">${esc(lvShort(c.reg.passed_commit))}</span> 通过过`:"审核时修过"}${c.reg.fixed&&c.reg.fixed.commit?`（审核时修于 <span class="mono">${esc(lvShort(c.reg.fixed.commit))}</span>）`:""}，当前 <span class="mono">${esc(lvShort(c.reg.head))}</span>${c.reg.fail_run?`（${esc(c.reg.fail_run)}）`:""} 未通过 <button class="tlink" data-act="rg-regdiff" data-key="${t.key}" data-id="${esc(c.id)}">看相关改动 ›</button></div>`:"";
  const RES={pass:"通过",fail:"未通过",incomplete:"不完整",env_error:"环境异常"};
  const runsB=(c.runs||[]).length?`<div class="evruns"><div class="k xs faint">运行记录（提交 · 运行 · 结果）</div>${c.runs.map(r=>`<div class="evrun ${r.res==="pass"?"ok":"bad"}"><span class="mono">${esc(r.commit||"—")}</span><span>${esc(r.run)}</span><b>${RES[r.res]||r.res}</b>${r.commit&&r.commit!==(hr&&hr.commit)?'<span class="faint xs">不算当前提交</span>':""}<span class="faint xs">${esc(r.at)}</span></div>`).join("")}</div>`:"";
  if(!e){
    return head+`<div class="dr-b">${curB}<div class="evrow"><span class="k">来源</span><span class="faint">还没有证据</span></div>${crit}
      <div class="evrow"><span class="k">结论</span><span>${esc(c.why||"还没有证据")}</span></div>${c.hint?`<div class="evrow"><span class="k">怎么补</span><span class="sm">${esc(c.hint)}</span></div>`:""}
      ${c.st!=="ok"&&!t.merged&&t.mr?`<div class="evrow"><span class="k"></span><button class="btn" data-act="nudge" data-key="${t.key}">复制催办指令</button></div>`:""}</div>`;
  }
  const f=e.facts||{};
  const ver=c.reuse?`复用别的检查项的证据 · 提交 ${lvShort(e.commit_sha)}`:e.commit_sha?(lvShort(e.commit_sha)===t.commit?`验的就是最新提交 ${t.commit}`:`验的是提交 ${lvShort(e.commit_sha)}（最新 ${t.commit||"—"}）`):(e.subject_fingerprint?`包 ${lvShort(e.subject_fingerprint,6)}`:"—");
  const fp=[c.fp?`测试 ${lvShort(c.fp,6)}`:null,e.subject_fingerprint?`包 ${lvShort(e.subject_fingerprint,6)}`:null].filter(Boolean).join(" · ");
  const raw=/^https?:/.test(e.raw_ref||"")?extA(`打开原始报告（${lvEvFrom(e)}）`,e.raw_ref):e.raw_ref?`<span class="mono xs" style="word-break:break-all">${esc(e.raw_ref)}</span> <span class="faint xs">（GIX 存的原始记录副本）</span>`:'<span class="faint">没有原始报告</span>';
  /* 融合 W1 收尾 G-3：失败用例下显示报告里的 message（arch gate 的 TAP 放第一条原则原文） */
  const cases=Array.isArray(f.cases)&&f.cases.length?`<div class="code out"><div class="code-h"><b>用例</b><span>${esc(e.job_ref||"")}</span></div><div class="code-b">${f.cases.map(k=>`<div class="ln ${k.status==="passed"?"good":"bad"}"><i>${k.status==="passed"?"✓":"✕"}</i>${esc(k.ref||k.name||"")}</div>${k.status==="failed"&&k.message?`<div class="ln casemsg"><i></i><span class="faint">${esc(k.message)}</span></div>`:""}`).join("")}</div></div>`:"";
  const tc=c.tc?`<div class="chgd ${focusChanged?"focus":""}" id="ev-changed"><h4>改了什么 <small>第一次失败后${c.tc.commit?" · 提交 "+esc(lvShort(c.tc.commit)):""}</small></h4><p class="sm">${esc((c.tc.files||[]).join("、")||"测试文件")}：测试指纹 <span class="mono">${esc(lvShort(c.tc.old,6))}</span> → <span class="mono">${esc(lvShort(c.tc.new,6))}</span></p>${t.mrUrl?`<p>${extA(t.forge==="local"?"看改动文件":"在 GitLab 看改动",t.mrUrl+"/diffs")}</p>`:""}</div>`:"";
  return head+`<div class="dr-b">${regB}${curB}${old?`<p class="xs faint">下面是旧记录：验的是 <span class="mono">${esc(lvShort(e.commit_sha)||"—")}</span>，不算当前提交</p>`:""}
    <div class="evrow"><span class="k">来源</span><span>${esc(lvEvSrcKind(e))} · ${esc(lvEvFrom(e))}</span></div>
    <div class="evrow"><span class="k">证据级别</span>${tierTag(c.tier)}</div>
    <div class="evrow"><span class="k">验的是哪一版</span><span>${esc(ver)}${fp?` · <span class="mono faint">${esc(fp)}</span>`:""}</span></div>
    ${crit}
    <div class="evrow"><span class="k">结论</span><span>${old?`${esc(lvShort(e.commit_sha)||"旧记录")} 上${esc(RES[e.outcome]||e.outcome)}${lvEvSummary(e)?" · "+esc(lvEvSummary(e)):""}`:esc(c.res||c.why||(c.st==="ok"?"判断条件成立":"—"))}</span></div>
    <div class="evrow"><span class="k">原始报告</span><span class="row wrap">${raw}</span></div>
    ${tc}${cases}${runsB}
    <p class="xs faint">取到 ${esc(lvMd(e.fetched_at))} · ${esc(lvWho(e.created_by,ME))}${c.evAll.length>1?` · 这条检查项共取过 ${c.evAll.length} 次证据`:""}</p></div>`;
}
function openCode(t,ref){
  const m=/^(.*?):(\d+)(?:-(\d+))?$/.exec(ref); const path=m?m[1]:ref, line=m?m[2]:"";
  t=t||(CUR.parts[1]&&T(CUR.parts[1]))||null;
  const sha=t&&t.commit?(t._v.gate&&t._v.gate.head_sha)||(t._v.mr&&t._v.mr.head_sha):null;
  // GH-D1：文件页的地址按托管端拼（GitHub 不带 /-/）
  const url=t?lvBlobUrl(t.base,t.forge,sha,path,line):null;
  if(DR.mode&&DR.mode!=="new")DR.hist.push(DR.cur);
  const hist=DR.hist.slice();
  openDrawer((hist.length?`<button class="drback" data-act="dr-back">${ICON.back} 返回</button>`:"")+`<div class="dr-h"><div class="grow"><h3>代码 <span class="mono">${esc(path)}${line?":"+esc(line):""}</span></h3><div class="sub">${sha?"提交 "+esc(lvShort(sha)):"最新提交"}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
    <div class="dr-b"><p class="sm">代码片段在 ${esc(t?lvForge(t.forge):"托管端")} 上看（GIX 不存代码）：</p><p>${extA(`在 ${t?lvForge(t.forge):"托管端"} 打开`,url)}</p></div>`,"code",{cls:"wide"});
  DR.hist=hist; DR.cur={k:"code",key:t?t.key:null,ref};
  setQ("code",ref);setQ("ev",null);
}
/* 完整方案图解（验收项 c）：和放行门读同一份当前状态（release_state / brief），能回到发起它的放行门 */
function explainFull(t){
  const rs=(t._v&&t._v.release_state)||null, b=(t._v&&t._v.brief)||null;
  const cur=t._v&&t._v.plan?t._v.plan.version:null;
  const devs=b?b.attention.cards.filter(c=>c.group==="dev"):[];
  return `<div class="fswrap"><div class="fshead"><a class="btn sm" href="#/tasks/${t.key}#explain">${ICON.back} 回到放行门</a><b>${esc(t.ref)} ${esc(t.title)}</b><span class="faint">${cur?`方案 v${esc(cur)} 的图解 · 当前这一版`:""}</span><span class="sp faint xs"><kbd>Esc</kbd> 回到放行门</span></div>
    <div class="fsgrid"><div class="fsleft">${t.x&&t.x.file?xslot(t.x.file,"full"):`<div class="xnative">${esc(t.x?t.x.summary:"还没交方案")}</div>`}</div>
    <aside class="fsright card"><p class="sm"><b>${esc(rs?rs.main:"还没到合入")}</b>${rs&&rs.sub?` · ${esc(rs.sub)}`:""}</p>
      ${rs&&rs.k!=="none"?`<p class="sm">${esc(rs.facts.checks.text)}</p><p class="sm">${esc(rs.facts.review.text)}</p>`:""}
      ${devs.length?`<p class="sm warnt">和约定不一样 ${devs.length} 处：${devs.map(c=>esc(c.what)).join("；")}</p>`:""}
      <a class="btn sm" href="#/tasks/${t.key}">回到放行门看对照和证据 →</a></aside></div></div>`;
}
function clickGitlab(t){
  const g=gate(t); if(g.k!=="green")return;
  if(t.forge==="local"){mergeLocal(t);return}
  if(t.mrUrl)window.open(t.mrUrl,"_blank","noopener");
  const where=lvForge(t.forge);
  toast(`${t.mrUrl?"已在新标签页打开":`去 ${where} 打开`} 合入请求 ${t.mr}`,{line2:`在 ${where} 点合入后，GIX 对账同步成「已合入」`});
}
/* 本地托管合入（LF-D7）：人点了、在确认条上确认后让 GIX 在本机仓库合入（mr_merge 再核一遍门与头提交），不用 5 秒撤销——合入后撤不回 */
function mergeLocal(t){
  if(S.offline){toast("GIX 服务连不上，合入暂时禁用",{bad:true});return}
  if(!t.mrIid){toast("这个任务还没有合入请求",{bad:true});return}
  // 65 号 G-8：原生 window.confirm 在内嵌浏览器里不弹、直接当取消；改用页面内的确认条（15-follow.js）
  return confirmBar(`在本机仓库把 ${t.mr} 合进目标分支？合入后不能撤销。`,{ok:"合入",danger:true}).then(ok=>{
    if(!ok)return;
    return api("mr_merge",{project:t.repo,mr_iid:t.mrIid})
      .then(j=>{toast(`已合入 ${t.mr}`,{line2:j.next&&j.next.text||""});return reload()})
      .catch(e=>toast(`合入没成：${e.message}`,{bad:true,line2:e.hint||""}));
  });
}
/* 「打回」（S7，取代「要改」）：先选理由（方向不对 / 看不懂 / 证据不足 / 其他）再写一句。5 秒撤销窗口到期后只调 review_reject：
   服务端在同一事务里记打回、记一条人的审核意见并重判门（门变红「等智能体处理你的意见」），另在合入请求上写备注；界面随后刷新任务视图 */
function submitChange(key){
  const t=T(key), txt=(UI.chgText[key]||"").trim(), r=UI.rej[key];
  if(!r){UI.rejErr[key]=true;render();return}
  if(!txt){UI.chgErr[key]=true;render();setTimeout(()=>$("#chg-"+key)?.focus(),20);return}
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  const snapUI={o:UI.chg[key],t:UI.chgText[key],r};
  const project=t.repo, mr=t.mrIid, lab=LV_REJ[r];
  withUndo(`已打回（${lab}）`,()=>{t.comments.push({t:`［${lab}］${txt}`,who:"你",c:"没结论",human:true});t.tl.push({t:"刚刚",k:"you",title:`你：打回 · ${lab}`,note:`「${txt}」`});
      t.fb.rejects.push({reason:r,text:txt,at:new Date().toISOString(),by:"human:"+ME,mr_iid:mr||null,note:null});
      UI.chg[key]=false;UI.chgText[key]="";UI.chgErr[key]=false;UI.rej[key]=null;UI.rejErr[key]=false},
    {onUndo:()=>{UI.chg[key]=snapUI.o;UI.chgText[key]=snapUI.t;UI.rej[key]=snapUI.r},
     onExpire:()=>api("review_reject",{project,task:t.code,reason:r,text:txt,...(mr?{mr_iid:mr}:{})})
       .then(j=>{if(j.next&&j.next.text)toast(j.next.text);return reload()})
       .catch(e=>{toast(`打回没记上：${e.message}`,{bad:true});reload()})});
}

/* ════════ 覆盖：等你里的卡 ════════ */
function askCard(x){
  const a=x.a,t=x.t,st=AN[x.id]||(AN[x.id]={});
  const L3="ABCDEFGH";
  const bar=a.mode==="stop"?`<div class="acstat stop">◷ 智能体停着等你 · 已等 ${waitTxt(a.waited)} <small>它在等这个回答才往下做</small></div>`:`<div class="acstat go">◷ 智能体先按建议${a.hasRec?" "+L3[a.recIdx]:""} 在做 · 你可以改</div>`;
  const opts=a.opts.map((o,i)=>`<button class="opt ${st.o===i?"on":""}" data-act="opt" data-id="${x.id}" data-o="${i}" role="radio" aria-checked="${st.o===i}"><span class="rd"></span><span class="grow"><b>${L3[i]} ${esc(o.t)}</b>${o.rec?' <span class="tg rec">建议</span>':""}${o.after?`<small>${esc(o.after)}</small>`:""}</span></button>`).join("");
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">要你回答</span> ${esc(a.q)}</div>${opts?`<div class="opts" role="radiogroup">${opts}</div>`:""}<label class="f" for="note-${x.id}">${a.opts.length?"补充（可选，原话记进过程）":"你的回答（原话记进过程）"}</label><textarea class="ta" id="note-${x.id}" data-act="ask-note" data-id="${x.id}" placeholder="${esc(a.ph)}">${esc(st.note||"")}</textarea></div>
    ${hintLine(x.id)}${abar(x,a.opts.length?(st.o==null?"未选":"已选 "+L3[st.o]):"",(a.mode==="go"&&a.hasRec?`<button class="btn" data-act="ask-agree" data-id="${x.id}" data-submit>同意建议</button>`:"")+`<button class="btn human" data-act="ask-submit" data-id="${x.id}" data-submit>回答 <kbd>⌘↵</kbd></button>`)}`;
  const main=`${t.intent?intentCard(t,{title:"这个任务的任务模型"}):""}${askBlocks(a)}
    ${a.explain?`<div class="card pad"><h3>附的图解</h3>${xslot(a.explain,"full","",true)}</div>`:""}
    <p class="xs faint">回答由 GIX 推给智能体：它下次查看更新时就会收到；审阅页的追问也一样推过去。</p>`;
  return `<div class="acard">${bar}${cardHead(x,`${tyTag(t.type)}<h2>${esc(t.ref)} ${esc(t.title)}</h2>`,`${esc(t.repo)} · 智能体现在：${esc(t.now)} · ${esc(t.ago)}`,`<a class="sp sm" href="#/tasks/${t.key}">打开任务审阅页 ↗</a>`)}
    <div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}" id="acside"><button class="sheet-h" data-act="sheet">${a.opts.length?(st.o==null?"未选":"已选 "+L3[st.o]):"写回答"} · 回答 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function answerAsk(id,agree){
  const x=queue().find(i=>i.id===id); if(!x)return;
  const a=x.a,t=x.t,st=AN[id]||(AN[id]={});
  if(agree&&a.hasRec)st.o=a.recIdx;
  const note=(st.note||"").trim();
  if(st.o==null&&!note){st.hint=a.opts.length?"先选一项，或写一句回答":"写下你的回答";render();return}
  const o=st.o!=null?a.opts[st.o]:null;
  const changed=a.mode==="go"&&o&&!o.rec;
  const next=nextAfter(id);
  const body={decision:"confirm"};if(o)body.answers={q:o.oid};if(note)body.text=note;
  const ok=deferCard(a.id,t.repo,body,"已回答 · 智能体下次查看时会看到",()=>{
    S.answers[a.id]={o:st.o,note};
    S.handled.unshift({lab:x.lab,text:`${t.ref} ${a.q} → ${o?o.t:note}`,at:"刚刚"});
  },changed?{line2:"智能体按建议做的部分可能要改",copy:`继续做 ${t.ref}：${o.t}`}:{copy:`继续做 ${t.ref}`});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}
/* ── 立项卡证据下钻：出处短标签可点 → 右侧抽屉看线索原文 / 本机仓库主干代码 / 人说的原话 ── */
let INCTX=null;   // 当前在看的立项卡（出处下钻按它找线索原文、项目）
const SNIP={};    // 代码片段缓存：project|path|a|b → 结果或 {err}
function srcDrill(s){
  s=s||{}; const k=s.kind||"", ref=String(s.ref||""), toks=lvRefTokens(ref);
  const P=INCTX?esc(INCTX.project||""):"";
  const tok=t=>t.k==="code"?`<a href="#" data-act="src-code" data-p="${P}" data-path="${esc(t.path)}" data-a="${t.a}" data-b="${t.b}" title="${esc(t.path)}:${t.a}${t.b!==t.a?"-"+t.b:""}">${esc(lvShortPath(t.path))}</a>`
    :t.k==="lead"?`<a href="#" data-act="src-lead" data-p="${P}" data-code="${esc(t.code)}">${esc(t.code)}</a>`
    :`<a href="#/waiting/in-${esc(t.code)}">${esc(t.code)}</a>`;
  /* 线索出处只露线索号；代码露「代码 · 文件」；人说的露「你说的 · 线索号/卡号」；没拆出可点的就点类型看原文 */
  const lab=k==="lead"&&toks.length?"":esc(SRCK[k]||k||"—");
  const head=lab?(toks.length||!ref?`<b>${lab}</b>`:`<a href="#" data-act="src-text" data-k="${esc(k)}" data-ref="${esc(ref)}"><b>${lab}</b></a>`):"";
  return `<span class="isrc isx k-${esc(k)}" title="${esc(ref)}">${head}${head&&toks.length?" · ":""}${toks.map(tok).join(" · ")}</span>`;
}
/* 线索原文：卡上底部折叠区和抽屉共用这一段 */
function leadQuoteHTML(l,o={}){
  return `<div class="leadq"><span class="srct">${esc(LV_SRC[l.source_type]||l.source_type||"")}</span>${leadBodyHTML(l)}${o.inDrawer?"<span></span>":`<a class="xs" href="#" data-act="src-lead" data-p="${esc((INCTX&&INCTX.project)||l.project||"")}" data-code="${esc(l.code)}">${esc(l.code)}</a>`}<span class="when">${esc(lvMd(l.created_at))} · ${esc(lvWho(l.recorder,ME))}${l.source_ref?` · <span title="${esc(l.source_ref)}">${esc(o.inDrawer?l.source_ref:cutT(l.source_ref,48))}</span>`:""}</span></div>`;
}
function drHead(title,sub,to){
  if(DR.mode&&DR.mode!=="new"&&DR.cur&&JSON.stringify(DR.cur)!==JSON.stringify(to))DR.hist.push(DR.cur);
  const hist=DR.hist.slice();
  return {hist,html:(hist.length?`<button class="drback" data-act="dr-back">${ICON.back} 返回</button>`:"")+`<div class="dr-h"><div class="grow"><h3>${title}</h3>${sub?`<div class="sub">${sub}</div>`:""}</div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>`};
}
function findLead(project,code){
  for(const id in S.pol){const p=S.pol[id];if(p.kind==="intake"&&(!project||p.project===project)){const l=(p.leads||[]).find(x=>x.code===code);if(l)return l}}
  return null;
}
async function openLeadDr(project,code){
  let l=findLead(project,code);
  const to={k:"lead",project,code}, {hist,html}=drHead(`线索 ${esc(code)}`,"",to);
  const paint=body=>{openDrawer(html+`<div class="dr-b">${body}</div>`,"lead",{cls:"narrow"});DR.hist=hist;DR.cur=to};
  const show=l=>paint(`<p class="xs faint">${l.kind==="defect"?"缺陷":"需求"}线索 · 原文全文</p>${leadQuoteHTML(l,{inDrawer:true})}<p><a href="#/tasks/leads/${esc(l.code)}" data-act="close-drawer-go" data-href="#/tasks/leads/${esc(l.code)}">去线索页 ›</a></p>`);
  if(l){show(l);return}
  paint('<p class="muted sm">读取线索原文…</p>');
  try{const j=await api("lead_list",project?{project}:{});l=(j.data.leads||[]).find(x=>x.code===code);
    if(DR.cur&&DR.cur.k==="lead"&&DR.cur.code===code)l?show(l):paint(`<p class="muted">没找到线索 ${esc(code)}（可能在别的项目）</p>`)}
  catch(e){if(DR.cur&&DR.cur.k==="lead"&&DR.cur.code===code)paint(`<p class="errtxt">读不到线索：${esc(e.message)}</p>`)}
}
async function openSnipDr(project,path,a,b){
  const key=`${project}|${path}|${a}|${b}`, range=`${a}${b!==a?"–"+b:""}`;
  const to={k:"snip",project,path,a,b}, {hist,html}=drHead(`代码 <span class="mono">${esc(lvShortPath(path))}:${esc(range)}</span>`,`<span class="mono">${esc(path)}</span>`,to);
  const paint=body=>{openDrawer(html+`<div class="dr-b">${body}</div>`,"snip",{cls:"wide"});DR.hist=hist;DR.cur=to};
  const show=r=>{
    if(r.err){paint(`<p class="errtxt">${esc(r.err)}</p>${r.hint?`<p class="sm muted">${esc(r.hint)}</p>`:""}`);return}
    const body=r.lines.map(l=>`<div class="ln ${l.hit?"hl":""}"><i>${l.n}</i>${esc(l.text)}</div>`).join("");
    paint(`<div class="code"><div class="code-h"><span class="p">${esc(r.path)}</span><span>${esc(r.from)}–${esc(r.to)} / 共 ${esc(r.total_lines)} 行</span><span>${esc(r.ref)} · 提交 <span class="mono">${esc(lvShort(r.commit))}</span></span></div><div class="code-b">${body}</div></div>
      <p class="xs faint">本机仓库当前主干上的内容（不是写草稿那一刻的快照）；命中行高亮，上下各带 4 行${r.asked&&r.asked!==r.path?`；出处写的是「${esc(r.asked)}」，按文件名对上了这个文件`:""}。</p>`)};
  if(SNIP[key]){show(SNIP[key]);return}
  paint('<p class="muted sm">读取代码…</p>');
  try{SNIP[key]=(await api("code_snippet",{...(project?{project}:{}),path,line:a,end:b})).data}
  catch(e){SNIP[key]={err:e.message,hint:e.hint||""};}
  if(DR.cur&&DR.cur.k==="snip"&&DR.cur.path===path&&DR.cur.a===a)show(SNIP[key]);
}
function openSrcText(kind,ref){
  const to={k:"src",kind,ref}, {hist,html}=drHead(`出处 · ${esc(SRCK[kind]||kind)}`,"",to);
  openDrawer(html+`<div class="dr-b"><blockquote class="srcq">${esc(ref)}</blockquote><p class="xs faint">${kind==="human"?"人在别处说过的话（卡上的回答 / 对话 / 决策）；写草稿的智能体记的原文。":"写草稿的智能体记的出处原文。"}</p></div>`,"src",{cls:"narrow"});
  DR.hist=hist;DR.cur=to;
}
function reopenDr(c){if(c.k==="lead")openLeadDr(c.project,c.code);else if(c.k==="snip")openSnipDr(c.project,c.path,c.a,c.b);else if(c.k==="src")openSrcText(c.kind,c.ref)}

function intakeCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={}), d=p.draft||{};
  INCTX={project:p.project,id:x.id};
  const qs=((p._c&&p._c.questions)||[]).filter(q=>(q.options||[]).length), qa=st.qa||{};
  const DO=[["go","立项","新建 issue，按 issue 建任务"],["revise","要改","必填意见，智能体按意见重写立项草稿"],["shelf","先放着","线索状态改为「先放着」"],["no","不做","必填理由，线索状态改为「不做」"]];
  const btn={go:"立项",revise:"要改",shelf:"先放着",no:"不做"}[st.d]||"立项";
  const need=st.d==="no"||st.d==="revise";
  /* 范围题（取舍）：立项前每题都要选；建议只显示、不预选 */
  const qhtml=qs.map(q=>{if(iqIsV3(q))return iqSideHTML(q,x,qa);const sug=q.suggestion||null, so=sug?(q.options.find(o=>o.id===sug.option)||null):null;
    return `<div class="dq" style="margin-top:14px"><span class="lbl hum">范围题</span> <b>${esc(q.text)}</b></div><div class="opts">${q.options.map(o=>`<button class="opt ${qa[q.id]===o.id?"on":""}" data-act="in-q" data-id="${x.id}" data-q="${esc(q.id)}" data-v="${esc(o.id)}"><span class="rd"></span><span class="grow"><b>${esc(o.label)}</b>${so&&so.id===o.id?`<small>建议选这个：${esc(sug.reason||"")}</small>`:""}</span></button>`).join("")}</div>`}).join("");
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">要不要做</span></div><div class="opts">${DO.map(([k,l2,s])=>`<button class="opt ${st.d===k?"on":""}" data-act="in-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l2}</b><small>${s}</small></span></button>`).join("")}</div>
      ${need?`<label class="f">${st.d==="no"?"不做的理由":"要改什么"}（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="in-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}
      ${st.d==="go"||!st.d?qhtml:""}
      <div class="after"><b>确认后会发生</b><p>· ${p.issueMode==="create"?"新建 issue，线索原文写进描述":"关联已有 issue"}，按 issue 建任务</p><p>· 线索 ${esc(p.lead)} 状态改为「已并入」</p>${p.intent?"<p>· 左边的任务模型原样成为新任务的第一版开始档案</p>":""}${qs.length?"<p>· 你对范围题的选择记在卡上，领任务的智能体开工前按它更新任务模型</p>":""}</div></div>
      ${hintLine(x.id)}${abar(x,st.d?"已选 "+btn:"未选",`<button class="btn human" data-act="in-submit" data-id="${x.id}" data-submit>${btn} <kbd>⌘↵</kbd></button>`)}`;
  const leads=(p.leads||[]).map(l=>leadQuoteHTML(l)).join("");
  const pr=p.priority?`<b>${esc({high:"高",medium:"中",low:"低"}[p.priority.level]||p.priority.level||"—")}</b> <span class="muted sm">${esc(p.priority.reason||"")}</span>`:'<span class="muted">—</span>';
  const au=p.authorize||{};
  const scope=`<p><b>做：</b>${esc((p.scope.do||[]).join("；")||"—")}</p><p><b>不做：</b>${esc((p.scope.not||[]).join("；")||"—")}</p>`;
  /* 「这件事」太长只露前两行，可展开（技能要求 summary ≤ 两句） */
  const longOne=String(p.one||"").length>90;
  const one=`<p class="one2 ${longOne&&!st.oneOpen?"clamp":""}">${esc(p.one)}</p>${longOne?`<button class="tlink" data-act="in-one" data-id="${x.id}">${st.oneOpen?"收起 ▴":"展开全文 ▾"}</button>`:""}`;
  /* 任务说明图：一句话下面直接看；没有图不留空块 */
  const pic=p.explain?`<div class="ixwrap">${xslot(p.explain,"full","ix",true)}<div class="ixbar"><span class="xs faint">任务说明图 · 智能体画的整体流程，细节以下面的任务模型为准</span><a class="sp xs" href="/explain/${esc(p.explain)}" target="_blank" rel="noopener">新窗口打开 ${ICON.ext}</a></div></div>`:"";
  /* 先建心智模型：一句话 + 说明图 → 任务模型（推断就地标出，出处可点开看原文）→ 要不要做（轻重缓急 / 依赖）→ 线索原文折叠 */
  const main=`<div class="ablk"><div class="bh"><b>这件事</b><small>一句话</small></div><div class="bb">${one}${pic}</div></div>
    <div class="ablk"><div class="bh"><b>任务模型</b><small>每条标出处，点出处看原文；标「推断」的要你确认</small></div><div class="bb">
      ${p.intent?intentCard(null,{intent:p.intent,noVer:true,noTitle:true,inferred:p.intent.inferred,hint:p.intent.hint,src:srcDrill,minor:["done","how"],project:p.project}):`<div class="card pad"><h3>范围 <small class="faint">（这张卡是旧格式，没有任务模型）</small></h3>${scope}</div>`}</div></div>
    ${iqMainHTML(qs,x,qa,p)}
    <div class="ablk"><div class="bh"><b>要不要做</b><small>轻重缓急、依赖、来自哪些线索</small></div><div class="bb">
      <dl class="kv"><dt>轻重缓急</dt><dd>${pr}</dd><dt>依赖</dt><dd class="${(au.depends_on||p.deps||[]).length?"":"muted"}">${esc((au.depends_on||p.deps||[]).join("、")||"无")}</dd>${(p.dups||[]).length||(p.split||[]).length?`<dt>整合</dt><dd>${(p.dups||[]).length?`判为重复：${esc(p.dups.map(x=>x.code||x.lead||x).join("、"))}`:""}${(p.split||[]).length?` · 拆出 ${esc(p.split.map(x=>x.code||x.title||x).join("、"))}`:""}</dd>`:""}</dl>
      ${leads?`<details class="fold"><summary>线索原文（${(p.leads||[]).length} 条：${esc(p.lead)}）</summary>${leads}</details>`:""}</div></div>`;
  return `<div class="acard">${cardHead(x,`${tyTag(p.type)}<h2>${esc(p.title)}</h2>`,`${esc(p.project||"")} · 来自 ${esc(p.lead)} · 已等 ${waitTxt(p.waited)}`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">要不要做 · ${btn} <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitIntake(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={}), p=x.p;
  if(!st.d){st.hint="先选「做不做」";render();return}
  if((st.d==="no"||st.d==="revise")&&!(st.why||"").trim()){st.err=true;st.hint=null;render();setTimeout(()=>$("textarea[data-act=in-why]")?.focus(),30);return}
  const qs=((p._c&&p._c.questions)||[]).filter(q=>(q.options||[]).length), qa=st.qa||{};
  if(st.d==="go"){const miss=qs.find(q=>!qa[q.id]);if(miss){st.hint=`先回答范围题：${miss.text}`;render();return}}
  const next=nextAfter(id);
  const dec={go:"confirm",revise:"revise",shelf:"shelve",no:"reject"}[st.d];
  const body={decision:dec};if(st.why&&st.why.trim())body.reason=st.why.trim();if(st.d==="go"&&qs.length)body.answers=Object.assign({},qa);
  const msg={go:`已立项 · ${p.title}`,revise:`已退回重写 · ${p.title}`,shelf:`已先放着 ${p.lead}`,no:`已标为不做 ${p.lead}`}[st.d];
  const ok=deferCard(p.code,p.project,body,msg,()=>{S.polDone[id]={d:st.d};S.handled.unshift({lab:"立项",text:`${p.lead} ${p.title} → ${({go:"立项",revise:"要改",shelf:"先放着",no:"不做"})[st.d]}`,at:"刚刚"})},
    st.d==="revise"?{copy:`在 GIX 上给线索 ${p.lead} 立项`}:{});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}
function submitSelfMade(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={}), t=x.t;
  if(!st.d){st.hint="先选「留着」还是「不做」";render();return}
  if(st.d==="drop"&&!(st.why||"").trim()){st.err=true;st.hint=null;render();setTimeout(()=>$("textarea[data-act=sm-why]")?.focus(),30);return}
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  const next=nextAfter(id), body={project:t.repo,task:t.ref,decision:st.d};if(st.d==="drop")body.reason=st.why.trim();
  S.polDone[id]={d:st.d};delete AN[id];
  api("task_self_made_ack",body)
    .then(j=>{toast(j.next&&j.next.text||"已处理");S.handled.unshift({lab:"智能体自建",text:`${t.ref} ${t.title} → ${st.d==="keep"?"留着":"不做"}`,at:"刚刚"});return reload()})
    .catch(e=>{delete S.polDone[id];toast(`没提交成功：${e.message}`,{bad:true,line2:e.hint||""});reload()});
  go(next?next.href:"#/waiting",true);
}
function approvalCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={});
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">批不批</span></div><div class="opts">${[["approve","批准",p.kind==="waiver"?`${p.release||"本版"} 豁免生效，阻塞 −1`:"规则立即生效，之后的判定按新规则算"],["reject","驳回","必填理由，记到提出方的过程里"]].map(([k,l,s])=>`<button class="opt ${st.d===k?"on":""}" data-act="ap-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l}</b><small>${s}</small></span></button>`).join("")}</div>
     ${st.d==="reject"?`<label class="f">驳回理由（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="ap-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}</div>
     ${hintLine(x.id)}${abar(x,"",`<button class="btn human" data-act="ap-submit" data-id="${x.id}" data-submit>${st.d==="reject"?"驳回":"批准"} <kbd>⌘↵</kbd></button>`)}`;
  const chain=p.chain?`<details class="fold chain"><summary>溯源链（根因代码 → 提交 → 合入请求 → issue → 当时的检查项）</summary><div class="chainrow">${p.chain.map(c=>`<span class="cn ${c[2]?"gap":""}"><small>${esc(c[0])}</small>${esc(c[1])}</span>`).join('<span class="carr">→</span>')}</div></details>`:"";
  const main=`<div class="card pad"><h3>改什么</h3><div class="ba"><div><small>改前</small><p>${esc(p.before)}</p></div><div class="to"><small>改后</small><p><b>${esc(p.after)}</b></p></div></div></div>
    <div class="card pad"><h3>为什么</h3>${p.attr?`<p>归因：<b>${esc(p.attr)}</b>——${esc(p.why)}</p>`:`<p>${esc(p.why)}</p>`}${chain}</div>
    <div class="card pad"><h3>影响</h3><p>${esc(p.impact)}</p></div><p class="sm muted">谁提的：${esc(p.who)}</p>`;
  return `<div class="acard">${cardHead(x,`<h2>${esc(p.title)}</h2>`,`${esc(p.project||"")} · 已等 ${waitTxt(p.waited)}`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">批不批 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitApproval(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={}), p=x.p;
  if(!st.d){st.hint="先选「批准」或「驳回」";render();return}
  if(st.d==="reject"&&!(st.why||"").trim()){st.err=true;render();setTimeout(()=>$("textarea[data-act=ap-why]")?.focus(),30);return}
  const next=nextAfter(id);
  const body={decision:st.d==="approve"?"confirm":"reject"};if(st.d==="reject")body.reason=st.why.trim();
  const ok=deferCard(p.code,p.project,body,st.d==="approve"?`已批准：${p.title}`:`已驳回：${p.title}`,()=>{S.polDone[id]={d:st.d};S.handled.unshift({lab:x.lab,text:`${p.title} → ${st.d==="approve"?"批准":"驳回"}`,at:"刚刚"})});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}
function bypassCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={}), q=p.q;
  const opts=q?q.options:[];
  const needWhy=st.d==="accept"||st.d==="_reject";
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">怎么处理</span> ${q?esc(q.text):""}</div><div class="opts">${opts.map(o=>`<button class="opt ${st.d===o.id?"on":""}" data-act="by-do" data-id="${x.id}" data-v="${esc(o.id)}"><span class="rd"></span><span class="grow"><b>${esc(o.label.split("：")[0])}</b><small>${esc(o.label.split("：").slice(1).join("："))}</small></span></button>`).join("")}</div>
    <label class="f">${needWhy?"理由（必填）":"一句说明（可选）"}</label><textarea class="ta ${st.err?"err":""}" data-act="by-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}</div>
    ${hintLine(x.id)}${abar(x,"",`<button class="btn human" data-act="by-submit" data-id="${x.id}" data-submit>提交 <kbd>⌘↵</kbd></button>`)}`;
  const main=`<div class="card pad"><dl class="kv"><dt>合入请求</dt><dd>${esc(p.title)} ${gateTag({k:"bypass"},true)}</dd><dt>为什么算绕过</dt><dd>${esc(p.one)}</dd>${p.paths.length?`<dt>改了哪些路径</dt><dd class="mono">${p.paths.map(esc).join("<br>")}</dd>`:""}${p.commit?`<dt>最终提交</dt><dd class="mono">${esc(p.commit)}</dd>`:""}</dl></div>
    <p class="sm muted">GIX 每天核对托管端（GitLab / GitHub）：已合入的合入请求在最终提交上没有门的通过记录就算绕过。不管怎么处理，绕过记录都保留，统计照算。</p>`;
  return `<div class="acard">${cardHead(x,`<span class="ty gen">合入请求</span><h2>${esc(p.title)}</h2>`,esc(p.waitedTxt))}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">怎么处理 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitBypass(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={}), p=x.p;
  if(!st.d){st.hint="先选一种处理方式";render();return}
  const why=(st.why||"").trim();
  if(st.d==="accept"&&!why){st.err=true;render();return}
  const next=nextAfter(id);
  const body={decision:"confirm",answers:{[p.q?p.q.id:"handle"]:st.d}};if(why)body.reason=why;
  const lab=(p.q&&p.q.options.find(o=>o.id===st.d)||{label:st.d}).label.split("：")[0];
  const ok=deferCard(p.code,p.project,body,`已处理绕过：${lab}`,()=>{S.polDone[id]={d:st.d};S.handled.unshift({lab:"绕过",text:`${p.title} → ${lab}`,at:"刚刚"})},st.d==="backfill"?{copy:`对 ${p.title.split(" ")[0]} 的最终提交补跑合入前检查项`}:{});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}

/* ════════ 覆盖：任务列表、线索、规则、发版、统计、外壳、新建、设置 ════════ */
function repoOpts(sel,all){return (all?`<option value="">${all}</option>`:"")+LV.projects.map(p=>`<option value="${esc(p)}" ${sel===p?"selected":""}>${esc(p)}${LV.archived.has(p)?"（已归档）":""}</option>`).join("")}
function renderTasks(){
  const q=CUR.qs, c=taskCounts();
  const ty=q.get("type")||"", st=q.get("status")||"", repo=q.get("repo")||"", watch=q.get("watch")==="1", from=q.get("from")==="stats", ids=(q.get("ids")||"").split(",").filter(Boolean), rel=q.get("rel")||"";
  let list=S.tasks.slice();
  if(ty)list=list.filter(t=>t.type===ty);
  if(st)list=list.filter(t=>st==="red"?["red","dep"].includes(status(t)):status(t)===st);
  if(repo)list=list.filter(t=>t.repo===repo);
  if(watch)list=list.filter(t=>t.watch&&!t.merged);
  if(ids.length)list=list.filter(t=>ids.includes(String(t.num)));
  if(rel)list=list.filter(t=>t.rel===rel);
  if(TQ.trim()){const k=TQ.trim().toLowerCase();list=list.filter(t=>(t.ref+" "+t.title+" "+(t.mr||"")).toLowerCase().includes(k))}
  list.sort(taskSort);
  const tab=(v,l,n)=>`<a class="${ty===v?"on":""}" href="#/tasks${v?"?type="+v:""}">${l} <span class="n">${n}</span></a>`;
  const stOpts=[["","全部状态"],["merge","等你合入 "+c.merge],["answer","等你回答 "+c.answer],["red","还不能合 "+c.redAll],["doing","进行中 "+c.doing],["accept","已合入 · 验收中 "+c.accept],["done","完成 "+c.done],["shelf","先放着 "+c.shelf],["no","不做 "+c.no]];
  const fromBar=from?`<div class="fromstats">来自统计：${esc(q.get("label")||"")} · ${list.length} 个任务 <a href="#/stats">回统计</a><a href="#/tasks">清除</a></div>`:"";
  const rows=list.map(t=>{const s=status(t),a=askOpen(t);
    const link=s==="merge"?`<a class="golink" href="#/tasks/${t.key}?from=waiting">等你合入 →</a>`:s==="answer"&&a?`<a class="golink" href="#/waiting/ask-${a.id}">等你回答 →</a>`:"";
    const wm=t.watch&&!t.merged?`<a class="wm" href="#/tasks/${t.key}" title="${esc(t.watch.d)}"><i>${t.watch.ic}</i>${esc(t.watch.t)}</a>`:"";
    return `<tr class="click" tabindex="0" data-href="#/tasks/${t.key}" data-key="${t.key}"><td>${tyTag(t.type)}</td><td class="t"><div class="row wrap"><span class="tid">${esc(t.ref)}</span><span class="tt">${esc(t.title)}</span>${lvSelfTag(t)}${lvNeedsAlign(t.intent,askOpen(t))?`<a class="nalign" href="#/tasks/${t.key}" title="开始判断需要对齐，对齐发问还没回答">◐ 需要对齐</a>`:""}${wm}</div><small class="faint">${esc(t.repo)}</small></td>
      <td class="stc">${stLabel(s)}${link}</td><td class="nowc">${esc(t.now)} <span class="faint">· ${esc(t.ago)}</span></td><td class="num nw">${esc(ckSum(t))}</td><td class="r num nw">${t.cost!=null?"约 "+yuan(t.cost):"—"}</td><td class="faint nw c-upd">${esc(lvAgo(t._v.updated_at||(t._v.now&&t._v.now.at)))}</td></tr>`}).join("");
  return `<div class="page lp"><div class="page-h"><div><h1>任务</h1><p class="concl-line"><b>${c.all}</b> 个任务 · <b>${c.moving}</b> 个在推进 · 等你合入 <b>${c.merge}</b> · 等你回答 <b>${c.answer}</b> · 还不能合 <b>${c.redAll}</b> · 需要留意 <b>${c.watch}</b></p></div></div>
    <div class="stk">${segHTML("tasks")}<div class="seg">${tab("","全部",c.all)}${tab("req","需求",c.req)}${tab("bug","缺陷",c.bug)}</div>
      <a class="chip ${watch?"on":""}" href="#/tasks${watch?"":"?watch=1"}">需要留意 ${c.watch}</a>
      <select class="sel" data-act="tfilter" data-k="status" aria-label="状态">${stOpts.map(([v,l])=>`<option value="${v}" ${st===v?"selected":""}>${l}</option>`).join("")}</select>
      <select class="sel" data-act="tfilter" data-k="repo" aria-label="仓库">${repoOpts(repo,"全部仓库")}</select>
      <input class="inp" id="tsearch" data-act="tsearch" placeholder="搜 issue 号、标题、合入请求" value="${esc(TQ)}"></div>
    ${fromBar}
    <div class="card"><table class="tbl tasks"><thead class="sthead"><tr><th style="width:64px">类型</th><th>任务</th><th style="width:150px">状态</th><th>现在</th><th style="width:130px">检查项</th><th class="r" style="width:84px">花费</th><th class="c-upd" style="width:96px">更新</th></tr></thead><tbody>${rows||'<tr><td colspan="7" class="muted">没有符合条件的任务</td></tr>'}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">状态来自事实：门绿未合入 = 等你合入；有未答发问 = 等你回答；门红 = 还不能合。点行进审阅页。需要留意：⏸ 做完未推送 · ⌛ 卡住 · ⚠ 可能过期（只是提醒，不进等你）。</p></div>`;
}
function leadSt(l){
  if(l.st==="merged"){const t=l.to&&T(l.to);return t?`<a class="lst merged" href="#/tasks/${l.to}">已并入 ${esc(t.ref)}</a>`:`<span class="lst merged">已并入 ${esc(l.toRef||"")}</span>`}
  if(l.st==="intake")return `<a class="lst hum golink" href="#/waiting/${esc(l.card)}">立项中 · 等你 →</a>`;
  if(l.st==="wait")return `<span class="lst wait">待立项</span>`;
  if(l.st==="shelf")return `<span class="lst shelf">先放着</span>`;
  return `<span class="lst gone">${LST[l.st]}${l.why?"（"+esc(l.why)+"）":""}</span>`;
}
function glossaryCard(repo){
  const g=LV.glossary[repo];
  if(!g)return `<div class="card"><div class="sec-h pad16"><h3>技术名词表 · —</h3></div><p class="sm faint pad16">— 没读到名词表</p></div>`;
  const rows=(g.entries||[]).map(e=>`<tr><td>${esc(e.word)}</td><td class="sm">${esc(e.use||"—")}</td><td class="r"><button class="btn sm ghost" data-act="gl-rm" data-w="${esc(e.word)}" data-submit>删</button></td></tr>`).join("");
  return `<div class="card"><div class="sec-h pad16"><h3>技术名词表 · ${g.count??(g.entries||[]).length} 个</h3><small>只作建议：用到了在审阅页提示一句，不退回；${g.is_default?"现在用的是默认表；":""}项目可编辑，改了立即生效、留历史</small>${g.is_default?"":`<button class="btn sm sp" data-act="gl-reset" data-submit>恢复默认表</button>`}</div>
    <table class="tbl"><thead><tr><th>名词</th><th>可以改说</th><th></th></tr></thead><tbody>${rows}
    <tr><td><input class="inp" id="gl-word" placeholder="加一个词"></td><td><input class="inp" id="gl-use" placeholder="改用的大白话（可选）"></td><td class="r"><button class="btn sm" data-act="gl-add" data-submit>＋ 加词</button></td></tr></tbody></table>
    <p class="xs faint pad16">允许：MP4、Safari、Chrome、iPhone、iPad、Android、Wi-Fi、4G、版本号、检查项编号。</p></div>`;
}
function glossarySet(body,msg){
  const repo=CUR.qs.get("repo")||LV.main;
  api("glossary_set",Object.assign({project:repo},body)).then(()=>{toast(msg);return reload()}).catch(e=>toast(`没保存：${e.message}`,{bad:true}));
}
function ruleSugg(repo){return Object.values(S.pol).filter(p=>p.kind==="rule"&&!S.polDone[p.id]&&(!repo||p.project===repo))}
function renderRules(){
  const q=CUR.qs, view=q.get("view")||"paths", repo=q.get("repo")||LV.main||"";
  const sugg=ruleSugg(repo);
  const seg=`<div class="seg">${[["paths","路径规则"],["scenarios","回归场景"],["explain","图解标准"],["review","默认审法"]].map(([k,l])=>`<a class="${view===k?"on":""}" href="#/rules?view=${k}&repo=${encodeURIComponent(repo)}">${l}</a>`).join("")}</div>
    <select class="sel" data-act="rule-repo" aria-label="仓库">${repoOpts(repo)}</select>`;
  let body="";
  if(view==="paths"){
    const kw=q.get("q")||"";
    const rs=S.rules.filter(r=>r.repo===repo);
    body=`${sugg.length?`<div class="card pad sugg"><h3>建议 · ${sugg.length} 条待批 <small class="faint">只读；批准 / 驳回在等你的审批卡里做</small></h3>${sugg.map(p=>`<div class="sugg2"><span><b>${esc(p.title)}</b> · ${esc(p.one)}</span><a class="golink" href="#/waiting/${p.id}">去批 →</a></div>`).join("")}</div>`:""}
      <div class="card"><table class="tbl rules"><thead class="sthead"><tr><th>改到哪里</th><th>必须有</th><th>什么时候验</th><th>来源</th><th class="r">近 30 天命中</th></tr></thead><tbody>
      ${rs.map(r=>`<tr class="${kw&&r.paths.includes(kw)?"hl":""}"><td class="mono">${esc(r.path)}</td><td>${esc(r.need)}</td><td>${esc(r.when)}</td><td class="sm">${esc(r.src)}${r.reason&&r.reason!=="手写"?`<br><small class="faint">${esc(r.reason)}</small>`:""}</td><td class="r num">${r.hits??'<span class="faint">—</span>'}</td></tr>`).join("")||'<tr><td colspan="5" class="muted">这个仓库还没有路径规则</td></tr>'}</tbody></table></div>
      <p class="xs faint" style="margin-top:12px">也按方案里写的影响范围匹配；命中多条取并集。这里只读：规则由人用命令行 <span class="mono">gix3 call rule_upsert</span> 改（留历史），智能体不再改规则。</p>`;
  }else if(view==="scenarios"){
    const ss=SCENARIOS.filter(s=>s.repo===repo);
    body=`<div class="card"><table class="tbl"><thead class="sthead"><tr><th>场景</th><th>来源缺陷</th><th>平台</th><th>判据</th><th>最近一次</th><th>挂在哪</th></tr></thead><tbody>
      ${ss.map(s=>`<tr class="click" data-act="scen" data-id="${esc(s.id)}" tabindex="0"><td><span class="scn">${esc(s.name)}</span></td><td>${esc(s.bug)}</td><td>${esc(s.plat)}</td><td class="sm">${esc(s.crit)}</td><td class="sm">${esc(s.last)}</td><td class="sm">${esc(s.on)}</td></tr>`).join("")||'<tr><td colspan="6" class="muted">还没有回归场景</td></tr>'}</tbody></table></div>
      <p class="xs faint" style="margin-top:12px">回归场景可以挂在规则上合入前跑，也可以只在发版候选包上跑。</p>`;
  }else if(view==="review"){
    body=rpHTML(repo); /* gix#10016：项目默认审法（12-review-policy.js） */
  }else{
    /* S5：只给原则和要看什么，不限字数和格式；GIX 只核「引用真实存在」和「页面能打开」，名词表只作建议 */
    body=`<div class="card pad"><h3>图解是给人建立心智模型的</h3><p class="sm" style="margin-top:4px">目标只有一个：看的人很快搞清楚状况。篇幅随事情走——事情复杂，图解就长；简单的一句话就够，不用图。</p></div>
      <div class="prin">
        <div class="card pad"><h3>开始门讲任务</h3><ul class="bul2"><li>现在是什么情况</li><li>做完变成什么样</li><li>不做什么</li><li>怎么算做到（对应检查项）</li><li>复杂时再写大致怎么做</li></ul><p class="xs faint">每条标出处：issue、线索、代码、规则、你说的；推不出出处的标「推断」，要找人对齐。</p></div>
        <div class="card pad"><h3>放行门讲方案</h3><ul class="bul2"><li>怎么解决的</li><li>动了哪里</li><li>怎么证明做到了</li><li>和开始时比，哪里变了</li></ul><p class="xs faint">推断、偏离、检查项改动、自述证据、范围外改动，就地标出来，别埋在正文里。</p></div>
        <div class="card pad"><h3>写法原则</h3><ul class="bul2"><li>多图少文：能画出来的先画</li><li>通俗易懂：写给没读过 issue 的人</li><li>少用技术名词：下面的名词表是建议，不拦</li><li>引用要能点：检查项、代码位置都要真实存在</li></ul></div>
        <div class="card pad"><h3>GIX 核对什么</h3><ul class="bul2"><li>引用的检查项、代码位置真实存在（防编造）</li><li>页面能打开、没有外部资源</li></ul><p class="xs faint">不核字数、结构、顺序、图的张数。讲没讲清楚由人看：看不懂就在审阅页「追问」，还不懂就「打回 · 看不懂」。</p></div>
      </div>
      ${glossaryCard(repo)}`;
  }
  const fold=store.get("gix-rules-purpose")==="closed";
  return `<div class="page"><div class="purpose"><h2>改到哪里，至少要怎么证明。每个合入请求都对照这里。</h2>${fold?"":`<div class="icons"><span><i>▣</i>守下限：规则要求的检查项自动带上、智能体删不掉</span><span><i>◇</i>没有任务的合入也知道该验什么</span><span><i>↺</i>漏网教训落在这里</span><span><i>✎</i>图解按这里的原则写</span></div>`}<button class="tlink" data-act="purpose-fold">${fold?"展开说明":"收起说明"}</button></div>
    <div class="stk">${seg}</div>${body}</div>`;
}
const RCAT=[["unit","单测"],["local_smoke","本机冒烟"],["iphone","iPhone 真机"],["android","Android 真机"],["manual","人工看"],["architecture","架构检查"]];
function openRuleEdit(id){
  const r=S.rules.find(x=>x.id===id); if(!r)return;
  const run=Object.entries(LV_WHEN).find(([,v])=>v===r.when);
  RF={id,repo:r.repo,path:r.path,cats:new Set(r.must.filter(m=>m.category!=="regression").map(m=>m.category)),scen:r.must.filter(m=>m.category==="regression"&&m.scenario).map(m=>m.scenario),when:run?run[0]:"pre_merge",reason:""};
  drawRuleEdit(r);
}
function drawRuleEdit(r){
  r=r||S.rules.find(x=>x.id===RF.id);
  openDrawer(`<div class="dr-h"><div class="grow"><h3>编辑路径规则</h3><div class="sub">人手改直接生效、留历史；之后的判定按新规则算</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
    <div class="dr-b"><div class="field"><label class="f">改到哪里</label><input class="inp mono" value="${esc(RF.path)}" data-act="rf-path"></div>
    <div class="field"><label class="f">必须有</label><div class="row wrap">${RCAT.map(([k,l])=>`<label class="chk"><input type="checkbox" data-act="rf-cat" data-c="${k}" ${RF.cats.has(k)?"checked":""}> ${l}</label>`).join("")}</div>${RF.scen.length?`<p class="xs faint">回归场景：${RF.scen.map(s=>"↺"+esc(s)).join("、")}（保留）</p>`:""}</div>
    <div class="field"><label class="f">什么时候验</label><div class="seg">${[["pre_merge","合入前"],["post_merge","合入后"]].map(([k,w])=>`<button class="${RF.when===k?"on":""}" data-act="rf-when" data-v="${k}">${w}</button>`).join("")}</div></div>
    <div class="field"><label class="f">理由（必填）</label><textarea class="ta" data-act="rf-reason" placeholder="为什么改">${esc(RF.reason)}</textarea></div>
    <div class="field"><label class="f">历史</label>${(r.history||[]).slice().reverse().map(h=>`<p class="sm muted">${esc(lvMd(h.at))} · ${esc(lvWho(h.by,ME))} · ${esc(({create:"新建",update:"修改",retire:"停用"})[h.op]||h.op)}${h.reason?"：「"+esc(h.reason)+"」":""}</p>`).join("")||'<p class="sm muted">—</p>'}</div></div>
    <div class="dr-f"><span class="sp"></span><button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="rf-save" data-submit>保存</button></div>`,"rule",{cls:"narrow"});
}
function saveRule(){
  if(S.offline||!RF)return;
  if(!RF.path.trim()){toast("写上「改到哪里」",{bad:true});return}
  if(!RF.reason.trim()){toast("写一句理由（规则改动留历史）",{bad:true});return}
  const body={project:RF.repo,id:RF.id,paths:RF.path.trim().split(/\s+/),must_have:[...RF.cats].map(c=>({category:c})).concat(RF.scen.map(s=>({category:"regression",scenario:s}))),run_when:RF.when,reason:RF.reason.trim()};
  closeDrawer();RF=null;
  api("rule_upsert",body).then(()=>{toast("规则已保存 · 之后的判定按新规则算");return reload()}).catch(e=>toast(`没保存：${e.message}`,{bad:true}));
}
function openScen(id){const s=SCENARIOS.find(x=>x.id===id);if(!s)return;openDrawer(`<div class="dr-h"><div class="grow"><h3>${esc(s.name)}</h3><div class="sub">来源缺陷 ${esc(s.bug)} · ${esc(s.plat)}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div><div class="dr-b"><dl class="kv"><dt>判据</dt><dd>${esc(s.crit)}</dd><dt>最近一次</dt><dd>${esc(s.last)}</dd><dt>挂在哪</dt><dd>${esc(s.on)}</dd></dl></div>`,"scen",{cls:"narrow"})}
function blockers(ver){
  const r=S.rel[ver]; if(!r||r.status!=="preparing")return [];
  return (r.blockers||[]).map(b=>{
    if(b.kind==="task_unmerged"||b.task){const key=lvRefKey(b.task||b.ref,r.project),t=T(key),g=t?gate(t):null;
      return {k:"task",task:key,text:`${t?t.ref:b.ref} 未合入`,why:g?(g.k==="green"||g.k==="re"?"可以合，等你合入":g.k==="red"?`还不能合 · 缺 ${g.m.length} 项`:"还没到"):b.reason}}
    if(b.kind==="waiver"||b.kind==="waiver_pending"){const w=r.waivers.find(x=>x.st==="pending");return {k:"waiver",text:`豁免待批 · ${b.reason||""}`,id:w?"wv-"+w.id:null}}
    return {k:"vchk",text:b.reason||b.ref,id:b.ref,cmd:b.hint};
  });
}
function mxCell(v){
  const m=/^(miss|fail)(\d+)$/.exec(v);
  if(m)return m[1]==="miss"?`<span class="mxo miss">○</span> <small>${m[2]}</small>`:`<span class="mxo bad">✕</span> <small>${m[2]}</small>`;
  const o={ok:'<span class="mxo ok">●</span>',na:'<span class="faint">—</span>',post:'<span class="faint">· 合入后</span>',waiver:'<span class="chg">豁免</span>'};
  return o[v]||esc(v);
}
/* C1：发版冻结——入口隐藏；直接打开旧链接时说明一句，不再显示就绪矩阵 */
function renderReleases(){
  return `<div class="page"><div class="empty"><h2>发版已冻结</h2><p class="muted">精简改造后 GIX 只管「证据 → 判定 → 合入门 → 人在托管端合入」；版本就绪矩阵、版本级检查、发版豁免暂不在界面维护。</p><p><a class="golink" href="#/tasks">去任务 →</a></p></div></div>`;
}
/* C4 / C5：统计只留花费与耗时（含 D2「谁在等」切片）；首轮过门率、验证复用、漏网、绕过、问人与打回不再展示 */
function renderStats(){
  const q=CUR.qs, dim=q.get("dim")==="model"?"model":"task", repo=q.get("repo")||LV.main||"";
  const s=LV.stats[repo], cd=s&&s.cost_distribution;
  const ms=x=>x==null?"—":lvDur(x), cy=x=>x==null?"—":yuan(x);
  const head=`<div class="page-h"><div><h1>花费与耗时</h1><p class="concl-line">${s?`${esc(repo)} · ${esc(lvMd(s.window.since).slice(0,5))} – ${esc(lvMd(s.window.until).slice(0,5))}（近 90 天）· 只看不改`:"没读到统计"}</p></div></div>
    <div class="stk"><select class="sel" data-act="stats-repo" aria-label="仓库">${repoOpts(repo)}</select></div>`;
  if(!s||!cd)return `<div class="page">${head}</div>`;
  const sl=cd.slices, cs=cd.cost_split;
  const tot=sl?sl.agent_ms+sl.human_ms+sl.external_ms+sl.unclassified_ms:0;
  const cards=[
    ["有执行记录的任务",String(cd.tasks),"",""],
    ["耗时中位 / 九成",`${ms(cd.duration_ms&&cd.duration_ms.p50)}`,`九成 ≤ ${ms(cd.duration_ms&&cd.duration_ms.p90)}`,"第一次领取 → 合入（没合入算到最后一段结束）"],
    ["花费合计",cy(cd.cost_cny&&cd.cost_cny.sum),`中位 ${cy(cd.cost_cny&&cd.cost_cny.p50)} · 最多 ${cy(cd.cost_cny&&cd.cost_cny.max)}`,"按价目表估算"],
    ["智能体干活占比",tot?`${Math.round(sl.agent_ms/tot*100)}%`:"—",tot?`干活 ${ms(sl.agent_ms)} / 总 ${ms(tot)}`:"",""]];
  const cardH=cards.map(c=>`<div class="mcard"><small>${esc(c[0])}</small><span class="big">${esc(c[1])}</span><span class="n">${esc(c[2])}</span><p>${esc(c[3])}</p></div>`).join("");
  const all=sl?sliceBar(Object.assign({total_ms:tot,note:cd.slices_note},sl),cs):"";
  let tbl;
  if(dim==="model")tbl=(cd.by_model||[]).length?`<table class="tbl"><thead><tr><th>模型</th><th class="r">会话</th><th class="r">输出 token</th><th class="r">花费</th></tr></thead><tbody>${cd.by_model.map(m=>`<tr><td>${esc(m.model||"—")}</td><td class="r num">${m.sessions}</td><td class="r num">${m.output_tokens}</td><td class="r num">${cy(m.cost_cny)}</td></tr>`).join("")}</tbody></table>`:'<p class="sm faint">还没有执行记录</p>';
  else{const it=cd.items||[];
    tbl=it.length?`<div class="tw"><table class="tbl"><thead><tr><th>任务</th><th>总耗时</th><th>干活</th><th>等人</th><th>等外部</th><th>未归类</th><th>花费</th><th title="按价目表估">读 / 写 / 缓存（估）</th><th class="r">会话</th></tr></thead><tbody>${it.map(x=>{const key=lvRefKey(x.task,repo),t=T(key),z=x.slices,c=x.cost_split;
      return `<tr class="click" data-href="#/tasks/${key}" tabindex="0"><td><span class="tid">${esc(t?t.ref:x.task)}</span> ${esc(t?cutT(t.title,24):"")}</td><td>${ms(x.duration_ms)}</td><td>${z?slD(z.agent_ms):"—"}</td><td>${z?slD(z.human_ms):"—"}</td><td>${z?slD(z.external_ms):"—"}</td><td>${z?slD(z.unclassified_ms):"—"}</td><td>${cy(x.cost_cny)}${x.partial?' <small class="faint">部分</small>':""}</td><td class="xs">${c&&(c.read+c.write+c.cache_read+c.cache_write)?`${cy(c.read)} / ${cy(c.write)} / ${cy(c.cache_read+c.cache_write)}`:'<span class="faint">—</span>'}</td><td class="r num">${x.sessions}</td></tr>`}).join("")}</tbody></table></div>`:'<p class="sm faint">还没有执行记录</p>';}
  const tabs=[["task","按任务"],["model","按模型"]];
  return `<div class="page">${head}<div class="mcards">${cardH}</div>
    ${all?`<div class="card pad16" style="margin-top:16px"><h3 style="margin-bottom:8px">时间花在哪 · 合计</h3>${all}</div>`:""}
    <div class="card" style="margin-top:16px"><div class="tabs">${tabs.map(([k,l])=>`<a class="${dim===k?"on":""}" href="#/stats?dim=${k}&repo=${encodeURIComponent(repo)}">${l}</a>`).join("")}</div><div class="pad16">${tbl}${cd.note?`<p class="xs faint">${esc(cd.note)}</p>`:""}</div></div></div>`;
}
function sideHTML(){
  const c=qcounts(), on=CUR.page, from=CUR.qs.get("from")==="waiting";
  const nav=(href,ic,lab,k,extra)=>`<a href="${href}" class="${k?"on":""}" title="${lab}">${ICON[ic]}<span class="lbl-t">${lab}</span>${extra||""}</a>`;
  const sugg=ruleSugg(null).length>0;
  const svc=[["GitLab",S.conn.gitlab],["GitHub",S.conn.github],["Remote",S.conn.remote],["CI",S.conn.ci],["服务端",!S.offline]];
  return `<div class="brand"><div class="logo">GIX</div><div class="lbl-t"><b>GIX</b><small>${esc(LV.projects.filter(p=>!LV.archived.has(p)).join(" · ")||"—")}</small></div></div>
    <button class="new-btn" data-act="new" title="新建（N）">${ICON.plus}<span class="lbl-t">新建</span><kbd class="lbl-t">N</kbd></button>
    <nav class="nav">${nav("#/waiting","inbox","等你",on==="waiting"||from,`<span class="count ${c.all?"":"zero"}" id="badge">${c.all}</span>`)}${nav("#/tasks","tasks","任务",on==="tasks"&&!from)}${nav("#/rules","rules","规则",on==="rules",sugg?'<span class="gdot" title="有待批的规则建议"></span>':"")}
    <div class="nav-sep lbl-t">不常用</div>${nav("#/stats","stats","统计",on==="stats")}</nav>
    <div class="side-foot"><a class="svc" href="#/settings/conn" title="服务状态">${svc.map(([n,ok])=>`<span><i class="dot ${ok===false?"bad":""}" ${ok==null?'style="opacity:.3"':""}></i><span class="lbl-t">${n}</span></span>`).join("")}</a>
    <div class="nav">${nav("#/settings/conn","settings","设置",on==="settings")}</div></div>`;
}
function palItems(qs){
  const q=qs.trim().toLowerCase(), c=qcounts(), it=[];
  it.push({g:"页面",t:`等你 · ${c.all} 件`,href:"#/waiting"},{g:"页面",t:"任务",href:"#/tasks"},{g:"页面",t:"线索",href:"#/tasks/leads"},{g:"页面",t:"规则",href:"#/rules"},{g:"页面",t:"规则 · 图解标准",href:"#/rules?view=explain"},{g:"页面",t:"统计",href:"#/stats"},{g:"页面",t:"设置",href:"#/settings/conn"});
  S.tasks.forEach(t=>it.push({g:"任务（issue）",t:`${t.ref} ${t.title}`,r:STATUS[status(t)],href:"#/tasks/"+t.key}));
  S.tasks.filter(t=>t.mr).forEach(t=>it.push({g:"合入请求",t:`${t.mr} → ${t.ref} ${t.title}`,href:"#/tasks/"+t.key}));
  S.leads.forEach(l=>it.push({g:"线索",t:`${l.id} ${l.q.slice(0,30)}`,href:"#/tasks/leads/"+l.id}));
  it.push({g:"动作",t:"记一条线索",fn:()=>openNew("lead")},{g:"动作",t:"做一条已有 issue",fn:()=>openNew("issue")},{g:"动作",t:"切换深浅色",fn:()=>setTheme(effTheme()==="dark"?"light":"dark")});
  return q?it.filter(x=>x.t.toLowerCase().includes(q)||(x.r||"").includes(q)):it.filter(x=>x.g!=="线索"&&x.g!=="合入请求");
}
function parseIssue(v){v=String(v||"").trim();let m=/([\w.-]+)?#(\d+)/.exec(v);if(m)return {repo:m[1]||LV.main,num:+m[2]};m=/\/([\w.-]+)\/-\/issues\/(\d+)/.exec(v);if(m)return {repo:m[1],num:+m[2],url:v};
  // GH-D1：GitHub 的 issue 链接（<host>/<owner>/<repo>/issues/<n>）按登记的托管端路径找到项目 key
  m=/\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/.exec(v);if(m){const path=`${m[1]}/${m[2]}`.toLowerCase();return {repo:LV.projPath[path]||path,num:+m[3],url:v}}m=/^(\d+)$/.exec(v);return m?{repo:LV.main,num:+m[1]}:null}
function previewIssue(){
  const p=parseIssue(NF.iss);
  if(!p){NF.prev=NF.iss.trim()?{none:true}:null;drawNew();return}
  const key=`${p.repo}-${p.num}`, ref=p.repo===LV.main?"#"+p.num:`${p.repo}#${p.num}`;
  NF.prev=T(key)?{ref,task:key}:(LV.projects.includes(p.repo)?{ref,key,repo:p.repo,num:p.num,title:"生成时从托管端取标题、标签和类型",labels:[],who:p.repo}:{none:true});
  drawNew();const i=$("#nf-iss");if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length)}
}
function genTask(){
  const p=NF.prev; if(!p||p.none||p.task)return;
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  closeDrawer();
  api("task_open",{project:p.repo,task:"#"+p.num}).then(r=>{
    toast(`${r.data.created?"已生成任务":"已经是任务"} ${p.ref} ${r.data.title||""}`,{copy:`做 ${p.ref}`});
    NF.iss="";NF.prev=null;return reload().then(()=>go("#/tasks/"+p.key));
  }).catch(e=>toast(`没生成：${e.message}${e.hint?"（"+e.hint+"）":""}`,{bad:true}));
}
function createLead(){
  const f=NF.f; if(!(f.q||"").trim()){NF.err=true;drawNew();$("#nf-q")?.focus();return}
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  const extra=f.type==="bug"&&(f.env||f.freq)?`（${[f.env,f.freq].filter(Boolean).join(" · ")}）`:"";
  closeDrawer();
  api("lead_record",{project:LV.main,kind:f.type==="bug"?"defect":"requirement",text:f.q.trim()+extra,source_type:LV_SRC_R[f.src]||"conversation",source_ref:f.link||undefined,decided:!!f.decided}).then(r=>{
    const id=r.data.code;LHL=id;
    toast(`已记线索 ${id}${f.decided?"（已决定做）":""}`,{copy:f.decided?`做 ${id}`:`在 GIX 上给线索 ${id} 立项`});
    NF.f={type:"req",src:"对话"};return reload().then(()=>go("#/tasks/leads"));
  }).catch(e=>toast(`没记上：${e.message}`,{bad:true}));
}
function renderSettings(){
  const sec=CUR.parts[1]||"conn";
  const nav=[["conn","连接"],["server","服务端"],["evidence","证据保存"],["notify","通知"],["look","外观"],["demo","数据"]];
  const st=v=>v===true?'<span class="okt sm">已连接</span>':v===false?'<span class="badt sm">断开</span>':'<span class="faint sm">—</span>';
  let body="";
  if(sec==="conn")body=`<div class="card">${[["gitlab","GitLab","读 issue、合入请求、流水线；把门的状态写到合入请求上（按 GitLab 项目最近一次取 issue 是否成功判断）"],["github","GitHub","读 issue、PR、评论；把门的状态写到提交上（按 GitHub 项目最近一次取 issue 是否成功判断）"],["remote","Remote","真机平台 · 按作业号取原始报告"],["ci","CI","GitLab 流水线 · 自动测试结果"]].map(([k,n,d])=>`<div class="conn"><i class="dot ${S.conn[k]===false?"bad":""}" ${S.conn[k]==null?'style="opacity:.3"':""}></i><div><div class="nm">${n}</div><div class="sm muted">${d}</div></div>${st(S.conn[k])}</div>`).join("")}</div>
    <div class="card" style="margin-top:12px"><div class="conn"><span></span><div><div class="nm">显示已归档项目</div><div class="sm muted">归档的项目不再对账、不能写；打开后它的历史任务、线索照常可查</div></div><button class="sw ${LV.showArchived?"on":""}" data-act="show-archived" aria-label="显示已归档项目" aria-pressed="${LV.showArchived?"true":"false"}"></button></div></div><p class="xs faint" style="margin-top:12px">没登记哪一类项目时，它的状态显示「—」。Remote、CI 的连通状态服务端还没单独报。Meet、群聊机器人：二期。</p>`;
  if(sec==="server")body=`<div class="card pad"><h3>服务端</h3><p class="sm muted">现阶段在本机（${esc(location.host)}）；门的状态由 GIX 写到合入请求上，CI 里的门照着读。上内网放到二期。</p></div>`;
  if(sec==="evidence")body=`<div class="card pad"><h3>证据保存</h3><p class="sm">判定结论常驻；原始记录副本存在 GIX 数据目录。</p></div>`;
  if(sec==="notify")body=`<div class="card">${[["ask","等你的新事：发问"],["review","等你的新事：合入审阅"],["intake","等你的新事：立项"],["policy","等你的新事：审批与绕过"],["remind30","智能体停着等你超过 30 分钟再提醒一次"]].map(([k,l])=>`<div class="conn"><span></span><div class="nm">${l}</div><button class="sw ${S.notify[k]?"on":""}" data-act="notify" data-k="${k}" aria-label="${l}"></button></div>`).join("")}</div><p class="xs faint" style="margin-top:12px">通知还没接（只存在本页）；群聊机器人通知、手机提醒放到二期。</p>`;
  if(sec==="look")body=`<div class="card pad"><h3>外观</h3><div class="seg" style="margin-top:8px">${[["system","跟随系统"],["light","浅色"],["dark","深色"]].map(([k,l])=>`<button class="${themePref===k?"on":""}" data-act="theme" data-v="${k}">${l}</button>`).join("")}</div></div>`;
  if(sec==="demo")body=`<div class="card pad"><dl class="kv"><dt>项目</dt><dd>${esc(LV.projects.map(p=>LV.archived.has(p)?`${p}（已归档）`:p).join("、")||"—")}</dd><dt>界面身份</dt><dd class="mono">${esc(BOOT.actor||"")}</dd><dt>地址</dt><dd class="mono">${esc(location.origin)}</dd></dl><div class="row wrap" style="margin-top:12px"><button class="btn" data-act="reset">重新读取</button></div><p class="tip">处理卡在 5 秒撤销窗口过后才提交到服务端；其他数据每分钟自动刷新。</p></div>`;
  return `<div class="page"><div class="setg"><nav class="setnav">${nav.map(([k,l])=>`<a class="${sec===k?"on":""}" href="#/settings/${k}">${l}</a>`).join("")}<p class="about xs faint">GIX · 智能体放手做，人凭证据放心合</p></nav><div class="setb"><h1 style="font-size:20px;margin-bottom:16px">${nav.find(n=>n[0]===sec)[1]}</h1>${body}</div></div></div>`;
}

/* ════════ 全局动作里绑死示例数据的分支 ════════ */
function liveAct(a,d,el,e,t){
  if(rgAct(a,d,el,e,t))return true;   /* 放行门四层（10-x-release.js） */
  switch(a){
    /* 立项卡证据下钻 */
    case "src-lead":openLeadDr(d.p||null,d.code);return true;
    case "src-code":openSnipDr(d.p||null,d.path,+d.a,+d.b);return true;
    case "src-text":openSrcText(d.k,d.ref);return true;
    case "in-one":{const st=AN[d.id]||(AN[d.id]={});st.oneOpen=!st.oneOpen;render();return true}
    case "dr-back":{const c=DR.hist[DR.hist.length-1];if(!c||!["lead","snip","src"].includes(c.k))return false;DR.hist.pop();const hist=DR.hist.slice();DR.mode=null;DR.cur=null;reopenDr(c);DR.hist=hist;return true}
    case "ext":toast(`${d.what||"这个链接"}：服务端没给地址`);return true;
    case "show-archived":LV.showArchived=!LV.showArchived;store.set("gix-show-archived",LV.showArchived?"1":"0");toast(LV.showArchived?"已显示归档的项目（只读）":"已隐藏归档的项目");reload();return true;
    case "reset":case "reconnect":toast("重新读取…");reload();return true;
    case "sim-offline":case "sim-commit":case "sim-merge":case "drill":case "drill-next":case "drill-prev":case "drill-restart":case "drill-exit":toast("真实界面里没有演示开关");return true;
    case "server":toast("切换服务端放到二期");return true;
    case "old-open":UI.oldOpen[d.key]=!UI.oldOpen[d.key];render();return true;
    case "rf-save":saveRule();return true;
    case "rf-when":if(RF){RF.when=d.v;drawRuleEdit()}return true;
    case "gl-add":{const w=($("#gl-word")?.value||"").trim(),u=($("#gl-use")?.value||"").trim();if(!w){toast("先写一个词",{bad:true});return true}glossarySet({add:[u?{word:w,use:u}:{word:w}]},`已加词「${w}」`);return true}
    case "gl-rm":glossarySet({remove:[d.w]},`已删「${d.w}」`);return true;
    case "gl-reset":glossarySet({reset:true},"已恢复默认名词表");return true;
    case "move-out":toast("移出本版由智能体做：在对话里让它用 release_update 移出");return true;
    case "copy-vchk":copyCmd(d.name,"已复制补跑指令，去智能体里说一句");return true;
    case "mark-ok":{const ver=d.ver,r=S.rel[ver];if(!r||blockers(ver).length||S.offline)return true;
      openModal({title:`把 ${ver} 标记为可发？`,body:"<p>标记后撤回不了。</p>",ok:"标记可发",onOk:()=>api("release_mark_ready",{project:r.project,version:r.ver,via:"ui"}).then(()=>{toast(`${ver} 已标记可发`);reload()}).catch(x=>toast(`没标记成功：${x.message}`,{bad:true}))});return true}
    case "lf-ok":{
      if(S.offline)return true;const f=LFORM,l=L(f.id);if(!l)return true;
      if(f.k==="withdraw"){if(!(f.text||"").trim()){f.err=true;render();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);return true}
        LFORM=null;api("lead_withdraw",{project:l.repo,lead:f.id,reason:f.text.trim()}).then(()=>{toast(`已撤回 ${f.id}`);LSEL.delete(f.id);return reload()}).catch(x=>toast(`没撤回：${x.message}`,{bad:true}))}
      else{if(!f.to){f.err=true;render();return true}
        LFORM=null;api("lead_mark_duplicate",{project:l.repo,lead:f.id,of:f.to}).then(()=>{toast(`已把 ${f.id} 标为 ${f.to} 的重复`);LSEL.delete(f.id);return reload()}).catch(x=>toast(`没标上：${x.message}`,{bad:true}))}
      return true}
  }
  return false;
}
document.addEventListener("input",e=>{const el=e.target;if(el.dataset&&el.dataset.act==="rf-reason"&&RF)RF.reason=el.value});
document.addEventListener("change",e=>{const el=e.target,a=el.dataset&&el.dataset.act;
  if(a==="rf-cat"&&RF){if(el.checked)RF.cats.add(el.dataset.c);else RF.cats.delete(el.dataset.c)}
  else if(a==="stats-repo")go(`#/stats?repo=${encodeURIComponent(el.value)}&dim=${CUR.qs.get("dim")||"task"}`);
});

/* 第 18 条：数据还没读到时不画任何页面（否则直接打开 #/tasks/… 会先闪出「等你」），只画骨架 */
{const orig=window.pageHTML;window.pageHTML=function(){return !LV.loaded&&!S.offline?loadingHTML(CUR):orig()}}
function loadingHTML(cur){
  const task=cur&&cur.page==="tasks"&&cur.parts[1]&&cur.parts[1]!=="leads";
  return task?rgSkeletonHTML(cur.parts[1]):`<div class="page" aria-busy="true"><div class="skl-page"><div class="skl skl-h"></div>${'<div class="skl skl-row"></div>'.repeat(5)}</div><p class="sr">正在读取…</p></div>`;
}

/* ════════ 启动 ════════ */
(async()=>{
  if(!BOOT.token){$("#view").innerHTML=`<div class="page"><div class="empty"><h2>没有拿到令牌</h2><p>请从 GIX 服务的 /ui/ 打开（服务端会注入本机令牌）。</p></div></div>`;return}
  // 第 18 条：先按地址栏解析要去的页（CUR 默认是「等你」），读数据期间任何 render 都只画加载骨架，读完直接 route 到目标页
  CUR=parseHash();
  render(false);
  await loadAll();
  if(!LV.loaded){S.offline=true;document.body.classList.add("is-offline");$("#view").innerHTML=`<div class="page"><div class="empty"><h2>GIX 服务连不上</h2><p>每 10 秒重连。</p></div></div>`;
    const w=setInterval(async()=>{await loadAll();if(LV.loaded){clearInterval(w);route()}},10000);return}
  route();
  setInterval(()=>{if(document.visibilityState==="visible"&&!PENDING.size&&!MD&&!DR.mode&&!LOADING)reload()},60000);
})();
