/* 合入按钮文字（LF-D7、GH-D1）：本地托管项目由 GIX 在本机仓库合入，不跳外链；其余去各自的托管端合入 */
function mergeBtnLabel(t){return t&&t.forge==="local"?"合入（本机仓库）":`去 ${lvForge(t&&t.forge)} 合入 ${ICON.ext}`}
/* ════════════ 审阅页（Z3：一个任务只有一个详情页） ════════════ */
const UI={jAll:{},intentOpen:{},rej:{},rejErr:{},ckAll:{},chg:{},chgText:{},chgErr:{},showFailed:{},procQA:{},oldOpen:{},rvOpen:{},cmtAll:{},hlFile:null,hlRow:null};
const FH={};   /* 图解 iframe 高度缓存（按 src） */
const GLGRAY='<p class="xs faint glgray">证据不够，先别合入（门挡住了合入）</p>';
const ext=(label)=>`<a class="ext" href="#" data-act="ext" data-what="${esc(label)}">${esc(label)} ${ICON.ext}</a>`;
function nudgeText(t){
  const g=gate(t);
  if(g.r==="dep")return `继续做 ${t.ref}：${g.m.find(x=>x.k==="dep").text.replace(/^依赖 (\S+) 还没合入$/,"$1")} 合入后重新判定`;
  if(g.r==="yours"){const y=t.comments.filter(c=>c.who==="你"&&c.c==="没结论").pop();return `继续做 ${t.ref}：${y.t}`}
  if(t.nudge)return `继续做 ${t.ref}：${t.nudge}`;
  const m=(g.m||[])[0];return `继续做 ${t.ref}：${m?m.text:"补齐还缺的检查项"}`;
}
function askLink(t){const a=askOpen(t);return a?`<a class="golink" href="#/waiting/ask-${a.id}">它在等你回答 →</a>`:""}
function actionsHTML(t,from){
  const g=gate(t), nxt=from?nextAfter("rv-"+t.key):null;
  const next=from&&nxt?`<a class="nextone" href="${nxt.href}">下一件 →</a>`:"";
  const dunno=`<div class="qgen">${qBtn(t,"task:all","看不懂？追问")}${qThread(t,"task:all")}</div>`;
  if(g.k==="green"||g.k==="re"){
    const dis=g.k==="re";
    const box=UI.chg[t.key]?rejBox(t):"";
    return `<button class="btn human lg block" data-act="gitlab" data-key="${t.key}" ${dis?'disabled title="等判定完"':""}>${mergeBtnLabel(t)}</button>
      ${dis?'<p class="xs faint">等判定完再合；「打回」仍可用</p>':""}
      ${box||`<button class="btn block" data-act="chg-open" data-key="${t.key}">打回</button>`}
      ${dunno}${next}`;
  }
  if(g.k==="red"){
    if(g.r==="dep"){const d=g.m.find(x=>x.k==="dep");return `<p class="ca-say"><b>${esc(d.text)}</b></p><button class="btn block" data-act="nudge" data-key="${t.key}">复制催办指令</button><a class="tlink" href="#/tasks/${d.dep}">去 ${esc(T(d.dep).ref)} →</a>${askLink(t)}${dunno}${GLGRAY}`}
    if(g.r==="yours")return `<p class="ca-say">等智能体处理你的意见</p><button class="btn block" data-act="nudge" data-key="${t.key}">复制「${esc(nudgeText(t))}」</button>${dunno}${GLGRAY}`;
    const say=m=>m.k==="audit"?"按核对意见改图解":m.k==="fail"?"修好 "+m.text.split(" · ")[0]:m.k==="rule"?"补"+m.text.replace(/^没有/,""):m.k==="cmt"?"给"+m.text.replace(/^审核意见/,"").replace(/还没结论$/,"")+"一个结论":m.text.split(" · ")[0]+" 的证据";
    return `<div class="ca-say">智能体在补：${g.m.length>1?`<ol class="calist">${g.m.map(m=>`<li>${esc(say(m))}</li>`).join("")}</ol>`:esc(say(g.m[0]))}</div><button class="btn block" data-act="nudge" data-key="${t.key}">复制催办指令</button>${dunno}${GLGRAY}<p class="xs faint">门红不进等你；智能体补齐后门会变绿</p>`;
  }
  if(g.k==="none")return `<p class="ca-say">还没有合入请求 · 智能体现在：${esc(t.now)} · ${esc(t.ago)}</p>${askLink(t)}`;
  if(g.k==="merged"){const p=postChecks(t);return `<p class="ca-say"><b>已合入 ${esc(t.mr)}</b> · ${esc(t.merged.at)} · 合入人：${esc(t.merged.by)}</p>${p.length?p.map(c=>`<div class="row xs">${esc(c.id)} ${esc(c.kind)} ${stTag(c.st,c.why?c.why.replace("Remote 作业 77160 ",""):"")}</div>`).join(""):'<p class="xs muted">合入后检查项全过</p>'}`}
  return "";
}
function mbarHTML(t){
  const g=gate(t);
  if(g.k==="green"||g.k==="re")return `<div class="mbar"><button class="btn" data-act="chg-open" data-key="${t.key}">打回</button><button class="btn human grow" data-act="gitlab" data-key="${t.key}" ${g.k==="re"?"disabled":""}>${mergeBtnLabel(t)}</button></div>`;
  if(g.k==="red")return `<div class="mbar"><button class="btn grow" data-act="nudge" data-key="${t.key}">复制催办指令</button></div>`;
  if(g.k==="none"&&askOpen(t))return `<div class="mbar"><a class="btn human grow" href="#/waiting/ask-${askOpen(t).id}">它在等你回答 →</a></div>`;
  return "";
}
function mlinksHTML(t,g){
  if(g.k==="none"||g.k==="merged")return "";
  const dep=g.r==="dep"?g.m.find(x=>x.k==="dep"):null;
  return `<div class="mlinks">${dep?`<a class="tlink" href="#/tasks/${dep.dep}">去 ${esc(T(dep.dep).ref)} →</a>`:""}${qBtn(t,"task:all","看不懂？追问")}</div>`;
}
function missHTML(t,g){
  if(g.k!=="red")return "";
  return `<div class="missl"><h3>还缺 ${g.m.length} 项</h3>${g.m.map(m=>{
    const tag=`<span class="mtag m-${m.k}">${m.k==="miss"?"○ ":m.k==="fail"?"✕ ":m.k==="cmt"||m.k==="yours"?"◐ ":""}${esc(m.lab)}</span>`;
    const act=m.ev?`data-act="ev" data-key="${t.key}" data-id="${m.ev}"`:m.dep?`data-act="go" data-href="#/tasks/${m.dep}"`:`data-act="scroll" data-to="${m.go}"`;
    return `<button class="mi" ${act}>${tag}<span class="grow">${esc(m.text)}</span><span class="chev">›</span></button>`}).join("")}</div>`;
}
function attnHTML(t){
  const g=gate(t); if(g.k==="merged"||g.k==="none")return "";
  const a=attention(t);
  return `<div class="attn"><h3>要你留意</h3>${a.length?a.map(x=>`<div class="ai"><span class="ex">!</span><span class="grow">${esc(x.text)} <span class="srcb">${x.src}</span></span>${x.link?(x.href?`<a class="al" href="${x.href}">${esc(x.link)}</a>`:`<button class="al" data-act="${x.act}" data-key="${t.key}" data-id="${esc(x.id||"")}" data-path="${esc(x.path||"")}">${esc(x.link)}</button>`):""}</div>`).join(""):'<p class="muted sm">没有需要特别留意的</p>'}</div>`;
}
function conclHTML(t,from){
  const g=gate(t);
  const re=g.k==="re";
  const yb=re?`<div class="ybar" role="status">↻ 你打开后又有新提交 <b>${esc(S.recheck.commit)}</b>，正在重新判定</div>`:"";
  const watch=t.watch&&!t.merged?`<p class="watchl">${t.watch.ic} 需要留意 · ${esc(t.watch.t)} · ${esc(t.watch.d)}</p>`:"";
  const one=t.x?`<p class="one">${esc(t.x.summary)}${t.x.audit?"":' <span class="srcb">来自没通过核对的图解</span>'}</p>`:`<p class="one"><span class="faint">智能体还没交方案</span></p>`;
  const mr=t.mr?`合入请求 ${ext(t.mr)}`:"还没有合入请求";
  return `<section class="concl card" id="concl">
    <div class="cm">
      <div class="trow">${tyTag(t.type)}<h1><span class="ref">${esc(t.ref)}</span> ${esc(t.title)}</h1><span class="meta">${esc(t.repo)} · ${mr} · issue <a class="ext" href="#" data-act="ext" data-what="GitLab issue ${esc(t.ref)}">↗</a></span></div>
      ${yb}
      <div class="grow-row">${gateTag(g)}<span class="judge ${re?"struck":""}">${esc(judgeLine(t))}</span></div>
      ${watch}${one}${missHTML(t,g)}${attnHTML(t)}
      ${mlinksHTML(t,g)}
    </div>
    <aside class="ca">${actionsHTML(t,from)}</aside>
  </section>`;
}
function sizeTxt(x){return `${x.size} · ${x.words} / ${x.limit} 字 · ${x.audit?"核对通过":"核对没过"}`}
function xslot(file,view,cls,embed){return `<div class="xslot ${cls||""}" data-src="explain/${file}.html?view=${view}" data-embed="${embed?1:0}"></div>`}
function explainHTML(t){
  if(!t.x)return `<section class="xcard card" id="explain"><div class="xc-h"><h2>图解</h2></div><div class="xempty">智能体还没交方案<small>交了方案，这里显示最新一版图解；检查项和改动文件也会跟着出来</small></div></section>`;
  const x=t.x, big=x.size==="大版";
  const head=`<div class="xc-h"><h2>图解</h2><span class="xsz ${x.audit?"":"bad"}">${esc(sizeTxt(x))}</span>${big&&x.audit?`<a class="btn sm sp" href="#/explain/${t.key}">全屏 <kbd>F</kbd></a>`:""}</div>`;
  if(!x.audit&&!UI.showFailed[t.key])return `<section class="xcard card" id="explain">${head}<div class="xfail">图解没通过核对：${esc(x.auditWhy.join(" · "))} · 已退回智能体</div><div class="xfold"><button class="btn sm" data-act="show-failed" data-key="${t.key}">仍然看这一版</button><span class="faint xs">智能体按核对意见改完后，这里换成新的一版</span></div></section>`;
  const fail=!x.audit?`<div class="xfail">图解没通过核对：${esc(x.auditWhy.join(" · "))} · 已退回智能体</div>`:"";
  let body;
  if(x.file)body=xslot(x.file,big?"preview":"full","",true)+(big?`<div class="xmore"><a href="#/explain/${t.key}">看完整图解（含怎么证明的、关键流程图）→</a></div>`:"");
  else body=`<div class="xnative"><p class="xn1">${esc(x.summary)}</p><p class="faint xs">原型里只做了 6 份完整图解（#505、#501、#498、#511、#496、#507）；这份用摘要占位：${esc(x.size)} · ${esc(x.version)} · ${x.words} / ${x.limit} 字。</p></div>`;
  return `<section class="xcard card" id="explain">${head}${fail}${body}</section>`;
}
function ckRow(t,c){
  const post=c.st==="post"||c.when==="合入后";
  const st=c.st==="post"?`<span class="st idle">合入后由人看</span>`:post&&!t.merged?`<span class="st idle">合入后验</span>`:stTag(c.st,c.n);
  const reason=c.st!=="ok"&&c.st!=="post"?`<div class="ckwhy">${esc(c.why||c.from)}</div>`:c.changed?`<div class="ckwhy warn">! 第一次失败后被改过 · 看改了什么</div>`:"";
  const mk=ckMark(t,c);
  return `<button class="ck ${post?"post":""} ${c.st!=="ok"&&!post?"open":""} ${UI.hlRow===t.key+c.id?"flash":""}" id="ck-${c.id}" data-act="ev" data-key="${t.key}" data-id="${c.id}"><span class="cid">${esc(c.id)}</span><span class="cn">${esc(c.name)}${mk.tag?" "+mk.tag:""}</span><span class="ckind">${esc(c.kind)}</span><span class="cst">${st}</span><span class="ctier">${tierTag(c.tier)}</span><span class="chev">›</span>${reason}${mk.why}</button>${qThread(t,"check:"+c.id)}`;
}
function checksHTML(t){
  const c=checkCount(t);
  let body;
  if(!t.x&&!t.checks.length)body=`<p class="muted sm pad">还没有检查项 · 智能体交方案后，规则要求的会自动带上</p>`;
  else if(!t.checks.length&&t.noRule)body=`<div class="ckgrp"><h3>项目规则要求的 · 0</h3><p class="rnone">这类改动规则不要求检查（命中 ${esc(t.rules.join("、"))}：无）· 智能体也没加</p></div>`;
  else{
    const rule=t.checks.filter(k=>k.src==="rule"),self=t.checks.filter(k=>k.src==="self");
    /* S6：通过、和开始时一样的折叠起来，只展开要看的 */
    const all=UI.ckAll[t.key], quiet=k=>k.st==="ok"&&!lvCheckMark(t.checksDiff,k.id)&&!k.changed&&k.tier!=="self";
    let folded=0;const row=k=>{if(!all&&quiet(k)){folded++;return ""}return ckRow(t,k)};
    const rows=[];rule.forEach(k=>{rows.push(row(k));(t.ruleMiss||[]).filter(r=>r.after===k.id).forEach(r=>rows.push(`<div class="ck rmiss" id="rmiss"><span class="cid">—</span><span class="cn">规则要求 · 没有：${esc(r.cat)}</span><span class="ckind">${esc(r.cat)}</span><span class="cst">${stTag("miss","清单里没有")}</span><span class="ctier"></span><span class="chev"></span><div class="ckwhy">命中规则 ${esc(t.rules[0])} 要求${esc(r.cat)}；智能体删不掉，要补上</div></div>`))});
    const selfRows=self.map(row).join("");
    const ruleBody=rule.length?rows.join("")||'<p class="rnone">都通过，已折叠</p>':`<p class="rnone">命中规则：无${t.ruleNoneNote?` · <span class="faint">${esc(t.ruleNoneNote)}</span>`:""}</p>`;
    body=`<div class="ckgrp"><h3>项目规则要求的 · ${rule.length+(t.ruleMiss||[]).length}<small>${t.rules.length?"命中 "+esc(t.rules.join(" + ")):""}</small></h3>${ruleBody}${t.ruleNote?`<p class="rnone">${esc(t.ruleNote)}</p>`:""}</div>
      <div class="ckgrp"><h3>智能体自己加的 · ${self.length}</h3>${selfRows||(self.length?'<p class="rnone">都通过，已折叠</p>':'<p class="rnone">没有</p>')}</div>
      ${removedRows(t)}${folded||all?`<button class="tlink ckfold" data-act="ck-all" data-key="${t.key}">${all?"收起通过的 ▴":`另 ${folded} 项通过、和开始时一样 ▸`}</button>`:""}`;
  }
  const df=t.checksDiff, dn=df?(df.added||[]).length+(df.unseen||[]).length+(df.removed||[]).length+new Set((df.changed||[]).filter(x=>x.field!=="name").map(x=>x.code)).size:0;
  const sub=(t.checks.length?`合入前 ${c.ok}/${c.n} 通过${t.commit?` · 证据对的是最新提交 ${t.commit}`:""}`:"")+(df?` · 相对开始档案 v${df.baseline_version}：${dn?dn+" 处变化":"没变"}`:"");
  return `<section class="card ckcard" id="checks"><div class="sec-h"><h2>检查项 <small class="faint">· 逐条对照</small></h2><small>${esc(sub)}</small><span class="sp xs faint">点「›」看证据：来源、原始报告、测试代码</span></div>${body}</section>`;
}
function commentsHTML(t){
  const cm=t.comments||[]; if(!cm.length)return t.mr?`<section class="card cmcard" id="comments"><div class="sec-h"><h2>审核意见</h2><small>没有审核意见</small></div></section>`:"";
  const has=cm.filter(c=>c.c!=="没结论").length;
  const show=UI.cmtAll[t.key]?cm.map((c,i)=>[c,i]):cm.map((c,i)=>[c,i]).filter(([c])=>c.c!=="改了");
  const folded=cm.length-show.length;
  const concl=c=>c.c==="改了"?`<span class="cc ok">改了 · 提交 ${esc(c.commit)}</span>`:c.c==="不改"?`<span class="cc warn">不改 · ${esc(c.why)}</span>`:c.c==="范围外"?`<span class="cc">范围外 → 线索 <a href="#/tasks/leads/${c.lead}">${esc(c.lead)}</a></span>`:`<span class="cc bad">还没结论</span>`;
  return `<section class="card cmcard" id="comments"><div class="sec-h"><h2>审核意见 · ${cm.length} 条 · ${has} 条有结论</h2></div>
    ${show.map(([c,i])=>`<div class="cmt ${c.c==="没结论"?"open":""}" id="cmt-${i}"><span class="grow">「${esc(c.t)}」<small class="faint"> · ${esc(c.who)}</small></span>${concl(c)}</div>`).join("")}
    ${folded?`<button class="tlink" data-act="cmt-all" data-key="${t.key}">另 ${folded} 条已改 ▸</button>`:""}</section>`;
}
function filesHTML(t){
  if(!t.files)return `<section class="card fcard" id="files"><div class="fsum static"><b>改动文件</b><span class="muted">${t.unpushed?"还没推送":"还没有"}</span></div></section>`;
  const add=t.files.reduce((a,f)=>a+f[1],0),del=t.files.reduce((a,f)=>a+f[2],0),out=outScope(t);
  const sumTxt=`改了 ${t.files.length} 个文件 +${add} −${del} · ${out.length?`<b class="warnt">${out.length} 个图解没提</b>`:"都在方案写的影响范围里"}（测试文件不参与比对）`;
  const rows=t.files.map(f=>{const test=isTest(f[0]),ins=t.scope.includes(f[0]);
    const sc=test?'<span class="faint">测试 · 不参与比对</span>':ins?'<span class="okt">✓ 在影响范围里</span>':'<span class="chg">图解没提</span>';
    return `<tr class="${UI.hlFile===f[0]?"flash":""}" data-path="${esc(f[0])}"><td class="mono">${esc(f[0])}${f[3]?` <span class="faint xs">（${f[3]}）</span>`:""}</td><td class="r okt num">+${f[1]}</td><td class="r badt num">−${f[2]}</td><td>${sc}</td><td class="r">${ext("看改动")}</td></tr>`}).join("");
  return `<section class="card fcard" id="files"><details class="fold" data-act="fold" data-k="files-${t.key}" ${UI.rvOpen["files-"+t.key]?"open":""}><summary class="fsum"><b>改动文件</b><span class="muted">${sumTxt}</span></summary>
    <div class="tw"><table class="tbl"><thead><tr><th>文件</th><th class="r">+</th><th class="r">−</th><th>影响范围（图解里写的）</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></details></section>`;
}
const NK={stage:["◆","阶段"],ask:["?","发问"],ans:["↩","回答"],review:["✎","审核"],gate:["▣","门"],merge:["⤵","合入"],you:["✎","你"],copy:["·","你"]};
function nodeHTML(t,n,i){
  const k=NK[n.k]||NK.stage;
  let extra="";
  if(n.q)extra+=`<blockquote>${esc(n.q)}${n.opts?`<small>${esc(n.opts)}</small>`:""}${n.ask&&askOpen(t)?` <a class="golink" href="#/waiting/ask-${n.ask}">${S.asks[n.ask].mode==="stop"?"停着等你回答 →":"等你回答 →"}</a>`:""}</blockquote>`;
  if(n.quote)extra+=`<blockquote class="you">${esc(n.quote)}</blockquote>`;
  if(n.cm){const open=UI.rvOpen["n-"+t.key+i];extra+=`<button class="tlink" data-act="node-cm" data-k="n-${t.key}${i}">${open?"收起意见 ▾":"展开意见 ▸"}</button>${open?`<ul class="ncm">${n.cm.map(j=>{const c=t.comments[j];return c?`<li>「${esc(c.t)}」→ ${esc(c.c)}${c.commit?" · 提交 "+esc(c.commit):""}${c.why?" · "+esc(c.why):""}${c.lead?" · 线索 "+esc(c.lead):""}</li>`:""}).join("")}</ul>`:""}`}
  if(n.old){const open=UI.oldOpen[t.key];extra+=`<button class="tlink" data-act="old-open" data-key="${t.key}">${open?"收起这一版图解 ▾":"看这一版图解 ▸"}</button>${open?`<div class="oldx"><div class="oldbar">旧版 · 方案 v1 · ${esc(n.t)} · 已被 v2 取代 · 复现后发现多等也不会自己好，改为「回前台看画面动没动」</div>${xslot(n.old,"full","old")}</div>`:""}`}
  const hide=UI.procQA[t.key]&&!["ask","ans","review","you"].includes(n.k);
  return `<li class="nd ${n.k} ${hide?"hide":""}"><span class="ni">${k[0]}</span><div class="nb"><div class="nl"><span class="nt">${esc(n.t)}</span><span class="nk">${k[1]}</span><b>${esc(n.title)}</b>${n.note?`<span class="muted"> · ${esc(n.note)}</span>`:""}</div>${extra}</div></li>`;
}
function processHTML(t){
  const open=UI.rvOpen["proc-"+t.key]||CUR.anchor==="process";
  const nodes=t.tl.map((n,i)=>nodeHTML(t,n,i)).join("");
  const recent=!open&&gate(t).k==="none"?`<ol class="tl recent">${t.tl.slice(-2).map((n,i)=>nodeHTML(t,n,t.tl.length-2+i)).join("")}</ol>`:"";
  const deps=(t.deps||[]).map(d=>`依赖 <a href="#/tasks/${d}">${esc(T(d).ref)}</a>（${T(d).merged?"已合入":"还没合入"}）`).concat((t.depBy||[]).map(d=>`被 <a href="#/tasks/${d}">${esc(T(d).ref)}</a> 依赖`)).join("；")||"无";
  const rel=t.rel?`${esc(t.rel)}${S.rel[t.rel]&&!S.rel[t.rel].planning?` · <a href="#/releases/${t.rel}">${esc(blockSentence(t.rel).replace(/：.*/,""))} →</a>`:" · 规划中"}`:esc(t.relTxt||"不进版本");
  return `<section class="card pcard" id="process"><details class="fold" data-act="fold" data-k="proc-${t.key}" ${open?"open":""}><summary class="fsum"><b>过程</b><span class="muted">${esc(procLine(t))}</span></summary>
    <div class="pbody"><div class="row xs"><button class="tlink" data-act="proc-qa" data-key="${t.key}">${UI.procQA[t.key]?"看全部节点":"只看问答与审核"}</button><span class="faint">从上往下是时间；用时只算智能体在做的时间</span></div>
    <ol class="tl">${nodes}</ol>
    <p class="sess">会话：${esc(t.model)} · ${esc(t.dur)} · 约 ${yuan(t.cost)} · ${esc(t.tok)} · 本机 ~/gix/sessions/${t.num}/ <span class="faint">（只显示摘要）</span></p>
    <h3 class="arch-h">档案</h3>
    <dl class="kv"><dt>线索来源</dt><dd>${esc(t.src)}</dd><dt>关联 issue</dt><dd>${esc(t.links)}</dd><dt>命中的规则</dt><dd>${t.rules.length?t.rules.map(r=>`<a class="mono" href="#/rules?q=${encodeURIComponent(r)}">${esc(r)}</a>`).join(" + "):"无"}${t.hiRisk?` · 高风险（${esc(t.hiRisk)}）→ 大版`:""}</dd>
    <dt>依赖</dt><dd>${deps}</dd><dt>所在版本</dt><dd>${rel}</dd><dt>执行端与模型</dt><dd>${esc(t.model)}</dd>${t.waiverNote?`<dt>发版</dt><dd>${esc(t.waiverNote)}</dd>`:""}${t.attr?`<dt>归因</dt><dd>${esc(t.attr)}（根因代码 <a class="mono" href="#" data-act="code" data-key="${t.key}" data-ref="code:${t.rootCode}">${esc(t.rootCode)}</a>）</dd>`:""}</dl></div></details>${recent}</section>`;
}
function stickyHTML(t){
  const g=gate(t);
  const btn=g.k==="green"?`<button class="btn human sm2" data-act="gitlab" data-key="${t.key}">${mergeBtnLabel(t)}</button>`:g.k==="re"?`<button class="btn human sm2" disabled>${mergeBtnLabel(t)}</button>`:g.k==="red"?`<button class="btn sm2" data-act="nudge" data-key="${t.key}">复制催办指令</button>`:"";
  return `<div class="rvbar" id="rvbar" inert>${tyTag(t.type)}<b class="ref">${esc(t.ref)}</b><span class="tt ellip">${esc(t.title)}</span>${gateTag(g,true)}<span class="gdot ${g.k}"></span><span class="sp"></span>${btn}</div>`;
}
function reviewHTML(t,from){
  return `<div class="rvp" data-key="${t.key}">${stickyHTML(t)}${conclHTML(t,from)}${explainHTML(t)}${checksHTML(t)}${commentsHTML(t)}${filesHTML(t)}${processHTML(t)}${mbarHTML(t)}</div>`;
}
/* 吸顶条：滚过结论卡后出现（叠在内容上方，不改布局） */
function bindSticky(){
  const v=$("#view"), bar=$("#rvbar"), c=$("#concl"); if(!bar||!c)return;
  const upd=()=>{const on=c.getBoundingClientRect().bottom<v.getBoundingClientRect().top+8;bar.classList.toggle("on",on);bar.inert=!on};
  v.onscroll=upd; upd();
}

/* ════════════ 图解 iframe：自适应高度 + 引用 → 抽屉 ════════════ */
const XPOOL={};
function mountFrames(){
  $$(".xslot").forEach(s=>{
    const key=s.dataset.src+(s.classList.contains("old")?"#old":"");
    let f=XPOOL[key]; delete XPOOL[key];
    if(!f){f=document.createElement("iframe");f.className="xframe";f.setAttribute("scrolling","no");f.title="图解";f.src=s.dataset.src+"&theme="+effTheme();f.style.height=(FH[s.dataset.src]||480)+"px"}
    f.dataset.src=s.dataset.src; f.dataset.key=key; f.dataset.embed=s.dataset.embed;
    if(!f._bound){f._bound=1;f.addEventListener("load",()=>sendView(f))}
    s.appendChild(f); sendView(f);
  });
  for(const k in XPOOL){XPOOL[k].parentNode&&XPOOL[k].parentNode.removeChild(XPOOL[k]);delete XPOOL[k]}
}
function sendView(f){try{f.contentWindow.postMessage({type:"gix-view",embed:f.dataset.embed==="1"},"*")}catch(e){}}
function detachFrames(){const hold=$("#xhold");$$("#view iframe.xframe").forEach(f=>{XPOOL[f.dataset.key]=f;hold.appendChild(f)})}
function restoreFrames(){}
window.addEventListener("message",e=>{
  const f=$$("iframe.xframe").find(x=>x.contentWindow===e.source); if(!f)return;
  const d=e.data||{};
  if(d.type==="gix-height"&&d.h>0){f.style.height=d.h+"px";FH[f.dataset.src]=d.h}
  if(d.type==="gix-ref"){const t=CUR.page==="explain"?T(CUR.parts[1]):T(CUR.parts[1]);if(t&&typeof d.ref==="string")openRef(t,d.ref)}
});
function openRef(t,ref){
  if(ref.startsWith("check:")){openEv(t,ref.slice(6))}
  else if(ref.startsWith("code:")){openCode(t,ref.slice(5))}
}

/* ════════════ 证据抽屉 ════════════ */
const hex4=s=>{let h=0;for(const c of s)h=(h*31+c.charCodeAt(0))>>>0;return (h%65536).toString(16).padStart(4,"0")};
function codeBlock(o){
  const hl=new Set(o.hl||[]);
  const body=o.lines.map((l,i)=>{const n=(o.start||1)+i;const m=o.marks&&o.marks[i];return `<div class="ln ${hl.has(n)?"hl":""} ${m||""}"><i>${n}</i>${esc(l)}</div>`}).join("");
  return `<div class="code"><div class="code-h"><span class="p">${esc(o.path)}</span>${o.range?`<span>${esc(o.range)}</span>`:""}${o.commit?`<span>提交 ${esc(o.commit)}</span>`:""}<span class="sp">${ext("在托管端打开")}</span></div><div class="code-b">${body}</div></div>`;
}
function testSnippet(t,c){
  const dev=/真机/.test(c.kind),smoke=c.kind==="本机冒烟",man=c.kind==="人工看";
  if(man)return null;
  const base=t.files&&t.files.find(f=>isTest(f[0]));
  const path=dev?`remote/scenarios/${t.num}-${c.id.toLowerCase()}.yaml`:smoke?`smoke/${t.num}-${c.id.toLowerCase()}.spec.ts`:(base?base[0]:`test/${t.num}.test.ts`);
  if(t.num===501&&c.id==="C2")return {path,start:20,hl:[30],lines:['it("只切走 2 秒，不重新拉、不黑", async () => {','  const p = fakePlayer()','  await p.play()','  await p.tick(1_000)','  await p.background(2_000)','  await p.foreground()','  await p.tick(500)','  // 最后一帧没旧于 3 秒，不该重新拉取','  expect(p.blackFrames).toBe(0)','  ','  expect(p.reloadCount).toBe(0)','})']};
  if(dev)return {path,start:1,hl:[9],lines:[`name: ${c.name}`,`device: ${c.kind.replace(" 真机","")}`,"repeat: 5","steps:","  - open: demo/live.html","  - play: {}","  - wait: 2s","  - act: 场景动作","  - expect: 判断条件成立   # 判断条件","report: sealed"]};
  return {path,start:12,hl:[19],lines:[`it("${c.name}", async () => {`,"  const p = fakePlayer()","  await p.load(sample())","  await p.play()","  await p.tick(1_000)","  const r = p.snapshot()","  // 判断条件","  expect(r.ok).toBe(true)","})"]};
}
function evHTML(t,c,focusChanged){
  const src=c.from, srcK=/Remote/.test(src)?"Remote":/CI|流水线/.test(src)?"自动测试":/冒烟/.test(src)?"本机冒烟":"人工";
  const head=`<div class="dr-h"><div class="grow"><h3><span class="mono">${esc(c.id)}</span> ${esc(c.name)}</h3><div class="sub row wrap">${esc(c.kind)} · ${c.src==="rule"?"规则要求的":"智能体自己加的"} ${c.st==="post"?'<span class="st idle">合入后由人看</span>':stTag(c.st,c.n)}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>`;
  if(c.st==="miss"||c.st==="post"){
    return head+`<div class="dr-b"><div class="evrow"><span class="k">来源</span><span>${esc(srcK)} · ${esc(src)}</span></div><div class="evrow"><span class="k">证据级别</span>${c.st==="post"?tierTag("hum"):'<span class="faint">还没有证据</span>'}</div>
      <div class="evrow"><span class="k">结论</span><span>${esc(c.res||c.why||"还没有证据")}</span></div>
      ${c.st==="miss"&&!t.merged&&t.mr?`<div class="evrow"><span class="k"></span><button class="btn" data-act="nudge" data-key="${t.key}">复制催办指令</button></div>`:""}</div>`;
  }
  const fp=`测试 ${hex4(t.key+c.id+"t")} · 包 ${hex4(t.key+c.id+"p")}`;
  const ver=c.reuse?`验的是 ${c.reuse}，之后测试没变，复用`:`验的就是最新提交 ${t.commit}`;
  const sn=testSnippet(t,c);
  const reportLabel=/Remote/.test(src)?(c.two?null:`打开原始报告（${src}）`):/流水线/.test(src)?`打开原始报告（${src.replace("CI ","")}）`:/冒烟/.test(src)?`打开原始报告（${src.replace("本机冒烟封存报告 ","")}）`:null;
  const reports=c.two?c.two.map((j,i)=>ext(`打开原始报告（${i?"Android":"iPhone"} · Remote 作业 ${j}）`)).join(" "):reportLabel?ext(reportLabel):"";
  const changed=c.changed?`<div class="chgd ${focusChanged?"focus":""}" id="ev-changed"><h4>改了什么 <small>第一次失败后 · 11-16 10:12 · 提交 b7a1</small></h4><div class="code"><div class="code-h"><span class="p">test/fhls/foreground.test.ts</span><span>第 24 行</span><span class="sp">${ext("在 GitLab 打开")}</span></div><div class="code-b"><div class="ln del"><i>24</i>  await p.background(3_000)</div><div class="ln add"><i>24</i>  await p.background(2_000)</div></div></div><p class="sm">智能体写的理由：方案定的是旧于 3 秒才重新拉取，切走正好 3 秒落在边界上，测试时好时坏；改成 2 秒验「明显没超过」的情况。</p></div>`:"";
  const rg=c.rg?`<div class="code out"><div class="code-h"><b>改前红 / 改后绿</b><span>记录 run-${src.replace(/\D/g,"").slice(0,5)}-${c.id.slice(1)}</span></div><div class="code-b"><div class="ln bad"><i>改前</i>✕ 判断条件不成立：期望 ${esc(c.name)}，实际没有做到</div><div class="ln good"><i>改后</i>✓ 判断条件成立</div></div></div>`:"";
  return head+`<div class="dr-b">
    <div class="evrow"><span class="k">来源</span><span>${esc(srcK)} · ${esc(src)}</span></div>
    <div class="evrow"><span class="k">证据级别</span>${tierTag(c.tier)}</div>
    <div class="evrow"><span class="k">验的是哪一版</span><span>${esc(ver)} · <span class="mono faint">${fp}</span></span></div>
    <div class="evrow"><span class="k">结论</span><span>${esc(c.res||"判断条件成立")}</span></div>
    <div class="evrow"><span class="k">原始报告</span><span class="row wrap">${reports||'<span class="faint">人工勾选，没有原始报告</span>'}</span></div>
    ${changed}${sn?codeBlock(Object.assign({range:`第 ${sn.start}–${sn.start+sn.lines.length-1} 行`},sn)):""}${rg}
    <p class="xs faint">${c.reuse?"复用 · ":""}取到 11-16 ${c.st==="ok"?"12:2"+(c.id.slice(1)%10):"—"} · 存储：活跃（录屏日志 14 天后归档）</p></div>`;
}
function openEv(t,id,focusChanged){
  const c=t.checks.find(k=>k.id===id); if(!c){toast(`${t.ref} 没有检查项 ${id}`,{bad:true});return}
  if(DR.mode&&DR.mode!=="new")DR.hist.push(DR.cur);
  const hist=DR.hist.slice();
  openDrawer((hist.length?`<button class="drback" data-act="dr-back">${ICON.back} 返回</button>`:"")+evHTML(t,c,focusChanged),"ev",{cls:"wide"});
  DR.hist=hist; DR.cur={k:"ev",key:t.key,id};
  setQ("ev",id);setQ("code",null);
  if(focusChanged)setTimeout(()=>$("#ev-changed")?.scrollIntoView({block:"start"}),60);
}
/* ════════════ 代码抽屉 ════════════ */
const CODE={
 "src/fhls/foreground.ts:142":{start:134,commit:"c3d4",lines:["onForeground() {","  const st = this.player.state","  if (this.wasBackground) {","    this.wasBackground = false","  }","  if (st === \"playing\") {","    // 以前只看状态，不看画面","    const age = this.lastFrameAge()","    if (age > 3000) this.reload()","    else this.resume()","  }","  this.emit(\"foreground\")","}","","private lastFrameAge() {","  return now() - this.video.lastFrameAt","}"]},
 "src/fhls/foreground.ts:150-158":{start:146,commit:"c3d4",hl:[150,151,152,153,154,155,156,157,158],lines:["","private lastFrameAge() {","  return now() - this.video.lastFrameAt","}","private reload() {","  const at = this.player.currentTime","  this.video.pause()","  this.source.reopen()","  this.player.seek(at)","  this.video.play()","  this.reloads++","}","}"]},
 "src/fhls/foreground.ts:120":{start:112,commit:"6a10",lines:["onForeground() {","  const st = this.player.state","  if (st !== \"playing\") return","  this.waitFrame(","    // 回前台后等画面回来的时间","    15_000,","  )","  this.emit(\"foreground\")","}"].concat(["","","","","","","",""])},
 "src/abr/controller.ts:88":{start:80,commit:"a7e2",lines:["pick(seg: SegStat) {","  if (this.manual) return this.cur","  this.slow = seg.speed < this.cur.need ? this.slow + 1 : 0","  if (this.slow >= 2) {","    this.slow = 0","    this.stableSince = 0","    return this.down()","  }","  if (seg.speed > this.up().need) {","    this.stableSince ||= now()","    if (now() - this.stableSince >= 10_000) return this.up()","  }","  return this.cur","}"]},
 "src/abr/controller.ts:131":{start:123,commit:"a7e2",lines:["onUserPick(q: Quality) {","  this.cur = q","  this.manual = true","  this.slow = 0","}","","onReload() {","  // 刷新页面后仍算手动选过","  this.manual = store.get(\"abr.manual\") === \"1\"","}"]},
 "src/ui/settings/list.ts:30":{start:22,commit:"5b10",lines:["export const items = [","  { key: \"quality\", label: \"清晰度\" },","  { key: \"danmaku\", label: \"弹幕\" },","  { key: \"speed\", label: \"倍速\" },","  { key: \"cache\", label: \"清除缓存\" },","  ","  ","  ","  { key: \"about\", label: \"关于\", open: openAbout },","]"]},
 "src/ui/settings/about.ts:12":{start:4,commit:"5b10",lines:["import { build } from \"../../build-info\"","","export function openAbout() {","  const page = sheet(\"关于\")","  page.add(row(\"版本\", build.version))","  page.add(row(\"构建\", build.commit))","  page.onBack(() => page.close())","  ","  page.show()","}"]},
 "docs/integration.md:40":{start:32,commit:"e91f",lines:["## 设置项","","| 设置项 | 默认 | 说明 |","|---|---|---|","| autoQuality | true | 弱网时自动降清晰度 |","| lowLatency | false | 低延迟直播 |","","### 5.2.8 新增","- `startQuality`：起播清晰度，示例：","  ```js","  player.set({ startQuality: \"360p\" })","  ```"]},
 "src/demux/mp4/demuxer.ts:212":{start:204,commit:"4d8c",lines:["readHeader(moov: Box) {","  const traks = moov.children(\"trak\")","  // 以前固定取第一路","  // const v = traks[0]","  const v = traks.find(t => t.handler === \"vide\")","  if (!v) return this.skipVideo()","  this.codec = v.sampleEntry()","  this.timescale = v.mdhd.timescale","  return this.codec","}"]},
 "src/player/switch/clock.ts:57":{start:49,commit:"5c81e0a",lines:["latency() {","  // 当时从页面打开算","  return this.pageStart - this.liveEdge","}"]},
};
function codeOf(ref){
  const m=/^(.*):(\d+)(?:-(\d+))?$/.exec(ref); const path=m?m[1]:ref, line=m?+m[2]:1;
  const c=CODE[ref]; if(c)return Object.assign({path,line,hl:c.hl||[line]},c);
  const lines=[];for(let i=0;i<17;i++)lines.push(i===8?"  // 被引用的这一行":"  ");
  return {path,line,start:Math.max(1,line-8),hl:[line],commit:"—",lines};
}
function openCode(t,ref){
  const c=codeOf(ref);
  const lab=t&&t.xf?(EXPLAIN[t.xf].refs.find(r=>r.ref==="code:"+ref)||{}).label:"";
  if(DR.mode&&DR.mode!=="new")DR.hist.push(DR.cur);
  const hist=DR.hist.slice();
  openDrawer((hist.length?`<button class="drback" data-act="dr-back">${ICON.back} 返回</button>`:"")+`<div class="dr-h"><div class="grow"><h3>代码 <span class="mono">${esc(c.path)}:${esc(ref.split(":").pop())}</span></h3><div class="sub">${lab?`从图解「${esc(lab)}」引用打开 · `:""}提交 ${esc(c.commit)}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
    <div class="dr-b">${codeBlock({path:c.path,range:`${c.start}–${c.start+c.lines.length-1}`,commit:c.commit,start:c.start,hl:c.hl,lines:c.lines})}<p class="xs faint">引用行前后各 8 行，被引用行高亮；代码横向可滚，不折行。</p></div>`,"code",{cls:"wide"});
  DR.hist=hist; DR.cur={k:"code",key:t?t.key:null,ref};
  setQ("code",ref);setQ("ev",null);
}
function drBack(){const p=DR.hist.pop();const hist=DR.hist.slice();DR.mode=null;if(!p)return;const t=T(p.key);if(p.k==="ev")openEv(t,p.id);else openCode(t,p.ref);DR.hist=hist}

/* ════════════ 图解全屏（只给大版） ════════════ */
function explainFull(t){
  const g=gate(t), c=checkCount(t);
  return `<div class="fswrap"><div class="fshead"><a class="btn sm" href="#/tasks/${t.key}#explain">${ICON.back} 回审阅页</a><b>${esc(t.ref)} ${esc(t.title)}</b><span class="faint">${esc(t.x?sizeTxt(t.x):"")}</span><span class="sp faint xs"><kbd>Esc</kbd> 回审阅页</span></div>
    <div class="fsgrid"><div class="fsleft">${t.x&&t.x.file?xslot(t.x.file,"full"):`<div class="xnative">${esc(t.x?t.x.summary:"还没交方案")}</div>`}</div>
    <aside class="fsright card">${gateTag(g)}<p class="sm muted">${esc(judgeLine(t))}</p><p class="sm">检查项 ${c.ok}/${c.n} 通过</p><div class="stack s8">${actionsHTML(t,false)}</div></aside></div></div>`;
}
