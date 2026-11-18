/* ════════════ 等你（Z2：五种事，按「谁在等」排） ════════════ */
const WF={f:"all"};               /* 筛选 */
const AN={};                       /* 各卡的已选答案（未提交） */
let QOPEN=false;                   /* 窄屏队列浮层 */
const KLAB={"ask-stop":"发问 · 停着等你","ask-go":"发问 · 先按建议做",review:"合入审阅",intake:"立项",rule:"审批 · 规则变更",waiver:"审批 · 发版豁免",bypass:"绕过"};
const railMode=()=>window.innerWidth<1600&&!isMobile();
const waitShort=x=>x.kind==="bypass"?"昨天":x.waited>=1440?Math.round(x.waited/1440)+" 天":x.waited>=60?Math.floor(x.waited/60)+" 时":x.waited+" 分";
function qiHTML(x,sel){
  const head=x.t?`${esc(x.t.ref)} ${esc(x.t.title)}`:x.kind==="intake"?`${esc(x.p.lead)} ${esc(x.p.title)}`:esc(x.p.title);
  const ty=x.t?tyTag(x.t.type):x.kind==="intake"?tyTag(x.p.type):x.kind==="bypass"?'<span class="ty gen">合入请求</span>':x.kind==="waiver"?'<span class="ty gen">发版</span>':'<span class="ty gen">规则</span>';
  const w=x.kind==="bypass"?x.p.waitedTxt:"已等 "+waitTxt(x.waited);
  return `<a class="qi ${sel?"on":""} ${x.kind==="ask-stop"?"stop":""}" href="${x.href}" data-qid="${x.id}"><div class="tags"><span class="kt">${esc(x.lab)}</span>${ty}${x.re?'<span class="st miss">↻ 重新判定中</span>':""}</div><b>${head}</b><p class="one2">${esc(x.one)}</p><div class="meta"><span>${esc(w)}</span></div>${x.kind==="ask-stop"?`<div class="waitbar">智能体在等 · ${waitTxt(x.waited)}</div>`:""}</a>`;
}
function queueHTML(sel){
  const q=queue(), c=qcounts(), f=WF.f;
  const list=q.filter(x=>f==="all"||x.f===f);
  const chips=[["all","全部",c.all],["review","合入审阅",c.review],["ask","发问",c.ask],["intake","立项",c.intake],["policy","审批与绕过",c.policy]];
  return `<div class="queue-h"><h1>等你 <span class="count">${c.all}</span></h1><p class="concl-line">${c.all} 件事等你 · 按「谁在等」排</p><div class="fchips">${chips.map(([k,l,n])=>`<button class="${f===k?"on":""}" data-act="wf" data-f="${k}">${l} <b>${n}</b></button>`).join("")}</div></div>
    <div class="qlist" id="qlist">${list.map(x=>qiHTML(x,x.id===sel)).join("")||'<p class="muted sm pad">这一类没有要你出手的事</p>'}</div>
    <div class="qfoot"><kbd>J</kbd>/<kbd>K</kbd> 上下切 · <kbd>⌘↵</kbd> 提交当前卡（不触发合入）</div>`;
}
function railHTML(sel){
  const q=queue();
  return `<button class="rail-t" data-act="qopen" title="展开队列">≡<span class="count">${q.length}</span></button>${q.map(x=>{const ch={"ask-stop":"问","ask-go":"问",review:"审",intake:"项",self:"建",rule:"批",waiver:"批",bypass:"绕"}[x.kind];return `<a class="ri ${x.id===sel?"on":""} ${x.kind==="ask-stop"?"stop":""}" href="${x.href}" title="${esc(x.lab)} · ${esc(x.t?x.t.ref+" "+x.t.title:x.p.title)}"><b>${ch}</b><small>${esc(x.t?x.t.ref.replace("media-platform","mp"):x.kind==="intake"?x.p.lead:x.kind==="bypass"?"!299":x.id.split("-")[1])}</small><i>${esc(waitShort(x))}</i></a>`}).join("")}`;
}
function emptyHTML(){
  const c=taskCounts();
  return `<div class="empty"><div class="big">✓</div><h2>没有要你出手的事 · ${c.moving} 个任务在推进</h2><p><a href="#/tasks?watch=1">需要留意 ${c.watch} →</a></p>
    ${S.handled.length?`<div class="recent"><h3>最近处理的</h3>${S.handled.slice(0,3).map(h=>`<div class="row sm"><span class="kt">${esc(h.lab)}</span><span class="grow">${esc(h.text)}</span><span class="faint xs">${esc(h.at)}</span></div>`).join("")}</div>`:""}</div>`;
}
function waitingPage(sel,content){
  const rail=railMode();
  const ov=rail&&QOPEN;
  return `<div class="wt ${rail?"rail":""} ${ov?"ovl":""} ${sel?"has-sel":""}"><aside class="queue" id="queue">${rail&&!ov?railHTML(sel):queueHTML(sel)}</aside><section class="wc" id="wc">${content}</section></div>`;
}
function renderWaiting(){
  const id=CUR.parts[1];
  if(CUR.qs.get("f"))WF.f=CUR.qs.get("f");
  const q=queue();
  if(!id){
    if(!q.length)return waitingPage(null,emptyHTML());
    if(isMobile())return `<div class="wt mob">${queueHTML(null)}</div>`;
    if(railMode())return `<div class="page wov"><div class="queue">${queueHTML(null)}</div></div>`;
    const first=q.find(x=>WF.f==="all"||x.f===WF.f)||q[0];
    setTimeout(()=>go(first.href,true),0);return waitingPage(first.id,"");
  }
  const x=q.find(i=>i.id===id);
  if(!x){const done=S.polDone[id]||(id.startsWith("ask-")&&S.answers[id.slice(4)]);return waitingPage(null,`<div class="page"><div class="empty"><div class="big done">✓</div><h2>${done?"这件事已经处理了":"等你里没有这件事"}</h2><p><a href="#/waiting">回等你</a></p></div></div>`)}
  let html="";
  if(x.f==="ask")html=askCard(x);
  else if(x.kind==="intake")html=intakeCard(x);
  else if(x.kind==="self")html=selfCard(x);
  else if(x.kind==="bypass")html=bypassCard(x);
  else html=approvalCard(x);
  return waitingPage(x.id,html);
}
function cardHead(x,title,meta,link){
  return `<div class="cardhead">${isMobile()?'<a class="btn sm" href="#/waiting">'+ICON.back+' 等你</a>':""}<span class="kt">${esc(x.lab)}</span>${title}<span class="muted sm">${meta}</span>${link||""}</div>`;
}
function abar(x,left,btns){return `<div class="abar">${left?`<span class="prog">${left}</span>`:""}<span class="sp"></span>${btns}</div>`}
function hintLine(id){const h=AN[id]&&AN[id].hint;return h?`<p class="hintline errtxt">${esc(h)}</p>`:""}

/* ── 发问卡三块（gix#10008 发问卡模板）：背景 → 选项对比（选项 / 业务上会看到什么 / 以后改的代价）→ 能否回退。
   建议项只标「建议」不预选；旧卡没有 effect / change_cost / reversible 时只显示背景，选项照旧在右侧。 ── */
function askBlocks(a){
  const L="ABCDEFGH", opts=a.opts||[];
  const bg=`<div class="card pad"><h3>背景</h3><p>${esc(a.bg||"—")}</p><p class="why"><b>它为什么问你：</b>${esc(a.why||"—")}</p></div>`;
  const hasCmp=opts.some(o=>o.effect||o.cost);
  const rec=opts.find(o=>o.rec);
  const cmp=hasCmp?`<div class="card pad"><h3>选项对比</h3><div style="overflow-x:auto"><table class="tbl askcmp"><thead><tr><th>选项</th><th>业务上会看到什么</th><th>以后改的代价</th></tr></thead><tbody>${opts.map((o,i)=>`<tr><td><b>${L[i]} ${esc(o.t)}</b>${o.rec?' <span class="tg rec">建议</span>':""}</td><td>${esc(o.effect||"—")}</td><td>${esc(o.cost||"—")}</td></tr>`).join("")}</tbody></table></div>${rec&&rec.after?`<p class="xs faint" style="margin-top:8px">${esc(rec.after)}（建议不替你选）</p>`:""}</div>`:"";
  const r=a.rev;
  const rev=r?`<div class="card pad"><h3>能否回退</h3><p><b>${r.can?"能回退":"回退不了"}</b>${r.can?"：选了以后还能改":"：选了以后难改，请慎重"}</p>${r.done_so_far?`<p class="why"><b>已经做到哪：</b>${esc(r.done_so_far)}</p>`:""}${r.rework_if_switch?`<p class="why"><b>换选项要返工多少：</b>${esc(r.rework_if_switch)}</p>`:""}</div>`:"";
  return bg+cmp+rev;
}

/* ── 发问卡（Z4） ── */
function askCard(x){
  const a=x.a,t=x.t,st=AN[x.id]||(AN[x.id]={});
  const bar=a.mode==="stop"?`<div class="acstat stop">◷ 智能体停着等你 · 已等 ${waitTxt(a.waited)} <small>它在等这个回答才往下做</small></div>`:`<div class="acstat go">◷ 智能体先按建议 ${"ABC"[a.recIdx]} 在做 · 你可以改</div>`;
  const opts=a.opts.map((o,i)=>`<button class="opt ${st.o===i?"on":""}" data-act="opt" data-id="${x.id}" data-o="${i}" role="radio" aria-checked="${st.o===i}"><span class="rd"></span><span class="grow"><b>${"ABC"[i]} ${esc(o.t)}</b>${o.rec?' <span class="tg rec">建议</span>':""}<small>${esc(o.after)}</small></span></button>`).join("");
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">要你回答</span> ${esc(a.q)}</div><div class="opts" role="radiogroup">${opts}</div><label class="f" for="note-${x.id}">补充（可选）</label><textarea class="ta" id="note-${x.id}" data-act="ask-note" data-id="${x.id}" placeholder="${esc(a.ph)}">${esc(st.note||"")}</textarea></div>
    ${hintLine(x.id)}${abar(x,st.o==null?"未选":"已选 "+"ABC"[st.o],(a.mode==="go"?`<button class="btn" data-act="ask-agree" data-id="${x.id}" data-submit>同意建议</button>`:"")+`<button class="btn human" data-act="ask-submit" data-id="${x.id}" data-submit>回答 <kbd>⌘↵</kbd></button>`)}`;
  const main=`${askBlocks(a)}
    ${a.repro?`<div class="card pad"><h3>复现记录 <small class="faint">工具封存 · 本机冒烟报告 smoke-0420</small></h3><table class="tbl"><thead><tr><th>环境</th><th class="r">次数</th><th>结果</th></tr></thead><tbody>${a.repro.map(r=>`<tr><td>${esc(r[0])}</td><td class="r">${r[1]}</td><td>${esc(r[2])}</td></tr>`).join("")}</tbody></table></div>`:""}
    <p class="xs faint">GIX 不推送给智能体：回答后复制「继续做 ${esc(t.ref)}」交给它（推送放到二期）。</p>`;
  return `<div class="acard ${DRILL.on&&DRILL.step===3&&a.id==="520"?"drillhl":""}">${bar}${cardHead(x,`${tyTag(t.type)}<h2>${esc(t.ref)} ${esc(t.title)}</h2>`,`${esc(t.repo)} · 智能体现在：${esc(t.now)} · ${esc(t.ago)}`,`<a class="sp sm" href="#/tasks/${t.key}">打开任务审阅页 ↗</a>`)}
    <div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}" id="acside"><button class="sheet-h" data-act="sheet">${st.o==null?"未选":"已选 "+"ABC"[st.o]} · 回答 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function answerAsk(id,agree){
  const x=queue().find(i=>i.id===id); if(!x)return;
  const a=x.a,t=x.t,st=AN[id]||(AN[id]={});
  if(agree)st.o=a.recIdx??0;
  if(st.o==null){st.hint="先选一项";render();return}
  const o=a.opts[st.o], note=(st.note||"").trim();
  const changed=a.mode==="go"&&!o.rec;
  const next=nextAfter(id);
  const drill=DRILL.on&&a.id==="520";
  const ok=withUndo("已回答 · 智能体下次查看时会看到",()=>{
    S.answers[a.id]={o:st.o,note,at:"14:2x"};
    t.tl.push(N("11-16 14:20","ans",`你答：${o.t}`,"",{quote:o.t+(note?"。补充："+note:"")}));
    S.handled.unshift({lab:x.lab,text:`${t.ref} ${a.q} → ${o.t}`,at:"刚刚"});
  },changed?{line2:"智能体按建议做的部分可能要改",copy:`继续做 ${t.ref}：${o.alt||o.t}`}:{copy:`继续做 ${t.ref}`});
  if(ok){delete AN[id];if(drill)go("#/tasks/h5player-520",true);else if(next)go(next.href,true);else go("#/waiting",true);drillAfter()}
}
function nextAfter(id){const q=queue();const i=q.findIndex(x=>x.id===id);const rest=q.filter(x=>x.id!==id);return rest[i]||rest[0]||null}

/* ── 立项卡（Z5） ── */
function intakeCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={}), l=L(p.lead);
  const DO=[["go","立项","新建 issue，智能体开工"],["shelf","先放着","线索状态改为「先放着」"],["no","不做","必填理由，线索状态改为「不做」"]];
  const answered=(st.d?1:0)+(st.s!=null?1:0);
  const btn=st.d==="shelf"?"先放着":st.d==="no"?"不做":"立项";
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">做不做</span></div><div class="opts">${DO.map(([k,l2,s])=>`<button class="opt ${st.d===k?"on":""}" data-act="in-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l2}</b><small>${s}</small></span></button>`).join("")}</div>
      ${st.d==="no"?`<label class="f">不做的理由（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="in-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}
      <div class="dq"><span class="lbl hum">范围</span> 历史数据要不要回补？</div><div class="opts">${[["不回补","只对新数据生效",1],["回补近 30 天","多约半天工作量"]].map((o,i)=>`<button class="opt ${st.s===i?"on":""}" data-act="in-scope" data-id="${x.id}" data-v="${i}"><span class="rd"></span><span class="grow"><b>${o[0]}</b>${o[2]?' <span class="tg rec">建议</span>':""}<small>${o[1]}</small></span></button>`).join("")}</div>
      <div class="after"><b>确认后会发生</b><p>· 新建 issue（原型里为 #${S.nextIssue}），L-35 原文写进描述</p><p>· 线索 L-35 状态改为「已并入 #${S.nextIssue}」</p></div></div>
      ${hintLine(x.id)}${abar(x,`已答 ${answered} / 2`,`<button class="btn human" data-act="in-submit" data-id="${x.id}" data-submit>${btn} <kbd>⌘↵</kbd></button>`)}`;
  const main=`<div class="card pad"><h3>来自 1 条线索</h3><div class="leadq"><span class="srct">${esc(l.src)}</span><blockquote>${esc(l.q)}</blockquote><a class="xs" href="#/tasks/leads/${l.id}">${l.id} ↗</a><span class="when">${esc(l.at)} · ${esc(l.by)}</span></div></div>
    <div class="lxgrid"><div class="card pad"><h3>整合结论</h3><p><span class="lbl">合并</span> 1 条线索 → 1 个需求</p><p><span class="lbl">判为重复</span> 无</p></div>
    <div class="card pad"><h3>范围</h3><p><b>做：</b>埋点和看板统一从「点击播放」算首帧</p><p><b>不做：</b>历史数据回补</p></div>
    <div class="card pad"><h3>轻重缓急</h3><p><b>中</b> · 建议排 5.2.9</p><p class="muted sm">看板和埋点对不上；#521 的「3 秒内出画」也要按新口径看</p></div>
    <div class="card pad"><h3>issue 怎么处理</h3><p>确认后<b>新建 issue</b>（原型里为 #${S.nextIssue}）</p><h3 style="margin-top:12px">依赖</h3><p class="muted">无</p></div></div>`;
  return `<div class="acard">${cardHead(x,`${tyTag(p.type)}<h2>${esc(p.title)}</h2>`,`h5player · 来自 ${esc(p.lead)} · 已等 ${waitTxt(p.waited)}`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">做不做 · ${btn} <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitIntake(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={});
  if(!st.d){st.hint="先选「做不做」";render();return}
  if(st.d==="no"&&!(st.why||"").trim()){st.err=true;st.hint=null;render();setTimeout(()=>$("textarea[data-act=in-why]")?.focus(),30);return}
  const next=nextAfter(id), n=S.nextIssue, l=L(x.p.lead);
  const msg=st.d==="go"?`已立项 · 新建 issue #${n}`:st.d==="shelf"?"已先放着 L-35":"已标为不做 L-35";
  const ok=withUndo(msg,()=>{
    S.polDone[id]={d:st.d};
    S.handled.unshift({lab:"立项",text:`L-35 ${x.p.title} → ${st.d==="go"?"立项 #"+n:st.d==="shelf"?"先放着":"不做"}`,at:"刚刚"});
    if(st.d==="go"){
      S.tasks.push(hydrate({key:"h5player-"+n,repo:"h5player",num:n,type:"req",title:x.p.title,mr:null,commit:null,now:"等智能体领取",ago:"刚刚",cost:0,dur:"0 分",tok:"0 token",asked:0,rounds:"没有审核",rel:"5.2.9",x:null,rules:[],model:"—",checks:[],files:null,comments:[],
        tl:[N("11-16 14:20","stage","立项",`你确认「立项」，新建 issue #${n}${st.s===1?"；历史数据回补近 30 天":"；历史数据不回补"}`)],src:"立项（L-35）",links:"#521（拆出来源）"}));
      l.st="merged";l.to="h5player-"+n;S.nextIssue++;
    }else{l.st=st.d==="shelf"?"shelf":"no";if(st.d==="no")l.why=st.why.trim()}
  },st.d==="go"?{copy:`做 #${n}`}:{});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}

/* ── 审批卡（Z6：改规则 / 发版豁免 / 规则变更） ── */
function approvalCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={});
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">批不批</span></div><div class="opts">${[["approve","批准",p.kind==="waiver"?"5.2.8 豁免生效，阻塞 −1":"规则立即生效，之后的判定按新规则算"],["reject","驳回","必填理由，记到提出方任务的过程里"]].map(([k,l,s])=>`<button class="opt ${st.d===k?"on":""}" data-act="ap-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l}</b><small>${s}</small></span></button>`).join("")}</div>
     ${st.d==="reject"?`<label class="f">驳回理由（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="ap-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}</div>
     ${hintLine(x.id)}${abar(x,"",`<button class="btn human" data-act="ap-submit" data-id="${x.id}" data-submit>${st.d==="reject"?"驳回":"批准"} <kbd>⌘↵</kbd></button>`)}`;
  const chain=p.chain?`<details class="fold chain"><summary>溯源链（根因代码 → 提交 → 合入请求 → issue → 当时的检查项）</summary><div class="chainrow">${p.chain.map(c=>`<span class="cn ${c[2]?"gap":""}"><small>${esc(c[0])}</small>${c[0]==="根因代码"?`<a class="mono" href="#" data-act="code" data-ref="code:${esc(c[1])}">${esc(c[1])}</a>`:esc(c[1])}</span>`).join('<span class="carr">→</span>')}</div></details>`:"";
  const main=`<div class="card pad"><h3>改什么</h3><div class="ba"><div><small>改前</small><p>${esc(p.before)}</p></div><div class="to"><small>改后</small><p><b>${esc(p.after)}</b></p></div></div></div>
    <div class="card pad"><h3>为什么</h3>${p.attr?`<p>归因：<b>${esc(p.attr)}</b>——${esc(p.why)}</p>`:`<p>${esc(p.why)}</p>`}${chain}</div>
    <div class="card pad"><h3>影响</h3><p>${esc(p.impact)}</p></div><p class="sm muted">谁提的：${esc(p.who)}</p>`;
  return `<div class="acard">${cardHead(x,`<h2>${esc(p.title)}</h2>`,`已等 ${waitTxt(p.waited)}`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">批不批 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitApproval(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={}), p=x.p;
  if(!st.d){st.hint="先选「批准」或「驳回」";render();return}
  if(st.d==="reject"&&!(st.why||"").trim()){st.err=true;render();setTimeout(()=>$("textarea[data-act=ap-why]")?.focus(),30);return}
  const next=nextAfter(id); let extra={};
  const ok=withUndo(st.d==="approve"?`已批准：${p.title}`:`已驳回：${p.title}`,()=>{
    S.polDone[id]={d:st.d,why:st.why};
    S.handled.unshift({lab:x.lab,text:`${p.title} → ${st.d==="approve"?"批准":"驳回"}`,at:"刚刚"});
    if(st.d!=="approve")return;
    if(id==="ap-462"){S.rules.push({id:"r-render",repo:"h5player",path:"src/render/**",need:"↺#462 首帧 1 秒内出画",when:"合入前",risk:"",src:"审批通过 · 来自 #462 修复",hits:0});
      const t=T("h5player-512");t.rules=["src/render/**"];t.checks.unshift(C("C3","rule","miss",null,"还没跑",{name:"↺#462 首帧 1 秒内出画",kind:"回归场景",why:"规则新要求，还没跑"}));}
    if(id==="ap-470")S.rules.push({id:"r-switchlive",repo:"h5player",path:"src/player/switch/**",need:"iPhone 真机 · ↺#470 回直播延迟不为负",when:"合入前",risk:"",src:"审批通过 · 来自 #470 漏网归因",hits:3});
    if(id==="wv-496"){const w=S.rel["5.2.8"].waivers.find(w=>w.id==="wv-496");w.st="approved"}
  },id==="ap-462"&&st.d==="approve"?{line2:"#512 多了一项规则要求（↺#462）"}:{});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}

/* ── 绕过卡 ── */
function bypassCard(x){
  const p=x.p, st=AN[x.id]||(AN[x.id]={});
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">怎么处理</span></div><div class="opts">${[["reg","补登记","关联任务 + 一句说明，对最终提交补跑必需检查"],["known","标记已知","必填理由"]].map(([k,l,s])=>`<button class="opt ${st.d===k?"on":""}" data-act="by-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l}</b><small>${s}</small></span></button>`).join("")}</div>
    ${st.d==="reg"?`<label class="f">关联到</label><select class="sel" data-act="by-link" data-id="${x.id}">${["新建需求","新建缺陷"].concat(S.tasks.map(t=>t.ref+" "+t.title)).map(o=>`<option ${st.link===o?"selected":""}>${esc(o)}</option>`).join("")}</select><label class="f" style="margin-top:12px">一句说明</label><textarea class="ta" data-act="by-note" data-id="${x.id}">${esc(st.note||"")}</textarea>`:""}
    ${st.d==="known"?`<label class="f">理由（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="by-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}</div>
    ${hintLine(x.id)}${abar(x,"",`<button class="btn human" data-act="by-submit" data-id="${x.id}" data-submit>${st.d==="known"?"标记已知":"补登记"} <kbd>⌘↵</kbd></button>`)}`;
  const main=`<div class="card pad"><dl class="kv"><dt>合入请求</dt><dd>${ext("!299")} 调整播放器默认音量 ${gateTag({k:"bypass"},true)}</dd><dt>谁合的</dt><dd>${esc(p.who)} · ${esc(p.at)}</dd><dt>改了哪些路径</dt><dd class="mono">${p.paths.map(esc).join("<br>")}</dd><dt>命中的规则</dt><dd><span class="mono">${esc(p.rule)}</span> → 本该有${esc(p.need)}</dd><dt>门当时</dt><dd>${esc(p.gateThen)}</dd><dt>最终提交</dt><dd class="mono">${esc(p.commit)}</dd></dl></div>
    <p class="sm muted">GIX 每天核对 GitLab：已合入的合入请求在最终提交上没有门的通过记录就算绕过。不管怎么处理，绕过记录都保留，统计照算。</p>`;
  return `<div class="acard">${cardHead(x,`<span class="ty gen">合入请求</span><h2>${esc(p.title)}</h2>`,esc(p.waitedTxt),`<span class="sp">${ext("在 GitLab 打开")}</span>`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side ${UI.sheet?"open":""}"><button class="sheet-h" data-act="sheet">怎么处理 <small>${UI.sheet?"收起":"点开"}</small></button>${side}</aside></div></div>`;
}
function submitBypass(id){
  const x=queue().find(i=>i.id===id); if(!x)return; const st=AN[id]||(AN[id]={});
  if(!st.d){st.hint="先选「补登记」或「标记已知」";render();return}
  if(st.d==="known"&&!(st.why||"").trim()){st.err=true;render();return}
  const next=nextAfter(id);
  const ok=withUndo(st.d==="reg"?"已补登记 !299 · 待对最终提交补跑必需检查":"已标记已知 !299",()=>{S.polDone[id]={d:st.d};S.handled.unshift({lab:"绕过",text:`!299 → ${st.d==="reg"?"补登记":"标记已知"}`,at:"刚刚"})},st.d==="reg"?{copy:"在 !299 的最终提交 5e0a 上补跑自动测试"}:{});
  if(ok){delete AN[id];go(next?next.href:"#/waiting",true)}
}

/* ── 智能体自建（gix#10011，K-20 q1 = visible）：留着 / 不做 ── */
function selfCard(x){
  const t=x.t, m=t.selfMade||{}, st=AN[x.id]||(AN[x.id]={});
  const DO=[["keep","留着","让智能体接着做；标签保留，不再进等你"],["drop","不做","必填理由，任务改为「不做」（以后能改回进行中）"]];
  const btn={keep:"留着",drop:"不做"}[st.d]||"留着";
  const side=`<div class="decide"><div class="dq"><span class="lbl hum">留不留</span></div><div class="opts">${DO.map(([k,l,s2])=>`<button class="opt ${st.d===k?"on":""}" data-act="sm-do" data-id="${x.id}" data-v="${k}"><span class="rd"></span><span class="grow"><b>${l}</b><small>${s2}</small></span></button>`).join("")}</div>
    ${st.d==="drop"?`<label class="f">不做的理由（必填）</label><textarea class="ta ${st.err?"err":""}" data-act="sm-why" data-id="${x.id}">${esc(st.why||"")}</textarea>${st.err?'<span class="errtxt">写一句理由</span>':""}`:""}</div>
    ${hintLine(x.id)}${abar(x,st.d?"已选 "+btn:"未选",`<button class="btn human" data-act="sm-submit" data-id="${x.id}" data-submit>${btn} <kbd>⌘↵</kbd></button>`)}`;
  const main=`<div class="card pad"><h3>这是智能体自己建的任务</h3><p>${esc(t.ref)} ${esc(t.title)}</p><p class="why"><b>怎么建的：</b>${esc(m.via_label||"智能体建")}（${esc(m.by||"—")}）</p><p class="why">任务只由人发起：执行中发现的范围外小事，智能体应录线索、攒成一批再立项。这个任务你看一眼：值得做就留着，不值得就不做。</p><p><a class="golink" href="#/tasks/${t.key}">看任务 →</a></p></div>`;
  return `<div class="acard">${cardHead(x,`<span class="tg selfmade">智能体自建</span><h2>${esc(t.title)}</h2>`,`${esc(t.ref)} · 已等 ${x.waited} 分`)}<div class="ac-grid"><div class="ac-main stack">${main}</div><aside class="ac-side open">${side}</aside></div></div>`;
}
