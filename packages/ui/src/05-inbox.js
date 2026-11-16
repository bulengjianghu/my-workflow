"use strict";
/* ════════════ P1 待确认 ════════════ */
const WAIT=m=>m>=1440?`已等 ${Math.round(m/1440)} 天`:m>=60?`已等 ${Math.round(m/60)} 小时`:m>0?`已等 ${m} 分钟`:"刚生成";
function sortedCards(){return [...S.cards].sort((a,b)=>(b.block?1:0)-(a.block?1:0)||b.wait-a.wait)}
/* V21 按任务筛选（#/inbox?task=B-17）：界面状态，不进撤销快照 */
let ITASK=null;
function filteredCards(){const f=S.inboxFilter;return sortedCards().filter(c=>inFilter(c,f)&&(!ITASK||c.task===ITASK))}
const A=cid=>S.answers[cid]||(S.answers[cid]={});
/* 拍板问题 */
function questionsOf(c){
  const t=c.task&&T(c.task); if(!t)return [];
  if(c.recheck==="plan")return c.newQ||[];
  if(c.recheck==="test")return [];
  if(c.kind==="plan")return t.questions||[];
  if(c.kind==="verify")return t.vquestions||[];
  if(c.kind==="pv")return t.questions||[];
  if(c.kind==="lx")return t.id==="R-45"?LXQ_R45:[];
  return [];
}
const LXQ_R45=[{id:"s1",t:"点播首帧要不要一起做？",o:[{t:"不，下个任务",d:"这次只管直播起播，范围小、风险可控",rec:1},{t:"一起做",d:"范围变大，智能体会建议升到大档"}]}];
const attrQ=c=>questionsOf(c).find(q=>q.attr);
function lxRuleLv(t){return t.rules.length?(ruleObjs(t)[0]?.level||t.level):"M"}
function progressOf(c){
  const a=A(c.id), qs=questionsOf(c);
  if(c.kind==="lx"){const total=qs.length+2;const done=(a.do?1:0)+qs.filter(q=>a[q.id]!=null).length+1;return {done,total}}
  const total=qs.length, done=qs.filter(q=>q.attr?!!a.attr:a[q.id]!=null).length;
  return {done,total};
}
function unanswered(c){const p=progressOf(c);return p.total-p.done}
function qTitle(c){
  if(c.kind==="bypass"){const b=S.bypasses.find(x=>x.mr===c.mr);return `${c.mr} ${b.title}`}
  if(c.kind==="appr")return c.title;
  return `${c.task} ${T(c.task).title}`;
}
function qMeta(c){
  const t=c.task&&T(c.task);
  if(c.kind==="lx")return `做不做${questionsOf(c).length?` + ${questionsOf(c).length} 题`:""} + 档位`;
  if(c.recheck==="plan")return `${(c.newQ||[]).length} 个新问题`;
  if(c.recheck==="test")return "没有新问题 · 重看验证图解";
  if(["plan","verify","pv"].includes(c.kind)){const n=questionsOf(c).length;return `${n} 个问题${attrQ(c)?"（含归类）":""}`}
  if(c.kind==="attr")return `建议：${ATTR[t.attrSug]}`;
  if(c.kind==="bypass")return "没走 GIX 直接合入";
  if(c.sub==="rule")return `来自 ${c.from||c.task+" 修复"}`;
  return "影响 5.2.8";
}
function qTags(c){
  const t=c.task&&T(c.task);
  let s=ktTag(cardKindLabel(c,true));
  if(STAGE_KINDS.includes(c.kind))s+=lvTag(t.level);
  else if(c.kind==="attr")s+=tyTag("bug");
  else if(c.kind==="bypass")s+=`<span class="ty gen">合入请求</span>`;
  else if(c.sub==="rule")s+=`<span class="ty gen">规则</span>`;
  else if(c.sub==="waiver")s+=`<span class="ty gen">发版</span>`;
  else if(t)s+=tyTag(t.type);
  if(c.block)s+='<span class="lbl hum">阻塞推进</span>';
  if(c.recheck)s+=chgTag(c.recheck);
  if(c.fresh)s+='<span class="fresh">刚生成</span>';
  return s;
}
const RAIL_K={lx:"立项",plan:"方案",verify:"验证",pv:"方+验",attr:"归因",bypass:"绕过",standard:"改标准",waiver:"豁免",rule:"规则"};
function queueHTML(sel){
  const list=filteredCards(), all=S.cards, scope=ITASK?all.filter(c=>c.task===ITASK):all, cnt=k=>scope.filter(c=>inFilter(c,k)).length;
  const blk=all.filter(c=>c.block).length;
  return `<div class="queue-h"><div><h1>待确认 <span class="count ${all.length?"":"zero"}">${all.length}</span></h1><div class="concl-line">${all.length?`${blk} 张阻塞推进 · 其余按等待时长`:"都确认完了"}</div></div>
    ${ITASK?`<div class="tfchip"><span>只看 <b>${esc(ITASK)}</b> 的 ${scope.length} 张卡</span><a href="#/tasks/${esc(ITASK)}/overview">任务详情</a><button class="iconbtn" data-act="itask-clear" aria-label="看全部卡" title="看全部卡">${ICON.x}</button></div>`:""}
    <div class="fchips" role="tablist">${FILTERS.map(([k,l])=>`<button class="${S.inboxFilter===k?"on":""}" data-act="ifilter" data-f="${k}" role="tab" aria-selected="${S.inboxFilter===k}">${l} <b>${cnt(k)}</b></button>`).join("")}</div></div>
  ${ITASK?`<button class="tfmini" data-act="itask-clear" title="只看 ${esc(ITASK)} 的卡 · 点这里看全部">只看<br>${esc(ITASK)} ✕</button>`:""}
  <div class="qlist" id="qlist">${list.length?list.map(c=>`<a class="qi ${c.id===sel?"on":""}" href="#/inbox/${c.id}" data-cid="${c.id}" data-tip="${esc(cardKindLabel(c))} · ${esc(c.task||c.mr)} · ${WAIT(c.wait)}"><div class="tags">${qTags(c)}</div><b>${esc(qTitle(c))}</b><div class="meta"><span>${esc(qMeta(c))}</span><span class="w">${WAIT(c.wait)}</span></div><div class="rid"><span class="k ${c.block?"start":""}"></span>${esc(c.task||c.mr)}<span class="kk">${RAIL_K[c.kind==="appr"?c.sub:c.kind]}</span></div></a>`).join(""):`<p class="faint sm" style="padding:16px 8px">${all.length?"这个筛选下没有卡。":"队列是空的。"}</p>`}</div>
  <div class="qfoot"><span class="tx"><kbd>J</kbd>/<kbd>K</kbd> 上下切卡 · <kbd>⌘↵</kbd> 提交当前卡</span><button class="iconbtn qtoggle" data-act="qrail" title="${railOn()?"展开队列":"收起队列"}" aria-label="${railOn()?"展开队列":"收起队列"}">${railOn()?"»":"«"}</button></div>`;
}
function qPref(){return store.get("gix-queue")}
function qNarrow(){return window.innerWidth<1600}
/* 1600 及以上：停靠模式，记住偏好；1600 以下：窄条 + 临时浮层（不记偏好） */
let QOPEN=false;
function railOn(){if(isMobile())return false;return qNarrow()?!QOPEN:qPref()==="closed"}
function qOverlay(){return !isMobile()&&qNarrow()&&QOPEN}
function closeQOverlay(){if(!QOPEN)return;QOPEN=false;const i=$(".inbox");if(i){i.classList.remove("ovl");i.classList.add("rail");const t=$(".qtoggle");if(t){t.title="展开队列";t.textContent="»"}}}
PAGES.inbox=r=>renderInbox(r,false);
function renderInbox(r,keep){
  let id=r.parts[1];
  const qt=r.qs.get("task");
  if(qt&&!id){ITASK=qt;S.inboxFilter="all"}
  else if(!id)ITASK=null;
  else if(ITASK){const cc=cardOf(id);if(cc&&cc.task!==ITASK)ITASK=null}
  if(!id&&S.cards.length&&!isMobile()){const f=filteredCards()[0]||sortedCards()[0];go(`/inbox/${f.id}`,true);return}
  /* 统计归因「改归类 →」：直接入档的缺陷现场生成归因卡 */
  if(id&&/^card-(b\d+)-attr$/i.test(id)&&!cardOf(id)&&!S.handled.find(h=>h.id===id)){
    const bug=id.match(/^card-(b\d+)-attr$/i)[1].toUpperCase().replace("B","B-");
    const e=S.escapes.find(x=>x.bug===bug&&(x.attr==="orig"||x.attr==="ext"));
    if(e){if(!T(bug))S.tasks[bug]={id:bug,type:"bug",title:e.title,cur:false,repo:"h5player",rules:[],level:"M",stage:7,done:true,merged:true,lock:{},hist:{},acceptItems:[],rounds:[],archiveNotes:[],feedback:[],decisions:[],chain:e.chain,cause:{text:e.cause},attrSug:e.sug};
      S.cards.push({id,kind:"attr",task:bug,wait:0,gen:true,fresh:true});renderShell(r);toast(`已为 ${bug} 生成归因卡`)}
  }
  const c=id&&cardOf(id), h=!c&&id&&S.handled.find(x=>x.id===id), demo=!c&&!h&&id&&DEMO_CARDS[id];
  const v=$("#view");
  const prevScroll=keep?($("#qlist")?.scrollTop||0):0;
  const prevMain=keep?($(".cmain:not(.frame)")?.scrollTop||0):0;
  let detail;
  if(c)detail=cardDetail(c);
  else if(h)detail=handledDetail(h);
  else if(demo)detail=cardDetail(demo(),{preview:true});
  else if(id)detail=`<div class="dpad"><a class="backlink btn sm ghost" href="#/inbox">← 待确认</a></div><div class="empty"><div class="big" style="background:var(--surface-2);color:var(--fg-3)">?</div><h2>这张卡不在队列里</h2><p>可能已经处理过，或地址写错了。</p><p style="margin-top:16px"><a class="btn" href="#/inbox">回到待确认</a></p></div>`;
  else detail=emptyInbox();
  v.innerHTML=`<div class="inbox ${railOn()?"rail":""} ${qOverlay()?"ovl":""} ${id?"has-sel":""}"><section class="queue" aria-label="待确认队列">${queueHTML(id)}</section><section class="detail" id="detail">${detail}</section></div>`;
  if(prevScroll)$("#qlist").scrollTop=prevScroll;
  if(prevMain&&$(".cmain:not(.frame)"))$(".cmain:not(.frame)").scrollTop=prevMain;
  const on=$(".qi.on");if(on&&!keep)on.scrollIntoView({block:"nearest"});
  markClist(c?.task||"");
}
function emptyInbox(){
  const rec=S.handled.slice(0,3), cur=curTasks().filter(t=>!t.done), w=curTasks().filter(t=>t.watch);
  const by=k=>w.filter(t=>t.watch.k===k).length;
  return `<div class="empty"><div class="big done">✓</div><h2>没有要你决定的 · ${cur.length} 个任务在推进</h2><p>有新的要你拍板会通知你，也会出现在这里。</p>
  ${w.length?`<p style="margin-top:8px"><a class="dl" href="#/tasks?watch=1">需要留意 ${w.length} →</a> <span class="faint sm" style="margin-left:8px">做完未推送 ${by("unpushed")} · 卡住 ${by("stuck")} · 可能过期 ${by("stale")}</span></p>`:""}
  <div class="card pad16" style="max-width:600px;margin:32px auto 0;text-align:left"><div class="rc-h">最近处理的 <small>点开是当时的回答（只读）</small></div>
  <div class="stack s8">${rec.map(x=>`<a class="row" style="color:var(--fg);text-decoration:none;padding:6px 0;border-top:1px solid var(--line)" href="#/inbox/${x.id}">${ktTag(x.label)}<b class="grow ellip sm">${esc(x.title)}</b><span class="faint xs" style="white-space:nowrap">${esc(x.when)} · ${esc(x.verdict)}</span></a>`).join("")}</div></div>
  <p class="faint xs" style="margin-top:16px">直接入档的归因（如 B-13 外部变化）不经过待确认，在 <a href="#/stats?dim=attribution">统计 · 归因</a> 里可见。需要留意只是提醒，不进待确认、不占徽标。</p></div>`;
}
function cardHead(c,o={}){
  const t=c.task&&T(c.task);
  const tail=c.kind==="bypass"?`<a class="sp" href="#" data-act="noop">在 GitLab 打开 ↗</a>`:t&&T(c.task)?.cur!==false?`<a class="sp" href="#/tasks/${c.task}/overview">打开任务 ↗</a>`:"";
  let meta="", lv="";
  if(STAGE_KINDS.includes(c.kind)){
    lv=t.levelFrom&&c.kind==="plan"?lvUp(t.levelFrom,t.level,"因方案影响范围命中后台恢复规则"):lvTag(t.level,t.rules.length?`命中规则 ${t.rules.join(" + ")}`:"没有规则命中，默认中档");
    const iss=t.issue?.main?` · ${t.issue.main}`:t.issue?.parent?` · 父 issue ${t.issue.parent}`:"";
    const skip=t.lxSkip?` · <span class="dl" title="${esc(t.lxSkip.why)}">立项 免 · ${esc(t.lxSkip.k)}</span>`:"";
    if(c.kind==="lx")meta=`${t.repo} · 第 ${t.round.n} 轮 立项 · ${t.round.model} · 11-15 ${t.id==="R-45"?"09:10":"09:52"} 交`;
    else if(c.kind==="plan")meta=`因方案影响范围命中后台恢复规则${skip}${iss}`;
    else if(c.kind==="verify"&&t.level==="L")meta=`${t.repo}${iss} · 方案 ${t.lock.plan?.v||t.plan.ver} 已确认`;
    else meta=`${t.repo}${iss}${skip}${t.lxSkip?` · 档位按规则 <span class="mono">${esc(t.rules.join(" + "))}</span>`:""}`;
  }
  if(c.kind==="attr"){const e=S.escapes.find(x=>x.bug===c.task);meta=`${t.repo||"h5player"} · ${e?.found||""} 漏网${t.merged&&t.mr?` · 修复已合入（${t.mr}）`:""}${t.issue?.main?` · ${t.issue.main}`:""}${c.gen?" · 从统计「改归类」生成":""}`}
  const ty=c.kind==="bypass"?'<span class="ty gen">合入请求</span>':c.kind==="appr"&&c.sub==="rule"?'<span class="ty gen">规则</span>':c.kind==="appr"&&c.sub==="waiver"?'<span class="ty gen">发版</span>':tyTag(t.type);
  return `<div class="dpad"><a class="backlink btn sm ghost" href="#/inbox">← 待确认</a><div class="chead">${ktTag(cardKindLabel(c,true))}${ty}<h2>${esc(qTitle(c))}</h2>${lv}${c.recheck?chgTag(c.recheck):""}${c.fresh?'<span class="fresh">刚生成</span>':""}${c.kind==="bypass"?'<span class="st byp">⤳ 绕过 · 没有 GIX 状态</span>':""}${meta?`<span class="meta">${meta}</span>`:""}${tail}</div></div>`;
}
function cardDetail(c,o={}){
  const pv=o.preview?`<div class="demo-note">状态示意：这张卡不在队列里，按钮不可用。到 <a href="#/settings/demo">设置 → 演示</a> 可以真的触发「${c.recheck==="plan"?"方案有改动":"测试有改动"}」。</div>`:"";
  if(c.kind==="lx")return cardHead(c)+`<div class="cgrid"><div class="cmain">${lxMain(c)}</div>${railWrap(c,o)}</div>`;
  if(STAGE_KINDS.includes(c.kind))return cardHead(c)+pv+`<div class="cgrid"><div class="cmain frame">${xpBox(T(c.task),{card:c})}</div>${railWrap(c,o)}</div>`;
  if(c.kind==="attr")return cardHead(c)+`<div class="cgrid"><div class="cmain">${attrMain(c)}</div>${railWrap(c,o)}</div>`;
  if(c.kind==="appr")return cardHead(c)+`<div class="cgrid"><div class="cmain">${apprMain(c)}</div>${railWrap(c,o)}</div>`;
  if(c.kind==="bypass")return cardHead(c)+`<div class="cgrid"><div class="cmain">${bypassMain(c)}</div>${railWrap(c,o)}</div>`;
  return "";
}
function railWrap(c,o={}){return `<aside class="rail-r ${S.sheetOpen?"open":""}" id="rail" data-cid="${c.id}" ${o.ro?'data-ro="1"':""} aria-label="要你拍板">${railInner(c,o)}</aside>`}
function railInner(c,o={}){
  const body=c.kind==="lx"?railLx(c):STAGE_KINDS.includes(c.kind)?railStage(c,o):c.kind==="attr"?railAttr(c):c.kind==="appr"?railAppr(c):railBypass(c);
  const p=progressOf(c);
  return `<div class="sheet-h" data-act="sheet">${o.ro?"拍板记录":"要你拍板"}${p.total&&!o.ro?` · 已答 ${p.done} / ${p.total}`:""}<small>${S.sheetOpen?"点这里收起":"点开"}</small></div><div class="rail-b">${body}${o.ro?"":actionBar(c,o)}</div>`;
}
function updRail(){
  const el=$("#rail");if(!el)return;
  const c=cardOf(el.dataset.cid)||(DEMO_CARDS[el.dataset.cid]&&DEMO_CARDS[el.dataset.cid]());
  if(!c){if(el.dataset.ro==="1")return;return}
  const b=$(".rail-b",el),sc=b?b.scrollTop:0;
  el.innerHTML=railInner(c,{preview:!cardOf(c.id),ro:el.dataset.ro==="1"});
  const nb=$(".rail-b",el);if(nb)nb.scrollTop=sc;
  markClist(c.task||"");renderShell(CUR.r||parseHash());
  if(CUR.page==="inbox"){const q=$("#qlist");const st=q?.scrollTop;const qs=$(".queue");if(qs){qs.innerHTML=queueHTML(c.id);$("#qlist").scrollTop=st||0}}
  if(c.kind==="lx"&&$(".cmain .lxwill"))$(".cmain .lxwill")?.remove();
}
function decideBox(head,small,inner,ro){return `<div class="decide ${ro?"ro":""}"><div class="dh"><span class="tag">${ro?"拍板记录":"要你拍板"}</span><b>${head}</b>${small?`<small>${small}</small>`:""}</div><div class="db">${inner}</div></div>`}
function optBtn(cid,qid,i,o,on,act="ans"){return `<button class="opt ${on?"on":""}" data-act="${act}" data-cid="${cid}" data-q="${qid}" data-o="${i}" data-submit aria-pressed="${on}"><span class="rd"></span><span class="ot">${esc(o.t)}</span>${o.rec?'<span class="rec">建议</span>':'<span></span>'}${o.d?`<span class="od">${esc(o.d)}</span>`:""}</button>`}
function qBlock(c,q,i,cur){return `<div class="q ${cur?"cur":""}"><div class="qt"><span class="qn">${q.n||i+1}.</span>${esc(q.t)}</div><div class="opts">${q.o.map((op,j)=>optBtn(c.id,q.id,j,op,A(c.id)[q.id]===j)).join("")}</div></div>`}
function chainHTML(chain,vertical){
  return `<div class="chain ${vertical?"v":""}">${chain.map((n,i)=>{const isTask=/^[RB]-\d+$/.test(n.v);const tag=isTask&&T(n.v)?`a href="#/tasks/${n.v}/checks"`:`a href="#" data-act="noop" title="在 GitLab 打开"`;return `${i?arrow:""}<${tag} class="cn ${n.gap?"gap":""} ${n.root?"root":""}"><small>${esc(n.k)}</small><b>${esc(n.v)}</b><span>${esc(n.s)}</span></a>`}).join("")}</div>`;
}
function attrOpts(c,sug){
  const a=A(c.id), t=T(c.task);
  return `<div class="opts">${["kept","missed","orig","ext"].map((k,i)=>optBtn(c.id,"attr",i,{t:ATTR[k],d:"后果："+(k==="missed"&&t.suggest?`生成审批卡 · 规则变更：${t.suggest.what}`:ATTR_DO[k]),rec:k===sug},a.attr===k,"attr")).join("")}</div>
  ${a.attr==="kept"?`<div class="inplace"><label for="crit-${c.id}">新判据（预填当时判据，可改）</label><textarea id="crit-${c.id}" class="ta" data-act="crit" data-cid="${c.id}" rows="2">${esc(a.crit??(t.criteria||""))}</textarea><span class="tip">确认后生成一张审批卡 · 改标准，在待确认里批。</span></div>`:""}`;
}
function reqChangeBox(c){
  const a=A(c.id);
  if(!a.reqChange)return "";
  return `<div class="inplace"><label for="chg-${c.id}">要改什么（必填，会回传给智能体）</label><textarea id="chg-${c.id}" class="ta ${a.errChange?"err":""}" data-act="chgtext" data-cid="${c.id}" rows="3" placeholder="例如：升档前要稳住 20 秒，并补一条网忽好忽坏的检查项">${esc(a.changeText||"")}</textarea></div>`;
}

/* ── 立项卡：左大区立项说明（原生排版） ── */
const LXDOC={
  "R-45":{concl:[["合并","L-31、L-33、L-34 → 1 个任务（都在说弱网起播慢）"],["拆出","「首帧统计口径不一致」→ 记为线索 <a href='#/tasks/leads/L-35'>L-35</a>（待立项）"],["判为重复","无"]],
    dep:`<p><a href="#/tasks/R-41/overview"><b>R-41</b> 弱网时自动降清晰度</a> · <span style="color:var(--warn)">未合入</span>（等你确认方案与验证）</p><p class="muted sm" style="margin-top:4px">低清起播要用 R-41 的降档规则。R-41 合入前可以先出方案与验证设计，实现会被挡住；发版时 R-41 没合入也算 R-45 的阻塞。</p>`,
    blocks:[["范围",`<p><b>做：</b>弱网时先用低清起播，3 秒内出画，再按网速升档。</p><p style="margin-top:4px"><b>不做：</b>首帧统计口径（已拆出 L-35）· 点播首帧（下一个任务）。</p>`],
      ["轻重缓急",`<p><b>高</b> · 建议排 5.2.9</p><p class="muted sm" style="margin-top:4px">3 处来源说同一件事；客户在催；改动集中、风险可控。</p>`]],
    lv:{why:"改动只在起播选档，不碰后台恢复；人看两张卡（立项卡 + 方案与验证卡）。"},
    issue:"确认后新建 issue「弱网下首帧更快」，3 条线索写进描述；L-35 只是线索，不建 issue。"},
  "B-18":{concl:[["合并","L-36、L-37 判为同一件事 → 1 个缺陷"],["拆出","无"],["判为重复","L-37 是 L-36 的重复，标关联"]],
    blocks:[["现象 · 环境 · 频率",`<p>横竖屏切换后画面被拉伸，要刷新才好。</p><p class="muted sm" style="margin-top:4px">iPad Air · iPadOS 18 · Safari · 10 次 10 次 · 5.2.7 起</p>`],
      ["轻重缓急",`<p>严重度 <b>中</b> × 频率 <b>必现</b></p><p class="muted sm" style="margin-top:4px">建议排 5.2.9。</p>`]],
    dep:`<p class="muted">无</p>`,
    lv:{why:"改动在 src/render/**，没有规则命中 → 默认中档，建议维持。"},
    issue:"关联已有 <b>#512</b> 为主 issue；L-37 标关联；<b>不新建</b>。"},
};
function leadQ(l){
  const s=SRC[l.src];
  const mark=l.dup?` · <span class="faint">可能重复 <a href="#/tasks/leads/${l.dup}">${l.dup}</a></span>`:l.same?` · <span class="faint">同一件事 ${l.same.length+1} 处来源</span>`:"";
  return `<div class="leadq"><div class="src"><span class="srct"><i>${s[0]}</i>${s[1]}</span><a class="lid" href="#/tasks/leads/${l.id}">${l.id}</a></div><blockquote>${esc(l.q)}</blockquote><a class="lk" href="#" data-act="noop">${esc(l.src==="issue"?l.link:SRC[l.src][1].replace("GitLab issue","issue"))} ↗</a><div class="when">${esc(l.when)} · ${esc(l.by)}${mark}</div></div>`;
}
function lxMain(c){
  const t=T(c.task), D=LXDOC[t.id]||{concl:[],blocks:[],lv:{},issue:""}, ls=(t.leads||[]).map(L).filter(Boolean);
  const rl=lxRuleLv(t), sug=t.level;
  const same=ls.some(l=>l.same)?`<small>同一件事 ${ls.length} 处来源</small>`:"";
  return `<div class="card pad"><div class="sec-h"><h3>来自 ${ls.length} 条线索</h3>${same}<span class="sp faint xs">点编号看线索原文</span></div>${ls.map(leadQ).join("")}</div>
  <div class="card pad"><div class="sec-h"><h3>整合结论</h3><small>智能体把线索整合成什么</small></div><div class="trio">${D.concl.map(([k,v])=>`<div><small>${k}</small>${v}</div>`).join("")}</div></div>
  <div class="lxgrid">${D.blocks.map(([h,b])=>`<div class="card pad"><div class="sec-h"><h3>${h}</h3></div>${b}</div>`).join("")}
    <div class="card pad"><div class="sec-h"><h3>档位建议</h3><small>人要看几张卡</small></div><p class="row wrap">${t.rules.length?`规则 <span class="mono">${esc(t.rules.join(" + "))}</span> 默认`:"没有规则命中 · 默认"} ${lvTag(rl)} → 建议 ${lvTag(sug)} <span class="muted sm">${sug===rl?"维持":"上调"}</span></p><p class="muted sm" style="margin-top:8px">${esc(D.lv.why)}</p></div>
    <div class="card pad"><div class="sec-h"><h3>issue 怎么处理</h3></div><p>${D.issue}</p></div>
    <div class="card pad full lxdep"><div class="sec-h"><h3>依赖</h3><small>要等哪个任务先合入（可以没有）</small></div>${D.dep||'<p class="muted">无</p>'}</div></div>`;
}
function railLx(c){
  const t=T(c.task), a=A(c.id), qs=questionsOf(c), rl=lxRuleLv(t), lv=a.lv||rl, ruleTxt=t.rules.length?"规则":"默认";
  const doOpts=[["go","立项",t.issue?.main?`主 issue ${t.issue.main}；进入${t.level==="S"?"验证设计":"方案"}段`:"进入方案段；新建 issue"],["shelf","先放着",`任务收起，${(t.leads||[]).length} 条线索标「先放着」；理由可选`],["no","不做","选中后就地展开必填理由"]];
  let inner=`<div class="q ${!a.do?"cur":""}"><div class="qt">做不做？</div><div class="opts">${doOpts.map(([k,l,d],i)=>optBtn(c.id,"do",i,{t:l,d},a.do===k,"lxdo")).join("")}</div>
    ${a.do==="no"?`<div class="inplace"><label for="no-${c.id}">不做的理由（必填，写进线索）</label><textarea id="no-${c.id}" class="ta ${a.errReason?"err":""}" data-act="reason" data-cid="${c.id}" rows="2" placeholder="例如：iPad 用户占比低于 1%，本季度不修">${esc(a.reason||"")}</textarea></div>`:""}
    ${a.do==="shelf"?`<div class="inplace"><label for="sh-${c.id}">先放着的理由（可选）</label><textarea id="sh-${c.id}" class="ta" data-act="reason" data-cid="${c.id}" rows="2" placeholder="例如：等 5.2.9 范围定了再说">${esc(a.reason||"")}</textarea></div>`:""}</div>`;
  if(a.do!=="no"&&a.do!=="shelf")inner+=qs.map((q,i)=>qBlock(c,q,i,a.do&&a[q.id]==null)).join("");
  const opts=LV_ORDER.slice().reverse().map(k=>{const low=LV_ORDER.indexOf(k)<LV_ORDER.indexOf(rl);return `<button class="lvo ${lv===k?"on":""} ${low?"low":""}" data-act="lxlv" data-cid="${c.id}" data-v="${k}" ${low?'aria-disabled="true" title="要降档去改规则"':""} data-submit aria-pressed="${lv===k}"><span class="lvt"><span class="rd"></span>${LVS[k][0]}</span><small>${low?"低于规则":`${LV_N[k]} 张卡`}</small><span class="tags">${k===rl?`<span class="tg rule">${ruleTxt}</span>`:""}${k===t.level&&k!==rl?'<span class="tg rec">建议</span>':k===t.level?'<span class="tg rec">建议</span>':""}</span></button>`}).join("");
  if(a.do!=="no"&&a.do!=="shelf")inner+=`<div class="q"><div class="qt">人要看几张卡？（档位）</div><div class="lvpick">${opts}</div>
    ${LV_ORDER.indexOf(lv)>LV_ORDER.indexOf(rl)?`<div class="inplace"><label for="up-${c.id}">为什么上调（必填）</label><textarea id="up-${c.id}" class="ta ${a.errUp?"err":""}" data-act="lvwhy" data-cid="${c.id}" rows="2" placeholder="例如：会碰到后台恢复，拿不准">${esc(a.lvWhy||"")}</textarea></div>`:`<span class="tip">${LVS[lv][0]}档：${LV_CARDS[lv]}。比${ruleTxt}档低的选项要去改规则。</span>`}</div>`;
  const will=!a.do?["选「立项 / 先放着 / 不做」后，这里写清会发生什么。"]
    :a.do==="go"?[t.issue?.newOnConfirm?`新建 issue #${S.seq.issue}，${t.id} 进入${lv==="S"?"验证设计":"方案"}段`:`关联 ${t.issue?.main} 为主 issue，${t.id} 进入${lv==="S"?"验证设计":"方案"}段`,`${(t.leads||[]).join("、")} 保持「已并入 ${t.id}」`,`档位 ${LVS[lv][0]}：${LV_CARDS[lv]}`].concat(depsOpen(t).length?[`依赖 ${depsOpen(t).join("、")}（未合入）：记在任务上，领取时提示，发版时没合入也算阻塞`]:[],[`下一步：在智能体里领取 ${t.id} 第 2 轮（${lv==="L"?"方案":lv==="S"?"验证设计":"方案与验证设计"}）`])
    :a.do==="shelf"?[`${t.id} 收起，不进任务列表`,`${(t.leads||[]).join("、")} 改为「先放着」`,"以后可以在线索页重新交给智能体立项"]
    :[`${t.id} 不做`,`${(t.leads||[]).join("、")} 改为「不做」，理由写进线索`];
  return decideBox("做不做 · 范围 · 档位",`已答 ${progressOf(c).done} / ${progressOf(c).total}`,inner)+`<div class="rc"><div class="rc-h">确认后会发生</div><ol class="sm muted" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">${will.map(x=>`<li>${esc(x)}</li>`).join("")}</ol></div>`;
}

/* ── V22 验证清单每条可展开「测试草稿」：草稿 / 现有 / 锁定三态，文案与验证图解「看证据」一致 ── */
const DRAFTS=new Set();
function draftState(t,src){return src.state||(t.lock.test?"锁定":"草稿")}
function draftFold(t,r){
  if(!r.raw)return "";
  const src=r.raw.evidence&&r.raw.evidence.source, key=t.id+":"+r.id;
  if(!src)return `<span class="draft none">没有测试草稿：${r.raw.kind==="人工看"?"人工看，合入后由人勾选":"实现时补"}</span>`;
  const st=draftState(t,src), dev=/真机/.test(r.cats.join(" "));
  const lab=st==="草稿"?(dev?"场景脚本草稿":"测试草稿"):st==="现有"?"现有测试片段":"测试关键片段";
  const note=st==="草稿"?"草稿 · 还没写进代码，实现时照它先写":st==="现有"?(t.type==="bug"?"现有 · 复现时写的 · 还没锁定":`现有 · 截自提交 ${src.commit} · 还没锁定`):`截自测试 ${t.lock.test?.fp||""} · 已锁定`;
  return `<details class="draft" data-act="draft-fold" data-k="${esc(key)}" ${DRAFTS.has(key)?"open":""}><summary>${lab} · ${src.lines.length} 行 <span class="dst ${st==="草稿"?"d":st==="现有"?"x":"l"}">${st}</span></summary>${code({path:src.file,range:`L${src.start}–${src.start+src.lines.length-1}`,note,start:src.start,hl:src.highlight,lines:src.lines})}${st==="草稿"?'<p class="xs faint" style="margin-top:4px">不进代码库、不跑；实现轮照它先写正式测试、先红，审核时核对正式测试和草稿一致。</p>':""}</details>`;
}
/* ── 方案卡 / 验证卡 / 方案与验证卡 右栏 ── */
function railStage(c,o){
  const t=T(c.task), a=A(c.id), qs=questionsOf(c), ro=o.ro, k=c.kind;
  let lvTxt;
  if(k==="plan"&&t.levelFrom)lvTxt=`<div class="row wrap">${lvTag(t.levelFrom)}<span class="faint">→</span>${lvTag(t.level)}</div><p class="sm" style="margin-top:8px">立项（免）时按改动文件 <span class="mono">foreground.ts</span> 没命中大档规则 → 中；方案写明影响范围「切后台再回来」，重新匹配命中 <span class="mono">src/fhls/background*</span> → 大。原本的方案与验证卡因此拆成这张方案卡 + 之后的验证卡。</p>`;
  else if(t.level==="S")lvTxt=`<div class="row wrap">${lvTag("S")}<span class="sm muted">改动在 <span class="mono">src/ui/settings/**</span>，命中规则 <span class="mono">src/ui/**</span>：只看验证图解</span></div>`;
  else if(t.level==="L")lvTxt=`<div class="row wrap">${lvTag("L")}<span class="sm muted">规则 <span class="mono">${esc(t.rules.join(" + "))}</span>：方案、验证分开确认</span></div>`;
  else lvTxt=`<div class="row wrap">${lvTag(t.level)}<span class="sm muted">${t.rules.length?`规则 <span class="mono">${esc(t.rules.join(" + "))}</span>`:"没有规则命中，默认中档"}：方案与验证合成一张卡</span></div>`;
  let out=`<div class="rc"><div class="rc-h">档位</div>${lvTxt}</div>`;
  if(c.recheck)out+=`<div class="rc"><div class="rc-h">为什么回来 ${chgTag(c.recheck)}</div><p>${esc(c.why)}</p></div>`;
  if(ro){
    const ds=t.decisions||[];
    out+=decideBox("当时的回答",t.lock.plan?`${esc(t.lock.plan.d)} 锁定`:"",ds.length?ds.map(d=>`<div class="q"><div class="qt">${esc(d.q)}</div><div class="sm"><b>${esc(d.a)}</b> <span class="faint">· ${esc(d.who)} · ${esc(d.when)}</span></div></div>`).join(""):`<p class="sm muted">${stageCardOf(t.id)?`还没确认：<a href="#/inbox/${stageCardOf(t.id).id}">去卡片回答</a>`:"还没有拍板记录。"}</p>`,true);
  } else {
    let inner;
    const first=qs.findIndex(x=>x.attr?!a.attr:a[x.id]==null);
    if(!qs.length)inner=`<p class="sm">${c.recheck==="test"?"测试指纹变了，方案没变；没有新问题。重看改过 / 新增的检查项就能重新确认。":"这次没有要你回答的问题。看完验证图解觉得够了就确认。"}</p>`;
    else inner=qs.map((q,i)=>{
      if(q.attr)return `<div class="q ${first===i?"cur":""}"><div class="qt"><span class="qn">${i+1}.</span>${esc(q.t)}</div>${attrOpts(c,t.attrSug)}<details class="fold" ${a.chainOpen?"open":""} data-act="chain-fold" data-cid="${c.id}"><summary>溯源链</summary><div style="margin-top:8px">${chainHTML(t.chain,true)}</div></details></div>`;
      return qBlock(c,q,i,first===i)}).join("");
    if(c.recheck==="plan")inner+=`<details class="fold"><summary>1–${(t.questions||[]).length} 题沿用上次回答（可改）</summary><div class="stack s8" style="margin-top:8px">${(t.decisions||[]).map(d=>`<div class="sm">${esc(d.q)} → <b>${esc(d.a)}</b></div>`).join("")}</div></details>`;
    inner+=reqChangeBox(c);
    out+=decideBox(qs.length?`${qs.length} 个${c.recheck?"新":""}问题`:"这次没有要你回答的问题",qs.length?`<kbd>1</kbd>–<kbd>${Math.min(3,Math.max(...qs.map(q=>q.attr?4:q.o.length)))}</kbd> 选 · 建议不预选`:"",inner);
  }
  /* 验证清单 */
  if((k==="verify"||k==="pv")&&EXPLAIN[t.id]){
    let rows=verifyList(t);
    let extra="";
    if(c.recheck==="test"){rows=c.changes.map(x=>Object.assign({},x));extra=`<details class="fold" style="margin-top:8px"><summary>${c.unchanged.join(" ")} 未变</summary><div class="stack s8" style="margin-top:8px">${verifyList(t).filter(x=>c.unchanged.includes(x.id)).map(x=>`<div class="sm"><span class="mono">${x.id}</span> ${esc(x.name)}</div>`).join("")}</div></details>`}
    const cv=coverage(t,verifyList(t)), fb=(t.feedback||[]).map(f=>f.c);
    out+=`<div class="rc"><div class="rc-h">验证清单 · ${c.recheck==="test"?verifyList(t).length+1:rows.length} 条 <small>点名称 → 左侧定位</small></div><div class="clist" data-task="${t.id}">${rows.map(r=>`<div class="ci" data-cid="${r.id}"><span class="id">${r.id}</span><span><button class="nm" data-act="focus-check" data-task="${t.id}" data-c="${r.id}">${esc(r.name)}</button>${r.mark?`<span class="mk"><span class="chg">${esc(r.mark)}</span></span>`:""}</span>${ro?"<span></span>":`<button class="btn sm ${fb.includes(r.id)?"done":"ghost"}" data-act="dunno" data-task="${t.id}" data-c="${r.id}" data-n="${esc(r.name)}" ${fb.includes(r.id)?"disabled":""}>${fb.includes(r.id)?"已反馈":"看不懂"}</button>`}<span class="sub">${esc(r.sub)} ${cv.tagged.has(r.id)?RTAG:""}</span>${draftFold(t,r)}</div>`).join("")}</div>${extra}${c.recheck==="test"?"":covLine(t,verifyList(t))}</div>`;
  }
  /* 锁定预览 */
  let lk="";
  const LK=(k2,v,pend)=>`<div class="l ${pend?"pend":""}"><span class="k">${k2}</span><span>${v}</span></div>`;
  if(ro){lk=lockLines(t)}
  else if(c.recheck==="plan")lk=LK("方案",`确认后锁定 <b>${esc(c.to)}</b>`)+LK("验证设计",`<b>${esc(t.design.ver)}</b> 不变`)+LK("测试",`<span class="mono">${esc(t.lock.test?.fp||"—")}</span> 不变`,1);
  else if(c.recheck==="test")lk=LK("方案",`<b>${esc(t.plan.ver)}</b> 已确认 · 未变`,1)+LK("验证设计",`确认后锁定 <b>v3</b>`)+LK("测试",`<span class="mono">${esc(c.toFp)}</span>（改动后的测试）`);
  else if(k==="pv")lk=LK("方案",`确认后锁定 <b>${esc(t.plan.ver)}</b>`)+LK("验证设计",`确认后锁定 <b>${esc(t.design.ver)}</b>`)+LK("测试","等实现轮第一次红在判断条件上时锁定",1);
  else if(k==="plan")lk=LK("方案",`确认后锁定 <b>${esc(t.plan.ver)}</b>`)+LK("验证设计","确认方案后智能体出，再给你一张验证卡",1)+LK("测试","等实现轮第一次红在判断条件上时锁定",1);
  else if(k==="verify")lk=(t.level==="L"?LK("方案",`<b>${esc(t.lock.plan?.v||t.plan.ver)}</b> · ${esc(t.lock.plan?.d||"")} 已锁定`):"")+LK("验证设计",`确认后锁定 <b>${esc(t.design.ver)}</b>`)+LK("测试","在实现轮第一次红在判断条件上时锁定；之后改测试会回到这里",1);
  let reg="";
  if(t.regress&&t.regress.case&&!c.recheck&&k==="plan"){
    const on=a.regress??t.regress.on;
    reg=`<label class="chk" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line)"><input type="checkbox" data-act="regress" data-cid="${c.id}" ${on?"checked":""} ${ro?"disabled":""}><span>修好后，复现场景作为回归场景挂到 <span class="mono">${esc(t.regress.path)}</span></span></label><div style="margin:8px 0 0 22px">${scnRaw("B-17 切后台 20 秒回来","iPhone",!on)}</div>`;
  }
  if(t.regress&&t.regress.case&&k==="verify"&&t.level==="L")reg=`<p class="xs faint" style="margin-top:8px">复现场景 C1 修好后挂到 <span class="mono">${esc(t.regress.path)}</span>（方案卡已勾）</p>`;
  out+=`<div class="rc"><div class="rc-h">${ro?"锁定":"确认后锁定"}</div><div class="locks">${lk}</div>${reg}</div>`;
  return out;
}
function lockLines(t){
  const LK=(k2,v,pend)=>`<div class="l ${pend?"pend":""}"><span class="k">${k2}</span><span>${v}</span></div>`;
  const lk=t.lock||{}, sc=stageCardOf(t.id), lxPend=sc&&sc.kind==="lx";
  const pre=lxPend?"立项后出":t.observing?"观测中 · 复现后出":null;
  let s="";
  if(hasPlanGate(t))s+=lk.plan?LK("方案",`<b>${esc(lk.plan.v)}</b> · ${esc(lk.plan.d)} 锁定`):LK("方案",pre||(sc&&(sc.kind==="plan"||sc.kind==="pv")?"等你确认方案":"还没出"),1);
  else s+=LK("方案",t.level==="S"?"小档不出方案":"免",1);
  if(hasVerifyGate(t))s+=lk.design?LK("验证设计",`<b>${esc(lk.design.v)}</b> · ${esc(lk.design.d)} 确认`):LK("验证设计",pre||(t.level==="L"&&!t.designReady?"确认方案后出":sc&&(sc.kind==="verify"||sc.kind==="pv")?"等你确认验证设计":"还没出"),1);
  else s+=LK("验证设计","免",1);
  s+=lk.test?LK("测试",`<span class="mono"><b>${esc(lk.test.fp)}</b></span> · ${esc(lk.test.d)} 首次红在判断条件上时锁定`):LK("测试",pre||"等实现轮第一次红",1);
  return s;
}
function scnRaw(name,plat,off){return `<span class="scn ${off?"pend":""}" style="${off?"text-decoration:line-through":""}">↺ ${esc(name)} <small>${esc(plat)}</small></span>`}
function mainLabel(c){
  const a=A(c.id);
  if(c.kind==="lx")return a.do==="shelf"?"先放着":a.do==="no"?"不做":"立项";
  if(a.reqChange)return "提交要改";
  if(c.recheck)return "重新确认";
  return c.kind==="plan"?"确认方案":c.kind==="verify"?"确认验证设计":c.kind==="pv"?"确认方案与验证":c.kind==="attr"?"确认归因":c.kind==="appr"?(a.appr==="reject"?"驳回":"批准"):(a.byp==="known"?"标记已知":"补登记");
}
function actionBar(c,o={}){
  const a=A(c.id), dis=o.preview?"disabled":"";
  let left="",sec="",hint=a.hint?`<div class="hintline" role="alert">${esc(a.hint)}</div>`:"";
  const p=progressOf(c);
  if(p.total)left=`<span class="prog">已答 ${p.done} / ${p.total}<span class="pb"><i style="width:${p.done*100/p.total}%"></i></span></span>`;
  else if(c.kind==="attr"&&!a.attr)left=`<span class="prog">归哪一类 · 未选</span>`;
  else if(c.kind==="appr"&&!a.appr)left=`<span class="prog">批准 / 驳回 · 未选</span>`;
  else if(c.kind==="bypass"&&!a.byp)left=`<span class="prog">怎么处理 · 未选</span>`;
  if(["plan","verify","pv"].includes(c.kind))sec=`<button class="btn" data-act="req-change" data-cid="${c.id}" ${dis}>${a.reqChange?"取消要改":"要改"}</button>`;
  const main=`<button class="btn human" data-act="${c.kind==="lx"?"confirm-lx":a.reqChange?"submit-change":"confirm-"+(STAGE_KINDS.includes(c.kind)?"stage":c.kind)}" data-cid="${c.id}" data-submit ${dis}>${esc(mainLabel(c))} <kbd>⌘↵</kbd></button>`;
  return `<div class="abar"><div class="btns">${left}<span class="sp"></span>${sec}${main}</div>${hint}<div class="offhint hintline">服务连不上，暂时不能提交</div></div>`;
}
/* ── 归因卡 ── */
function attrMain(c){
  const t=T(c.task), e=S.escapes.find(x=>x.bug===c.task)||{};
  const cause=t.cause||{text:e.cause};
  const chain=t.chain||e.chain||[];
  const ev=cause.code?`<details class="fold" style="margin-top:12px" open><summary>看证据 <span class="faint xs">根因代码 + 日志</span></summary><div class="stack s8" style="margin-top:8px">${code(Object.assign({gitlab:"#"},cause.code))}${cause.log?code({title:cause.log.title,tier:cause.log.tier,lines:cause.log.lines,out:true}):""}</div></details>`:"";
  return `<div class="card pad"><div class="sec-h"><h3>根因</h3><small>智能体查到的</small></div><p>${esc(cause.text||"—")}</p>${ev}</div>
  <div class="card pad"><div class="sec-h"><h3>溯源链</h3><small>根因代码 → 提交 → 合入请求 → issue → 任务 → 当时的检查项；虚线 = 缺口所在</small></div>${chainHTML(chain)}</div>
  <div class="card pad"><div class="sec-h"><h3>四类各会怎样</h3><small>只有前两类会改标准</small></div><div class="kv">${["kept","missed","orig","ext"].map(k=>`<dt>${ATTR[k]}</dt><dd>${esc(ATTR_DO[k])}${k==="missed"&&t.suggest?`：${esc(t.suggest.what)}`:""}</dd>`).join("")}</div></div>`;
}
function railAttr(c){
  const t=T(c.task), a=A(c.id), sug=t.attrSug;
  const reg=t.regress;
  let regHTML="";
  if(reg){const on=a.regress??reg.on;
    regHTML=`<label class="chk" style="padding-top:12px;border-top:1px dashed var(--line-2)"><input type="checkbox" data-act="regress" data-cid="${c.id}" ${on?"checked":""}><span>把复现场景 ${scnRaw("B-14 回直播延迟不为负","iPhone",!on)} 作为回归场景，随规则变更审批卡一起挂到 <span class="mono">${esc(reg.path)}</span></span></label>`}
  const will=!a.attr?'<p class="sm faint">选一类后，这里写清会发生什么。</p>':`<ol class="sm muted" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">${(a.attr==="kept"?[`待确认多一张审批卡 · 改标准：新判据「${a.crit??t.criteria??""}」`]:a.attr==="missed"?[`待确认多一张审批卡 · 规则变更（${t.suggest?t.suggest.what:"规则建议"}${reg&&(a.regress??reg.on)&&!t.suggest?.scen?.length?" + 回归场景":""}，批准后一起生效）；规则页建议区只读列出`]:["只入档，不改标准"]).concat([`${c.task} 档案记归因；统计归因维度「${ATTR[a.attr]}」+1`]).map(x=>`<li>${esc(x)}</li>`).join("")}</ol>`;
  return decideBox("归哪一类？","建议不预选",attrOpts(c,sug)+regHTML)+`<div class="rc"><div class="rc-h">确认后会发生</div>${will}</div>`;
}
/* ── 审批卡 ── */
function apprMain(c){
  const calc=c.calc?`<div class="row wrap sm" style="margin-top:12px"><span class="muted">当前提交 <span class="mono">${c.calc.commit}</span></span>按改后判据 ${stTag(c.calc.after[0],null,c.calc.after[1])}<span class="faint">·</span>按现判据 ${stTag(c.calc.before[0],null,c.calc.before[1])}</div>`:"";
  const what=c.sub==="waiver"?`<div class="kv" style="margin-top:12px"><dt>豁免哪条</dt><dd>${esc(c.before.d)}</dd><dt>哪道关口</dt><dd>${esc(c.gate)}（只作用于这道关口）</dd><dt>到哪个版本为止</dt><dd>5.2.8</dd></div>`:"";
  const big=c.sub==="rule"?"font-size:15px":"font-size:20px";
  return `<div class="card pad16 sm muted">提出：${esc(c.by)}${c.sub==="standard"?" · 影响版本 <b style=\"color:var(--fg)\">5.2.8</b> · 驳回则 C1 仍未通过、合入前继续受阻":c.sub==="waiver"?" · 影响版本 5.2.8":""}</div>
  <div class="card pad"><div class="sec-h"><h3>改什么</h3><small>${c.sub==="waiver"?"豁免":"改前 / 改后"}</small></div>
    <div class="cmpbox" style="padding:0;border:0;background:none"><div class="side-b"><small>改前</small><b style="${big}">${esc(c.before.v)}</b><div class="muted sm">${esc(c.before.d)}</div></div><div class="side-b after" style="border-color:var(--fg);background:var(--surface);border-width:1.5px"><small>改后</small><b style="${big}">${esc(c.after.v)}</b><div class="muted sm">${esc(c.after.d)}</div></div></div>${calc}${what}</div>
  <div class="apgrid"><div class="card pad"><div class="sec-h"><h3>理由</h3></div><p>${esc(c.why)}</p>${c.rawLink?`<p style="margin-top:8px"><a href="${c.rawLink}">看第 2 次的原始记录 →</a></p>`:""}</div>
  <div class="card pad"><div class="sec-h"><h3>影响</h3></div><p>${esc(c.impact)}</p></div></div>`;
}
function railAppr(c){
  const a=A(c.id);
  const okD=c.sub==="waiver"?"5.2.8 发版关口不再要求这一条":c.sub==="rule"?"规则立即生效，留历史「审批通过 · 来源」":`${c.check} 判据改为 ${c.after.v.replace(/ /g,"")}，影响 5.2.8`;
  const inner=`<div class="opts">${optBtn(c.id,"appr",0,{t:"批准",d:okD},a.appr==="approve","appr")}${optBtn(c.id,"appr",1,{t:"驳回",d:"选中后就地写理由，理由回传提出方"},a.appr==="reject","appr")}</div>
  ${a.appr==="reject"?`<div class="inplace"><label for="rj-${c.id}">驳回理由（必填）</label><textarea id="rj-${c.id}" class="ta ${a.errReason?"err":""}" data-act="reason" data-cid="${c.id}" rows="3" placeholder="${c.sub==="standard"?"例如：设备掉线应记「环境异常」重跑，不该放宽判据":"写一句为什么不批"}">${esc(a.reason||"")}</textarea></div>`:""}`;
  return decideBox(c.sub==="waiver"?"批准这条豁免？":c.sub==="rule"?"批准这次规则变更？":"批准这次改标准？","",inner);
}
/* ── 绕过卡 ── */
function bypassMain(c){
  const b=S.bypasses.find(x=>x.mr===c.mr);
  return `<div class="card pad"><div class="sec-h"><h3>发生了什么</h3><small>GIX 每天同步 GitLab 时核对发现：最终提交没有合入技能写的 GIX 状态</small></div>
  <div class="kv"><dt>谁合的</dt><dd>GitLab 账号 <b>${esc(b.who)}</b> · ${esc(b.when)} 合入 main</dd><dt>改了哪些路径</dt><dd class="mono">${b.paths.map(esc).join(" · ")}</dd><dt>命中规则</dt><dd><span class="mono">${esc(b.rule)}</span> · ${lvTag("S")}</dd><dt>按规则本该跑</dt><dd class="row wrap">${b.should.map(catTag).join("")}<span class="faint sm">现在都没有记录</span></dd><dt>最终提交</dt><dd class="mono">${esc(b.commit)}</dd></div></div>
  <div class="card pad"><div class="sec-h"><h3>改动文件</h3><small>最终提交 ${esc(b.commit)} · ${b.files.length} 个文件</small></div><div class="tw"><table class="tbl"><tbody>${b.files.map(f=>`<tr><td class="mono sm">${esc(f.p)}</td><td class="r mono sm" style="white-space:nowrap"><span style="color:var(--ok)">+${f.a}</span> <span style="color:var(--danger)">−${f.d}</span></td><td class="sm muted">${esc(f.s)}</td></tr>`).join("")}</tbody></table></div></div>
  <div class="card pad"><div class="sec-h"><h3>可能该关联的任务</h3><small>按改动路径和时间推测；选了会填进右栏「补登记 · 关联到」</small></div><div class="stack s8">${b.cands.map(x=>{const t=T(x.id);const on=A(c.id).task===x.id&&A(c.id).byp==="reg";return `<div class="row" style="padding:8px 12px;border:1px solid ${on?"var(--human)":"var(--line)"};border-radius:8px">${tyTag(t.type)}<span class="tid">${x.id}</span><span class="grow"><b class="sm">${esc(t.title)}</b><div class="xs muted">${esc(x.why)}</div></span><button class="btn sm ${on?"done":""}" data-act="byp-pick" data-cid="${c.id}" data-task="${x.id}" ${on?"disabled":""}>${on?"已选":"关联这个"}</button></div>`}).join("")}</div></div>
  <div class="card pad"><div class="sec-h"><h3>补登记会做什么</h3></div><p>关联（或新建）一个任务 → 对最终提交 <span class="mono">${esc(b.commit)}</span> 补跑必需检查 → 关口状态变「补登记 · 待验证」。<b>不改变绕过记录</b>：统计「绕过次数」照算。</p></div>`;
}
function railBypass(c){
  const a=A(c.id);
  const link=a.link||"exist";
  const regF=`<div class="inplace"><label>关联到</label><div class="seg">${[["exist","已有任务"],["feature","新建需求"],["bug","新建缺陷"]].map(([k,l])=>`<button class="${link===k?"on":""}" data-act="byp-link" data-cid="${c.id}" data-k="${k}">${l}</button>`).join("")}</div>
    ${link==="exist"?`<select class="sel ${a.errTask?"err":""}" data-act="byp-task" data-cid="${c.id}" style="width:100%" aria-label="选要关联的任务"><option value="">选一个任务…</option>${curTasks().filter(t=>!t.done).map(t=>`<option value="${t.id}" ${a.task===t.id?"selected":""}>${t.id} ${esc(t.title)}</option>`).join("")}</select>`:`<span class="tip">会新建一个${link==="bug"?"缺陷":"需求"}「!299 调整播放器默认音量」，阶段直接到「审核验证」。</span>`}
    <label for="bn-${c.id}">一句说明</label><input id="bn-${c.id}" class="inp" data-act="byp-note" data-cid="${c.id}" value="${esc(a.note||"")}" placeholder="紧急改默认音量，补个登记"></div>`;
  const inner=`<div class="opts">${optBtn(c.id,"byp",0,{t:"补登记",d:"补跑单测 + 人工看"},a.byp==="reg","byp")}${a.byp==="reg"?regF:""}${optBtn(c.id,"byp",1,{t:"标记已知",d:"不补跑；选中后就地写理由"},a.byp==="known","byp")}</div>
  ${a.byp==="known"?`<div class="inplace"><label for="kn-${c.id}">理由（必填）</label><textarea id="kn-${c.id}" class="ta ${a.errReason?"err":""}" data-act="reason" data-cid="${c.id}" rows="3" placeholder="例如：默认音量只是文案常量，已人工看过">${esc(a.reason||"")}</textarea></div>`:""}`;
  return decideBox("怎么处理？","",inner)+`<div class="rc"><div class="rc-h">绕过记录</div><p>两种处理都不改变绕过记录，统计「绕过次数」照算；处理后这张卡留只读页。</p></div>`;
}
/* ── 已处理只读页 ── */
function handledDetail(h){
  const t=h.task&&T(h.task);
  return `<div class="dpad"><a class="backlink btn sm ghost" href="#/inbox">← 待确认</a><div class="chead">${ktTag(h.label)}${t?tyTag(t.type):h.kind==="bypass"?'<span class="ty gen">合入请求</span>':""}<h2>${esc(h.title)}</h2>${t&&t.cur!==false?`<a class="sp" href="#/tasks/${t.id}/archive">打开任务档案 ↗</a>`:""}</div></div>
  <div class="handled" style="margin-top:16px">${stTag("ok",null,"已处理")}<span>${esc(h.who)} · ${esc(h.when)} · <b>${esc(h.verdict)}</b></span><span class="sp faint xs">只读 · 同一地址</span></div>
  <div style="padding:16px 24px;max-width:960px"><div class="card pad"><div class="sec-h"><h3>当时的回答</h3></div><dl class="kv">${h.detail.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></div></div>`;
}
/* ── 状态示意卡（改动后再确认；不计入队列；设置 → 演示可真的触发） ── */
const DEMO_CARDS={
  "card-r41-v4":()=>({id:"card-r41-v4",kind:"pv",task:"R-41",recheck:"plan",from:"v3",to:"v4",wait:0,block:true,
    why:"方案从 v3 改到 v4（实现时发现省流模式会被自动升档绕过）。上次的回答已带入，只需看改动、回答新问题。期间合入前关口「受阻 · 等重新确认」。",
    diff:{before:["网速恢复稳住 10 秒就升回","任何时候都升回高清"],after:["网速恢复稳住 10 秒就升回","省流模式下不升回高清"],note:"影响拍板问题：1–3 不受影响；新增问题 4"},
    newQ:[{id:"q4",n:4,t:"省流模式下要不要升回高清？",o:[{t:"不升",d:"尊重用户的省流设置",rec:1},{t:"照样升",d:"画质优先"}]}]}),
  "card-r41-t2":()=>({id:"card-r41-t2",kind:"verify",task:"R-41",recheck:"test",fromFp:"a91f3c",toFp:"b02d77",wait:0,block:true,
    why:"测试在锁定后改了（a91f3c → b02d77）。方案没变，只需重看验证图解；没有新问题。",
    diff:{before:["C3 手动选过不动：只测了选高清"],after:["C3 改成高清、标清各测一遍","新增 C5 选回「自动」后恢复自动切档"],note:"验证清单只展开改过 / 新增的条目"},
    changes:[{id:"C3",mark:"改过",name:"手动选过不动",sub:"单测 · 独立 · 护栏（改前改后都要绿）"},{id:"C5",mark:"新增",name:"选回自动后恢复自动切档",sub:"单测 · 独立 · 要改前红"}],unchanged:["C1","C2","C4"]}),
};
