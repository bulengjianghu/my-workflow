"use strict";
/* ════════════ 12-start-gate：开始门（P1，第 17 版 S1–S8、验收项 d） ════════════
   开始门卡（start）和立项卡（intake）共用一套确认组件：一句话 → 任务图（按将生效的条文画）→ 有出处的一组 → 确认区（推断，逐条 ✓ ✕、就地改写）
   → 智能体自己定的 → 方向题（四段 + 怎么验）→ 右栏：值不值得做、代价、决定 → 确认清单（列出随这次确认生效的全部条文）。
   确认后读服务端唯一一份开工约定 start_contract（#/contract/<任务>）：一句话、任务图、条文、方向、回看都从它读；要改先「撤销确认」（start_revoke）。
   挂载：11-live.js 只加了读卡（S.startCards）和「等你」队列两行；这里包一层 renderWaiting / pageHTML / crumbHTML，并接管有条文的立项卡。 */

const SG={};
const SG_PART={now:"现在",goal:"做完",out:"不做",done:"怎么算做到",how:"大致怎么做"};
const SG_ORDER=["now","goal","out","done","how"];
const SG_ORIGIN={you:"你确认过的",agent:"开工时智能体的理解，你没确认过",ai:"智能体自己定的 · 可推翻"}; // 来历（origin）：和原型 ORG、服务端一致；不是出处 source.kind
const SG_SRC={issue:"issue 原文",lead:"线索",code:"代码",rule:"规则",human:"人说的",inferred:"推断",agent:"智能体定的"};

function sgSt(c){
  if(!SG[c.code]){const pre=(c.start&&c.start.prefill)||{};SG[c.code]={rev:{},ans:Object.assign({},pre),ok:{},dec:null,why:"",sheet:null,srcOpen:false,hint:null,busy:false}}
  return SG[c.code];
}
const sgKind=it=>{const k=it.source&&it.source.kind;return k==="agent"?"agent":k==="inferred"?"inf":"src"};
const sgSrcTxt=s=>s?(SG_SRC[s.kind]||s.kind)+(s.ref?" · "+s.ref:""):"";
const sgRevOK=r=>r.mode==="del"||(r.mode==="rep"&&!!String(r.text||"").trim());
const sgRevs=st=>Object.keys(st.rev).map(id=>Object.assign({id},st.rev[id]));
function sgCounts(st){const rs=sgRevs(st);return {n:rs.length,bad:rs.filter(r=>!sgRevOK(r)).length}}
/* 将生效的条文：改过的用人写的，删掉的标 del（界面上各处都按这一份显示） */
function sgEff(c,st){
  return ((c.start&&c.start.items)||[]).map(it=>{const r=st.rev[it.id];
    if(r&&r.mode==="del")return Object.assign({},it,{del:true});
    if(r&&r.mode==="rep"&&String(r.text||"").trim())return Object.assign({},it,{text:r.text.trim(),was:it.text,mine:true});
    return it});
}
function sgDirItems(c,st){
  return (c.questions||[]).map(q=>{const o=(q.options||[]).find(x=>x.id===st.ans[q.id]);return o&&o.verify?{id:"dir:"+q.id,part:"done",text:o.verify,dir:o.label,source:{kind:"human",ref:"所选方向"}}:null}).filter(Boolean);
}
/* 一句话：方向选了且选项写了 line 就用它（确认后服务端同样替换） */
function sgLine(c,st){let l=(c.start&&c.start.line)||c.title;(c.questions||[]).forEach(q=>{const o=(q.options||[]).find(x=>x.id===st.ans[q.id]);if(o)l=o.line||`${l}（方向：${o.label}）`});return l}
const sgUnanswered=(c,st)=>(c.questions||[]).filter(q=>(q.options||[]).length&&!st.ans[q.id]);

/* ── 任务图：按条文画「现在 → 做完 → 怎么算做到」，不做的放底下；方向没定的画「? 等你定」 ── */
function sgDiagram(items,pendingQ){
  const live=items.filter(x=>!x.del);
  const col=(part,cls)=>{const xs=live.filter(x=>x.part===part);return xs.length?xs.map(x=>`<div class="sg-node ${cls} ${x.origin==="agent"||sgKind(x)==="inf"&&!x.origin?"inf":""} ${x.mine?"mine":""}">${esc(x.text)}${x.dir?`<small>方向：${esc(x.dir)}</small>`:""}</div>`).join(""):`<div class="sg-node empty">—</div>`};
  const q=pendingQ&&pendingQ.length?pendingQ.map(q=>`<div class="sg-node q"><b>?</b> ${esc(q.text)}<small>等你定 · 选了以后对应的验收进这一列</small></div>`).join(""):"";
  const out=live.filter(x=>x.part==="out");
  return `<div class="sg-dia" aria-label="任务图"><div class="sg-col"><div class="sg-ch">现在</div>${col("now","now")}</div><div class="sg-arr">→</div>
    <div class="sg-col"><div class="sg-ch">做完</div>${col("goal","goal")}</div><div class="sg-arr">→</div>
    <div class="sg-col"><div class="sg-ch">怎么算做到</div>${col("done","done")}${q}</div></div>
    ${out.length?`<div class="sg-out"><span class="sg-ch">不做</span>${out.map(x=>`<span class="sg-chip ${x.mine?"mine":""}">${esc(x.text)}</span>`).join("")}</div>`:""}
    <div class="sg-leg xs faint">实线框 = 有出处或你确认过的 · 虚线框 = 推断 / 没人看过 · 加粗 = 你改过的${pendingQ&&pendingQ.length?" · ? = 等你定":""}</div>`;
}

/* ── 一条条文：✓ ✕；✕ 就地展开「删掉 / 改成…」 ── */
function sgRowHTML(c,st,it,ro){
  const r=st.rev[it.id], e=r&&r.mode==="rep"&&String(r.text||"").trim()?r.text.trim():null;
  const txt=r&&r.mode==="del"?`<s>${esc(it.text)}</s> <span class="pill k">你删掉了</span>`:e?`<b>${esc(e)}</b> <span class="pill k">你改过</span><div class="xs faint">原来：${esc(it.text)}</div>`:esc(it.text);
  const src=`<span class="sg-src ${sgKind(it)}">${esc(sgKind(it)==="inf"?"推断":sgSrcTxt(it.source))}</span>`;
  const why=it.source&&it.source.kind==="agent"&&it.source.why?`<div class="xs faint">理由：${esc(it.source.why)}</div>`:"";
  const btns=ro?"":`<span class="sg-ox ${r?"no":st.ok[it.id]?"yes":""}"><button data-sg="ok" data-c="${esc(c.code)}" data-id="${esc(it.id)}" aria-label="对" title="对">✓</button><button data-sg="no" data-c="${esc(c.code)}" data-id="${esc(it.id)}" aria-label="不对" title="不对，就地改">✕</button></span>`;
  const ed=r&&!ro?`<div class="sg-rev"><label><input type="radio" name="rv-${esc(c.code)}-${esc(it.id)}" data-sgc="mode" data-c="${esc(c.code)}" data-id="${esc(it.id)}" value="del" ${r.mode==="del"?"checked":""}> 删掉</label>
      <label><input type="radio" name="rv-${esc(c.code)}-${esc(it.id)}" data-sgc="mode" data-c="${esc(c.code)}" data-id="${esc(it.id)}" value="rep" ${r.mode==="rep"?"checked":""}> 改成</label>
      ${r.mode==="rep"?`<textarea class="ta" rows="2" data-sgi="text" data-c="${esc(c.code)}" data-id="${esc(it.id)}" placeholder="${it.part==="now"?"现在实际是怎样":"改成什么（你的原话）"}">${esc(r.text||"")}</textarea>${sgRevOK(r)?"":'<span class="errtxt">写上改成什么；说不清就整张退回重写</span>'}`:""}
      <button class="tlink" data-sg="undo-rev" data-c="${esc(c.code)}" data-id="${esc(it.id)}">撤回这条修订</button></div>`:"";
  return `<li class="sg-row ${r?"rev":""}" id="sg-${esc(c.code)}-${esc(it.id)}"><span class="sg-part">${SG_PART[it.part]||it.part}</span><div class="grow">${txt} ${src}${why}${ed}</div>${btns}</li>`;
}

/* ── 方向题：情境 → 每个选项（做法、会怎样、好处、代价、怎么验）→ 选错的代价和能否撤回 → 建议（不预选） ── */
function sgDirHTML(c,st,ro){
  return (c.questions||[]).filter(q=>(q.options||[]).length).map(q=>{
    const os=q.options, sug=q.suggestion, so=sug?os.find(o=>o.id===sug.option):null;
    const row=(lab,k)=>os.some(o=>o[k])?`<tr><th>${lab}</th>${os.map(o=>`<td class="${st.ans[q.id]===o.id?"on":""}">${esc(o[k]||"—")}</td>`).join("")}</tr>`:"";
    const prev=c.start&&c.start.prefill&&c.start.prefill[q.id];
    return `<section class="card sg-q" id="sg-q-${esc(c.code)}-${esc(q.id)}"><div class="sg-bh"><b>方向取舍 · 请你拍板</b><small>不预选 · 随确认生效</small></div>
      <h3>${esc(q.text)}</h3>${q.situation?`<p><b>情境：</b>${esc(q.situation)}</p>`:""}
      <div class="tw"><table class="tbl sg-qt"><thead><tr><th></th>${os.map(o=>`<th>${esc(o.id)} ${esc(o.label)}</th>`).join("")}</tr></thead><tbody>
      ${row("会怎样","effect")}${row("好处","pros")}${row("代价","cons")}
      <tr class="sg-verify"><th>怎么验</th>${os.map(o=>`<td class="${st.ans[q.id]===o.id?"on":""}">${o.verify?`选 ${esc(o.id)} 时验：${esc(o.verify)}`:'<span class="faint">（没写）</span>'}</td>`).join("")}</tr>${ro?"":`<tr class="sg-pickrow"><th></th>${os.map(o=>`<td>${sgPickGo(c,q,o)}</td>`).join("")}</tr>`}</tbody></table></div>
      <div class="sg-cards">${os.map(o=>`<div class="sg-oc ${st.ans[q.id]===o.id?"on":""}"><b>${esc(o.id)} ${esc(o.label)}</b>${o.effect?`<p><span class="faint">会怎样</span> ${esc(o.effect)}</p>`:""}${o.pros?`<p><span class="faint">好处</span> ${esc(o.pros)}</p>`:""}${o.cons?`<p><span class="faint">代价</span> ${esc(o.cons)}</p>`:""}<p><span class="faint">怎么验</span> ${esc(o.verify||"（没写）")}</p>${ro?"":sgPickGo(c,q,o)}</div>`).join("")}</div>
      ${q.wrong_cost?`<p><b>选错的代价和能否撤回：</b>${esc(q.wrong_cost)}</p>`:""}
      ${so?`<p><b>建议 ${esc(so.id)}：</b>${esc(sug.reason||"")}</p>`:""}
      ${prev?`<p class="xs faint">撤销前你选的是 ${esc(prev)}；这次仍要你重新选</p>`:""}
      <div class="sg-pick"><span class="faint">你选</span>${os.map(o=>`<label class="opt ${st.ans[q.id]===o.id?"on":""} ${ro?"dis":""}"><input type="radio" name="q-${esc(c.code)}-${esc(q.id)}" data-sgc="ans" data-c="${esc(c.code)}" data-q="${esc(q.id)}" value="${esc(o.id)}" ${st.ans[q.id]===o.id?"checked":""} ${ro?"disabled":""}> ${esc(o.id)} ${esc(o.label)}</label>`).join("")}
      ${!ro&&st.ans[q.id]?`<button class="btn sm human" data-sg="goconfirm" data-c="${esc(c.code)}">选好了，去确认 ↓</button>`:""}</div></section>`}).join("");
}

/* P4（X3）：方向选项旁直接进确认清单——选中这个方向并打开「你确认的 · 生效 N 条」 */
function sgPickGo(c,q,o){return `<button class="btn sm human sg-pickgo" data-sg="pickgo" data-c="${esc(c.code)}" data-q="${esc(q.id)}" data-o="${esc(o.id)}">选 ${esc(o.id)}，看确认清单 ↓</button>`}

/* ── 确认清单：列出随这次确认生效的全部条文（有出处的也列，带出处），改过的加粗，删掉的划掉 ── */
function sgFinalHTML(c,st){
  const eff=sgEff(c,st).concat(sgDirItems(c,st));
  let n=0;
  const by=SG_ORDER.map(p=>{const xs=eff.filter(x=>x.part===p&&sgKind(x)!=="agent");if(!xs.length)return "";
    return `<div class="xs faint sg-gh">${SG_PART[p]}</div><ul class="sg-fl">${xs.map(x=>{if(!x.del)n++;
      return `<li>${x.del?`<s>${esc(x.text)}</s> <span class="pill k">你删掉了</span>`:x.mine?`<b>${esc(x.text)}</b> <span class="pill k">你改过</span>`:x.dir?`<b>${esc(x.text)}</b> <span class="pill k">所选方向 ${esc(x.dir)}</span>`:esc(x.text)} <span class="sg-src ${x.mine?"":sgKind(x)}">${esc(x.dir?"随方向生效":x.mine?"按你写的":sgKind(x)==="inf"?"推断 → 你确认":sgSrcTxt(x.source))}</span></li>`}).join("")}</ul>`}).join("");
  const ag=eff.filter(x=>sgKind(x)==="agent"&&!x.del);
  return {n,html:by+(ag.length?`<div class="xs faint sg-gh">智能体自己定的（不在你确认的条文里，可推翻）</div><ul class="sg-fl">${ag.map(x=>`<li class="faint">${esc(x.text)}</li>`).join("")}</ul>`:"")};
}

function sgSideHTML(c,st,kind){
  const s=c.start||{}, cost=s.cost||{}, rc=sgCounts(st), un=sgUnanswered(c,st), fl=sgFinalHTML(c,st);
  const hard=[...(cost.hard||[]),...(cost.hard_auto||[]).filter(h=>!(cost.hard||[]).includes(h))];
  const intake=kind==="intake", p=intake&&c.intake&&c.intake.authorize||null;
  const opts=intake?[["go",rc.n?"按修订立项":"立项"],["back","退回重写"],["hold","先放着"],["drop","不做"]]:[["go",rc.n?"按修订确认":"确认"],["back","退回重写"]];
  let btn={label:"先选决定",ok:false};
  if(st.dec==="go"){const nm=opts[0][1];btn=un.length?{label:`${nm}（方向题还没答）`,ok:false}:rc.bad?{label:`${nm}（${rc.bad} 条没写清）`,ok:false}:{label:nm+"…",ok:true}}
  else if(st.dec==="back")btn={label:"退回重写…",ok:true};
  else if(st.dec==="hold")btn={label:"先放着",ok:true};
  else if(st.dec==="drop")btn=st.why.trim()?{label:"不做",ok:true}:{label:"不做（先写理由）",ok:false};
  const qs=(c.questions||[]).filter(q=>(q.options||[]).length);
  let sheet="";
  if(st.sheet==="go")sheet=`<div class="sg-sheet" id="sg-sheet-${esc(c.code)}"><b>${intake?"你批准的":"你确认的"} · 生效 ${fl.n} 条</b>${fl.html}
      ${qs.map(q=>{const o=q.options.find(x=>x.id===st.ans[q.id]);return `<div class="sm">方向：${esc(o?o.id+" "+o.label:"未答")}（随确认生效）</div>`}).join("")}
      <div class="xs faint">确认后成为开工约定，来历标「你确认过的」；要改得先撤销确认。</div>
      <div class="sg-acts"><button class="btn human" data-sg="submit" data-c="${esc(c.code)}" ${st.busy?"disabled":""}>${intake?"确认立项":"确认，开工"}</button><button class="btn" data-sg="sheet-x" data-c="${esc(c.code)}">返回</button></div></div>`;
  else if(st.sheet==="back"){const rs=sgRevs(st);sheet=`<div class="sg-sheet" id="sg-sheet-${esc(c.code)}"><b>退回重写</b>${rs.length?`<ol class="sm">${rs.map(r=>{const it=((s.items||[]).find(x=>x.id===r.id))||{text:r.id};return `<li>${esc(it.text)} → ${r.mode==="del"?"删掉":String(r.text||"").trim()?"「"+esc(r.text.trim())+"」":"没写清"}</li>`}).join("")}</ol>`:'<div class="sm">没有标错的条目，写一句哪里不对</div>'}
      <textarea class="ta" rows="2" data-sgi="why" data-c="${esc(c.code)}" placeholder="${rs.length?"补一句（可不写）":"退回的理由（必填）"}">${esc(st.why)}</textarea>
      <div class="xs faint">退回后这张卡作废；智能体重写回来的新卡只露出相对这张改了什么。</div>
      <div class="sg-acts"><button class="btn human" data-sg="submit" data-c="${esc(c.code)}" ${rs.length||st.why.trim()?"":"disabled"}>确认退回</button><button class="btn" data-sg="sheet-x" data-c="${esc(c.code)}">返回</button></div></div>`}
  const decide=`<div class="sg-k">决定</div><div class="sg-opts">${opts.map(([k,l])=>`<label class="opt ${st.dec===k?"on":""}"><input type="radio" name="dec-${esc(c.code)}" data-sgc="dec" data-c="${esc(c.code)}" value="${k}" ${st.dec===k?"checked":""}> ${l}</label>`).join("")}</div>
    ${st.dec==="drop"||st.dec==="hold"?`<textarea class="ta" rows="2" data-sgi="why" data-c="${esc(c.code)}" placeholder="${st.dec==="drop"?"不做的理由（必填）":"补一句（可不写）"}">${esc(st.why)}</textarea>`:""}
    <button class="btn human block" data-sg="decide" data-c="${esc(c.code)}" ${btn.ok&&!st.busy?"":"disabled"}>${esc(btn.label)}</button>
    <div class="xs faint">${intake?"立项":"确认"} = 认可这 ${fl.n} 条${qs.length?" + 方向":""}${rc.n?`（你改了 ${rc.n} 条）`:""}</div>${st.hint?`<div class="errtxt">${esc(st.hint)}</div>`:""}`;
  return `<div class="sg-rail" id="sg-decide-${esc(c.code)}">
    ${p?`<div class="sg-k">要不要做 · 值不值得做</div><div class="sm">${esc(({high:"高",medium:"中",low:"低"})[(p.priority||{}).level]||"—")} · ${esc((p.priority||{}).reason||"")}${(p.depends_on||[]).length?` · 依赖 ${esc(p.depends_on.join("、"))}`:" · 无依赖"}</div>`:""}
    ${p?"":`<div class="sg-k">值不值得做</div><div class="sm">${esc(s.worth||"—")}</div>`}
    <div class="sg-k">代价</div><div class="sm">${esc(cost.size||"—")}；${hard.length?`<b class="warnt">会动难撤回的：${esc(hard.join("、"))}</b>${(cost.hard_auto||[]).length?` <span class="xs faint">（按预计改动路径 GIX 补：${esc(cost.hard_auto.join("、"))}）</span>`:""}`:"不动难撤回的东西"}</div>
    ${intake&&(cost.hold||cost.drop)?`<details class="sm"><summary>先放着 / 不做 各会怎样</summary>${cost.hold?`<p>先放着：${esc(cost.hold)}</p>`:""}${cost.drop?`<p>不做：${esc(cost.drop)}</p>`:""}</details>`:""}
    ${qs.length?`<div class="sg-k">方向题</div><div class="sm">${un.length?`<b>未答</b> · <button class="tlink" data-sg="jumpq" data-c="${esc(c.code)}">去答 ↓</button>`:qs.map(q=>`<b>${esc(st.ans[q.id])}</b> ${esc((q.options.find(o=>o.id===st.ans[q.id])||{}).label||"")}`).join("；")+" · 随确认生效"}</div>`:""}
    <div class="sg-k">条文 ${(s.items||[]).length} 条</div><div class="sm">${rc.n?`<b>改了 ${rc.n} 条</b>${rc.bad?` · ${rc.bad} 条没写清`:""}`:"不对的点 ✕"}</div>
    ${st.sheet?sheet:decide}</div>`;
}

function sgMainHTML(c,st,kind){
  const s=c.start||{}, eff=sgEff(c,st), rc=sgCounts(st), un=sgUnanswered(c,st);
  const items=s.items||[];
  const srcd=items.filter(x=>sgKind(x)==="src"), inf=items.filter(x=>sgKind(x)==="inf"), ag=items.filter(x=>sgKind(x)==="agent");
  const rw=s.rewrite, rv=s.revoked_from;
  const banner=(rw?`<div class="card sg-banner"><b>重写回来的新卡 · 相对 ${esc(rw.of)} 只露出改了什么</b>${rw.reason?`<div class="sm">你当时的意见：「${esc(rw.reason)}」</div>`:""}
      <div class="tw"><table class="tbl"><thead><tr><th>旧卡（已作废）</th><th>新卡</th></tr></thead><tbody>
      ${(rw.removed||[]).map(x=>`<tr><td class="muted"><s>${esc(SG_PART[x.part]||x.part)}：${esc(x.text)}</s></td><td>${(rw.added||[]).find(a=>a.part===x.part)?"":"<b>（删去）</b>"}</td></tr>`).join("")}
      ${(rw.added||[]).map(x=>`<tr><td class="muted">${(rw.removed||[]).find(r=>r.part===x.part)?`<s>${esc((rw.removed.find(r=>r.part===x.part)||{}).text||"")}</s>`:"（新加）"}</td><td><b>${esc(SG_PART[x.part]||x.part)}：${esc(x.text)}</b></td></tr>`).join("")}
      </tbody></table></div><div class="xs faint">其余 ${rw.same||0} 条没变，照旧列在下面。</div></div>`:"")+
    (rv?`<div class="card sg-banner"><b>你撤销了${rv.card?` ${esc(rv.card)} 的`:""}确认</b><div class="sm">下面是撤销前生效的条文；改完再确认。等的时候智能体按撤销前的约定做，不扩大范围。</div></div>`:"");
  const intakeLeads=kind==="intake"&&c.intake&&c.intake.authorize&&(c.intake.authorize.leads||[]).length?`<details class="card sg-blk"><summary><b>线索原文</b> <span class="faint sm">${c.intake.authorize.leads.length} 条</span></summary><ul class="sm">${c.intake.authorize.leads.map(l=>`<li><b>${esc(l.code)}</b> ${esc(l.text)}${l.conclusion?`<div class="faint">当前结论：${esc(l.conclusion)}</div>`:""}</li>`).join("")}</ul></details>`:"";
  return `${banner}
    <section class="card sg-blk"><div class="sg-bh"><b>一句话</b><small>智能体的理解</small></div><p class="sg-line">${esc(sgLine(c,st))}</p>${rc.n?`<div class="sm">你改了 ${rc.n} 条，下面的图和清单都按将生效的文本显示。</div>`:""}
      ${c.explain_url?`<div class="sm"><a href="${esc(c.explain_url)}" target="_blank" rel="noopener">看智能体画的任务说明图 ↗</a></div>`:""}
      ${sgDiagram(eff.concat(sgDirItems(c,st)),un)}</section>
    ${srcd.length?`<details class="card sg-blk" ${st.srcOpen?"open":""} data-sg-fold="${esc(c.code)}"><summary><b>任务清单 · 有出处的 ${srcd.length} 条</b> <span class="faint sm">都能对到原话、代码或规则，不用细看；不对也能点 ✕</span></summary><ul class="sg-list">${srcd.map(it=>sgRowHTML(c,st,it)).join("")}</ul></details>`:""}
    <section class="card sg-blk"><div class="sg-bh"><b>确认区 · 要你看的条文</b><small>推断 ${inf.length} 条${(c.questions||[]).length?" + 所选方向的验收":""}；不对点 ✕</small></div>
      ${inf.length?`<ul class="sg-list">${inf.map(it=>sgRowHTML(c,st,it)).join("")}</ul>`:'<p class="sm faint">没有推断项。</p>'}
      ${(c.questions||[]).length?(sgDirItems(c,st).length?`<ul class="sg-list">${sgDirItems(c,st).map(x=>`<li class="sg-row"><span class="sg-part">怎么算做到</span><div class="grow"><b>${esc(x.text)}</b> <span class="pill k">所选方向 ${esc(x.dir)}</span></div></li>`).join("")}</ul>`:'<p class="sm faint">所选方向的验收：先在下面选方向，选了哪个，对应那条就出现在这里。</p>'):""}
      ${ag.length?`<div class="sg-agent"><div class="xs faint">智能体自己定的（不在你确认的条文里，可推翻）</div><ul class="sg-list">${ag.map(it=>sgRowHTML(c,st,it)).join("")}</ul></div>`:""}</section>
    ${sgDirHTML(c,st,false)}${intakeLeads}`;
}

function sgCardHTML(x,c,kind){
  const st=sgSt(c), t=x.t;
  const head=`<div class="cardhead">${isMobile()?'<a class="btn sm" href="#/waiting">'+ICON.back+' 等你</a>':""}<span class="kt">${kind==="intake"?"立项 · 开始门":"开始门"}</span>${tyTag(kind==="intake"?((c.payload&&c.payload.draft&&c.payload.draft.kind)==="defect"?"bug":"req"):(t?t.type:"req"))}<h2>${esc(t?t.ref+" "+t.title:(c.payload&&c.payload.draft&&c.payload.draft.title)||c.title)}</h2>
    <span class="muted sm">${esc(c.code)} · ${kind==="intake"?"线索还没有 issue：先问要不要做，再对齐理解":"issue 已经有人决定要做，只对齐理解，不问要不要做"} · 已等 ${esc(waitTxt(c.waited_minutes||0))}</span></div>`;
  const rc=sgCounts(st), un=sgUnanswered(c,st);
  const mbar=st.sheet?`<div class="sg-mbar"><span class="sm">核对上面的清单</span></div>`:`<div class="sg-mbar">${un.length?`<button class="btn human" data-sg="jumpq" data-c="${esc(c.code)}">去答方向题 ↓</button>`:rc.bad?'<button class="btn human" disabled>修订没写清</button>':`<button class="btn human" data-sg="mgo" data-c="${esc(c.code)}">${rc.n?"按修订":""}${kind==="intake"?"立项…":"确认…"}</button>`}<button class="btn" data-sg="mother" data-c="${esc(c.code)}">其他决定</button></div>`;
  return `<div class="acard sg">${head}<div class="sg-grid"><div class="sg-main stack">${sgMainHTML(c,st,kind)}</div><aside class="sg-side">${sgSideHTML(c,st,kind)}</aside></div>${mbar}</div>`;
}

/* ── 开工约定页（确认后的唯一一份；回看、撤销确认都在这里） ── */
function sgContractHTML(t){
  const v=t._v||{}, k=v.start_contract;
  if(!k)return `<div class="page"><div class="empty"><h2>${esc(t.ref)} 还没有开工约定</h2><p>智能体领取后写任务理解；任务清楚就直接开工，否则出开始门卡。</p><p><a href="#/tasks/${esc(t.key)}">回任务</a></p></div></div>`;
  const pill={confirmed:"ok",unreviewed:"warn",pending:"hum",revoked:"bad"}[k.status]||"";
  const who=k.status==="confirmed"?` · ${esc(String(k.confirmed_by||"").replace(/^human:/,""))} ${esc(lvMd?lvMd(k.confirmed_at):k.confirmed_at)}`:k.status==="revoked"?` · ${esc(String(k.revoked_by||"").replace(/^(human|agent):/,""))} ${esc(lvMd?lvMd(k.revoked_at):k.revoked_at)}`:"";
  const groups=SG_ORDER.map(p=>{const xs=k.items.filter(x=>x.part===p&&x.origin!=="ai");if(!xs.length)return "";
    return `<div class="xs faint sg-gh">${SG_PART[p]}</div><ul class="sg-list">${xs.map(x=>`<li class="sg-row"><div class="grow">${x.id.startsWith("dir:")?"<b>":""}${esc(x.text)}${x.id.startsWith("dir:")?"</b>":""}${x.was?`<div class="xs faint">原来：${esc(x.was)}</div>`:""}${x.auth?`<div class="xs faint">来自回开始门授权 <a href="#/back/${esc(t.key)}/${esc(x.auth)}">${esc(x.auth)}</a></div>`:""}</div><span class="sg-org ${x.origin}">${esc(SG_ORIGIN[x.origin])}</span><span class="sg-src ${sgKind(x)}">${esc(x.check?"检查项 "+x.check:sgSrcTxt(x.source))}</span></li>`).join("")}</ul>`}).join("");
  const ag=k.items.filter(x=>x.origin==="ai");
  const hist=(k.history||[]).map(h=>`<li>${esc(lvMd?lvMd(h.at):h.at)} · ${h.kind==="confirm"?`确认${h.card?" "+esc(h.card):""}${h.revised?`（按修订，改了 ${h.revised} 条）`:""} → 开工约定 v${h.doc_version}`:h.kind==="amend"?`回开始门授权 ${h.card?`<a href="#/back/${esc(t.key)}/${esc(h.card)}">${esc(h.card)}</a>`:""}${h.reason?"："+esc(h.reason):""} → 开工约定 v${h.doc_version}`:`撤销确认${h.reason?"："+esc(h.reason):""}`} · ${esc(String(h.by).replace(/^(human|agent):/,""))}</li>`).join("");
  const S0=sgSt({code:"ct-"+t.key,start:{}});
  return `<div class="page sg-ct"><div class="acard sg">
    <div class="cardhead"><span class="kt">开工约定</span>${tyTag(t.type)}<h2>${esc(t.ref)} ${esc(t.title)}</h2><span class="muted sm">放行门「当初要做的」只读这一份</span></div>
    <section class="card sg-blk"><div class="sg-bh"><b>状态</b></div><p><span class="sg-st ${pill}">${esc(k.status_label)}</span>${who}${k.card&&k.status!=="confirmed"?` · <a href="#/waiting/st-${esc(k.card)}">去开始门卡 ${esc(k.card)} →</a>`:""}</p>
      ${k.status==="confirmed"?'<p class="xs faint">已确认：方向和条文都锁住了；要改先撤销确认，GIX 会按这份出一张新开始门卡。</p>':k.status==="unreviewed"?'<p class="xs faint">任务清楚，智能体直接开工了，开始门只留了这一笔；放行门会写明「你没确认过」并把验收一并摆给你。</p>':""}</section>
    <section class="card sg-blk"><div class="sg-bh"><b>一句话</b></div><p class="sg-line">${esc(k.goal_line)}</p>${sgDiagram(k.items,[])}</section>
    <section class="card sg-blk"><div class="sg-bh"><b>条文</b><small>${k.items.length} 条 · 来历分开标</small></div>${groups}
      ${ag.length?`<div class="sg-agent"><div class="xs faint">智能体自己定的（可推翻）</div><ul class="sg-list">${ag.map(x=>`<li class="sg-row"><div class="grow">${esc(x.text)}${x.source&&x.source.why?`<div class="xs faint">理由：${esc(x.source.why)}</div>`:""}</div><span class="sg-org ai">${SG_ORIGIN.ai}</span></li>`).join("")}</ul></div>`:""}
      ${(k.direction||[]).length?`<div class="sm">方向：${k.direction.map(d=>`${esc(d.text)} → <b>${esc(d.option)} ${esc(d.label)}</b>`).join("；")}</div>`:""}</section>
    ${hist?`<details class="card sg-blk"><summary><b>回看</b> <span class="faint sm">每次确认 / 撤销（只追加）</span></summary><ul class="sm">${hist}</ul></details>`:""}
    ${k.status==="confirmed"?`<section class="card sg-blk"><div class="sg-bh"><b>要改约定？</b><small>先撤销确认</small></div>
      <textarea class="ta" rows="2" data-sgi="why" data-c="ct-${esc(t.key)}" placeholder="为什么撤销（可不写）">${esc(S0.why)}</textarea>
      <button class="btn" data-sg="revoke" data-k="${esc(t.key)}" ${S0.busy?"disabled":""}>撤销确认</button></section>`:""}
  </div></div>`;
}

/* ── 挂载：等你里的开始门卡、立项卡（有条文的走新组件）、开工约定页 ── */
const sgRenderWaiting0=renderWaiting;
renderWaiting=function(){
  const id=CUR.parts[1];
  if(id&&id.startsWith("st-")){const x=queue().find(i=>i.id===id);
    if(!x)return waitingPage(null,`<div class="page"><div class="empty"><div class="big done">✓</div><h2>这张开始门卡已经处理了</h2><p><a href="#/waiting">回等你</a></p></div></div>`);
    return waitingPage(x.id,sgCardHTML(x,x.c,"start"))}
  return sgRenderWaiting0();
};
const sgIntakeCard0=intakeCard;
intakeCard=function(x){const c=x.p&&x.p._c;if(c&&c.start&&(c.start.items||[]).length)return sgCardHTML(x,c,"intake");return sgIntakeCard0(x)};
const sgPageHTML0=pageHTML;
pageHTML=function(){if(CUR.page==="contract"){const t=T(CUR.parts[1]);return t?sgContractHTML(t):`<div class="page"><div class="empty"><h2>没有这个任务</h2></div></div>`}return sgPageHTML0()};
const sgCrumb0=crumbHTML;
crumbHTML=function(){if(CUR.page==="contract"){const t=T(CUR.parts[1]);return `<a href="#/tasks">任务</a><i>/</i><a href="#/tasks/${esc(CUR.parts[1])}">${esc(t?t.ref:CUR.parts[1])}</a><i>/</i><b>开工约定</b>`}
  const id=CUR.parts[1];if(CUR.page==="waiting"&&id&&id.startsWith("st-")){const x=queue().find(i=>i.id===id);return `<a href="#/waiting">等你</a><i>/</i><b>${esc(x&&x.t?x.t.ref+" 开始门":id.slice(3))}</b>`}
  return sgCrumb0()};

function sgCardOf(code){
  const st=(S.startCards||[]).find(c=>c.code===code);if(st)return {c:st,kind:"start",project:st.project,id:"st-"+code};
  const p=Object.values(S.pol||{}).find(p=>p.code===code&&p.kind==="intake");return p?{c:p._c,kind:"intake",project:p.project,id:p.id}:null;
}
async function sgSubmit(code){
  const f=sgCardOf(code);if(!f)return;const c=f.c, st=sgSt(c);
  const revs=sgRevs(st).filter(sgRevOK).map(r=>Object.assign({id:r.id,mode:r.mode},r.mode==="rep"?{text:r.text.trim()}:{}));
  const body={project:f.project,card:code,via:"ui"};
  if(st.sheet==="go"||st.dec==="go"&&!st.sheet){body.decision="confirm";if(Object.keys(st.ans).length)body.answers=Object.assign({},st.ans);if(revs.length)body.revisions=revs}
  else if(st.dec==="back"){body.decision="revise";if(revs.length)body.revisions=revs;if(st.why.trim())body.reason=st.why.trim()}
  else if(st.dec==="hold"){body.decision="shelve";if(st.why.trim())body.reason=st.why.trim()}
  else if(st.dec==="drop"){body.decision="reject";body.reason=st.why.trim()}
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  st.busy=true;render();
  try{
    const j=await api("card_decide",body);
    toast(j.next&&j.next.text||"已提交");
    S.polDone[f.id]={d:st.dec};delete SG[code];
    await reload();
    const ref=j.data&&j.data.task;const key=ref?lvRefKey(ref,f.project):null;
    if(body.decision==="confirm"&&key&&T(key))go("#/contract/"+key);else go("#/waiting",true);
  }catch(e){st.busy=false;st.hint=`没提交成功：${e.message}${e.hint?"（"+e.hint+"）":""}`;render()}
}
async function sgRevoke(key){
  const t=T(key);if(!t)return;const st=sgSt({code:"ct-"+key,start:{}});
  st.busy=true;render();
  try{
    const j=await api("start_revoke",{project:t.repo,task:t.ref,via:"ui",...(st.why.trim()?{reason:st.why.trim()}:{})});
    toast(j.next&&j.next.text||"已撤销确认");delete SG["ct-"+key];
    await reload();go("#/waiting/st-"+j.data.card);
  }catch(e){st.busy=false;toast(`撤销没成功：${e.message}`,{bad:true});render()}
}
function sgScroll(sel){setTimeout(()=>{const el=document.querySelector(sel);if(el){el.scrollIntoView({block:"start",behavior:"smooth"});el.classList.add("sg-pulse");setTimeout(()=>el.classList.remove("sg-pulse"),900)}},40)}

document.addEventListener("click",e=>{
  const b=e.target.closest("[data-sg]");if(!b)return;
  const a=b.dataset.sg, code=b.dataset.c;
  if(a==="revoke"){sgRevoke(b.dataset.k);return}
  const f=code?sgCardOf(code):null;if(!f)return;const c=f.c, st=sgSt(c), id=b.dataset.id;
  if(a==="ok"){delete st.rev[id];st.ok[id]=!st.ok[id]}
  else if(a==="no"){if(st.rev[id])delete st.rev[id];else{st.rev[id]={mode:"rep",text:""};st.ok[id]=false;const it=(c.start.items||[]).find(x=>x.id===id);if(it&&sgKind(it)==="src")st.srcOpen=true}}
  else if(a==="undo-rev")delete st.rev[id];
  else if(a==="jumpq"){const q=sgUnanswered(c,st)[0]||(c.questions||[])[0];if(q)sgScroll(`#sg-q-${CSS.escape(code)}-${CSS.escape(q.id)}`);return}
  else if(a==="pickgo"){st.ans[b.dataset.q]=b.dataset.o;st.dec="go";st.hint=null;const rc=sgCounts(st);if(!sgUnanswered(c,st).length&&!rc.bad)st.sheet="go";render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="goconfirm"||a==="mgo"){st.dec="go";st.hint=null;const rc=sgCounts(st);if(!sgUnanswered(c,st).length&&!rc.bad)st.sheet="go";render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="mother"){render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="decide"){if(st.dec==="go")st.sheet="go";else if(st.dec==="back")st.sheet="back";else{sgSubmit(code);return}}
  else if(a==="sheet-x")st.sheet=null;
  else if(a==="submit"){sgSubmit(code);return}
  render();
});
document.addEventListener("change",e=>{
  const el=e.target.closest("[data-sgc]");if(!el)return;const f=sgCardOf(el.dataset.c);if(!f)return;const st=sgSt(f.c);
  if(el.dataset.sgc==="mode"){const r=st.rev[el.dataset.id]||(st.rev[el.dataset.id]={});r.mode=el.value}
  else if(el.dataset.sgc==="ans"){st.ans[el.dataset.q]=el.value}
  else if(el.dataset.sgc==="dec"){st.dec=el.value;st.sheet=null;st.hint=null}
  render();
});
document.addEventListener("input",e=>{
  const el=e.target.closest("[data-sgi]");if(!el)return;const code=el.dataset.c;
  const st=code.startsWith("ct-")?sgSt({code,start:{}}):(sgCardOf(code)?sgSt(sgCardOf(code).c):null);if(!st)return;
  if(el.dataset.sgi==="text"){const r=st.rev[el.dataset.id]||(st.rev[el.dataset.id]={mode:"rep"});r.text=el.value}
  else st.why=el.value;
});
/* 改写框失焦再重画（打字时不重画，免得丢焦点）；按钮状态、清单跟着更新 */
document.addEventListener("focusout",e=>{const el=e.target.closest&&e.target.closest("[data-sgi]");if(el&&!e.relatedTarget?.closest?.("[data-sg]"))setTimeout(()=>{if(!document.activeElement||!document.activeElement.closest("[data-sgi]"))render()},0)});
document.addEventListener("toggle",e=>{const d=e.target;if(d&&d.dataset&&d.dataset.sgFold){const f=sgCardOf(d.dataset.sgFold);if(f)sgSt(f.c).srcOpen=d.open}},true);

(function sgStyle(){const s=document.createElement("style");s.textContent=`
.sg .sg-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:16px;align-items:start}
.sg .sg-side{position:sticky;top:8px}
.sg .sg-rail{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:14px;display:flex;flex-direction:column;gap:6px}
.sg .sg-k{font-size:12px;color:var(--fg-3);margin-top:6px}
.sg .sg-blk{padding:14px 16px}
.sg .sg-bh{display:flex;gap:8px;align-items:baseline;margin-bottom:6px}.sg .sg-bh small{color:var(--fg-3);font-size:12px}
.sg .sg-line{font-size:16px;font-weight:600;line-height:1.55;margin:4px 0 8px}
.sg .sg-list{list-style:none;margin:0;padding:0}
.sg .sg-row{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}
.sg .sg-row:first-child{border-top:0}.sg .sg-row.rev{background:var(--warn-soft);margin:0 -8px;padding:8px}
.sg .sg-part{flex:none;width:72px;font-size:12px;color:var(--fg-3);padding-top:2px}
.sg .sg-src{display:inline-block;font-size:11px;color:var(--fg-3);border:1px solid var(--line-2);border-radius:4px;padding:0 5px;margin-left:4px}
.sg .sg-src.inf{color:var(--warn);border-color:var(--warn)}.sg .sg-src.agent{border-style:dashed}
.sg .sg-ox{flex:none;display:flex;gap:4px}.sg .sg-ox button{width:28px;height:28px;border:1px solid var(--line-2);border-radius:6px;background:var(--surface);color:var(--fg-2)}
.sg .sg-ox.yes button:first-child{background:var(--ok-soft);color:var(--ok);border-color:var(--ok)}.sg .sg-ox.no button:last-child{background:var(--danger-soft);color:var(--danger);border-color:var(--danger)}
.sg .sg-rev{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px}.sg .sg-rev .ta{flex-basis:100%}
.sg .pill.k{display:inline-block;font-size:11px;border-radius:4px;padding:0 5px;background:var(--human-soft);color:var(--human)}
.sg .sg-agent{margin-top:10px;padding:8px 10px;border:1px dashed var(--line-2);border-radius:8px}
.sg .sg-dia{display:flex;gap:6px;align-items:stretch;margin-top:6px}.sg .sg-col{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.sg .sg-ch{font-size:11px;color:var(--fg-3)}.sg .sg-arr{align-self:center;color:var(--fg-3)}
.sg .sg-node{border:1px solid var(--line-2);border-radius:8px;padding:6px 8px;font-size:13px;overflow-wrap:anywhere}.sg .sg-node small{display:block;color:var(--fg-3);font-size:11px}
.sg .sg-node.inf{border-style:dashed}.sg .sg-node.mine{font-weight:600;border-color:var(--human)}.sg .sg-node.q{border:1px dashed var(--human);color:var(--human)}.sg .sg-node.empty{color:var(--fg-3)}
.sg .sg-out{margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}.sg .sg-chip{font-size:12px;border:1px solid var(--line-2);border-radius:12px;padding:1px 8px}.sg .sg-chip.mine{font-weight:600}
.sg .sg-leg{margin-top:6px}
.sg .sg-q{padding:14px 16px}.sg .sg-q h3{margin:4px 0 6px;font-size:15px}.sg .sg-qt td.on{background:var(--human-soft)}.sg .sg-verify th,.sg .sg-verify td{font-weight:600}
.sg .sg-cards{display:none}.sg .sg-oc{border:1px solid var(--line-2);border-radius:8px;padding:8px;margin-top:6px}.sg .sg-oc.on{border-color:var(--human);background:var(--human-soft)}.sg .sg-oc p{margin:2px 0;font-size:13px}
.sg .sg-pick{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
.sg .opt{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line-2);border-radius:8px;padding:4px 10px;cursor:pointer}.sg .opt.on{border-color:var(--human);background:var(--human-soft)}.sg .opt.dis{opacity:.6;cursor:not-allowed}
.sg .sg-opts{display:flex;flex-wrap:wrap;gap:6px}
.sg .sg-sheet{border:1px solid var(--human);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px}.sg .sg-fl{margin:0;padding-left:18px;font-size:13px}.sg .sg-gh{margin-top:4px}
.sg .sg-acts{display:flex;gap:8px;flex-wrap:wrap}
.sg .sg-banner{padding:12px 16px;border-color:var(--human)}
.sg .sg-st{display:inline-block;border-radius:6px;padding:2px 8px;font-weight:600}.sg .sg-st.ok{background:var(--ok-soft);color:var(--ok)}.sg .sg-st.warn{background:var(--warn-soft);color:var(--warn)}.sg .sg-st.hum{background:var(--human-soft);color:var(--human)}.sg .sg-st.bad{background:var(--danger-soft);color:var(--danger)}
.sg .sg-org{flex:none;font-size:11px;border-radius:4px;padding:0 6px}.sg .sg-org.you{background:var(--ok-soft);color:var(--ok)}.sg .sg-org.agent{background:var(--warn-soft);color:var(--warn)}.sg .sg-org.ai{border:1px dashed var(--line-2);color:var(--fg-3)}
.sg .sg-mbar{display:none}
.sg .sg-pulse{outline:2px solid var(--human);outline-offset:2px}
.sg-ct{max-width:960px}
@media (max-width:760px){
  .sg .sg-grid{grid-template-columns:minmax(0,1fr)}.sg .sg-side{position:static}
  .sg .sg-dia{flex-direction:column}.sg .sg-arr{transform:rotate(90deg);align-self:flex-start}
  .sg .sg-qt{display:none}.sg .sg-cards{display:block}
  .sg .sg-part{width:auto;display:block}.sg .sg-row{flex-wrap:wrap}.sg .sg-row .grow{flex-basis:calc(100% - 72px)}
  .sg .sg-mbar{display:flex;gap:8px;position:sticky;bottom:0;background:var(--surface);border-top:1px solid var(--line);padding:8px;margin:12px -8px 0;z-index:5}
  .sg .sg-mbar .btn{flex:1}
}`;document.head.appendChild(s)})();
