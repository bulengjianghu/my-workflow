/* ════════════ 任务 | 线索（Z7） ════════════ */
let TQ="",LQ="";const LSEL=new Set();let LFORM=null;let LHL=null;
const ST_CLS={merge:"hum",answer:"hum",red:"bad",dep:"bad",doing:"agent",accept:"okl",done:"done",shelf:"shelf",no:"no"};
function stLabel(k){return `<span class="tst ${ST_CLS[k]}">${STATUS[k]}</span>`}
function segHTML(on){const c=taskCounts();return `<div class="seg"><a class="${on==="tasks"?"on":""}" href="#/tasks">任务 <span class="n">${c.all}</span></a><a class="${on==="leads"?"on":""}" href="#/tasks/leads">线索 <span class="n">${S.leads.length}</span></a></div>`}
const SORTK={answer:0,merge:1,red:3,dep:3,doing:5,accept:6,done:7,shelf:8,no:9};
function taskSort(a,b){
  const sa=status(a),sb=status(b);
  const ra=sa==="answer"&&askOpen(a)&&askOpen(a).mode==="go"?2:sa==="answer"&&askOpen(a)?0:SORTK[sa], rb=sb==="answer"&&askOpen(b)&&askOpen(b).mode==="go"?2:sb==="answer"&&askOpen(b)?0:SORTK[sb];
  if(ra!==rb)return ra-rb;
  if(sa==="merge")return (REVIEW_WAIT[b.num]||0)-(REVIEW_WAIT[a.num]||0);
  return (b.watch?1:0)-(a.watch?1:0);
}
function ckSum(t){
  if(!t.checks.length&&!(t.ruleMiss||[]).length)return "—";
  const c=checkCount(t),post=postChecks(t);
  let s=c.ok===c.n?`${c.ok}/${c.n} ✓`:c.fail?`${c.ok}/${c.n} · ✕ ${c.fail}`:`${c.ok}/${c.n} · 缺 ${c.n-c.ok}`;
  if(post.length)s+=t.merged?` · 合入后 ${post.filter(k=>k.st==="ok").length}/${post.length}`:` · 合入后 ${post.length}`;
  return s;
}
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
    return `<tr class="click" tabindex="0" data-href="#/tasks/${t.key}" data-key="${t.key}"><td>${tyTag(t.type)}</td><td class="t"><div class="row wrap"><span class="tid">${esc(t.ref)}</span><span class="tt">${esc(t.title)}</span>${wm}</div>${t.repo!=="h5player"?"":'<small class="faint">h5player</small>'}</td>
      <td class="stc">${stLabel(s)}${link}</td><td class="nowc">${esc(t.nowFull||t.now)} <span class="faint">· ${esc(t.ago)}</span></td><td class="num nw">${esc(ckSum(t))}</td><td class="r num nw">${t.cost?"约 "+yuan(t.cost):"—"}</td><td class="faint nw c-upd">${esc(t.ago)}</td></tr>`}).join("");
  return `<div class="page lp"><div class="page-h"><div><h1>任务</h1><p class="concl-line"><b>${c.all}</b> 个任务 · <b>${c.moving}</b> 个在推进 · 等你合入 <b>${c.merge}</b> · 等你回答 <b>${c.answer}</b> · 还不能合 <b>${c.redAll}</b> · 需要留意 <b>${c.watch}</b></p></div></div>
    <div class="stk">${segHTML("tasks")}<div class="seg">${tab("","全部",c.all)}${tab("req","需求",c.req)}${tab("bug","缺陷",c.bug)}</div>
      <a class="chip ${watch?"on":""}" href="#/tasks${watch?"":"?watch=1"}">需要留意 ${c.watch}</a>
      <select class="sel" data-act="tfilter" data-k="status" aria-label="状态">${stOpts.map(([v,l])=>`<option value="${v}" ${st===v?"selected":""}>${l}</option>`).join("")}</select>
      <select class="sel" data-act="tfilter" data-k="repo" aria-label="仓库"><option value="">全部仓库</option><option value="h5player" ${repo==="h5player"?"selected":""}>h5player</option><option value="media-platform" ${repo==="media-platform"?"selected":""}>media-platform</option></select>
      <input class="inp" id="tsearch" data-act="tsearch" placeholder="搜 issue 号、标题、合入请求" value="${esc(TQ)}"></div>
    ${fromBar}
    <div class="card"><table class="tbl tasks"><thead class="sthead"><tr><th style="width:64px">类型</th><th>任务</th><th style="width:150px">状态</th><th>现在</th><th style="width:130px">检查项</th><th class="r" style="width:84px">花费</th><th class="c-upd" style="width:96px">更新</th></tr></thead><tbody>${rows||'<tr><td colspan="7" class="muted">没有符合条件的任务</td></tr>'}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">状态来自事实：门绿未合入 = 等你合入；有未答发问 = 等你回答；门红 = 还不能合。点行进审阅页。需要留意：⏸ 做完未推送 · ⌛ 卡住 · ⚠ 可能过期（只是提醒，不进等你）。</p></div>`;
}

/* ── 线索 ── */
const LST={wait:"待立项",intake:"立项中 · 等你",merged:"已并入",shelf:"先放着",gone:"已撤回",no:"不做"};
function leadSt(l){
  if(l.st==="merged"){const t=T(l.to);return `<a class="lst merged" href="#/tasks/${l.to}">已并入 ${esc(t?t.ref:l.to)}</a>`}
  if(l.st==="intake")return `<a class="lst hum golink" href="#/waiting/in-l35">立项中 · 等你 →</a>`;
  if(l.st==="wait")return `<span class="lst wait">待立项</span>`;
  if(l.st==="shelf")return `<span class="lst shelf">先放着</span>`;
  return `<span class="lst gone">${LST[l.st]}${l.why?"（"+esc(l.why)+"）":""}</span>`;
}
function renderLeads(){
  const q=CUR.qs, open=CUR.parts[2];
  const fs=q.get("status")||"", ft=q.get("type")||"", fsrc=q.get("source")||"";
  let list=S.leads.slice();
  if(fs)list=list.filter(l=>l.st===fs); if(ft)list=list.filter(l=>l.type===ft); if(fsrc)list=list.filter(l=>l.src===fsrc);
  if(LQ.trim())list=list.filter(l=>(l.id+l.q).includes(LQ.trim()));
  const rows=list.map(l=>{const can=l.st==="wait"||l.st==="shelf";const op=open===l.id;
    const form=LFORM&&LFORM.id===l.id?(LFORM.k==="withdraw"?`<div class="lform"><input class="inp ${LFORM.err?"err":""}" data-act="lf-text" placeholder="撤回理由（必填）" value="${esc(LFORM.text||"")}">${LFORM.err?'<span class="errtxt">写一句理由</span>':""}<button class="btn sm" data-act="lf-cancel">取消</button><button class="btn sm primary" data-act="lf-ok" data-submit>撤回</button></div>`:`<div class="lform"><select class="sel" data-act="lf-dup"><option value="">选重复的那条</option>${S.leads.filter(o=>o.id!==l.id).map(o=>`<option value="${o.id}" ${LFORM.to===o.id?"selected":""}>${o.id} ${esc(o.q.slice(0,18))}</option>`).join("")}</select>${LFORM.err?'<span class="errtxt">先选一条</span>':""}<button class="btn sm" data-act="lf-cancel">取消</button><button class="btn sm primary" data-act="lf-ok" data-submit>标重复</button></div>`):"";
    return `<tr class="click ${LSEL.has(l.id)?"picked":""} ${LHL===l.id?"hl":""}" data-act="lead-open" data-id="${l.id}"><td><input type="checkbox" class="cbx" data-act="lead-sel" data-id="${l.id}" ${LSEL.has(l.id)?"checked":""} ${can?"":"disabled"} aria-label="选中 ${l.id}"></td>
      <td class="mono nw">${l.id}</td><td><span class="srct">${esc(l.src)}</span></td><td>${tyTag(l.type)}</td>
      <td class="t"><div class="q1">${esc(l.q)}</div>${l.mark?`<div class="lmark">${esc(l.mark)}</div>`:""}${op?`<div class="full">原文：${esc(l.q)}<br><span class="faint">来源：${esc(l.src)} · ${esc(l.at)} · ${esc(l.by)}</span></div>`:""}${form}</td>
      <td class="faint nw">${esc(l.at)}<br><small>${esc(l.by)}</small></td><td>${leadSt(l)}</td><td class="lact">${can?`<button class="btn sm ghost" data-act="lead-withdraw" data-id="${l.id}">撤回</button><button class="btn sm ghost" data-act="lead-dup" data-id="${l.id}">标重复</button>`:""}</td></tr>`}).join("");
  const sel=[...LSEL];
  return `<div class="page lp"><div class="page-h"><div><h1>线索</h1><p class="concl-line"><b>${S.leads.length}</b> 条线索 · 待立项 <b>${S.leads.filter(l=>l.st==="wait").length}</b> · 立项中 · 等你 <b>${S.leads.filter(l=>l.st==="intake").length}</b> · 已并入 <b>${S.leads.filter(l=>l.st==="merged").length}</b></p></div></div>
    <div class="stk">${segHTML("leads")}
      <select class="sel" data-act="lfilter" data-k="status" aria-label="状态"><option value="">全部状态</option>${Object.entries(LST).map(([k,v])=>`<option value="${k}" ${fs===k?"selected":""}>${v}</option>`).join("")}</select>
      <select class="sel" data-act="lfilter" data-k="type" aria-label="类型"><option value="">需求和缺陷</option><option value="req" ${ft==="req"?"selected":""}>需求</option><option value="bug" ${ft==="bug"?"selected":""}>缺陷</option></select>
      <select class="sel" data-act="lfilter" data-k="source" aria-label="来源"><option value="">全部来源</option>${LEAD_SRC.map(s=>`<option ${fsrc===s?"selected":""}>${s}</option>`).join("")}</select>
      <input class="inp" id="lsearch" data-act="lsearch" placeholder="搜线索编号、原文" value="${esc(LQ)}"></div>
    <div class="card"><table class="tbl ldt"><thead class="sthead"><tr><th style="width:36px"></th><th style="width:56px">线索</th><th style="width:104px">来源</th><th style="width:56px">类型</th><th>原文（首行）</th><th style="width:124px">记录</th><th style="width:132px">状态</th><th style="width:112px"></th></tr></thead><tbody>${rows||'<tr><td colspan="8" class="muted">没有符合条件的线索</td></tr>'}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">线索只记来源和原文，不是决定。托管端（GitLab / GitHub）的 issue 建成任务的，直接成为任务，不出立项卡。</p>
    ${sel.length?`<div class="selbar">已选 ${sel.length} 条 · <code>在 GIX 上给线索 ${sel.join("、")} 立项</code><button class="btn sm" data-act="copy-lx">复制立项指令</button><button class="btn sm ghost" data-act="lead-clear">清除</button></div>`:""}</div>`;
}
