"use strict";
/* ════════════ 14-board：等你、任务列表、窄屏（第 17 版 X1–X3；落地文档 P4；决策 P4-D*） ════════════
   只渲染服务端算好的东西，不在客户端另算：
   · 「等你」读 waiting_list（按两道门分组：放行门 → 开始门 → 智能体自建 → 停在对话里等你·只读；total = 各组之和，单位「件」）；
     侧栏角标、手机底部 tab 的数字都是这个 total；
   · 融合 W4 G10：「说明书」组（架构台发来的决定请求）排在开始门之后；卡面照方向题格式（情境 → 各选项做法 / 会怎样 / 代价 / 怎么验 → 选错代价 → 建议不预选），
     人选一个选项提交（card_decide answers.q）；地址 #/waiting?arch=<架构台项目> 只看这个项目的（架构台画布角标点进来）；
   · 任务列表一行读每个任务的看板记录 task_get.board（任务阶段 stage / 门结论 gate / 当前待办 todo 分开存，row 是列表那一行）；
   · 窄屏（≤ 760px）：表格类内容改成一条一张卡片，每格带字段名；不横向滚动。
   挂载：包一层 loadAll（多读一次 waiting_list）、queue / qcounts / queueHTML / qiHTML / railHTML / renderWaiting / renderTasks / render。 */

/* ── 数据：多读一份「等你」 ── */
const bdLoad0=loadAll;
loadAll=function(){
  return Promise.all([bdLoad0(),api("waiting_list",{}).then(j=>j.data).catch(()=>null)]).then(([,w])=>{LV.waiting=w||null;return bdArchMissing()});
};
/* 首次加载在 11-live 里就发出去了（那时这一层还没挂上）：这里补读一次「等你」再画 */
api("waiting_list",{}).then(j=>{LV.waiting=j.data;return bdArchMissing()}).then(()=>{if(LV.loaded)render()}).catch(()=>null);
/* 65 号 C-3：已同意、落盘失败的说明书卡也在「说明书」组里（卡已决定，card_list 默认只给待答的）——缺哪张补读哪张 */
function bdArchMissing(){
  const w=LV.waiting;if(!w||!LV.loaded)return Promise.resolve();
  const have=new Set((S.archCards||[]).map(c=>c.code)), need=[];
  (w.groups||[]).forEach(g=>(g.items||[]).forEach(x=>{if(x.kind==="arch"&&x.card&&!have.has(x.card))need.push(x)}));
  return Promise.all(need.map(x=>api("card_get",{project:x.project,card:x.card}).then(j=>{
    const cs=S.archCards||(S.archCards=[]);if(!cs.some(c=>c.code===x.card))cs.push(Object.assign({},j.data,{project:x.project}));
  }).catch(()=>null)));
}

/* 服务端的一件 → 界面队列条目（id 沿用各卡页面的路由：st- / bk- / in- / by- / ap- / wv- / sm- / ask- / rv- / cw-） */
const BD_GRP={release:1,start:2,arch:3,self:4,chat:5};
function bdItem(x){
  const key=x.task?lvRefKey(x.task,x.project):null, t=key?T(key):null;
  const base={srv:x,grp:BD_GRP[x.group]||9,g:x.group,t,waited:x.waited_minutes||0,lab:x.pill,one:x.sub,act:x.act,ro:!!x.readonly,dev:!!x.dev,title:x.title};
  const pol=code=>Object.values(S.pol||{}).find(p=>p.code===code);
  switch(x.kind){
    case "release": return t?{...base,id:"rv-"+key,kind:"review",f:"release",href:`#/tasks/${key}?from=waiting`}:null;
    case "chat": return t?{...base,id:"cw-"+key,kind:"chat",f:"chat",href:`#/tasks/${key}?from=waiting`}:null;
    case "start": {const c=(S.startCards||[]).find(c=>c.code===x.card);return c?{...base,id:"st-"+x.card,kind:"start",c,f:"start",href:"#/waiting/st-"+x.card}:null}
    case "back": return t?{...base,id:"bk-"+x.card,kind:"back",c:(S.backCards||[]).find(c=>c.code===x.card)||null,f:"start",href:`#/back/${key}/${x.card}`}:null;
    case "self": return t?{...base,id:"sm-"+key,kind:"self",f:"self",href:"#/waiting/sm-"+key}:null;
    case "intake": {const p=pol(x.card);return p?{...base,id:p.id,kind:"intake",p,f:"start",href:"#/waiting/"+p.id}:null}
    case "bypass": case "approval": {const p=pol(x.card);return p?{...base,id:p.id,kind:p.kind,p,f:"release",href:"#/waiting/"+p.id}:null}
    case "arch": {const c=(S.archCards||[]).find(c=>c.code===x.card)||null;return {...base,id:"ar-"+x.card,kind:"arch",c,f:"arch",arch:x.arch||null,href:"#/waiting/ar-"+x.card}}
    case "ask": {const a=(S.askList||[]).find(a=>a.id===x.card||a.code===x.card);return a?{...base,id:"ask-"+a.id,kind:a.mode==="stop"?"ask-stop":"ask-go",a,f:"ask",href:"#/waiting/ask-"+a.id}:null}
  }
  return null;
}
/* 联调 64 收尾复走 G-9：在这一页里刚「同意」过的说明书卡记在 polDone 里（撤销窗口、刚处理掉不计数），
   执行机随后落盘失败、卡回到「说明书」组时，服务端那一件是「落盘失败」——这时 polDone 要让位，不然决定的人在这一页里永远看不到它回来 */
function bdUnhideFailed(q,x){if(q.kind==="arch"&&S.polDone&&S.polDone[q.id]&&/落盘失败/.test(String(x.pill||"")))delete S.polDone[q.id]}
/* 「等你」= 服务端那一份；刚在界面上处理、还在撤销窗口里的不计数 */
function queue(){
  const w=LV.waiting;if(!w)return [];
  const it=[];
  (w.groups||[]).forEach(g=>(g.items||[]).forEach(x=>{const q=bdItem(x);if(q)bdUnhideFailed(q,x);if(q&&!S.polDone[q.id]&&!(q.a&&S.answers[q.a.id]))it.push(q)}));
  return it;
}
function qcounts(){const q=queue(),c={all:q.length};Object.keys(BD_GRP).forEach(k=>c[k]=q.filter(x=>x.g===k).length);return c}
function bdGroups(q){return ((LV.waiting&&LV.waiting.groups)||[]).map(g=>({...g,items:q.filter(x=>x.g===g.id)}))}

/* ── 等你：分组列表 ── */
function qiHTML(x,sel){
  const w="已等 "+waitTxt(x.waited);
  return `<a class="qi bdq ${sel?"on":""} ${x.ro?"ro":""}" href="${x.href}" data-qid="${esc(x.id)}"><div class="tags"><span class="kt">${esc(x.lab)}</span>${x.t?tyTag(x.t.type):""}</div><b>${esc(x.title)}</b><p class="one2 ${x.dev?"devsub":""}">${esc(x.one)}</p><div class="meta"><span>${esc(w)}</span><span class="bdact ${x.ro?"g":""}">${esc(x.act)}</span></div></a>`;
}
/* #/waiting?arch=<架构台项目>：只看这个架构台项目的说明书卡（A2 角标点进来） */
function bdArchFilter(){const q=CUR&&CUR.qs;return q&&q.get?q.get("arch")||"":""}
/* 65 号 G-6：「说明书」组底部「另有 N 条线索 / 任务在处理 ↗」（角标把它们算进去了，这里不列成卡）；按架构台项目过滤时只算这个项目的 */
function bdMore(g,af){const m=g&&g.more;if(!m)return null;const v=af?(m.by_arch||{})[af]:m;return v&&(v.leads||v.tasks)?v:null}
function bdMoreHTML(v){
  const parts=[v.leads?`<a href="#/tasks/leads">${v.leads} 条线索</a>`:"",v.tasks?`<a href="#/tasks">${v.tasks} 个任务</a>`:""].filter(Boolean);
  return `<p class="sm muted bdmore">另有 ${parts.join(" / ")}在处理 ↗ <small class="faint">架构台记的、还没立项的线索和在做的说明书任务；角标把它们也算进去了</small></p>`;
}
function bdAnyMore(){return !!bdMore(((LV.waiting&&LV.waiting.groups)||[]).find(g=>g.id==="arch"),bdArchFilter())}
function queueHTML(sel){
  const af=bdArchFilter(), all=queue(), q=af?all.filter(x=>x.arch===af):all, gs=bdGroups(q), n=q.length;
  const line=esc((af?`只看架构台项目 ${af}：`:"")+(n?`${n} 件等你 · ${gs.filter(g=>g.items.length).map(g=>`${g.label} ${g.items.length}`).join(" · ")}`:"没有要你出手的事"))+(af?` · <a href="#/waiting">看全部 ${all.length} 件</a>`:"");
  return `<div class="queue-h"><h1>等你 <span class="count">${n}</span><small class="faint"> 件</small></h1><p class="concl-line">${line}</p><p class="xs faint">按两道门分组；计数 = 各组件数之和，侧栏角标同口径</p></div>
    <div class="qlist" id="qlist">${gs.filter(g=>g.items.length||bdMore(g,af)).map(g=>{const mo=bdMore(g,af);return `<div class="bdg"><h3>${esc(g.label)} · ${g.items.length} 件${g.note?` <small class="faint">· ${esc(g.note)}</small>`:""}</h3>${g.items.map(x=>qiHTML(x,x.id===sel)).join("")}${mo?bdMoreHTML(mo):""}</div>`}).join("")||'<p class="muted sm pad">没有要你出手的事</p>'}</div>`;
}
function railHTML(sel){
  const q=queue();
  const ch={review:"放",start:"始",back:"回",intake:"项",arch:"书",self:"建",chat:"话",bypass:"绕",rule:"批",waiver:"批","ask-stop":"问","ask-go":"问"};
  return `<button class="rail-t" data-act="qopen" title="展开等你">≡<span class="count">${q.length}</span></button>${q.map(x=>`<a class="ri ${x.id===sel?"on":""}" href="${x.href}" title="${esc(x.lab)} · ${esc(x.title)}"><b>${ch[x.kind]||"·"}</b><small>${esc(x.t?String(x.t.ref).replace("media-platform","mp"):(x.p&&x.p.code)||"")}</small><i>${esc(x.waited>=1440?Math.round(x.waited/1440)+" 天":x.waited>=60?Math.floor(x.waited/60)+" 时":x.waited+" 分")}</i></a>`).join("")}`;
}
/* 等你首页：所有宽度都是分组列表（不自动跳到第一件）；点一件进它自己的页（卡在等你里打开，任务类的进任务页 / 回开始门页） */
/* 联调 54 G-3：直达的卡（地址里带着卡，比如刚出的 #/waiting/st-K-4）不在本地缓存里时先拉一次再画；
   每张卡只拉一次，拉过还没有才说「已经处理了 / 等你里没有」。界面上刚处理掉的（polDone）不拉 */
const BD_REFETCHED=new Set();
function bdRefetch(id){
  if(BD_REFETCHED.has(id)||(S.polDone&&S.polDone[id])||!LV.loaded)return false;
  BD_REFETCHED.add(id);
  Promise.resolve().then(()=>reload()).catch(()=>null);
  return true;
}
const bdRenderWaiting0=renderWaiting;
renderWaiting=function(){
  const id=CUR.parts[1];
  if(!id){const q=queue();if(!q.length&&!bdAnyMore())return waitingPage(null,emptyHTML());return `<div class="page bdw">${queueHTML(null)}</div>`}
  const x0=queue().find(i=>i.id===id);
  if((!x0||(x0.kind==="arch"&&!x0.c))&&bdRefetch(id))return waitingPage(null,`<div class="page"><p class="muted sm pad">在读这件事…</p></div>`);
  if(id.startsWith("st-"))return bdRenderWaiting0();
  const x=x0;
  if(!x)return bdRenderWaiting0();
  if(["review","chat","back"].includes(x.kind)){setTimeout(()=>go(x.href,true),0);return waitingPage(x.id,"")}
  let html="";
  if(x.f==="ask")html=askCard(x);
  else if(x.kind==="arch")html=archCard(x);
  else if(x.kind==="intake")html=intakeCard(x);
  else if(x.kind==="self")html=selfCard(x);
  else if(x.kind==="bypass")html=bypassCard(x);
  else html=approvalCard(x);
  return waitingPage(x.id,html);
};

/* ── 说明书卡（融合 W4 G10；契约 X6）：方向题格式，人选一个选项；同意且带 after 时执行机去架构台仓库落盘 ── */
const AR_FILE={added:"新增",modified:"改了",removed:"删了"};
function arSt(id){return AN[id]||(AN[id]={})}
function archCard(x){
  const c=x.c;
  if(!c)return `<div class="acard"><p class="muted sm pad">卡还没读到，稍等刷新</p></div>`;
  const a=c.arch||{}, q=(c.questions||[])[0]||{options:[]}, st=arSt(x.id), sug=q.suggestion;
  // 57 号 C-2：架构台没附 diff 时，执行机出卡时在描述仓库里算的那份（落盘前再核一次，不一样就不落盘）
  const fdiff=f=>f.diff?`<pre class="ar-diff">${esc(f.diff)}</pre>`:f.runner_diff?`<p class="xs faint">执行机在描述仓库里算的改动（落盘前会再核一次，和这里不一样就不落盘）</p><pre class="ar-diff">${esc(f.runner_diff)}</pre>`:f.runner_diff_error?`<p class="errtxt sm">没附 diff，执行机也没算出来：${esc(f.runner_diff_error)}</p>`:'<p class="muted sm">没附 diff</p>';
  const files=(a.files||[]).map(f=>`<details class="fold ar-f"><summary><b>${esc(AR_FILE[f.change]||f.change)}</b> <span class="mono">${esc(f.path)}</span></summary>${fdiff(f)}</details>`).join("");
  const mods=(a.modules||[]).length?`<div class="card pad"><h3>要复核的模块（${a.modules.length}）</h3><p class="mono sm">${a.modules.map(esc).join("、")}</p></div>`:"";
  const eff=a.effects?`<div class="card pad"><h3>改了以后</h3><p>${esc(a.effects.text||"")}</p>${a.effects.newViolations!=null?`<p class="sm muted">新增违规 ${esc(a.effects.newViolations)} · 消掉 ${esc(a.effects.resolvedViolations??0)}</p>`:""}</div>`:"";
  const AR_AFTER={own:"登记这些人拥有的文件",baseline:"把现在的结构记成新基线",review:"把这些模块的描述记成已复核"};
  const after=(a.after||[]).length?`<p class="sm">选「同意」后：执行机在架构台仓库${(a.after||[]).map(v=>AR_AFTER[v]||v).join("，再")}，直接提交到描述分支，提交说明带 ${esc(c.code)}</p>`:"";
  const ex=a.exec||null, decided=!!(c.status&&c.status!=="pending");
  // 65 号 C-3：落盘失败 → 「再执行一次」（diff 对不上的不能重跑，要架构台另发）；重新排队后显示「在重新执行」
  const again=!!(ex&&ex.failed&&ex.retryable!==false);
  const exLine=ex?(ex.running?`<p class="sm muted">在重新执行（第 ${esc(ex.retry||1)} 次）…执行机做完后这里会写结果</p>`:ex.failed?`<p class="errtxt sm">${esc(ex.failed)}</p>${ex.retryable===false?'<p class="sm muted">卡上的改动和描述分支现在的对不上，照这张卡再执行还是会失败：要架构台按现在的改动重新发一份请求（会出一张新卡）</p>':""}`:`<p class="sm okl">已落盘：${esc(ex.branch||"")} @ ${esc(String(ex.commit||"").slice(0,8))}</p>`):"";
  const main=`<div class="card pad"><h3>情境</h3><p class="ar-sit">${esc(q.situation||a.situation||"")}</p>${a.task?`<p class="sm muted">由 ${esc(a.task)} 引起</p>`:""}${a.deeplink?`<p class="sm"><a href="${esc(a.deeplink)}" target="_blank" rel="noopener">在架构台里看 ↗</a></p>`:""}</div>
    ${files?`<div class="card pad"><h3>人拥有的文件（${(a.files||[]).length}）</h3>${files}</div>`:""}${mods}${eff}
    <div class="card pad ar-opts-main"><h3>各个选项</h3>${q.options.map(o=>`<div class="ar-oc ${st.pick===o.id?"on":""}"><b>${esc(o.id)} · ${esc(o.label)}</b>${o.effect?`<p><small>会怎样</small>${esc(o.effect)}</p>`:""}${o.pros?`<p><small>好处</small>${esc(o.pros)}</p>`:""}${o.cons?`<p><small>代价</small>${esc(o.cons)}</p>`:""}${o.verify?`<p><small>怎么验</small>${esc(o.verify)}</p>`:""}</div>`).join("")}</div>
    ${q.wrong_cost?`<div class="card pad"><h3>选错的代价</h3><p>${esc(q.wrong_cost)}</p></div>`:""}${after}${exLine}<p class="sm muted">谁发的：${esc(a.from||"架构台")}${a.source&&a.source.at?` · 出处 ${esc(a.source.at)}`:""}</p>`;
  const picked=decided?((q.options.find(o=>o.id===(c.decided&&c.decided.answers&&c.decided.answers.q))||{}).label||"同意"):null;
  const side=decided?`<div class="decide"><div class="dq"><span class="lbl hum">你已决定：${esc(picked)}</span></div>
     ${ex&&ex.failed?`<p class="sm">执行机没落成，原因写在左边。${again?"修好原因后点「再执行一次」，照你原来的决定重跑，不用重新决定。":"这张卡不能再执行。"}</p>`:""}</div>
     ${abar(x,"",again?`<button class="btn human" data-ar="retry" data-id="${esc(x.id)}">再执行一次</button>`:"")}`
    :`<div class="decide"><div class="dq"><span class="lbl hum">${esc(q.text||"你定")}</span></div><div class="opts">${q.options.map(o=>`<button class="opt ${st.pick===o.id?"on":""}" data-ar="pick" data-id="${esc(x.id)}" data-v="${esc(o.id)}"><span class="rd"></span><span class="grow"><b>${esc(o.label)}</b><small>${esc(o.effect||"")}</small></span></button>`).join("")}</div>
     ${sug?`<p class="sm muted ar-sug">建议：${esc((q.options.find(o=>o.id===sug.option)||{}).label||sug.option)}——${esc(sug.reason)}（不预选，你来选）</p>`:""}
     <label class="f">补一句（可选，原样记在卡上）</label><textarea class="ta" data-ar="note" data-id="${esc(x.id)}">${esc(st.note||"")}</textarea></div>
     ${hintLine(x.id)}${abar(x,"",`<button class="btn human" data-ar="submit" data-id="${esc(x.id)}" data-submit>提交 <kbd>⌘↵</kbd></button>`)}`;
  return `<div class="acard ar">${cardHead(x,`<h2>${esc(c.title)}</h2>`,`${esc(c.project||"")} · 已等 ${waitTxt(x.waited)}`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">你定 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function archSubmit(id){
  const x=queue().find(i=>i.id===id);if(!x||!x.c)return;const st=arSt(id), c=x.c;
  if(!st.pick){st.hint="先选一个选项";render();return}
  const o=((c.questions||[])[0]||{options:[]}).options.find(o=>o.id===st.pick)||{label:st.pick};
  const next=nextAfter(id), body={decision:"confirm",answers:{q:st.pick}};
  if((st.note||"").trim())body.text=st.note.trim();
  const ok=deferCard(c.code,c.project,body,`已决定：${c.title} → ${o.label}`,()=>{S.polDone[id]={d:st.pick};S.handled.unshift({lab:x.lab,text:`${c.title} → ${o.label}`,at:"刚刚"})});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}
/* 65 号 C-3：人点「再执行一次」才重跑（arch_decision_retry 只许人）；同一张卡在途时不重复发 */
const BD_RETRY=new Set();
function archRetry(id){
  const x=queue().find(i=>i.id===id);if(!x||!x.c||BD_RETRY.has(id))return;
  if(S.offline){toast("GIX 服务连不上，暂时不能再执行",{bad:true});return}
  BD_RETRY.add(id);
  return api("arch_decision_retry",{card:x.c.code,project:x.c.project})
    .then(()=>{toast(`${x.c.code} 已重新排队执行`,{line2:"执行机做完后卡上会写结果"});return reload()})
    .catch(e=>toast(`没能再执行：${e.message}`,{bad:true,line2:e.hint||""}))
    .finally(()=>BD_RETRY.delete(id));
}
document.addEventListener("click",e=>{
  const b=e.target.closest&&e.target.closest("[data-ar]");if(!b)return;
  e.preventDefault();
  if(b.dataset.ar==="pick"){const st=arSt(b.dataset.id);st.pick=b.dataset.v;st.hint=null;render()}
  else if(b.dataset.ar==="submit")archSubmit(b.dataset.id);
  else if(b.dataset.ar==="retry")archRetry(b.dataset.id);
});
document.addEventListener("input",e=>{const el=e.target;if(el&&el.dataset&&el.dataset.ar==="note")arSt(el.dataset.id).note=el.value});

/* ── 任务列表：一行读看板记录 board.row（状态词 + 为什么 + 并存的事） ──
   gix#10020：顶上按状态分标签页（进行中 默认 / 已合入 / 关了 / 全部，各写数）；进行中页里「要你出手 / 不能合」做二次筛选；
   「全部」里结束的行置灰；需求 / 缺陷是和仓库并排的下拉框。标签页和筛选都写在地址里（?st= / ?f= / ?type= / ?repo=）。 */
const BD_ROW_CLS={hum:"hum",bad:"bad",doing:"agent",merged:"okl",closed:"no"};
const BD_ST={open:["hum","bad","doing"],merged:["merged"],closed:["closed"],all:["hum","bad","doing","merged","closed"]};
const BD_ST_EMPTY={open:"没有进行中的任务",merged:"还没有已合入的任务",closed:"没有关了的任务",all:"没有符合条件的任务"};
function bdRow(t){const b=t._v&&t._v.board;return b&&b.row?b:null}
/* 地址里的标签页：没写 = 进行中；旧链接 ?f=doing|merged|closed 换成对应标签页 */
function bdTab(q){
  const st=q.get("st"), f=q.get("f")||"";
  if(BD_ST[st])return {st,f:st==="open"&&(f==="hum"||f==="bad")?f:""};
  if(f==="merged"||f==="closed")return {st:f,f:""};
  return {st:"open",f:f==="hum"||f==="bad"?f:""};
}
/* 在当前地址上改几个参数，生成链接（null / "" = 去掉） */
function bdHref(ch){
  const q=new URLSearchParams(CUR.qs);
  Object.entries(ch).forEach(([k,v])=>{if(v==null||v==="")q.delete(k);else q.set(k,v)});
  const s=q.toString();return "#/tasks"+(s?"?"+s:"");
}
function renderTasks(){
  const q=CUR.qs, ty=q.get("type")||"", repo=q.get("repo")||"", {st,f}=bdTab(q);
  const all=S.tasks.map(t=>({t,b:bdRow(t)})).filter(r=>r.b);
  // 标签页上的数跟着需求 / 缺陷、仓库、搜索走（和 GitLab 一样），不跟二次筛选走
  let base=all.slice();
  if(ty)base=base.filter(r=>r.t.type===ty); if(repo)base=base.filter(r=>r.t.repo===repo);
  if(TQ.trim()){const k=TQ.trim().toLowerCase();base=base.filter(r=>(r.t.ref+" "+r.t.title+" "+(r.t.mr||"")).toLowerCase().includes(k))}
  const inSt=(r,s)=>BD_ST[s].includes(r.b.row.g), nSt=s=>base.filter(r=>inSt(r,s)).length, nG=g=>base.filter(r=>r.b.row.g===g).length;
  let list=base.filter(r=>inSt(r,st));
  if(f)list=list.filter(r=>r.b.row.g===f);
  const ord={hum:0,bad:1,doing:2,merged:3,closed:4};
  list.sort((a,b)=>ord[a.b.row.g]-ord[b.b.row.g]||(b.b.count-a.b.count));
  const stab=(v,l)=>`<a class="${st===v?"on":""}" href="${esc(bdHref({st:v==="open"?null:v,f:null}))}" data-st="${v}">${l} <span class="n">${nSt(v)}</span></a>`;
  const ch=(v,l)=>`<a class="chip ${f===v?"on":""}" href="${esc(bdHref({st:null,f:f===v?null:v}))}" data-f="${v}">${l} ${nG(v)}</a>`;
  const tyN=v=>all.filter(r=>!v||r.t.type===v).length;
  const tySel=`<select class="sel" data-act="tfilter" data-k="type" aria-label="类型">${[["","需求和缺陷"],["req","需求"],["bug","缺陷"]].map(([v,l])=>`<option value="${v}" ${ty===v?"selected":""}>${l} ${tyN(v)}</option>`).join("")}</select>`;
  const rows=list.map(({t,b})=>{const r=b.row, end=r.g==="merged"||r.g==="closed";
    const flags=(r.flags||[]).map(x=>`<span class="bdflag f-${x.k}">${esc(x.text)}</span>`).join("");
    const todo=b.todo.length?`<a class="golink" href="${esc(bdTodoHref(t,b.todo[0]))}">${esc(b.todo[0].act)} →</a>`:"";
    return `<tr class="click ${r.g==="hum"?"bdhum":""} ${st==="all"&&end?"bdend":""}" tabindex="0" data-href="#/tasks/${t.key}" data-key="${t.key}"><td>${tyTag(t.type)}</td><td class="t"><div class="row wrap"><span class="tid">${esc(t.ref)}</span><span class="tt">${esc(t.title)}</span></div><small class="faint">${esc(t.repo)}${t.mr?" · "+esc(t.mr):""}</small></td>
      <td class="stc"><span class="tst ${BD_ROW_CLS[r.g]||""}">${esc(r.label)}</span>${todo}</td><td class="sm ${r.g==="merged"?"nw":""}">${esc(r.line||"")}${flags?`<div class="bdflags">${flags}</div>`:""}</td><td class="num nw">${esc(ckSum(t))}</td><td class="faint nw c-upd">${esc(lvAgo(t._v.updated_at||(t._v.now&&t._v.now.at)))}</td></tr>`}).join("");
  return `<div class="page lp"><div class="page-h"><div><h1>任务</h1></div></div>
    <div class="stk">${segHTML("tasks")}<div class="seg bdst" role="tablist" aria-label="按状态">${stab("open","进行中")}${stab("merged","已合入")}${stab("closed","关了")}${stab("all","全部")}</div>
      ${tySel}<select class="sel" data-act="tfilter" data-k="repo" aria-label="仓库">${repoOpts(repo,"全部仓库")}</select>
      <input class="inp" id="tsearch" data-act="tsearch" placeholder="搜 issue 号、标题、合入请求" value="${esc(TQ)}"></div>
    ${st==="open"?`<div class="bdsub">${ch("hum","要你出手")}${ch("bad","不能合")}${f?`<span class="xs faint">只看${f==="hum"?"要你出手":"不能合"}的 ${list.length} 个 · 再点一下取消</span>`:""}</div>`:""}
    <div class="card"><table class="tbl tasks bdt"><thead class="sthead"><tr><th style="width:64px">类型</th><th>任务</th><th style="width:190px">状态</th><th>${st==="merged"?"何时合入":st==="closed"?"为什么关":"为什么"}</th><th style="width:120px">检查项</th><th class="c-upd" style="width:96px">更新</th></tr></thead><tbody>${rows||`<tr><td colspan="6" class="muted">${BD_ST_EMPTY[st]}</td></tr>`}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">进行中 = 要你出手 + 不能合 + 进行中；关了 = 叫停、不做、先放着。状态来自服务端同一份记录（任务阶段、门结论、当前待办分开存）：放行门的结论按这一版的运行记录判；和约定不一样只提示，不拦合入。「停在对话里等你回答」只是状态，回答在智能体自己的对话里。侧栏「等你」按件数算（还包括立项卡、绕过等不挂任务的），所以和这里按任务数的不一样。</p></div>`;
}
function bdTodoHref(t,x){
  if(x.kind==="start")return "#/waiting/st-"+x.card;
  if(x.kind==="back")return `#/back/${t.key}/${x.card}`;
  if(x.kind==="self")return "#/waiting/sm-"+t.key;
  return `#/tasks/${t.key}?from=waiting`;
}

/* ── 窄屏：表格改成一条一张卡片（每格带字段名，来自表头） ── */
function bdLabelTables(root){
  (root||document).querySelectorAll("table.tbl").forEach(tb=>{
    if(tb.dataset.bdl)return;tb.dataset.bdl="1";
    const ths=[...tb.querySelectorAll("thead th")].map(th=>th.textContent.trim());
    tb.querySelectorAll("tbody tr").forEach(tr=>{let i=0;[...tr.children].forEach(td=>{const span=+td.getAttribute("colspan")||1;const h=ths[i];if(h&&!td.hasAttribute("data-l"))td.setAttribute("data-l",h);i+=span})});
  });
}
const bdRender0=render;
render=function(){const r=bdRender0.apply(this,arguments);try{bdLabelTables()}catch(e){}return r};

/* ── 样式 ── */
document.head.insertAdjacentHTML("beforeend",`<style id="bd-css">
.page.bdw{max-width:920px}
.ar .ar-sit{white-space:pre-wrap;overflow-wrap:anywhere}
.ar .ar-diff{font-size:12px;line-height:1.5;max-height:320px;overflow:auto;background:var(--surface-2);border-radius:6px;padding:8px;white-space:pre}
.ar .ar-oc{border:1px solid var(--line-2);border-radius:8px;padding:8px 10px;margin-top:6px;overflow-wrap:anywhere}.ar .ar-oc.on{border-color:var(--human);background:var(--human-soft)}
.ar .ar-oc p{margin:3px 0;font-size:13px}.ar .ar-oc small{display:inline-block;min-width:44px;color:var(--fg-3);margin-right:6px}
.ar .ar-sug{margin:8px 0}
.bdmore{margin:6px 2px 0}.bdmore a{font-weight:600}
.bdg{margin:0 0 14px}
.bdg h3{font-size:13px;font-weight:700;margin:6px 0 6px;color:var(--fg-2)}
.bdg h3 small{font-weight:400}
.qi.bdq .meta{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap}
.bdact{display:inline-block;font-size:12px;font-weight:600;padding:2px 10px;border-radius:8px;background:var(--human,#6b4fd8);color:#fff}
.bdact.g{background:var(--surface-2);color:var(--fg-2)}
.qi.bdq.ro{border-style:dashed}
.qi.bdq .devsub{color:var(--warn)}
.qi.bdq .one2{display:block;-webkit-line-clamp:unset;line-clamp:unset;overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere}
.qi.bdq b{overflow-wrap:anywhere}
.bdflags{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.bdflag{font-size:11px;line-height:18px;padding:0 6px;border-radius:6px;background:var(--surface-2);color:var(--fg-2);max-width:100%;overflow-wrap:anywhere}
.bdflag.f-back,.bdflag.f-chat{background:var(--warn-soft);color:var(--warn)}
.bdflag.f-reject{background:var(--danger-soft);color:var(--danger)}
tr.bdhum td:first-child{box-shadow:inset 3px 0 0 var(--human,#6b4fd8)}
.tst.no{background:var(--surface-2);color:var(--fg-3)}
.bdsub{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:-6px 0 12px}
tr.bdend td{color:var(--fg-3)}
tr.bdend .tt,tr.bdend .tid{color:var(--fg-3)}
tr.bdend .tst{opacity:.6}
.rgc.flash{box-shadow:0 0 0 2px var(--warn)}
@media (max-width:760px){
  .tw{overflow-x:visible!important}
  table.tbl{display:block;width:100%!important;table-layout:auto}
  table.tbl thead{display:none}
  table.tbl tbody,table.tbl tr,table.tbl td,table.tbl th{display:block;width:auto!important;max-width:100%;white-space:normal!important;text-align:left!important}
  table.tbl tr{border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin:0 0 8px;background:var(--surface)}
  table.tbl td,table.tbl tbody th{border:0!important;padding:3px 0!important;overflow-wrap:anywhere;word-break:break-word}
  table.tbl td[data-l]::before{content:attr(data-l);display:block;font-size:11px;color:var(--fg-3);font-weight:600;margin-bottom:1px}
  table.tbl td:empty{display:none}
  table.tbl .nw,table.tbl .num{white-space:normal!important}
  .bdflag{display:block}
  table.tbl tr.bdhum{border-left:3px solid var(--human,#6b4fd8)}
  table.tbl tr.bdhum td:first-child{box-shadow:none}
  .page.bdw{padding-left:16px;padding-right:16px}
}
</style>`);
