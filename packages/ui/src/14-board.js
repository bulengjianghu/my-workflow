"use strict";
/* ════════════ 14-board：等你、任务列表、窄屏（第 17 版 X1–X3；落地文档 P4；决策 P4-D*） ════════════
   只渲染服务端算好的东西，不在客户端另算：
   · 「等你」读 waiting_list（按两道门分组：放行门 → 开始门 → 智能体自建 → 停在对话里等你·只读；total = 各组之和，单位「件」）；
     侧栏角标、手机底部 tab 的数字都是这个 total；
   · 任务列表一行读每个任务的看板记录 task_get.board（任务阶段 stage / 门结论 gate / 当前待办 todo 分开存，row 是列表那一行）；
   · 窄屏（≤ 760px）：表格类内容改成一条一张卡片，每格带字段名；不横向滚动。
   挂载：包一层 loadAll（多读一次 waiting_list）、queue / qcounts / queueHTML / qiHTML / railHTML / renderWaiting / renderTasks / render。 */

/* ── 数据：多读一份「等你」 ── */
const bdLoad0=loadAll;
loadAll=function(){
  return Promise.all([bdLoad0(),api("waiting_list",{}).then(j=>j.data).catch(()=>null)]).then(([,w])=>{LV.waiting=w||null});
};
/* 首次加载在 11-live 里就发出去了（那时这一层还没挂上）：这里补读一次「等你」再画 */
api("waiting_list",{}).then(j=>{LV.waiting=j.data;if(LV.loaded)render()}).catch(()=>null);

/* 服务端的一件 → 界面队列条目（id 沿用各卡页面的路由：st- / bk- / in- / by- / ap- / wv- / sm- / ask- / rv- / cw-） */
const BD_GRP={release:1,start:2,self:3,chat:4};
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
    case "ask": {const a=(S.askList||[]).find(a=>a.id===x.card||a.code===x.card);return a?{...base,id:"ask-"+a.id,kind:a.mode==="stop"?"ask-stop":"ask-go",a,f:"ask",href:"#/waiting/ask-"+a.id}:null}
  }
  return null;
}
/* 「等你」= 服务端那一份；刚在界面上处理、还在撤销窗口里的不计数 */
function queue(){
  const w=LV.waiting;if(!w)return [];
  const it=[];
  (w.groups||[]).forEach(g=>(g.items||[]).forEach(x=>{const q=bdItem(x);if(q&&!S.polDone[q.id]&&!(q.a&&S.answers[q.a.id]))it.push(q)}));
  return it;
}
function qcounts(){const q=queue(),c={all:q.length};Object.keys(BD_GRP).forEach(k=>c[k]=q.filter(x=>x.g===k).length);return c}
function bdGroups(q){return ((LV.waiting&&LV.waiting.groups)||[]).map(g=>({...g,items:q.filter(x=>x.g===g.id)}))}

/* ── 等你：分组列表 ── */
function qiHTML(x,sel){
  const w="已等 "+waitTxt(x.waited);
  return `<a class="qi bdq ${sel?"on":""} ${x.ro?"ro":""}" href="${x.href}" data-qid="${esc(x.id)}"><div class="tags"><span class="kt">${esc(x.lab)}</span>${x.t?tyTag(x.t.type):""}</div><b>${esc(x.title)}</b><p class="one2 ${x.dev?"devsub":""}">${esc(x.one)}</p><div class="meta"><span>${esc(w)}</span><span class="bdact ${x.ro?"g":""}">${esc(x.act)}</span></div></a>`;
}
function queueHTML(sel){
  const q=queue(), gs=bdGroups(q), n=q.length;
  const line=n?`${n} 件等你 · ${gs.filter(g=>g.items.length).map(g=>`${g.label} ${g.items.length}`).join(" · ")}`:"没有要你出手的事";
  return `<div class="queue-h"><h1>等你 <span class="count">${n}</span><small class="faint"> 件</small></h1><p class="concl-line">${esc(line)}</p><p class="xs faint">按两道门分组；计数 = 各组件数之和，侧栏角标同口径</p></div>
    <div class="qlist" id="qlist">${gs.filter(g=>g.items.length).map(g=>`<div class="bdg"><h3>${esc(g.label)} · ${g.items.length} 件${g.note?` <small class="faint">· ${esc(g.note)}</small>`:""}</h3>${g.items.map(x=>qiHTML(x,x.id===sel)).join("")}</div>`).join("")||'<p class="muted sm pad">没有要你出手的事</p>'}</div>`;
}
function railHTML(sel){
  const q=queue();
  const ch={review:"放",start:"始",back:"回",intake:"项",self:"建",chat:"话",bypass:"绕",rule:"批",waiver:"批","ask-stop":"问","ask-go":"问"};
  return `<button class="rail-t" data-act="qopen" title="展开等你">≡<span class="count">${q.length}</span></button>${q.map(x=>`<a class="ri ${x.id===sel?"on":""}" href="${x.href}" title="${esc(x.lab)} · ${esc(x.title)}"><b>${ch[x.kind]||"·"}</b><small>${esc(x.t?String(x.t.ref).replace("media-platform","mp"):(x.p&&x.p.code)||"")}</small><i>${esc(x.waited>=1440?Math.round(x.waited/1440)+" 天":x.waited>=60?Math.floor(x.waited/60)+" 时":x.waited+" 分")}</i></a>`).join("")}`;
}
/* 等你首页：所有宽度都是分组列表（不自动跳到第一件）；点一件进它自己的页（卡在等你里打开，任务类的进任务页 / 回开始门页） */
const bdRenderWaiting0=renderWaiting;
renderWaiting=function(){
  const id=CUR.parts[1];
  if(!id){const q=queue();if(!q.length)return waitingPage(null,emptyHTML());return `<div class="page bdw">${queueHTML(null)}</div>`}
  if(id.startsWith("st-"))return bdRenderWaiting0();
  const x=queue().find(i=>i.id===id);
  if(!x)return bdRenderWaiting0();
  if(["review","chat","back"].includes(x.kind)){setTimeout(()=>go(x.href,true),0);return waitingPage(x.id,"")}
  let html="";
  if(x.f==="ask")html=askCard(x);
  else if(x.kind==="intake")html=intakeCard(x);
  else if(x.kind==="self")html=selfCard(x);
  else if(x.kind==="bypass")html=bypassCard(x);
  else html=approvalCard(x);
  return waitingPage(x.id,html);
};

/* ── 任务列表：一行读看板记录 board.row（状态词 + 为什么 + 并存的事） ── */
const BD_ROW_CLS={hum:"hum",bad:"bad",doing:"agent",merged:"okl",closed:"no"};
function bdRow(t){const b=t._v&&t._v.board;return b&&b.row?b:null}
function renderTasks(){
  const q=CUR.qs, ty=q.get("type")||"", f=q.get("f")||"", repo=q.get("repo")||"";
  const all=S.tasks.map(t=>({t,b:bdRow(t)})).filter(r=>r.b);
  const cnt=g=>all.filter(r=>r.b.row.g===g).length, lab=re=>all.filter(r=>re.test(r.b.row.label)).length;
  let list=all.slice();
  if(ty)list=list.filter(r=>r.t.type===ty); if(f)list=list.filter(r=>r.b.row.g===f); if(repo)list=list.filter(r=>r.t.repo===repo);
  if(TQ.trim()){const k=TQ.trim().toLowerCase();list=list.filter(r=>(r.t.ref+" "+r.t.title+" "+(r.t.mr||"")).toLowerCase().includes(k))}
  const ord={hum:0,bad:1,doing:2,merged:3,closed:4};
  list.sort((a,b)=>ord[a.b.row.g]-ord[b.b.row.g]||(b.b.count-a.b.count));
  const tab=(v,l,n)=>`<a class="${ty===v?"on":""}" href="#/tasks${v?"?type="+v:""}">${l} <span class="n">${n}</span></a>`;
  const ch=(v,l)=>`<a class="chip ${f===v?"on":""}" href="#/tasks${f===v?"":"?f="+v}">${l} ${cnt(v)}</a>`;
  const rows=list.map(({t,b})=>{const r=b.row;
    const flags=(r.flags||[]).map(x=>`<span class="bdflag f-${x.k}">${esc(x.text)}</span>`).join("");
    const todo=b.todo.length?`<a class="golink" href="${esc(bdTodoHref(t,b.todo[0]))}">${esc(b.todo[0].act)} →</a>`:"";
    return `<tr class="click ${r.g==="hum"?"bdhum":""}" tabindex="0" data-href="#/tasks/${t.key}" data-key="${t.key}"><td>${tyTag(t.type)}</td><td class="t"><div class="row wrap"><span class="tid">${esc(t.ref)}</span><span class="tt">${esc(t.title)}</span></div><small class="faint">${esc(t.repo)}${t.mr?" · "+esc(t.mr):""}</small></td>
      <td class="stc"><span class="tst ${BD_ROW_CLS[r.g]||""}">${esc(r.label)}</span>${todo}</td><td class="sm">${esc(r.line||"")}${flags?`<div class="bdflags">${flags}</div>`:""}</td><td class="num nw">${esc(ckSum(t))}</td><td class="faint nw c-upd">${esc(lvAgo(t._v.updated_at||(t._v.now&&t._v.now.at)))}</td></tr>`}).join("");
  return `<div class="page lp"><div class="page-h"><div><h1>任务</h1><p class="concl-line">按任务数（不随下面的筛选变）：<b>${all.length}</b> 个任务 · 等你合入 <b>${lab(/^等你合入/)}</b> · 停在对话里等你回答 <b>${lab(/对话/)}</b> · 开始门等你确认 <b>${lab(/^开始门 ·.*等你/)}</b> · 回开始门待答 <b>${all.filter(r=>(r.b.row.flags||[]).some(x=>x.k==="back")).length}</b> · 不能合 <b>${cnt("bad")}</b> · 进行中 <b>${cnt("doing")}</b> · 已合入 <b>${cnt("merged")}</b>${cnt("closed")?` · 关了 <b>${cnt("closed")}</b>`:""}</p></div></div>
    <div class="stk">${segHTML("tasks")}<div class="seg">${tab("","全部",S.tasks.length)}${tab("req","需求",S.tasks.filter(t=>t.type==="req").length)}${tab("bug","缺陷",S.tasks.filter(t=>t.type==="bug").length)}</div>
      ${ch("hum","要你出手")}${ch("bad","不能合")}${ch("doing","进行中")}${ch("merged","已合入")}${cnt("closed")?ch("closed","叫停 / 不做 / 先放着"):""}
      <select class="sel" data-act="tfilter" data-k="repo" aria-label="仓库">${repoOpts(repo,"全部仓库")}</select>
      <input class="inp" id="tsearch" data-act="tsearch" placeholder="搜 issue 号、标题、合入请求" value="${esc(TQ)}"></div>
    ${f||ty?`<p class="xs faint">筛选后显示 ${list.length} 个任务</p>`:""}
    <div class="card"><table class="tbl tasks bdt"><thead class="sthead"><tr><th style="width:64px">类型</th><th>任务</th><th style="width:190px">状态</th><th>为什么</th><th style="width:120px">检查项</th><th class="c-upd" style="width:96px">更新</th></tr></thead><tbody>${rows||'<tr><td colspan="6" class="muted">没有符合条件的任务</td></tr>'}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">状态来自服务端同一份记录（任务阶段、门结论、当前待办分开存）：放行门的结论按这一版的运行记录判；和约定不一样只提示，不拦合入。「停在对话里等你回答」只是状态，回答在智能体自己的对话里。侧栏「等你」按件数算（还包括立项卡、绕过等不挂任务的），所以和这里按任务数的不一样。</p></div>`;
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
