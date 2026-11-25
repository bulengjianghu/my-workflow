"use strict";
/* ════════════ 10-v5：开始门与放行门的审阅页（docs/开始门与放行门改造计划.md S1–S7；原型 v5-start-gate 分支确认后落地） ════════════
   只渲染服务端给的：task_get full 的 intent / intent_history / checks_diff / deviations / feedback，card_get 的 intake。
   写操作：review_question（追问）、review_reject（打回，另记一条人的审核意见让门回到「等智能体处理你的意见」）。 */

/* ── 任务模型（S1） ── */
const PART={now:"现在",goal:"做完",out:"不做",done:"怎么算做到",how:"大致怎么做"};
const PART_ORDER=["now","goal","out","done","how"];
const SRCK={issue:"issue",lead:"线索",code:"代码",rule:"规则",human:"你说的",inferred:"推断",agent:"智能体定的",design:"架构设计"};
/* 推断条数：含代码出处定位不了的（待补到行）；智能体定的不算（IQ-D2，10-intent-q.js） */
const infN=i=>iqCounts(i).inferred;
function srcTag(s){
  s=s||{};
  /* IQ：智能体定的（含旧写法）；代码出处写法上定位不了 → 待补到行，不可点 */
  if(s.kind==="inferred"&&/^\s*智能体定/.test(String(s.ref||"")))s=iqNorm({text:"",source:s}).source;
  if(s.kind==="agent")return `<span class="isrc k-agent" title="${esc(s.why?"理由："+s.why:"智能体定的，你可推翻")}"><b>智能体定的</b>${s.ref?` · ${esc(s.ref)}`:""}</span>`;
  if(s.kind==="code"&&!iqWellFormed(s.ref))return iqUnlocTag({source:s},["代码出处没写到「文件:行号」"]).replace("<b>代码</b>","<b>代码 · 待补到行</b>");
  const k=s.kind, ref=s.ref?esc(s.ref):"";
  const r=k==="code"&&/:\d/.test(s.ref||"")?`<a class="mono" href="#" data-act="code" data-ref="code:${ref}">${ref}</a>`:k==="lead"&&/^L-\d+$/.test(s.ref||"")?`<a href="#/tasks/leads/${ref}">${ref}</a>`:ref;
  return `<span class="isrc k-${esc(k||"")}"><b>${esc(SRCK[k]||k||"—")}</b>${r?` · ${r}`:""}</span>`;
}
function readyTag(i){return i.readiness==="ready"?'<span class="rdy ok">✓ 信息齐备</span>':'<span class="rdy need">◐ 需要对齐</span>'}
function readyWho(i){return i.by==="system:intake"?"立项卡确认后 GIX 自动写入":esc(lvWho(i.by,ME))}
function intentSentence(i){
  const now=(i.statements||[]).find(s=>s.part==="now"), goal=(i.statements||[]).find(s=>s.part==="goal");
  return `${now?`<span class="faint">现在</span> ${esc(now.text)}；`:""}<span class="faint">做完</span> ${esc(goal?goal.text:"—")}`;
}
function intentRows(i,t,o={}){
  /* IQ：先按旧数据兼容规则归一；「智能体定的」从各部分抽出来单列一组（追问锚点仍按原部分里的序号）；定位不了的代码出处标「待补到行」按推断样式；词表里的词可点 */
  const all=(i.statements||[]).map(iqNorm), I={...i,statements:all}, proj=o.project??(t&&t.repo)??(typeof INCTX!=="undefined"&&INCTX?INCTX.project:null), agents=[];
  const rows=PART_ORDER.map(p=>{const ss=all.map((s,k)=>({s,k})).filter(x=>x.s.part===p);if(!ss.length)return "";
    const own=ss.map((x,j)=>({...x,anc:`intent:${p}${j+1}`})).filter(x=>{if(x.s.source&&x.s.source.kind==="agent"){agents.push({s:x.s,p,anc:x.anc,t});return false}return true});
    if(!own.length)return "";
    /* o.src：立项卡用可点的短出处（srcDrill）；o.minor：这几部分视觉上次一级（立项卡的「怎么算做到」「大致怎么做」）。审阅页不传，行为不变 */
    return `<div class="igrp ${(o.minor||[]).includes(p)?"minor":""}"><div class="ipart">${PART[p]}</div><div class="ilist">${own.map(({s,k,anc})=>{const un=iqUnloc(I,k);const inf=(s.source&&s.source.kind==="inferred")||!!un;
      return `<div class="istmt ${inf?"inf":""} ${un?"unloc":""}">${un?'<span class="infm" title="代码出处没写到「文件:行号」，或在主干上对不上：按推断看，智能体开工时补到行">待补到行</span>':inf?'<span class="infm">推断</span>':""}<span class="grow">${iqText(s.text,proj)}</span>${un?iqUnlocTag(s,un):s.source&&s.source.kind==="inferred"?"":(o.src?o.src(s.source):srcTag(s.source))}${o.ask&&t?qBtn(t,anc):""}</div>${o.ask&&t?qThread(t,anc):""}`}).join("")}</div></div>`}).join("");
  return rows+iqAgentGroup(agents,proj,o);
}
function intentCard(t,o={}){
  const i=o.intent||(t&&t.intent); if(!i)return "";
  const n=o.inferred??infN(i), H=t&&t.intentH||[];
  return `<div class="icard ${o.flat?"flat":""}"><div class="ihead">${o.noTitle?"":`<b>${esc(o.title||"任务模型")}</b>`}${o.noVer?"":`<span class="faint xs">开始档案 v${esc(i.version)}${H.length>1?` · 共 ${H.length} 版`:""} · ${esc(lvMd(i.at))} · ${readyWho(i)}</span>`}<span class="sp"></span>${readyTag(i)}</div>
    <p class="ireason xs">${i.readiness==="ready"?"判断：":"为什么要对齐："}${esc(i.reason||"—")}${n?` · <b class="warnt">${n} 条是推断的${iqCounts(i).unlocated?`（含 ${iqCounts(i).unlocated} 条出处待补到行）`:""}</b>`:" · 每条都有出处"}${iqCounts(i).agent?` · ${iqCounts(i).agent} 条智能体定的`:""}${o.hint?` · <span class="warnt">${esc(o.hint)}</span>`:""}</p>
    ${intentRows(i,t,o)}${o.foot||""}</div>`;
}

/* ── 检查项相对基线（S2） ── */
function ckMark(t,c){
  const m=lvCheckMark(t.checksDiff,c.id); if(!m)return {tag:"",why:""};
  const d=t.checksDiff;
  const tag=`<span class="cdiff ${m.k}">${esc(m.label)}</span>`;
  if(m.k==="add")return {tag,why:`<div class="ckwhy">开始档案 v${esc(d.baseline_version)} 之后加的</div>`};
  const FL={criteria:"判据",when:"什么时候验",category:"类别",required_level:"证据级别"};
  return {tag,why:`<div class="ckwhy warn">${m.changes.map(x=>`${FL[x.field]||x.field}：开始时「${esc(lvValTxt(x.field,x.from))}」→ 现在「${esc(lvValTxt(x.field,x.to))}」`).join("；")}</div>`};
}
function removedRows(t){
  const d=t.checksDiff; if(!d||!(d.removed||[]).length)return "";
  return `<div class="ckgrp"><h3>开始时有、后来删了 · ${d.removed.length}</h3>${d.removed.map(r=>`<div class="ck rmv" id="ck-${esc(r.code)}"><span class="cid">${esc(r.code)}</span><span class="cn"><s>${esc(r.name)}</s> <span class="cdiff del">已删</span></span><span class="ckind"></span><span class="cst"><span class="st idle">不再验</span></span><span class="ctier"></span><span class="chev"></span><div class="ckwhy warn">开始档案 v${esc(d.baseline_version)} 里有；删除或放宽判据的理由看方案档案</div></div>`).join("")}</div>`;
}

/* ── 追问（S7） ── */
const QUI={open:null,text:"",err:false,busy:false};
const ANCH={intent:"任务模型",plan:"方案",check:"检查项",deviation:"偏离",file:"文件"};
const qKey=a=>a?`${a.kind}:${a.ref}`:"task:all";
function qBtn(t,anchor,label){return `<button class="qbtn" data-act="q-open" data-key="${t.key}" data-anchor="${esc(anchor)}">${esc(label||"追问")}</button>`}
function qThread(t,anchor){
  const qs=((t.fb||{}).questions||[]).filter(q=>qKey(q.anchor)===anchor);
  const box=QUI.open===t.key+"|"+anchor?`<div class="qbox"><textarea class="ta ${QUI.err?"err":""}" id="qta" data-act="q-text" placeholder="哪里没看懂？比如：为什么是 3 秒" data-autofocus>${esc(QUI.text)}</textarea>${QUI.err?'<span class="errtxt">写一句问题</span>':""}<div class="row"><span class="xs faint grow">记成追问，GIX 推给领这个任务的智能体；它回答时要附证据</span><button class="btn sm" data-act="q-cancel">取消</button><button class="btn sm primary" data-act="q-submit" data-key="${t.key}" data-anchor="${esc(anchor)}" data-submit ${QUI.busy?"disabled":""}>提交追问</button></div></div>`:"";
  return qs.map(q=>`<div class="qth"><div class="qq"><span class="qc">${esc(q.code)}</span>${lvIsMe(q.by,ME)?"你":esc(lvWho(q.by,ME))}问：${esc(q.text)} <span class="faint xs">· ${esc(lvMd(q.at))}</span></div>${q.reply?`<div class="qa">${esc(lvWho(q.reply.by,ME))}答：${esc(q.reply.text)}${(q.reply.refs||[]).map(r=>/^check:/.test(r)?` <button class="tlink" data-act="ev" data-key="${t.key}" data-id="${esc(r.slice(6))}">看 ${esc(r.slice(6))} 证据 ›</button>`:` <span class="mono xs">${esc(r)}</span>`).join("")} <span class="faint xs">· ${esc(lvMd(q.reply.at))}</span></div>`:'<div class="qa wait">等智能体回答 · 它下次查看更新时会收到</div>'}</div>`).join("")+box;
}
function submitQ(key,anchor){
  const t=T(key), txt=(QUI.text||"").trim();
  if(!txt){QUI.err=true;render();setTimeout(()=>$("#qta")?.focus(),20);return}
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  const [kind,...rest]=anchor.split(":"), ref=rest.join(":");
  const body={project:t.repo,task:t.code,text:txt};
  if(ANCH[kind]&&ref)body.anchor={kind,ref};
  QUI.busy=true;render();
  api("review_question",body).then(j=>{QUI.open=null;QUI.text="";QUI.err=false;QUI.busy=false;toast(`已追问 ${j.data.question} · 智能体下次查看更新时会收到`);return reload()})
    .catch(e=>{QUI.busy=false;render();toast(`追问没记上：${e.message}`,{bad:true,line2:e.hint||""})});
}

/* ── 打回（S7）：理由四类 ── */
const REJ=[["direction","方向不对","做的不是要的那件事"],["unclear","看不懂","缺解释：智能体要补一版图解"],["evidence","证据不足","缺证据：智能体要补证据或让 GIX 重跑"],["other","其他",""]];
function rejBox(t){
  const r=UI.rej[t.key];
  return `<div class="chgbox"><div class="f">打回的理由</div><div class="rejopts" role="radiogroup">${REJ.map(([k,l,s])=>`<button class="opt sm ${r===k?"on":""}" data-act="rej-reason" data-key="${t.key}" data-v="${k}" role="radio" aria-checked="${r===k}"><span class="rd"></span><span class="grow"><b>${l}</b>${s?`<small>${s}</small>`:""}</span></button>`).join("")}</div>
    ${UI.rejErr[t.key]?'<span class="errtxt">先选一个理由</span>':""}
    <label class="f" for="chg-${t.key}">说说哪里不对（记成你的审核意见，并在 ${esc(t.mr||"合入请求")} 留备注）</label><textarea class="ta ${UI.chgErr[t.key]?"err":""}" id="chg-${t.key}" data-act="chg-text" data-key="${t.key}" placeholder="${r==="unclear"?"比如：看不出为什么是 3 秒":r==="evidence"?"比如：C4 只有一次录屏":"比如：降档时给个 2 秒提示"}" data-autofocus>${esc(UI.chgText[t.key]||"")}</textarea>${UI.chgErr[t.key]?'<span class="errtxt">写一句理由</span>':""}
    <div class="row"><button class="btn" data-act="chg-cancel" data-key="${t.key}">取消</button><button class="btn primary" data-act="chg-submit" data-key="${t.key}" data-submit>打回</button></div></div>`;
}

/* ── 第一层：任务 / 方案两行 + 要你判断（S6） ── */
function modelHTML(t){
  const i=t.intent, H=t.intentH||[], pv=(t.dev||[]).filter(d=>d.kind==="plan_changed").length, ic=(t.dev||[]).filter(d=>d.kind==="intent_changed").length;
  const open=UI.intentOpen[t.key]??(!!i&&i.readiness==="needs_alignment"&&gate(t).k==="none");
  const tchips=i?`${readyTag(i)}${ic?`<button class="mchip warn" data-act="scroll" data-to="deviations">任务模型改过 ${ic} 次 ↓</button>`:""}${infN(i)?`<span class="mchip warn">${infN(i)} 条推断</span>`:""}`:"";
  const task=i?`<p class="tsent">${intentSentence(i)}</p><div class="mchips">${tchips}<button class="tlink" data-act="intent-toggle" data-key="${t.key}">${open?"收起任务模型 ▾":"看任务模型 ▸"}</button>${qBtn(t,"intent:model")}</div>${qThread(t,"intent:model")}${open?intentCard(t,{ask:true,flat:true}):""}`
    :`<p class="tsent"><span class="faint">—</span> <span class="faint sm">这个任务没有开始档案</span></p>`;
  const pa=t.planVer?`plan:${t.planVer}`:null;
  const plan=t.x?`<p class="one">${esc(t.x.summary||"—")}${t.x.audit===false?' <span class="srcb">来自没通过核对的图解</span>':""}</p><div class="mchips"><span class="mchip">方案 ${esc(t.x.version)}</span>${pv?`<button class="mchip warn" data-act="scroll" data-to="deviations">方案改过 ${pv} 次 ↓</button>`:""}<button class="tlink" data-act="scroll" data-to="explain">看图解 ↓</button>${pa?qBtn(t,pa):""}</div>${pa?qThread(t,pa):""}`
    :`<p class="one"><span class="faint">智能体还没交方案</span></p>`;
  return `<div class="mm"><div class="mrow2"><span class="mk">任务</span><div class="grow">${task}</div></div><div class="mrow2"><span class="mk">方案</span><div class="grow">${plan}</div></div></div>`;
}
const DVK={intent_changed:"任务模型改过",check_removed:"检查项删了",check_changed:"判据改过",check_moved:"验的时间挪了",plan_changed:"方案改过",ask_unanswered:"没回答的发问",out_of_scope:"范围外改动",self_reported:"自述证据",human_question:"追问没回复"};
/* 一条偏离 → 链接（去哪看） */
function devLink(t,d){
  if(d.kind==="ask_unanswered")return {link:"去回答 ›",href:"#/waiting/ask-"+d.ref};
  if(d.kind==="out_of_scope")return {link:"看改动文件 ›",act:"to-file",path:d.ref};
  if(d.kind==="self_reported")return {link:"看证据 ›",act:"ev",id:d.ref};
  if(d.kind==="check_changed"){const c=t.checks.find(k=>k.id===d.ref);if(c&&c.changed)return {link:"看改了什么 ›",act:"ev-changed",id:d.ref};return {link:"看这一项 ↓",act:"scroll",to:"ck-"+d.ref}}
  if(d.kind==="check_removed"||d.kind==="check_moved")return {link:"看这一项 ↓",act:"scroll",to:"ck-"+d.ref};
  if(d.kind==="intent_changed")return {link:"看改了什么 ↓",act:"scroll",to:"deviations"};
  return {};
}
function linkHTML(t,x){return x.link?(x.href?`<a class="al" href="${x.href}">${esc(x.link)}</a>`:`<button class="al" data-act="${x.act}" data-key="${t.key}" data-id="${esc(x.id||"")}" data-path="${esc(x.path||"")}" data-to="${esc(x.to||"")}" data-what="${esc(x.what||"")}">${esc(x.link)}</button>`):""}
/* 「要你判断」= 服务端偏离里要人判断的几类 + 原「请留意」里偏离没覆盖的（智能体写的、测试改过、意见不改、依赖、头提交未核、新提交） */
function judgeItems(t){
  const g=gate(t); if(g.k==="merged"||g.k==="bypass")return [];
  const out=lvJudgeDev(t.dev).map(d=>Object.assign({kind:d.kind,tag:DVK[d.kind]||d.kind,text:d.text,ref:d.ref},devLink(t,d)));
  if(g.k!=="none")attention(t).filter(a=>!/^改到了图解没提的地方|先按建议做的发问你还没回答/.test(a.text)&&!(a.act==="ev-changed"&&out.some(x=>x.kind==="check_changed"&&x.ref===a.id)))
    .forEach(a=>out.push({kind:"legacy",tag:a.src==="智能体写的"?"智能体写的":"请留意",text:a.text,link:a.link,act:a.act,href:a.href,id:a.id,path:a.path}));
  return out;
}
function judgeHTML5(t){
  const g=gate(t); if(g.k==="merged"||g.k==="bypass")return "";
  const a=judgeItems(t);
  if(g.k==="none"&&!a.length)return "";
  const more=a.length>5&&!UI.jAll[t.key]?a.length-5:0;
  return `<div class="attn"><h3>要你判断 <small class="faint">· 只列例外；没列的都和开始时约定的一致</small></h3>${a.length?a.slice(0,more?5:a.length).map((x,n)=>{
    const anc=`deviation:${x.kind}${x.ref?":"+x.ref:""}`;
    return `<div class="ai jd k-${x.kind}"><span class="jtag">${esc(x.tag)}</span><span class="grow">${esc(x.text)}</span>${linkHTML(t,x)}${qBtn(t,anc)}</div>${qThread(t,anc)}`}).join("")+(more?`<button class="tlink jmore" data-act="j-all" data-key="${t.key}">还有 ${more} 条 ▸</button>`:a.length>5?`<button class="tlink jmore" data-act="j-all" data-key="${t.key}">收起 ▴</button>`:""):'<p class="muted sm">没有要你判断的例外</p>'}</div>`;
}

/* ── 第二层：偏离清单（S6） ── */
function deviationsHTML(t){
  const dv=t.dev||[], i=t.intent, H=t.intentH||[];
  const grp=(title,rows,empty)=>`<div class="dvg"><h3>${title}</h3>${rows.length?rows.join(""):`<p class="rnone">${empty}</p>`}</div>`;
  const row=(d,body)=>{const anc=`deviation:${d.kind}${d.ref?":"+d.ref:""}`;return `<div class="dvr k-${d.kind}"><span class="jtag">${esc(DVK[d.kind]||d.kind)}</span><div class="grow">${body||esc(d.text)}</div>${d.at?`<span class="faint xs nw">${esc(lvMd(d.at))}</span>`:""}${qBtn(t,anc)}</div>${qThread(t,anc)}`};
  /* 任务模型差异：最近一次的逐条差异服务端放在 attention.intent_changed.diff 里 */
  const ia=((t._v&&t._v.attention)||[]).find(a=>a.kind==="intent_changed");
  const iRows=dv.filter(d=>d.kind==="intent_changed").map(d=>{
    const df=ia&&ia.to&&`v${ia.to.version}`===d.ref?ia.diff:null;
    return row(d,`${esc(d.text)}${df?`<div class="idiff">${(df.removed||[]).map(s=>`<div class="ln del"><i>−</i>${esc(PART[s.part]||s.part)}：${esc(s.text)} ${srcTag(s.source)}</div>`).join("")}${(df.added||[]).map(s=>`<div class="ln add"><i>+</i>${esc(PART[s.part]||s.part)}：${esc(s.text)} ${srcTag(s.source)}</div>`).join("")}${(df.resourced||[]).map(o=>`<div class="ln"><i>~</i>${esc(PART[o.part]||o.part)}：${esc(o.text)} · 出处 ${srcTag(o.from)} → ${srcTag(o.to)}</div>`).join("")}</div>`:""}`)});
  const pRows=dv.filter(d=>d.kind==="plan_changed").map(d=>row(d));
  const cRows=dv.filter(d=>/^check_/.test(d.kind)).map(d=>row(d)).concat((t.checksDiff&&t.checksDiff.added||[]).map(code=>{const c=t.checks.find(k=>k.id===code);return `<div class="dvr k-check_added"><span class="jtag">检查项新加</span><div class="grow">新加 ${esc(code)}${c?`「${esc(c.name)}」`:""}</div></div>`})).concat((t.checksDiff&&t.checksDiff.unseen||[]).map(code=>{const c=t.checks.find(k=>k.id===code);return `<div class="dvr k-check_added"><span class="jtag">开工前你没看到</span><div class="grow">${esc(code)}${c?`「${esc(c.name)}」`:""} 是 GIX 替智能体拍进约定的</div></div>`}));
  const qa=[];
  (t.qa||[]).forEach(a=>qa.push(`<div class="dvr k-qa"><span class="jtag">智能体问</span><div class="grow">「${esc(a.q)}」${a.ans?`<div class="qa">${esc(a.ans.by)}答：${esc(a.ans.label||"")}${a.ans.quote&&a.ans.quote!==a.ans.label?` 「${esc(a.ans.quote)}」`:""}</div>`:`<div class="qa wait">还没回答 <a class="golink" href="#/waiting/ask-${esc(a.code)}">去回答 →</a></div>`}</div><span class="faint xs nw">${esc(a.at)}</span></div>`));
  ((t.fb||{}).questions||[]).forEach(q=>qa.push(`<div class="dvr k-human_question"><span class="jtag">${lvIsMe(q.by,ME)?"你":esc(lvWho(q.by,ME))}追问</span><div class="grow"><span class="qc">${esc(q.code)}</span>「${esc(q.text)}」${q.anchor?`<span class="faint xs"> · 问的是${esc(ANCH[q.anchor.kind]||q.anchor.kind)} ${esc(q.anchor.ref)}</span>`:""}${q.reply?`<div class="qa">${esc(lvWho(q.reply.by,ME))}答：${esc(q.reply.text)}</div>`:'<div class="qa wait">等智能体回答</div>'}</div><span class="faint xs nw">${esc(lvMd(q.at))}</span></div>`));
  ((t.fb||{}).rejects||[]).forEach(r=>qa.push(`<div class="dvr k-reject"><span class="jtag">${lvIsMe(r.by,ME)?"你":esc(lvWho(r.by,ME))}打回</span><div class="grow"><b>${esc(LV_REJ[r.reason]||r.reason)}</b> · 「${esc(r.text)}」${r.mr_iid?`<span class="faint xs"> · !${esc(r.mr_iid)}${r.note&&r.note.ok===false?" 上的备注没写上":" 上留了备注"}</span>`:""}</div><span class="faint xs nw">${esc(lvMd(r.at))}</span></div>`));
  const base=t.checksDiff?`相对开始档案 v${esc(t.checksDiff.baseline_version)}${i?`（${esc(lvMd(i.at))}）`:""}`:i?"":"这个任务没有开始档案，只列方案版本和问答";
  return `<section class="card dvcard" id="deviations"><div class="sec-h"><h2>偏离清单</h2><small>${base}</small><span class="sp xs faint">和开始时约定的不一样的地方，按类列全</span></div>
    ${i?grp("任务模型差异",iRows,H.length>1?"任务模型重交过，但内容没变":"任务模型只有 1 版，没改过"):""}
    ${grp("方案版本变化",pRows,t.x?"方案只有 1 版":"还没交方案")}
    ${t.checksDiff?grp("检查项差异",cRows,"检查项和开始时一样"):""}
    ${grp("中途问答",qa,"没有问答")}</section>`;
}
