"use strict";
/* ════════════ P2 任务 · 任务列表（含统计下钻落点） ════════════ */
const DRILL_KEYS=["ver","model","fp","ended","pg","gate","gv","dev","rerun","reuse","ev","escaped","attr","found","bypass"];
const GATE_TXT={lx:"立项",pv:"方案与验证",mg:"合入前"};
function chipText(k,v){
  return ({ver:`版本 = ${v}`,model:`第 1 个实现轮模型 = ${v==="glm"?"GLM":"Opus"}`,fp:v==="yes"?"首轮通过":"首轮未通过",ended:"已结束第 1 个实现轮",pg:`改动类型 = ${PATHG[v]||v}`,gate:`关 = ${GATE_TXT[v]||v}`,gv:v==="real"?"拦下真问题":v==="veto"?"被否决 / 受阻过":"经过这道关",dev:"跑过真机",rerun:"有重跑",reuse:"有复用",ev:"证据绑定最终提交",escaped:"漏网缺陷",attr:`归因 = ${ATTR[v]||v}`,found:`发现于 ${v}`,bypass:"绕过合入",range:`近 ${v} 天`,repo:`仓库 = ${v}`})[k]||`${k}=${v}`;
}
function drillTasks(qs){
  const range=+(qs.get("range")||90), repo=qs.get("repo")||"all";
  if(qs.get("escaped")){
    return escOf(range,repo).filter(e=>(!qs.get("attr")||e.attr===qs.get("attr"))&&(!qs.get("found")||e.found===qs.get("found"))&&(!qs.get("model")||e.model.toLowerCase()===qs.get("model"))&&(!qs.get("pg")||e.pg===qs.get("pg"))).map(e=>T(e.bug)).filter(Boolean);
  }
  if(qs.get("bypass"))return bypOf(range,repo).filter(b=>b.task).map(b=>T(b.task));
  return poolOf(range,repo).filter(t=>{const h=t.hist;
    if(qs.get("ver")&&t.ver!==qs.get("ver"))return false;
    if(qs.get("model")&&(h.model||"").toLowerCase()!==qs.get("model"))return false;
    if(qs.get("ended")&&!h.ended)return false;
    if(qs.get("fp")&&!(h.ended&&(qs.get("fp")==="yes"?h.pass:!h.pass)))return false;
    if(qs.get("pg")&&h.pg!==qs.get("pg"))return false;
    if(qs.get("gate")){const g=h[qs.get("gate")]||[0,0,0],v=qs.get("gv");if(v==="real"?!g[2]:v==="veto"?!g[1]:!g[0])return false}
    else if(qs.get("gv")){const s=i=>(h.lx||[0,0,0])[i]+(h.pv||[0,0,0])[i]+(h.mg||[0,0,0])[i];if(qs.get("gv")==="real"?!s(2):!s(1))return false}
    if(qs.get("dev")&&!h.dev)return false;
    if(qs.get("rerun")&&!h.rerun)return false;
    if(qs.get("reuse")&&!h.reuse)return false;
    if(qs.get("ev")&&h.ev!==1)return false;
    return true;});
}
let TQ="";
function waitingCard(t){return S.cards.filter(c=>c.task===t.id).sort((a,b)=>b.wait-a.wait)[0]}
function taskSortKey(t){const g=gateOf(t),wc=waitingCard(t);return [wc?0:1,wc?-wc.wait:0,g.merge&&g.merge.state==="block"?0:1,t.watch?0:1,t.updMin||0]}
function roundTxt(t){if(t.claim)return `<span class="ag soft">等领取第 ${t.claim.n} 轮</span> <span class="faint">${esc(t.claim.label)}</span>`;if(t.round)return esc(`第 ${t.round.n} 轮 · ${t.round.label} · ${t.round.model}`);if(t.roundEnded)return `<span class="faint">第 ${t.roundEnded} 轮已结束</span>`;return '<span class="faint">—</span>'}
function vCell(t){
  const v=verifyOf(t);
  if(!v.rows)return `<span class="${v.txt==="不要求"?"faint":"muted"} sm">${esc(v.txt)}</span>`;
  return `<span class="hov" tabindex="0">${v.dots}<span class="num sm">${esc(v.txt)}</span><span class="pop">${v.rows.map(r=>`<div class="pl">${stTag(r.st)}<span>${esc(r.id)} ${esc(r.name)}</span></div>`).join("")}${(n=>n?`<div class="faint" style="margin-top:4px">不含兜底 ${n} 条</div>`:"")(rowsOf(t).filter(x=>x.cat==="兜底").length)}</span></span>`;
}
/* V21 行点击只去任务详情；去拍板走显式紫色链接（多张卡 → 待确认按任务筛选） */
function waitLink(t){
  const cs=cardsOfTask(t.id); if(!cs.length)return "";
  return cs.length>1?`<a class="golink" href="#/inbox?task=${t.id}" title="进待确认，只看 ${t.id} 的 ${cs.length} 张卡">等你 ${cs.length} 张 →</a>`:`<a class="golink" href="#/inbox/${waitingCard(t).id}" title="去待确认处理这张卡">等你 · 去卡片 →</a>`;
}
function taskRow(t){
  const wc=waitingCard(t);
  return `<tr class="click ${wc?"humrow":""}" data-href="#/tasks/${t.id}/overview" data-tid="${t.id}" tabindex="0">
  <td>${tyTag(t.type)}</td>
  <td class="t c-grow"><div class="row" style="gap:8px;align-items:baseline"><span class="tid">${t.id}</span><span class="tt">${esc(t.title)}</span></div><div class="row wrap" style="gap:8px;margin-top:2px"><span class="faint xs">${esc(t.repo)}${t.ver?" · "+t.ver:""}</span>${watchTag(t)}</div></td>
  <td class="stgc c-full">${stageBar(t,true)}${stageCap(t)}${waitLink(t)}</td>
  <td>${vCell(t)}</td>
  <td class="c-end"><span data-href="#/tasks/${t.id}/overview#gate">${gateTag(t)}</span></td>
  <td class="sm muted rnd hide-m">${roundTxt(t)}</td>
  <td class="r sm hide-m">${t.cost!=null?yuan(t.cost):"—"}</td>
  <td class="sm faint hide-m" style="white-space:nowrap">${esc(t.upd)}</td></tr>`;
}
function taskSeg(active){
  const nT=curTasks().length, nL=S.leads.length;
  return `<div class="seg" role="tablist"><a class="${active==="tasks"?"on":""}" href="#/tasks" role="tab" aria-selected="${active==="tasks"}">任务 <span class="n">${nT}</span></a><a class="${active==="leads"?"on":""}" href="#/tasks/leads" role="tab" aria-selected="${active==="leads"}">线索 <span class="n">${nL}</span></a></div>`;
}
function taskList(r){
  const qs=r.qs, fromStats=qs.get("from")==="stats";
  let list=fromStats?drillTasks(qs):qs.get("all")?Object.values(S.tasks).filter(t=>!t.shelved&&!t.rejected):curTasks();
  const base=list.slice();
  const type=qs.get("type")||"all", stage=qs.get("stage")||"", repo=fromStats?"":(qs.get("repo")||""), gate=qs.get("gate")&&!fromStats?qs.get("gate"):"", watch=qs.get("watch")==="1";
  if(type!=="all")list=list.filter(t=>t.type===type);
  if(stage)list=list.filter(t=>stage==="human"?!!waitingCard(t):stageName(t)===stage);
  if(repo)list=list.filter(t=>t.repo===repo);
  if(gate)list=list.filter(t=>{const g=gateOf(t);return gate==="confirm"?g.cur==="confirm":gate==="blocked"?g.merge.state==="block":gate==="byp"?g.merge.state==="byp":gate==="merged"?t.merged||t.done:true});
  if(watch)list=list.filter(t=>t.watch);
  if(TQ){const q=TQ.toLowerCase();list=list.filter(t=>(t.id+" "+t.title+" "+(t.mr||"")+" "+(t.issue?.main||"")).toLowerCase().includes(q))}
  list.sort((a,b)=>{const x=taskSortKey(a),y=taskSortKey(b);for(let i=0;i<x.length;i++){if(x[i]!==y[i])return x[i]-y[i]}return 0});
  const cur=curTasks(), older=Object.values(S.tasks).filter(t=>!t.cur).length;
  const hum=cur.filter(t=>waitingCard(t)).length, blk=cur.filter(t=>gateOf(t).merge?.state==="block").length, wN=cur.filter(t=>t.watch).length, moving=cur.filter(t=>!t.done).length;
  const lxN=S.cards.filter(c=>c.kind==="lx").length;
  const setQ=(k,v)=>{const q=new URLSearchParams(qs);if(v)q.set(k,v);else q.delete(k);return "#/tasks"+(q.toString()?"?"+q:"")};
  const stages=[...new Set(base.map(stageName))];
  let fs="";
  if(fromStats){
    const chips=[...DRILL_KEYS,"range","repo"].filter(k=>qs.get(k)&&!(k==="repo"&&qs.get(k)==="all")).map(k=>{const q=new URLSearchParams(qs);q.delete(k);if(k==="gate")q.delete("gv");return `<span class="chip">${esc(chipText(k,qs.get(k)))}${k==="range"?"":` <a href="#/tasks?${q}" title="去掉这个条件" aria-label="去掉条件">✕</a>`}</span>`}).join("");
    const sums=[];const has=k=>qs.get(k);
    if(has("dev"))sums.push(`合计 ${base.reduce((a,t)=>a+(t.hist.dev||0),0)} 次真机`);
    if(has("rerun"))sums.push(`重跑 ${base.reduce((a,t)=>a+(t.hist.rerun||0),0)} 次`);
    if(has("reuse"))sums.push(`复用省下 ${base.reduce((a,t)=>a+(t.hist.reuse||0),0)} 次`);
    const back=`#/stats?dim=${qs.get("dim")||"release"}&range=${qs.get("range")||90}&repo=${qs.get("repo")||"all"}`;
    fs=`<div class="fromstats"><b>来自统计</b>${chips}<span class="sm"><b class="num">${base.length}</b> 个${has("escaped")?"漏网缺陷":"任务"}${sums.length?" · "+sums.join(" · "):""}</span>${has("bypass")&&!base.length?`<span class="sm muted">!299 还没有关联任务 · <a href="#/inbox/card-mr299">看绕过卡</a></span>`:""}<span class="sp"></span><a class="btn sm" href="${back}">← 回到统计</a><a class="btn sm ghost" href="#/tasks">✕ 清除筛选</a></div>`;
  }
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>任务</h1><p class="concl-line">${fromStats?`按统计条件筛出 <b>${base.length}</b> 个`:`<b>${moving}</b> 个在推进 · <b>${hum}</b> 个等你 · <b>${blk}</b> 个关口受阻 · 需要留意 <b>${wN}</b>`} · <span class="${lxN>3?"":"faint"}" style="${lxN>3?"color:var(--warn);font-weight:600":""}">${lxN>3?`等你立项 ${lxN} 张，超过在制上限 3`:`等你立项 ${lxN} 张 · 在制上限 3`}</span></p></div></div>
  ${fs}
  <div class="stk split"><div class="stk-a">${taskSeg("tasks")}
    <div class="seg">${[["all","全部"],["feature","需求"],["bug","缺陷"]].map(([k,l])=>`<a class="${type===k?"on":""}" href="${setQ("type",k==="all"?"":k)}">${l} <span class="n">${k==="all"?base.length:base.filter(t=>t.type===k).length}</span></a>`).join("")}</div>
    ${fromStats?"":`<a class="chip ${watch?"on":""}" href="${setQ("watch",watch?"":"1")}" style="${watch?"background:var(--fg);color:var(--bg);border-color:var(--fg)":""};text-decoration:none" aria-pressed="${watch}">需要留意 <b class="num">${wN}</b></a>`}</div><div class="stk-b">
    <select class="sel" data-act="tfilter" data-k="stage" aria-label="阶段"><option value="">阶段：全部</option><option value="human" ${stage==="human"?"selected":""}>等你</option>${stages.map(s=>`<option ${stage===s?"selected":""}>${esc(s)}</option>`).join("")}</select>
    ${fromStats?"":`<select class="sel" data-act="tfilter" data-k="repo" aria-label="仓库"><option value="">仓库：全部</option>${["h5player","media-platform"].map(x=>`<option ${repo===x?"selected":""}>${x}</option>`).join("")}</select>`}
    ${fromStats?"":`<select class="sel" data-act="tfilter" data-k="gate" aria-label="关口"><option value="">关口：全部</option><option value="confirm" ${gate==="confirm"?"selected":""}>确认卡</option><option value="blocked" ${gate==="blocked"?"selected":""}>合入前受阻</option><option value="byp" ${gate==="byp"?"selected":""}>绕过 · 补登记</option><option value="merged" ${gate==="merged"?"selected":""}>已合入</option></select>`}
    <input class="inp" id="tsearch" data-act="tsearch" style="width:260px;max-width:100%;margin-left:auto" placeholder="搜索标题 / 编号 / 合入请求号" aria-label="搜索任务" value="${esc(TQ)}">
  </div></div>
  <div class="card"><div class="tw"><table class="tbl nw stackm" data-sth><thead><tr><th style="width:64px">类型</th><th>任务</th><th style="width:184px">阶段（一生八格）</th><th>验证</th><th>关口</th><th class="hide-m">当前轮次</th><th class="r hide-m">消耗</th><th class="hide-m">更新</th></tr></thead>
  <tbody>${list.map(taskRow).join("")||`<tr><td colspan="8" class="faint" style="text-align:center;padding:40px">${watch?"没有需要留意的任务":"没有符合条件的任务"}</td></tr>`}</tbody></table></div></div>
  ${!fromStats&&!qs.get("all")?`<p class="sm faint" style="margin-top:16px">更早已验收的 ${older} 个任务没列出 · <a href="${setQ("all","1")}">全部显示</a></p>`:""}
  <p class="xs faint" style="margin-top:8px">排序：等你的在前（按已等时长）→ 关口受阻 → 需要留意 → 更新时间。小阶段条八格：线索 · 立项 · 方案 · 验证设计 · 实现 · 审核验证 · 合入 · 验收；紫 = 等你 · 灰虚线 = 免 · 灰蓝 = 观测中。点行进任务详情（<kbd>↵</kbd> 同）；去拍板点紫色「等你 · 去卡片 →」。</p></div>`;
}

/* ════════════ P2-2 线索 ════════════ */
const LST_TXT={wait:"待立项",merged:"已并入",shelf:"先放着",gone:"已撤回",no:"不做"};
const LSEL=new Set(); let LFORM=null, LFOCUS=null;
function leadStatusTag(l){
  if(l.status==="merged")return `<a class="lst merged" href="#/tasks/${l.to}/overview" title="去向：任务详情">已并入 ${esc(l.to)}</a>`;
  if(l.status==="wait")return `<span class="lst wait">待立项</span>`;
  if(l.status==="shelf")return `<span class="lst shelf">先放着</span>`;
  return `<span class="lst gone">${LST_TXT[l.status]}</span>`;
}
function leadsPage(r){
  const qs=r.qs, open=r.parts[2]||null;
  const st=qs.get("status")||"all", ty=qs.get("type")||"", src=qs.get("source")||"";
  let list=S.leads.slice().sort((a,b)=>b.ord-a.ord);
  const cntSt=k=>k==="all"?S.leads.length:S.leads.filter(l=>l.status===k).length;
  if(st!=="all")list=list.filter(l=>l.status===st);
  if(ty)list=list.filter(l=>l.type===ty);
  if(src)list=list.filter(l=>l.src===src);
  if(LQ){const q=LQ.toLowerCase();list=list.filter(l=>(l.id+" "+l.q+" "+(l.full||"")).toLowerCase().includes(q))}
  const setQ=(k,v)=>{const q=new URLSearchParams(qs);if(v&&v!=="all")q.set(k,v);else q.delete(k);return "#/tasks/leads"+(q.toString()?"?"+q:"")};
  const sel=[...LSEL].map(L).filter(Boolean), selWait=sel.filter(l=>l.status==="wait"||l.status==="shelf");
  const cmd=`在 GIX 上给线索 ${selWait.map(l=>l.id).join("、")} 立项`;
  const row=l=>{
    const isOpen=open===l.id, can=l.status==="wait"||l.status==="shelf", f=LFORM&&LFORM.id===l.id?LFORM:null;
    const markLine=l.dup?`<div class="lmark">${l.dupMine?"重复":"可能重复"} <a href="#/tasks/leads/${l.dup}">${l.dup}</a></div>`:l.same&&!isOpen?`<div class="lmark">同一件事 ${l.same.length+1} 处来源</div>`:"";
    const sub=l.reason?`<div class="lmark">${l.status==="gone"?"撤回":"不做"}理由：${esc(l.reason)} · ${esc(l.reasonBy||"")}</div>`:l.sub?`<div class="lmark">${esc(l.sub)}</div>`:"";
    const full=isOpen?`<div class="full">${esc(l.full)}<div class="xs faint" style="margin-top:6px">${l.same?`同一件事 ${l.same.length+1} 处来源：${l.same.map(x=>`<a href="#/tasks/leads/${x}">${x}</a>`).join(" · ")} · `:""}来源链接 <a href="#" data-act="noop">${esc(l.link||"—")} ↗</a> · 记录者 ${esc(l.by)}</div></div>`:"";
    let form="";
    if(f&&f.k==="withdraw")form=`<div class="lform"><input class="inp ${f.err?"err":""}" data-act="lf-text" placeholder="撤回理由（必填）" value="${esc(f.text||"")}" aria-label="撤回理由"><button class="btn sm" data-act="lf-cancel">取消</button><button class="btn sm primary" data-act="lf-ok" data-submit>撤回</button>${f.err?'<span class="errtxt">写一句理由</span>':""}</div>`;
    if(f&&f.k==="dup")form=`<div class="lform"><select class="sel ${f.err?"err":""}" data-act="lf-dup" aria-label="选另一条线索"><option value="">和哪一条是同一件事？</option>${S.leads.filter(x=>x.id!==l.id).map(x=>`<option value="${x.id}" ${f.to===x.id?"selected":""}>${x.id} ${esc(x.q.slice(0,28))}</option>`).join("")}</select><button class="btn sm" data-act="lf-cancel">取消</button><button class="btn sm primary" data-act="lf-ok" data-submit>标重复</button>${f.err?'<span class="errtxt">选一条</span>':""}</div>`;
    return `<tr class="click ${LSEL.has(l.id)?"picked":""} ${S.hlLead===l.id?"hl":""} ${LFOCUS===l.id?"kfocus":""}" data-act="lead-open" data-id="${l.id}" data-lid="${l.id}">
      <td style="width:36px" class="c-cb"><input type="checkbox" class="cbx" data-act="lead-sel" data-id="${l.id}" ${LSEL.has(l.id)?"checked":""} aria-label="勾选 ${l.id}"></td>
      <td class="mono sm" style="white-space:nowrap">${l.id} <span class="faint">${isOpen?"▾":"▸"}</span></td>
      <td class="hide-m"><span class="srct"><i>${SRC[l.src][0]}</i>${SRC[l.src][1]}</span></td>
      <td class="hide-m">${tyTag(l.type)}</td>
      <td class="t c-full" style="min-width:300px;white-space:normal;order:5"><div class="show-m xs muted" style="margin-bottom:4px">${tyTag(l.type)} ${SRC[l.src][1]} · ${esc(l.when)}</div><div class="q1">${esc(l.q)}</div>${sub}${markLine}${full}${form}</td>
      <td class="sm muted hide-m" style="min-width:150px;white-space:normal">${esc(l.when)} · ${esc(l.by)}</td>
      <td class="c-end">${leadStatusTag(l)}</td>
      <td class="r c-full" style="order:6">${can&&!f?`<span class="lact"><button class="btn sm ghost" data-act="lead-dup" data-id="${l.id}" data-submit>标重复</button><button class="btn sm ghost" data-act="lead-withdraw" data-id="${l.id}" data-submit>撤回</button></span>`:""}</td></tr>`;
  };
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>线索</h1><p class="concl-line">只记来源和原文，不加工 · <b>${cntSt("wait")}</b> 条待立项 · 线索不进待确认；把几条待立项的交给智能体去立项（复制立项指令）</p></div></div>
  <div class="stk split"><div class="stk-a">${taskSeg("leads")}<div class="seg" aria-label="状态">${["all","wait","merged","shelf","gone","no"].map(k=>`<a class="${st===k?"on":""}" href="${setQ("status",k)}">${k==="all"?"全部":LST_TXT[k]} <span class="n">${cntSt(k)}</span></a>`).join("")}</div></div><div class="stk-b">
    <select class="sel" data-act="lfilter" data-k="type" aria-label="类型"><option value="">类型：全部</option><option value="feature" ${ty==="feature"?"selected":""}>需求</option><option value="bug" ${ty==="bug"?"selected":""}>缺陷</option></select>
    <select class="sel" data-act="lfilter" data-k="source" aria-label="来源"><option value="">来源：全部</option>${Object.entries(SRC).map(([k,v])=>`<option value="${k}" ${src===k?"selected":""}>${v[1]}</option>`).join("")}</select>
    <input class="inp" id="lsearch" data-act="lsearch" style="width:240px;max-width:100%;margin-left:auto" placeholder="搜索原文 / 编号" aria-label="搜索线索" value="${esc(LQ)}"></div></div>
  <div class="card"><div class="tw"><table class="tbl ldt stackm" data-sth><thead><tr><th></th><th>线索</th><th class="hide-m">来源</th><th class="hide-m">类型</th><th>原文</th><th class="hide-m">记录</th><th>状态</th><th></th></tr></thead><tbody>
  ${list.map(row).join("")||`<tr><td colspan="8" class="faint" style="text-align:center;padding:40px">没有符合条件的线索</td></tr>`}</tbody></table></div></div>
  <p class="xs faint" style="margin-top:8px">点行展开全文与来源链接；<kbd>J</kbd>/<kbd>K</kbd> 上下 · <kbd>X</kbd> 勾选当前行。撤回 / 标重复只对「待立项 / 先放着」出现，是记账不是拍板，5 秒内可撤销。GIX 不自动整合线索。</p>
  ${sel.length?`<div class="selbar" role="region" aria-label="已选线索"><b>已选 ${sel.length} 条${selWait.length!==sel.length?`（${selWait.length} 条可立项）`:""}</b>${selWait.length?`<code>${esc(cmd)}</code>`:'<span style="opacity:.8">已并入的不用再立项</span>'}<button class="btn sm" data-act="copy-lx" ${selWait.length?"":"disabled"}>${ICON.copy}复制立项指令</button><button class="btn sm ghost" data-act="lead-clear">取消</button></div>`:""}
  </div>`;
  if(S.hlLead){const id=S.hlLead;setTimeout(()=>{$(`tr[data-lid="${id}"]`)?.scrollIntoView({block:"center"})},40);setTimeout(()=>{if(S.hlLead===id)S.hlLead=null},2100)}
}
let LQ="";

/* ════════════ P3 任务详情 ════════════ */
PAGES.tasks=r=>{if(r.parts[1]==="leads")leadsPage(r);else if(r.parts[1])taskDetail(r);else taskList(r)};
const RETR={};
function issueMeta(t){
  const i=t.issue||{}, out=[];
  if(i.main)out.push(`<a class="iss" href="#" data-act="noop" title="在 GitLab 打开主 issue">${esc(i.main)} ↗</a>`);
  if(i.rel&&i.rel.length)out.push(`<span class="hov" tabindex="0"><span class="dl">关联 ${i.rel.length} ▾</span><span class="pop">${i.rel.map(x=>`<div class="pl"><a href="#" data-act="noop">${esc(x)} ↗</a><span class="faint">合并进来的 issue</span></div>`).join("")}</span></span>`);
  if(i.parent)out.push(`父 issue <a href="#" data-act="noop">${esc(i.parent)} ↗</a>`);
  if(i.newOnConfirm)out.push(`<span class="faint">issue：立项后新建</span>`);
  return out.join(" · ");
}
let LASTTD={id:null,tab:null,stuck:false};
function depMeta(t){if(!(t.deps||[]).length)return "";return `依赖 ${t.deps.map(d=>`<a href="#/tasks/${d}/overview">${esc(d)}</a>`).join("、")}（${depsOpen(t).length?`<span style="color:var(--warn)">未合入</span>`:"已合入"}）`}
/* V25 紧凑吸顶条：滚过完整页头后出现（类型 · 编号 · 标题 · 小阶段条 · 下一步一句） */
function compactBar(t,n){
  const act=n.copy?`<button class="btn sm" data-act="copy-claim" data-task="${esc(n.copy)}">${ICON.copy}复制领取指令</button>`:n.href?`<a class="btn sm" href="${esc(n.href)}">${esc(n.go||"去处理")} →</a>`:"";
  const dot=n.copy?`<button class="tb-dot ${n.k}" data-act="copy-claim" data-task="${esc(n.copy)}" title="复制领取指令"><i></i>${esc(n.tag)}</button>`:n.href?`<a class="tb-dot ${n.k}" href="${esc(n.href)}" title="${esc(n.text)}"><i></i>${esc(n.tag)}</a>`:`<span class="tb-dot ${n.k}" title="${esc(n.text)}"><i></i>${esc(n.tag)}</span>`;
  return `<div class="tbar" aria-label="${esc(t.id)} 吸顶条" inert>${tyTag(t.type)}<span class="tb-tt"><b>${esc(t.id)}</b> ${esc(t.title)}</span>${stageBar(t,true)}<span class="tb-stage">${esc(stageName(t).replace(/ · .*/,"").replace(" + ","+"))}</span><div class="next ${n.k} tb-next"><span class="ic">${esc(n.tag)}</span><span class="t">${esc(n.text)}</span>${act}</div>${dot}</div>`;
}
function taskDetail(r){
  const t=T(r.parts[1]);
  if(!t){$("#view").innerHTML=`<div class="page"><div class="empty"><h2>没有 ${esc(r.parts[1])}</h2><p><a href="#/tasks">回到任务列表</a></p></div></div>`;return}
  if(!t.cur&&!(t.rounds&&t.rounds.length)){t.rounds=[{n:t.hist.rounds||1,label:"已结束",model:t.hist.model||"—",when:"—",cost:t.cost!=null?yuan(t.cost):"—",sum:"历史任务：轮次摘要已归档。",commits:"—"}]}
  const tab=r.parts[2]||"overview";
  const tabs=[["overview","概览"]].concat(t.type==="bug"?[["repro","复现与根因"]]:[],[["checks","检查项"],["rounds","轮次"],["archive","档案"]]);
  const g=gateOf(t);
  const lv=t.levelFrom?lvUp(t.levelFrom,t.level,"因方案影响范围命中后台恢复规则"):lvTag(t.level,t.rules.length?`命中规则 ${t.rules.join(" + ")}`:"没有规则命中，默认中档");
  const meta=[esc(t.repo),t.branch?`<span class="mono">${esc(t.branch)}</span>`:"",t.mr?`<a href="#/tasks/${t.id}/overview#gate">合入 ${esc(t.mr)}</a>`:t.stage>=4&&!t.merged?'<span class="faint">还没有合入请求</span>':"",issueMeta(t),t.found?`${t.found} 漏网`:t.since?`${t.since} 起`:"",t.ver?`版本 ${t.ver}`:"版本未定",depMeta(t)].filter(Boolean).join(" · ");
  let body="";
  if(tab==="overview")body=tOverview(t,g);
  else if(tab==="repro")body=tRepro(t);
  else if(tab==="checks")body=tChecks(t,r);
  else if(tab==="rounds")body=tRounds(t);
  else body=tArchive(t);
  const nc=rowsOf(t).length+ruleMissRows(t).length, nx=nextOf(t);
  const v=$("#view"), keepTab=LASTTD.id===t.id&&LASTTD.tab!==tab&&LASTTD.stuck&&v.scrollTop>0;
  $("#view").innerHTML=`<div class="page tdp"><div class="th"><div class="tl1">${tyTag(t.type)}<h1>${esc(t.id)} ${esc(t.title)}</h1>${lv}${t.shelved?'<span class="lst shelf">先放着</span>':t.rejected?'<span class="lst gone">不做</span>':""}</div><div class="meta">${meta}</div>${stageBar(t)}${nextBar(nx,t)}</div>
  <div class="tstk" id="tstk">${compactBar(t,nx)}<nav class="tabs" role="tablist">${tabs.map(([k,l])=>`<a role="tab" aria-selected="${tab===k}" class="${tab===k?"on":""}" href="#/tasks/${t.id}/${k}">${l}${k==="checks"&&nc?` <span class="faint">${nc}</span>`:""}</a>`).join("")}</nav></div>${body}</div>`;
  /* 吸住时切页签：新页签从内容顶部看起，吸顶条保持 */
  if(keepTab){const ts=$("#tstk"), th=$(".tdp > .th");const nat=th.getBoundingClientRect().bottom-v.getBoundingClientRect().top+v.scrollTop+parseFloat(getComputedStyle(ts).marginTop);v.scrollTop=Math.max(0,nat-parseFloat(getComputedStyle(ts).top)+1)}
  LASTTD={id:t.id,tab};
  if(tab==="checks"&&r.qs.get("row"))setTimeout(()=>$(`tr.ckr[data-row="${CSS.escape(r.qs.get("row"))}"]`)?.scrollIntoView({block:"center"}),40);
}
function gateItem(t,x){const r=x.r;const note=x.pend?`${esc((r.note||"").replace(" · 判据审批中",""))} · 判据审批中，暂不计入 · <a href="#/inbox/${r.pend}">去审批卡</a>`:esc(r.reuse?`复用自 ${r.reuse}`:r.ruleMiss?"规则要求 · 清单里没有":(r.note||(r.st==="ok"?(r.tier==="seal"&&r.cat==="本机冒烟"?"本机冒烟封存报告 · "+(t.checks?.commits?.[0]||""):""):"")));
  return `<div class="gitem" data-href="#/tasks/${t.id}/checks?row=${encodeURIComponent(r.id)}" role="link" tabindex="0">${stTag(r.st)}<span>${esc(r.id==="规则要求"?"":r.id+" ")}${esc(r.name)} <span class="faint">· ${esc(r.cat)}</span></span><span class="w">${note}</span></div>`}
function gateBlock(t,g){
  const C=g.confirm, sc=stageCardOf(t.id);
  const kinds=[];if(lxGate(t))kinds.push(t.lxDone||t.cardsPassed>(t.level==="L"?1:0)&&!sc?"立项卡 ✓":sc&&sc.kind==="lx"?"立项卡 等你":"立项卡 ✓");
  if(t.level==="M")kinds.push(t.lock.plan?"方案与验证卡 ✓":sc&&sc.kind==="pv"?"方案与验证卡 等你":"方案与验证卡");
  if(t.level==="L"){kinds.push(t.lock.plan?"方案卡 ✓":sc?.kind==="plan"?"方案卡 等你":"方案卡");kinds.push(t.lock.design?"验证卡 ✓":sc?.kind==="verify"?"验证卡 等你":"验证卡（方案确认后出）")}
  if(t.level==="S")kinds.push(t.lock.design?"验证卡 ✓":sc?.kind==="verify"?"验证卡 等你":"验证卡");
  const seg=(k,name,inner,cur)=>`<div class="gs ${cur?"cur":""}" data-seg="${k}"><div class="gk">${name}</div><div>${inner}</div></div>`;
  const cTag=C.total?`<span class="st ${C.passed===C.total?"ok":C.pending?"hum":"idle"}">已过 ${C.passed} / ${C.total}</span>`:'<span class="st idle">规则免确认</span>';
  const s1=`<div class="gl">${cTag}<span>${esc(kinds.join(" · "))}${C.skip.length?` · <span title="${esc(lxSkipTitle(t))}">${esc(C.skip.join(" · "))}</span>`:""}${C.recheck?" · 有改动，等重新确认":""}</span>${g.cur==="confirm"?'<span class="here">当前</span>':""}${sc?`<a class="sp sm" href="#/inbox/${sc.id}">去卡片 →</a>`:""}</div>`;
  const m=g.merge;
  let s2=`<div class="gl">${m.state==="none"?`<span class="st idle">还没有合入请求</span>`:`<span class="muted">合入 ${esc(m.mr)}${m.commit&&!m.byp&&!t.merged?` · 最新提交 <span class="mono">${esc(m.commit)}</span>`:""}</span><span class="st ${gateCls(m.state)}">${m.state==="byp"?"⤳ ":m.state==="block"?"✕ ":""}${esc(m.label)}</span>`}${g.cur==="merge"?'<span class="here">当前</span>':""}</div>`;
  if(m.byp){const b=m.byp;s2+=`<div class="kv" style="padding:8px 0"><dt>绕过记录</dt><dd>${esc(b.who)} · ${esc(b.when)} 直接在 GitLab 合入 · 最终提交 <span class="mono">${esc(b.commit)}</span></dd><dt>处理</dt><dd>${b.state==="registered"?"已补登记，补跑单测 + 人工看":"未处理"} · <a href="#/inbox/card-mr299">看绕过卡</a> · 「绕过」标记永久保留</dd></div>`}
  else if(t.merged)s2+=`<p class="sm muted" style="margin-top:4px">${esc(m.mr)} 已合入；合入时证据绑定在最终提交上。</p>`;
  else if(m.items.length&&t.stage>=4){
    s2+=`<div class="gitems" style="margin-top:4px">${m.items.map(x=>gateItem(t,x)).join("")}</div>`;
    const carry=m.items.filter(x=>!x.pend&&x.r.st!=="ok"&&!x.r.ruleMiss).map(x=>x.r.id), pend=m.items.filter(x=>x.pend).map(x=>x.r.id);
    if(m.state==="block"&&!C.recheck&&(carry.length||pend.length))s2+=`<div class="carrybox"><span>${carry.length?`${carry.join("、")} 已带入第 ${t.round?.n||nextRoundN(t)} 轮接手资料，智能体会自己补`:""}${carry.length&&pend.length?"；":""}${pend.length?`${pend.join("、")} 等你批判据（驳回仍阻塞）`:""}。</span><button class="btn sm ghost sp" data-act="copy-missing" data-task="${t.id}">${ICON.copy}复制缺项</button></div>`;
    if(C.recheck)s2+=`<div class="carrybox">方案 / 测试有改动，等你重新确认后恢复 · <a href="#/inbox/${sc.id}">去卡片</a></div>`;
    if(t.reviews&&t.reviews.length){const done=t.reviews.filter(x=>x.res!=="open").length;s2+=`<p class="xs faint" style="margin-top:8px">审核意见 ${t.reviews.length} 条 · ${done} 条有结论${done<t.reviews.length?`（${t.reviews.length-done} 条还没结论 → <a href="#/tasks/${t.id}/checks#reviews">检查项页签</a>）`:""}</p>`}
    if(t.id==="B-15")s2+=`<p class="xs faint" style="margin-top:4px">Android 真机豁免申请的是发版关口，不影响这里。</p>`;
  } else if(t.stage<4)s2+=`<p class="sm faint" style="margin-top:4px">还没到：确认卡都过了、智能体实现后才有。</p>`;
  const a=g.accept;
  const s3=`<div class="gl"><span class="st ${gateCls(a.state)}">${esc(a.label)}</span><span class="muted">合入后对 main 上的提交验</span>${g.cur==="accept"?'<span class="here">当前</span>':""}</div>${a.items.length?`<div class="gitems">${a.items.map(x=>`<div class="gitem" style="cursor:default">${stTag(x.st==="ok"?"ok":"idle",null,x.st==="ok"?"通过":"还没到")}<span>${esc(x.name)} <span class="faint">（规则 <span class="mono">${esc(x.rule)}</span>）</span></span><span class="w">${esc(x.note||"")}</span></div>`).join("")}</div>`:""}`;
  const R=g.release;
  const s4=`<div class="gl">${R.rel?`<b class="mono">${esc(R.ver)}</b> <span>${esc(R.label)}</span><a class="sp sm" href="#/releases/${R.ver}">去发版页 →</a>`:`<span class="faint">${esc(R.label)}</span>`}</div>`;
  return `<div class="card pad" id="gate"><div class="sec-h"><h3>关口</h3><small>确认卡 · 合入前 · 任务验收 · 发版；每条可点到检查项</small>${t.mr?`<a class="sp" href="#" data-act="noop">合入 ${esc(t.mr)} 在 GitLab 打开 ↗</a>`:""}</div>
  <div class="g4">${seg("confirm","确认卡",s1,g.cur==="confirm")}${seg("merge","合入前",s2,g.cur==="merge")}${seg("accept","任务验收",s3,g.cur==="accept")}${seg("release","发版",s4,false)}</div></div>`;
}
function xpStatus(t,kind){
  const sc=stageCardOf(t.id), lk=t.lock;
  if(kind==="plan"){
    if(t.level==="S")return {txt:"不出（小档）",na:true};
    if(t.level==="XS")return {txt:"免（极小档）",na:true};
    if(sc&&sc.kind==="lx")return {txt:"立项后出",na:true};
    if(sc&&sc.recheck==="plan")return {txt:`方案 ${sc.from} → ${sc.to} · 有改动待确认`,hum:sc.id};
    if(lk.plan)return {txt:`方案 ${lk.plan.v} · 已确认 ${lk.plan.d}`,stale:t.watch&&t.watch.k==="stale"&&t.watch.on==="plan"};
    if(sc&&(sc.kind==="plan"||sc.kind==="pv"))return {txt:`方案 ${t.plan.ver} · 等你确认`,hum:sc.id};
    return {txt:t.plan?`方案 ${t.plan.ver}`:"还没出",na:!t.plan};
  }
  if(t.level==="XS")return {txt:"免（极小档）",na:true};
  if(sc&&sc.kind==="lx")return {txt:"立项后出",na:true};
  if(t.level==="L"&&!t.designReady)return {txt:"确认方案后出",na:true};
  if(sc&&sc.recheck==="test")return {txt:`测试 ${sc.fromFp} → ${sc.toFp} · 有改动待确认`,hum:sc.id};
  if(lk.design)return {txt:`验证设计 ${lk.design.v} · 已确认 ${lk.design.d}${lk.test?` · 测试 ${lk.test.fp}`:""}`};
  if(sc&&(sc.kind==="verify"||sc.kind==="pv"))return {txt:`验证设计 ${t.design.ver} · 等你确认`,hum:sc.id};
  return {txt:t.design?`验证设计 ${t.design.ver}`:"还没出",na:!t.design};
}
function tOverview(t,g){
  const row=(k,nm)=>{const s=xpStatus(t,k);return `<div class="xs-row"><span class="nm">${nm}</span><span class="st2"><span class="${s.na?"faint":""}">${esc(s.txt)}</span>${s.hum?`<a class="st hum" href="#/inbox/${s.hum}" style="text-decoration:none">等你 · 去卡片</a>`:""}${s.stale?`<span class="wm" title="${esc(t.watch.detail)}"><i>⚠</i>可能过期</span><span class="faint xs">${esc(t.watch.detail)}</span>`:""}</span>${s.na?"<span></span>":`<a class="btn sm" href="#/explain/${t.id}/${k}?ro=1" aria-label="看${nm}（全屏）">看 ${ICON.full}</a>`}</div>`};
  const ds=t.decisions||[], sc=stageCardOf(t.id);
  const planNm=t.level==="L"||t.level==="M";
  const decs=ds.length?`<div class="stack s8" style="gap:0">${ds.map(d=>`<button class="decrec" data-act="dec-jump" data-task="${t.id}"><span>${esc(d.q)}</span><span class="a">${esc(d.a)}<small>${esc(d.who||"你")} · ${esc(d.when)}</small></span></button>`).join("")}</div>${(t.agentDecisions||[]).map(d=>`<p class="xs faint" style="margin-top:8px;padding-left:8px">智能体决定：${esc(d.a)} · ${esc(d.who)}</p>`).join("")}`:`<p class="sm faint">${sc?`等你在 <a href="#/inbox/${sc.id}">${cardKindLabel(sc)}</a> 里回答。`:t.level==="XS"?"极小档规则免确认，没有拍板问题。":"没有拍板记录。"}</p>`;
  const xp=`<div class="card pad" id="xp"><div class="sec-h"><h3>图解</h3><small>不在这里嵌入；点「看」全屏只读</small></div>${row("plan","方案图解")}${row("verify","验证图解")}
    <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--line)"><div class="sec-h" style="margin-bottom:8px"><h3 style="font-size:13px">拍板记录</h3><small>点某题 → 全屏定位到「拍板问题」</small></div>${decs}</div></div>`;
  const wd=t.wording||[];
  const canRe=!sc&&(wd.length||(t.watch&&t.watch.k==="stale"))&&t.lock.plan;
  const lock=`<div class="card pad16"><div class="rc-h">锁定</div><div class="locks">${lockLines(t)}</div>${wd.length?`<p class="xs faint" style="margin-top:8px">方案措辞改过 ${wd.length} 次（不影响拍板）· <a href="#/tasks/${t.id}/archive">看档案</a></p>`:""}${canRe?`<button class="btn sm" style="margin-top:12px" data-act="req-reconfirm" data-task="${t.id}" data-submit>要求重新确认</button><p class="tip">不同意「只改措辞」的声明，或觉得「可能过期」要重看时用；会生成一张「方案有改动」卡。</p>`:""}</div>`;
  const lvc=`<div class="card pad16"><div class="rc-h">档位</div><div class="row wrap">${t.levelFrom?lvUp(t.levelFrom,t.level):lvTag(t.level)}<span class="sm muted">${t.rules.length?`命中 <span class="mono">${esc(t.rules.join(" + "))}</span>${t.rules.length>1?"，取最高":""}`:"没有规则命中，默认中档"}</span></div>${t.levelFrom?`<p class="xs faint" style="margin-top:8px">因方案影响范围命中后台恢复规则，档位 中 → 大（只上调不自动下调）。</p>`:""}<p class="xs faint" style="margin-top:8px">${esc(LV_CARDS[t.level])}${t.lxSkip?`；跳过的关：立项 免 · ${esc(t.lxSkip.k)}（${esc(t.lxSkip.why)}）`:""}</p></div>`;
  const cost=`<div class="card pad16"><div class="rc-h">消耗小计</div><div class="metrics"><div class="metric"><small>费用</small><b>${t.cost!=null?yuan(t.cost):"—"}</b></div><div class="metric"><small>轮次</small><b>${t.rounds.length||t.hist.rounds||1} 轮</b></div><div class="metric"><small>真机次数</small><b>${t.devices??t.hist.dev??0}</b></div></div></div>`;
  return `<div class="cols"><div class="stack">${gateBlock(t,g)}${xp}</div><div class="stack">${lvc}${lock}${cost}</div></div>`;
}
function tRepro(t){
  const e=S.escapes.find(x=>x.bug===t.id);
  const rp=t.repro, cause=t.cause||(e&&{text:e.cause}), chain=t.chain||(e&&e.chain)||[];
  const sc=stageCardOf(t.id), ac=S.cards.find(c=>c.kind==="attr"&&c.task===t.id);
  const obs=t.observing;
  const card=(n,h,sub,inner,todo,full)=>`<div class="card pad sstep ${todo?"todo":""}" ${full?'style="grid-column:1/-1"':""}><div class="sec-h"><h3><span class="n">${n}</span>${h}</h3><small>${sub||""}</small></div>${inner}</div>`;
  let concl="";
  if(e){
    if(e.attr==="pending")concl=`<p class="sm" style="margin-top:12px">智能体建议：<b>${ATTR[e.sug]}</b> · <span class="st hum">待你在${sc&&sc.kind==="plan"?"方案卡":"归因卡"}上定</span> <a href="#/inbox/${(sc||ac||{}).id||""}">去卡片 →</a></p>`;
    else if(e.who&&e.who.startsWith("智能体"))concl=`<p class="sm" style="margin-top:12px">已入档：${ATTR[e.attr]} · 智能体直接入档（不改标准）· <a href="#/inbox/card-${cidOf(t.id)}-attr">改归类 →</a></p>`;
    else concl=`<p class="sm" style="margin-top:12px">已归类：<b>${ATTR[e.attr]}</b> · ${esc(e.who)} · 改了：${esc(e.change||"—")}</p>`;
  }
  const reg=t.regress;
  let regHTML='<p class="sm faint">还没到。</p>';
  if(reg){const s=S.scen[reg.sid];const pend=s&&s.pending;const plan=sc&&sc.kind==="plan";
    regHTML=`<div class="row wrap"><span class="muted sm">复现场景</span>${s?scnTag(reg.sid,{pend:!!pend}):scnRaw(reg.sid==="B-17"?"B-17 切后台 20 秒回来":"B-14 回直播延迟不为负","iPhone",false)}<span class="faint">→</span><span class="sm">挂到 <span class="mono">${esc(reg.path)}</span></span><span class="sm muted">${s&&!pend?"已挂上":pend?esc(pend):plan?"方案卡上默认勾 · 随规则变更审批卡批准挂上 · 验证时作为 C1 跑改后":ac?"归因卡上默认勾 · 随规则变更审批挂上":"不挂（你取消）"}</span></div>${reg.sid==="B-17"?`<p class="sm faint" style="margin-top:8px">同规则已有：${scnTag("B-07")}</p>`:""}`;}
  else if(t.id==="B-15")regHTML='<p class="sm muted">原本就有的问题，复现场景留在单测里，不挂真机回归场景。</p>';
  const repro=rp?`<p class="sm">判据：${esc(rp.crit)}</p><div class="row" style="margin:12px 0 8px;gap:12px;flex-wrap:wrap"><div class="repro" style="${rp.n>10?"grid-template-columns:repeat(10,1fr);max-width:360px":""}">${Array.from({length:rp.n},(_,i)=>`<button class="${rp.hits.includes(i+1)?"hit":""}" data-act="repro-run" data-i="${i+1}" title="第 ${i+1} 次 · 点开看原始记录" aria-label="第 ${i+1} 次 ${rp.hits.includes(i+1)?"复现":"没复现"}">${i+1}</button>`).join("")}</div><b>${rp.n} 次 ${rp.hits.length} 次${t.id==="B-16"?"黑屏":t.id==="B-14"?"出现负数":t.id==="B-15"?"不能播":"卡住"}</b></div><p class="sm muted">${esc(rp.env)} · 记录 <span class="mono">${esc(rp.rec)}</span> ${tierTag("seal")} · ${esc(rp.groups||"")}</p>${rp.obs?`<p class="sm" style="margin-top:8px"><span class="ag">观测中</span> ${esc(rp.obs)}</p>`:""}<div id="reproRun"></div>`:'<p class="sm faint">还没开始复现。</p>';
  const causeH=obs?'<p class="sm faint">还没到：复现不了，先观测。</p>':`<p>${esc(cause?.text||"—")}</p>${cause?.code?`<details class="fold" style="margin-top:12px"><summary>看证据</summary><div class="stack s8" style="margin-top:8px">${code(Object.assign({gitlab:"#"},cause.code))}${cause.log?code({title:cause.log.title,tier:cause.log.tier,lines:cause.log.lines,out:true}):""}</div></details>`:""}${t.diag?`<p class="xs faint" style="margin-top:8px">临时诊断改动 ${t.diag.length} 处：只入档，不合入。</p>`:""}`;
  const mergeH=obs?'<p class="sm faint">还没到。</p>':t.merge?`<p class="sm muted">${esc(t.merge.note)}</p>`:'<p class="sm faint">无</p>';
  const traceH=obs?'<p class="sm faint">还没到。</p>':chain.length?chainHTML(chain)+concl:'<p class="sm faint">还没到。</p>';
  return `${obs?`<div class="obsbox" style="margin-bottom:16px"><b>观测中 · 已加观测 · 等下次出现</b> · 复现 ${rp.hits.length}/${rp.n}。观测中不算受阻、不进待确认；有新记录时 GIX 提醒你，再让智能体领下一轮。</div>`:""}
  <div class="ev-grid">
  ${card("1","复现",rp?`${obs?"进行中":"已完成"} · 第 ${rp.round} 轮`:"",repro)}
  ${card("2","根因",obs?"还没到":cause?.round?`已完成 · 第 ${cause.round} 轮`:"",causeH,obs)}
  </div><div class="r34">${card("3","同根因合并","并入的缺陷",mergeH,obs)}
  ${card("4","查来源","代码 → 合入请求 → issue → 任务 → 当时的检查项；虚线 = 缺口",traceH,obs)}</div><div class="ev-grid">
  ${card("5","回归场景去向","",obs?'<p class="sm faint">还没到。</p>':regHTML,obs,true)}
  </div>`;
}
function tChecks(t,r){
  const d=checkData(t);
  if(!d){
    const sc=stageCardOf(t.id);
    const why=t.level==="XS"?"按规则 docs/** 极小档：不要求检查项，合入门照样把关。":sc&&sc.kind==="lx"?"立项后才有检查项：智能体先出验证设计。":t.level==="L"&&!t.designReady?`验证设计还没出：方案确认后智能体出验证设计（验证设计 v1），再给你一张验证卡。${sc?` <a href="#/inbox/${sc.id}">去方案卡 →</a>`:""}`:"还没有检查项。";
    return `<div class="card pad"><p class="muted">${why}</p></div>`;
  }
  const commit=r.qs.get("commit")&&d.rows[r.qs.get("commit")]?r.qs.get("commit"):d.commits[0];
  const rows=d.rows[commit].concat(commit===d.commits[0]?ruleMissRows(t):[]), open=r.qs.get("row");
  const cv=coverage(t,covItems(t,rows));
  const cnt=k=>rows.filter(x=>x.st===k&&x.cat!=="兜底").length;
  const parts=[["ok","通过"],["miss","缺证据"],["part","证据不完整"],["fail","未通过"],["idle","还没到"]].map(([k,l])=>cnt(k)?`${cnt(k)} ${l}${k==="fail"&&rows.some(x=>x.pend&&cardOf(x.pend))?"（判据审批中）":""}`:"").filter(Boolean);
  const self=rows.filter(x=>x.cat==="兜底").length;
  const sel=d.commits.length>1?`<select class="sel" data-act="commit" data-task="${t.id}" aria-label="提交">${d.commits.map((c,i)=>`<option value="${c}" ${c===commit?"selected":""}>${c}${i===0?"（最新）":""}</option>`).join("")}</select>`:`<span class="chip mono">${isExplainTask(t.id)?`验证设计 ${t.design.ver}${t.lock.test?` · 测试 ${t.lock.test.fp}`:" · 测试还没锁定"}`:commit==="无提交"?"还没有提交":"提交 "+commit}</span>`;
  const reviews=t.reviews&&t.reviews.length?(()=>{const done=t.reviews.filter(x=>x.res!=="open").length;return `<div class="card pad" id="reviews" style="margin-top:24px"><div class="sec-h"><h3>审核意见 · ${t.reviews.length} 条 · ${done} 条有结论</h3><small>过程记录不单独算数；每条有结论（已改 + 提交 / 不改 + 理由 / 范围外 → 线索）才算完成</small></div><div class="tw"><table class="tbl rv"><thead><tr><th>意见</th><th>谁提的</th><th>结论</th></tr></thead><tbody>${t.reviews.map(x=>`<tr class="${x.res==="open"?"open":""}"><td style="min-width:240px">${esc(x.t)}</td><td class="sm muted">${esc(x.who)}</td><td class="sm c">${x.res==="open"?`<b>${esc(x.note)}</b>`:x.lead?`范围外 → 记为线索 <a href="#/tasks/leads/${x.lead}">${x.lead}</a>`:esc(x.note)}</td></tr>`).join("")}</tbody></table></div>${done<t.reviews.length?`<p class="xs faint" style="margin-top:8px">「还没结论」的 ${t.reviews.length-done} 条已带入第 ${t.round?.n||nextRoundN(t)} 轮；合入前关口块里会提示过程记录未完成。</p>`:""}</div>`})():"";
  const pre=isExplainTask(t.id)&&t.stage<=3?`<p class="sm muted" style="margin-bottom:12px">验证设计 ${t.design.ver} 还在等你确认；下表是将来要的证据，实现后才有结果。</p>`:"";
  return `${pre}<div class="row wrap" style="margin-bottom:16px"><span class="sm muted">提交</span>${sel}<span class="sm muted">共 ${rows.length-self} 条${self?` + 兜底 ${self}`:""} · ${parts.join(" · ")}${self?" · 兜底只作参考":""}${cv.need.length?` · 规则要求${cv.miss.length?`缺 ${cv.miss.length} 项`:"都已列出"}`:""}</span><span class="sp xs faint hide-m">点行展开证据 · <kbd>J</kbd>/<kbd>K</kbd> 切行</span></div>
  <div class="card"><div class="tw"><table class="tbl ckt"><thead><tr><th></th><th>检查项</th><th>类别</th><th>要求级别</th><th>状态（${esc(commit)}）</th><th>证据级别</th><th>复用</th></tr></thead><tbody>
  ${rows.map(x=>{const on=open===x.id;return `<tr class="ckr click ${on?"open":""}" data-act="ck-row" data-row="${esc(x.id)}" data-task="${t.id}" ${x.ruleMiss?'style="--x:1"':""}><td class="tog">${on?"▾":"▸"}</td><td class="t">${x.ruleMiss?`<b style="color:var(--danger)">✕ 规则要求</b> ${esc(x.name)}`:`<span class="mono" style="margin-right:8px">${esc(x.id)}</span>${esc(x.name)}`}</td><td class="sm" style="white-space:nowrap">${esc(x.cat)}${x.sid?` · ↺${esc(x.sid)}`:""} ${cv.tagged.has(x.id)?RTAG:""}</td><td class="sm">${esc(x.req)}</td><td>${stTag(x.st,x.pend&&cardOf(x.pend)?"判据审批中":x.note)}</td><td>${tierTag(x.tier)}</td><td class="sm">${x.reuse?`<a href="#" data-act="reuse" data-task="${t.id}" data-c="${x.reuse}" data-row="${esc(x.id)}" title="${esc(x.ev?.reuseWhy||"")}">复用自 ${esc(x.reuse)}</a>`:'<span class="faint">—</span>'}</td></tr>${on?`<tr class="exp"><td colspan="7">${evBox(t,x,commit)}</td></tr>`:""}`}).join("")}
  </tbody></table></div></div>${reviews}`;
}
function evBox(t,x,commit){
  const ev=x.ev||{};
  if(ev.empty)return `<div class="exbox"><p class="muted">${esc(ev.empty)}</p></div>`;
  const key=t.id+":"+x.id, rs=RETR[key]||{};
  let store;
  if(ev.store==="archived"&&!rs.done)store=rs.pct!=null?`<span class="prog2">取回中 <span class="pb"><i style="width:${rs.pct}%"></i></span> ${rs.pct}%</span>`:`归档 <button class="btn sm" data-act="retrieve" data-k="${esc(key)}">取回</button>`;
  else if(ev.store==="archived")store=`已取回 <span class="faint xs">（24 小时后回到归档）</span>`;
  else store=`活跃 <span class="faint xs">（14 天后归档）</span>`;
  const canSee=ev.store!=="archived"||rs.done;
  const runs=(ev.runs||[]).map(rn=>code({title:rn.title,tier:rn.tier,lines:rn.lines,out:true,verdict:rn.verdict?`<b style="color:${/✕|✗/.test(rn.verdict)?"var(--danger)":/绿/.test(rn.verdict)?"var(--ok)":"var(--fg-2)"}">${esc(rn.verdict)}</b>`:""})+(rn.expected?`<div class="xs muted" style="margin-top:4px">期望：${esc(rn.expected)} · 实际：${esc(rn.actual)}</div>`:"")).map(h=>`<div>${h}</div>`).join("");
  return `<div class="exbox"><div class="exkv"><div><small>来源</small>${esc(ev.source)}</div><div><small>取到时间</small>${esc(ev.got)}</div><div><small>存储</small>${store}</div><div style="grid-column:span 2"><small>判断条件摘要</small>${esc(ev.assert)}</div><div><small>包指纹</small><span class="mono">${esc(ev.fp)}</span></div></div>
  ${canSee?`${ev.snippet?code(Object.assign({gitlab:"#"},ev.snippet)):""}${runs?`<div class="ev-grid">${runs}</div>`:'<p class="sm faint">还没有运行记录。</p>'}`:`<p class="sm muted">原始记录在归档里，取回后可预览。</p>`}
  <div class="row xs wrap"><a href="#" data-act="noop">原始记录预览 ▸</a><span class="faint">·</span><a href="#" data-act="noop">在 GitLab 打开完整文件 ↗</a>${x.reuse?`<span class="faint">· 复用依据：${esc(ev.reuseWhy||"")}</span>`:""}</div></div>`;
}
function tRounds(t){
  const rs=t.rounds;
  const claim=t.claim?`<div class="it cur"><div class="card pad16" style="border-style:dashed"><div class="row wrap"><b>第 ${t.claim.n} 轮</b><span class="lbl">${esc(t.claim.label)}</span><span class="ag soft">等领取</span><span class="sp"></span><button class="btn sm" data-act="copy-claim" data-task="${t.id}">${ICON.copy}复制领取指令</button></div><p class="sm muted" style="margin-top:8px">GIX 不启动智能体：在智能体里说「${esc(claimCmd(t.id))}」，它就领走这一轮，接手资料由 GIX 自动带上。</p></div></div>`:"";
  return `<div class="tl" style="max-width:1080px">${claim}${rs.map(x=>`<div class="it ${x.cur&&!t.claim?"cur":""}"><div class="card pad16"><div class="row wrap"><b>第 ${x.n} 轮</b><span class="lbl">${esc(x.label)}</span><span class="sm muted">${esc(x.model)}</span><span class="sm muted">${esc(x.when)}${x.rep?` · ${esc(x.rep)}`:""}</span><span class="sp sm num">${esc(x.cost)}</span></div><p class="sm" style="margin-top:8px">${esc(x.sum)}</p>${x.claim?`<p class="xs faint" style="margin-top:6px">领取：${esc(x.claim)}</p>`:""}${x.carry?`<a class="carrybox" style="text-decoration:none" href="#/tasks/${t.id}/overview#gate">接手资料：${esc(x.carry)} →</a>`:""}<p class="xs faint" style="margin-top:6px">提交：${esc(x.commits)}</p></div></div>`).join("")}</div>
  <p class="xs faint" style="margin-top:16px">每领取一次是一轮；首轮通过率的「首轮」= 第 1 个实现轮（立项、方案轮不算）。</p>`;
}
function tArchive(t){
  const handled=S.handled.filter(h=>h.task===t.id);
  const ap=cardsOfTask(t.id).filter(c=>c.kind==="appr");
  const w=S.releases["5.2.8"].waivers.filter(x=>x.task===t.id);
  const box=(h,inner,sub)=>`<div class="card pad"><div class="sec-h"><h3>${h}</h3>${sub?`<small>${sub}</small>`:""}</div>${inner}</div>`;
  const list=a=>a.length?`<div class="bul">${a.join("")}</div>`:'<p class="sm faint">无</p>';
  const skips=[];if(t.lxSkip)skips.push(`<div class="b">立项 免 · ${esc(t.lxSkip.k)}：${esc(t.lxSkip.why)}</div>`);if(t.level==="S")skips.push(`<div class="b">方案 不出（小档）</div>`);if(t.level==="XS")skips.push(`<div class="b">立项 / 方案 / 验证设计 都免（极小档 · 规则免确认）</div>`);
  (t.skipLog||[]).forEach(x=>skips.push(`<div class="b">${esc(x.text)}<span class="who">${esc(x.when)}</span></div>`));
  return `<div class="ev-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
  ${box("决策",list((t.decisions||[]).map(d=>`<div class="b">${esc(d.q)} → ${esc(d.a)}<span class="who">${esc(d.who||"你")} · ${esc(d.when)}</span></div>`).concat((t.agentDecisions||[]).map(d=>`<div class="b">${esc(d.a)}<span class="who">${esc(d.who)}</span></div>`))))}
  ${box("放弃的方案",list((t.abandoned||[]).map(x=>`<div class="b">${esc(x)}</div>`)))}
  ${box("豁免与审批",list(w.map(x=>`<div class="b">豁免：${esc(x.what)}（${esc(x.gate)}）· ${x.state==="pending"?`待批 <a href="#/inbox/${x.card}">去审批卡</a>`:x.state==="approved"?"已批":"已驳回"}</div>`).concat(ap.map(c=>`<div class="b">审批中：${esc(c.title)} <a href="#/inbox/${c.id}">去审批卡</a></div>`))))}
  ${box("跳过的关与回退",list(skips),"档位免掉的关、档位上调、回退记录")}
  ${box("方案措辞改动",list((t.wording||[]).map(x=>`<div class="b">${esc(x.from)} → ${esc(x.to)} · 智能体声明「只改措辞，不影响拍板问题」<span class="who">${esc(x.when)} · ${esc(x.what)}</span></div>`)),"不回待确认，只留记录；不同意 → 概览「要求重新确认」")}
  ${box("「看不懂」反馈 · 处理过的卡片",list((t.feedback||[]).map(f=>`<div class="b">${esc(f.c)} ${esc(f.name)} → 已转为图解模板改进反馈<span class="who">你 · ${esc(f.when)}</span></div>`).concat(handled.map(h=>`<div class="b"><a href="#/inbox/${h.id}">${esc(h.label)} · ${esc(h.verdict)}</a><span class="who">${esc(h.who)} · ${esc(h.when)}</span></div>`))),"处理过的卡点开是只读页；审核意见在检查项页签")}
  ${box("档案记录",list((t.archiveNotes||[]).map(x=>`<div class="b">${esc(x.text)}<span class="who">${esc(x.when)}</span></div>`)),"归因、要改、回归场景取消等")}
  </div>`;
}
