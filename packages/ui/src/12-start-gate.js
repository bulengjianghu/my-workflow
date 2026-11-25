"use strict";
/* ════════════ 12-start-gate：开始门（P1，第 17 版 S1–S8、验收项 d） ════════════
   开始门卡（start）和立项卡（intake）共用一套确认组件：一句话 → 任务图（按将生效的条文画）→ 有出处的一组 → 确认区（推断，逐条 ✓ ✕、就地改写）
   → 智能体自己定的 → 方向题（四段 + 怎么验）→ 右栏：值不值得做、代价、决定（gix#10018：选了哪个决定就地出对应内容和一个提交按钮——
   确认上方只列「这次确认会改变什么」，退回就地出意见框，全部条文和出处收进「查看全部条文」折叠）。
   确认后读服务端唯一一份开工约定 start_contract（#/contract/<任务>）：一句话、任务图、条文、方向、回看都从它读；要改先「撤销确认」（start_revoke）。
   挂载：11-live.js 只加了读卡（S.startCards）和「等你」队列两行；这里包一层 renderWaiting / pageHTML / crumbHTML，并接管有条文的立项卡。 */

const SG={};
const SG_PART={now:"现在",goal:"做完",out:"不做",done:"怎么算做到",how:"大致怎么做"};
const SG_ORDER=["now","goal","out","done","how"];
const SG_ORIGIN={you:"你确认过的",agent:"开工时智能体的理解，你没确认过",ai:"智能体自己定的 · 可推翻"}; // 来历（origin）：和原型 ORG、服务端一致；不是出处 source.kind
const SG_SRC={issue:"issue 原文",lead:"线索",code:"代码",rule:"规则",human:"人说的",inferred:"推断",agent:"智能体定的",design:"架构设计"};
/* 融合 W3 G1：结构条文（id a1..，由开始档案 intent.structure 派生）单列在「架构落点」一块；不改结构的任务没有这一块，其余照旧 */
const sgIsArch=it=>/^a\d+$/.test(String(it&&it.id||""));
const SG_MCHG={touch:"动到",add:"新增",change:"改",remove:"撤掉"};
/* 代价里的难撤回：智能体写的 + GIX 按路径补的 + 智能体按架构台判定声明的（标「架构台判」，G2） */
function sgHard(cost){const h=cost.hard||[];return [...h,...(cost.hard_auto||[]).filter(x=>!h.includes(x)),...(cost.hard_arch||[]).filter(x=>!h.includes(x)).map(x=>x+"（架构台判）")]}
/* 架构落点：动到的模块 + 约定的连线（落点图由智能体内联在任务图解里，按架构台目标态样式画）+ 结构条文逐条 ✓ ✕ */
function sgLandHTML(land,rows,o){
  if(!land&&!rows.length)return "";
  // 第三轮 S2 走查补丁：有图例、又没有结构条文时，这一块只剩「只是落点」几句套话——动到的模块图例里已经有了，整块不出
  if(o.legend&&!rows.length)return land&&land.sketch?"":`<p class="xs faint sg-nosk">这次没交草图：放行门不核结构偏离</p>`;
  const L=land||{modules:[],links:[],sketch:false};
  const mods=!o.legend&&(L.modules||[]).length?`<p class="sm sg-land"><span class="faint">落点</span> ${L.modules.map(m=>`<span class="pill ${m.change==="touch"?"":"k"}">${esc(m.name)}${m.change==="touch"?"":" · "+esc(SG_MCHG[m.change]||m.change)}</span>`).join(" ")}</p>`:"";
  const sk=L.sketch?(L.sketch_stale?`<p class="xs warnt">你改过结构条文，草图原文还是改之前的：智能体按你的改写更新草图后走回开始门重交</p>`:`<p class="xs faint">草图原文${o.ro?"已":"随确认"}存进约定；放行门按它核对结构偏离（只提示，不拦）</p>`):`<p class="xs faint">这次没交草图：放行门不核结构偏离</p>`;
  return `<section class="card sg-blk sg-arch" id="${esc(o.id)}"><div class="sg-bh"><b>架构落点</b><small>${o.ro?"这次约定的结构改动":"这次动到的模块和约定的结构改动；对的点 ✓，不对点 ✕ 就地改"}</small></div>${mods}
    ${rows.length?`<ul class="sg-list">${rows.join("")}</ul>`:'<p class="sm faint">只是落点，没有结构改动。</p>'}${sk}<p class="xs faint">落点图在上面的任务图解里（约定要加的画成目标态）</p></section>`;
}

function sgSt(c){
  if(!SG[c.code]){const pre=(c.start&&c.start.prefill)||{};SG[c.code]={rev:{},ans:Object.assign({},pre),ok:{},dec:null,why:"",srcOpen:false,hint:null,busy:false}}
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

/* ── gix#10014：首屏分层（L-43 A/B/C、L-42）──
   这件事（三句人话，没写过退回一句话）→ 任务图解直接嵌着显示（没画图就显示智能体写的理由）+「要图 / 看不懂」
   → 要你拍板的（推断、智能体自己定的、方向题，默认展开、醒目）→ 有出处的 N 条 · 展开（三栏任务图就是条文区，每句只在这里出现一次）。
   出处和理由默认收起，点「出处」「理由」再看。 */
const SG_XW="【要图】请补一张图解", SG_XU="【看不懂】";
/* 推断类：没核实的推断，和人确认过、但原本是推断的（出处记「…（原为推断）」） */
const sgWasInf=it=>sgKind(it)==="inf"||!!(it.source&&it.source.kind==="human"&&/原为推断/.test(it.source.ref||""));
/* gix#10017：三句人话下面可选的逐项列表（每项一行：现在 → 改后），每句 / 每行可带指回编号（rf 把编号画成可点的小标） */
function sgPlainHTML(plain,line,rf){
  const R=rf||(()=>""), rs=(plain&&plain.refs)||{};
  if(!(plain&&plain.problem))return `<p class="sg-line">${esc(line)}</p>`;
  const each=(plain.each||[]).length?`<ul class="sg-each" aria-label="逐项">${plain.each.map(r=>`<li>${r.what?`<b class="sg-ew">${esc(r.what)}</b>`:""}<span class="sg-en">${esc(r.now)}</span><span class="sg-ea" aria-hidden="true">→</span><span class="sg-eb">${esc(r.after)}</span>${R(r.refs)}</li>`).join("")}</ul>`:"";
  return `<dl class="sg-plain"><dt>出了什么问题</dt><dd>${esc(plain.problem)}${R(rs.problem)}</dd><dt>对你有什么影响</dt><dd>${esc(plain.impact)}${R(rs.impact)}</dd><dt>打算怎么改</dt><dd>${esc(plain.change)}${R(rs.change)}</dd></dl>${each}`;
}
/* 指回编号 → 点了去哪（和服务端核对同一套规则，审核 RV-a5d99be3 第 1、3 条）：
   s3 → 本页条文 s3；C2 → 有任务时（ck = 任务现有的检查项编号）只认真实检查项：条文明确绑着它（方向验收带的检查项）就跳到那条，
   否则去任务页、定位并高亮那条检查项（条文里写着「C2：」不算绑定，审核 RV-f98c4e8c 第 3 条）；立项卡还没有任务（ck 为 null）时只认「怎么算做到」里以「C2：」开头的那条。
   对不上的编号照样显示、不可点 */
function sgRefNorm(r){const t=String(r||"").trim();let m=/^(?:s|条文\s*)(\d+)$/i.exec(t);if(m)return "s"+Number(m[1]);m=/^C(\d+)$/i.exec(t);return m?"C"+Number(m[1]):null}
const sgDoneCode=x=>{const m=x&&x.part==="done"?/^\s*C(\d+)\s*[：:]/.exec(x.text||""):null;return m?"C"+Number(m[1]):null};
function sgRefTarget(items,r,ck){
  // 开工约定视图里服务端已换成约定条文 id（含回开始门授权加的 b:K-n:1、方向验收 dir:q），本页有这条就直接跳
  const raw=String(r||"").trim();if(items.some(x=>x.id===raw))return {id:raw};
  const n=sgRefNorm(r);if(!n)return null;
  if(n[0]==="s")return items.some(x=>x.id===n)?{id:n}:null;
  if(ck){if(!ck.includes(n))return null;const it=items.find(x=>x.check===n);return it?{id:it.id}:{check:n}}
  const it=items.find(x=>sgDoneCode(x)===n);return it?{id:it.id}:null;
}
function sgRefsFn(prefix,items,ck,taskKey){
  // 小标写「条文 N」：N 是这条在本页条文里的位置（约定页上授权加的、方向验收也有个人能读的号）
  const pos=id=>{const k=items.findIndex(x=>x.id===id);return k<0?null:k+1};
  return refs=>(refs||[]).length?`<sup class="sg-refs">${refs.map(r=>{const n=sgRefNorm(r), g=sgRefTarget(items,r,ck), p=g&&g.id?pos(g.id):null, lab=n&&n[0]==="C"?n:p?"条文 "+p:n?"条文 "+n.slice(1):r;
    // 第三轮 S1-c：「条文 N」收成上标 N（标题里写全称），C 编号照旧
    const sup=/^条文 /.test(lab)?lab.slice(3):lab;
    return g&&g.id?`<button class="sg-ref" data-sg="ref" data-t="sg-${esc(prefix)}-${esc(g.id)}" title="跳到 ${esc(lab)}">${esc(sup)}</button>`
      :g&&g.check&&taskKey?`<button class="sg-ref" data-sg="refck" data-k="${esc(taskKey)}" data-ck="${esc(g.check)}" title="去任务页看这条检查项">${esc(sup)}</button>`
      :`<span class="sg-ref off" title="没找到 ${esc(lab)}">${esc(sup)}</span>`}).join("")}</sup>`:"";
}
/* 三句人话的「打算怎么改」跟着方向走（三句本身原样存）：选了方向就换成所选方向的话（选项的一句话，没写就用做法和会怎样；多道题按题拼），
   还有题没选就注明等你定。确认后读开工约定 direction[].change（服务端 optChange 同一规则） */
const sgOptChange=o=>{const l=String(o.line||"").trim(), e=String(o.effect||"").trim();return l||`${o.label}${e?"："+e:""}`};
function sgChangeOf(plain,picked,pending){
  if(!plain||!plain.problem)return plain||null;
  const parts=picked.filter(Boolean);
  const change=parts.length?parts.join("；"):plain.change;
  return Object.assign({},plain,{change:pending?`${change}（${parts.length?"还有":"从哪个"}方向${parts.length?"题":"做"}，等你在下面定）`:change});
}
function sgPlainOf(c,st){
  const qs=(c.questions||[]).filter(q=>(q.options||[]).length);
  const picked=qs.map(q=>{const o=q.options.find(x=>x.id===st.ans[q.id]);return o?sgOptChange(o):null});
  return sgChangeOf(c.start&&c.start.plain,picked,picked.some(x=>!x));
}
/* 图的位置：图直接显示 / 「智能体判断不需要图解：理由」/ 两样都没有就照实说；下面一排反馈按钮 */
function sgXHTML(url,noExplain,btns){
  const p=url?lvExplainPath(url):null;
  const body=p?xslot(p,"full","",true):noExplain?`<p class="sg-nox">智能体判断不需要图解：${esc(noExplain)}</p>`:`<p class="sg-nox none">智能体没画图，也没写为什么不画</p>`;
  return `<div class="sg-x" aria-label="任务图解">${body}<div class="sg-xb">${btns}</div></div>`;
}
/* gix#10017：写了要点的条文先显示要点，原条文和出处 / 理由收在「原文」里 */
function sgGistHTML(it){
  const src=it.source&&it.source.kind!=="agent"&&it.source.kind!=="inferred"?sgSrcTxt(it.source):"";
  const why=it.source&&it.source.kind==="agent"&&it.source.why?it.source.why:"";
  return `<b class="sg-gist">${esc(it.gist)}</b><details class="sg-more sg-orig"><summary>原文</summary><div class="xs">${esc(it.text)}</div>${src||why?`<div class="xs faint">${why?"理由：":"出处："}${esc(why||src)}</div>`:""}</details>`;
}
/* 出处 / 理由：默认收起 */
function sgMoreHTML(it){
  const src=it.source&&it.source.kind!=="agent"&&it.source.kind!=="inferred"?sgSrcTxt(it.source):"";
  const why=it.source&&it.source.kind==="agent"&&it.source.why?it.source.why:"";
  if(!src&&!why)return "";
  return `<details class="sg-more"><summary>${why?"理由":"出处"}</summary><div class="xs faint">${esc(why||src)}</div></details>`;
}
/* 卡所属任务在界面上的 key（立项卡还没建任务时为 null） */
function sgTaskKey(c){const r=c.task&&c.task.ref;return r&&typeof lvRefKey==="function"?lvRefKey(r,c.project):null}
/* 三栏任务图（有出处的条文区）：现在 → 做完 → 怎么算做到，不做 / 大致怎么做放底下；每条只在这里出现一次 */
function sgTreeHTML(c,st,items,ro,row){
  const col=part=>{const xs=items.filter(x=>x.part===part);return xs.length?`<ul class="sg-list">${xs.map(x=>row(x)).join("")}</ul>`:`<div class="sg-node empty">—</div>`};
  const low=["out","how"].filter(p=>items.some(x=>x.part===p));
  return `<div class="sg-dia" aria-label="任务图"><div class="sg-col"><div class="sg-ch">现在</div>${col("now")}</div><div class="sg-arr">→</div>
    <div class="sg-col"><div class="sg-ch">做完</div>${col("goal")}</div><div class="sg-arr">→</div>
    <div class="sg-col"><div class="sg-ch">怎么算做到</div>${col("done")}</div></div>
    ${low.map(p=>`<div class="sg-out"><span class="sg-ch">${SG_PART[p]}</span><ul class="sg-list">${items.filter(x=>x.part===p).map(x=>row(x)).join("")}</ul></div>`).join("")}`;
}

/* ── 一条条文：✓ ✕；✕ 就地展开「删掉 / 改成…」 ── */
function sgRowHTML(c,st,it,ro){
  const r=st.rev[it.id], e=r&&r.mode==="rep"&&String(r.text||"").trim()?r.text.trim():null;
  const gist=!r&&it.gist;
  const txt=r&&r.mode==="del"?`<s>${esc(it.text)}</s> <span class="pill k">你删掉了</span>`:e?`<b>${esc(e)}</b> <span class="pill k">你改过</span><div class="xs faint">原来：${esc(it.text)}</div>`:gist?sgGistHTML(it):esc(it.text);
  const src=`<span class="sg-src ${sgKind(it)}">${esc(sgKind(it)==="inf"?"推断 · 请确认":sgKind(it)==="agent"?"智能体定的 · 可推翻":SG_SRC[it.source&&it.source.kind]||"")}</span>`;
  const why=gist?"":sgMoreHTML(it);
  const btns=ro?"":`<span class="sg-ox ${r?"no":st.ok[it.id]?"yes":""}"><button data-sg="ok" data-c="${esc(c.code)}" data-id="${esc(it.id)}" aria-label="对" title="对">✓</button><button data-sg="no" data-c="${esc(c.code)}" data-id="${esc(it.id)}" aria-label="不对" title="不对，就地改">✕</button></span>`;
  const ed=r&&!ro?`<div class="sg-rev"><label><input type="radio" name="rv-${esc(c.code)}-${esc(it.id)}" data-sgc="mode" data-c="${esc(c.code)}" data-id="${esc(it.id)}" value="del" ${r.mode==="del"?"checked":""}> 删掉</label>
      <label><input type="radio" name="rv-${esc(c.code)}-${esc(it.id)}" data-sgc="mode" data-c="${esc(c.code)}" data-id="${esc(it.id)}" value="rep" ${r.mode==="rep"?"checked":""}> 改成</label>
      ${r.mode==="rep"?`<textarea class="ta" rows="2" data-sgi="text" data-c="${esc(c.code)}" data-id="${esc(it.id)}" placeholder="${it.part==="now"?"现在实际是怎样":"改成什么（你的原话）"}">${esc(r.text||"")}</textarea>${sgRevOK(r)?"":'<span class="errtxt">写上改成什么；说不清就整张退回重写</span>'}`:""}
      <button class="tlink" data-sg="undo-rev" data-c="${esc(c.code)}" data-id="${esc(it.id)}">撤回这条修订</button></div>`:"";
  return `<li class="sg-row ${r?"rev":""}" id="sg-${esc(c.code)}-${esc(it.id)}"><span class="sg-part">${SG_PART[it.part]||it.part}</span><div class="grow">${txt} ${src}${why}${ed}</div>${btns}</li>`;
}

/* ── 方向题（第三轮 S1-a）：首屏只有题干一句、每个选项一行（做法 —— 选它会怎样）、建议一行；
   情境、会怎样 / 好处 / 代价 / 怎么验的对照表、选错的代价收进「为什么问」，默认收起。选项旧卡没写 short 就用「会怎样」那句 ── */
const sgShort=o=>String(o.short||o.effect||"").trim();
function sgDirHTML(c,st,ro){
  return (c.questions||[]).filter(q=>(q.options||[]).length).map(q=>{
    const os=q.options, sug=q.suggestion, so=sug?os.find(o=>o.id===sug.option):null;
    const row=(lab,k)=>os.some(o=>o[k])?`<tr><th>${lab}</th>${os.map(o=>`<td class="${st.ans[q.id]===o.id?"on":""}">${esc(o[k]||"—")}</td>`).join("")}</tr>`:"";
    const prev=c.start&&c.start.prefill&&c.start.prefill[q.id];
    const why=`<details class="sg-why" ${st.whyOpen&&st.whyOpen[q.id]?"open":""} data-sg-why="${esc(c.code)}" data-q="${esc(q.id)}"><summary>为什么问 · 每个选项的例子、代价、怎么验 ›</summary>
      ${q.situation?`<p><b>情境：</b>${esc(q.situation)}</p>`:""}
      <div class="tw"><table class="tbl sg-qt"><thead><tr><th></th>${os.map(o=>`<th>${esc(o.id)} ${esc(o.label)}</th>`).join("")}</tr></thead><tbody>
      ${row("会怎样","effect")}${row("好处","pros")}${row("代价","cons")}
      <tr class="sg-verify"><th>怎么验</th>${os.map(o=>`<td class="${st.ans[q.id]===o.id?"on":""}">${o.verify?`选 ${esc(o.id)} 时验：${esc(o.verify)}`:'<span class="faint">（没写）</span>'}</td>`).join("")}</tr></tbody></table></div>
      <div class="sg-cards">${os.map(o=>`<div class="sg-oc ${st.ans[q.id]===o.id?"on":""}"><b>${esc(o.id)} ${esc(o.label)}</b>${o.effect?`<p><span class="faint">会怎样</span> ${esc(o.effect)}</p>`:""}${o.pros?`<p><span class="faint">好处</span> ${esc(o.pros)}</p>`:""}${o.cons?`<p><span class="faint">代价</span> ${esc(o.cons)}</p>`:""}<p><span class="faint">怎么验</span> ${esc(o.verify||"（没写）")}</p></div>`).join("")}</div>
      ${q.wrong_cost?`<p><b>选错的代价和能否撤回：</b>${esc(q.wrong_cost)}</p>`:""}</details>`;
    return `<div class="sg-q" id="sg-q-${esc(c.code)}-${esc(q.id)}"><p class="sg-qt1">${esc(q.text)}</p>
      <div class="sg-qopts">${os.map(o=>`<label class="sg-qo ${st.ans[q.id]===o.id?"on":""} ${ro?"dis":""}"><input type="radio" name="q-${esc(c.code)}-${esc(q.id)}" data-sgc="ans" data-c="${esc(c.code)}" data-q="${esc(q.id)}" value="${esc(o.id)}" ${st.ans[q.id]===o.id?"checked":""} ${ro?"disabled":""}> <b>${esc(o.id)} ${esc(o.label)}</b>${sgShort(o)?` <span class="sg-qs">—— ${esc(sgShort(o))}</span>`:""}</label>`).join("")}</div>
      ${so?`<p class="sm sg-qsug"><b>建议 ${esc(so.id)}</b>${sug.reason?"："+esc(sug.reason):""}</p>`:""}
      ${prev?`<p class="xs faint">撤销前你选的是 ${esc(prev)}；这次仍要你重新选</p>`:""}
      ${why}
      ${!ro&&st.ans[q.id]?`<button class="btn sm human" data-sg="goconfirm" data-c="${esc(c.code)}">选好了，去确认 ↓</button>`:""}</div>`}).join("");
}

/* P4（X3）：方向选项旁直接进确认清单——选中这个方向并打开「你确认的 · 生效 N 条」 */
function sgPickGo(c,q,o){return `<button class="btn sm human sg-pickgo" data-sg="pickgo" data-c="${esc(c.code)}" data-q="${esc(q.id)}" data-o="${esc(o.id)}">选 ${esc(o.id)}，去确认 ↓</button>`}

/* ── gix#10016「怎么审」：默认收成一行（审法 · 谁配的 · GIX 建议和依据），点「改」才展开；人改过的随确认生效、来历「你配的」 ── */
const SG_EFF={low:"低",medium:"中",high:"高",xhigh:"很高",max:"最高"};
const SG_RVK={codex:"Codex",claude:"Claude",glm:"GLM"};
const SG_RVBY={human:"你配的",project:"项目默认",gix:"GIX 建议"};
const SG_TIER={skip:"免审",standard:"标准",strong:"加强"};
const sgRvBlk=c=>(c.start&&c.start.review)||null;
const sgRvPlan=(c,st)=>st.rv||((sgRvBlk(c)||{}).prefill)||null;
function sgRvText(p){
  if(!p)return "";
  if(p.mode==="skip")return "免审，你自己把关";
  const rs=p.rounds&&p.rounds.length?p.rounds:[{}];
  return `审 ${rs.length} 轮：`+rs.map((r,k)=>`第 ${k+1} 轮 ${[r.reviewer?SG_RVK[r.reviewer]||r.reviewer:"默认审核者",r.model,r.effort?"强度"+(SG_EFF[r.effort]||r.effort):null].filter(Boolean).join(" · ")}`).join("；")+(p.note?"；带一段给审核者的提示":"");
}
/* 发给服务端的审法：只留填了的字段 */
function sgRvBody(p){return {mode:p.mode,rounds:p.mode==="skip"?[]:(p.rounds.length?p.rounds:[{}]).map(r=>Object.assign({},r.reviewer?{reviewer:r.reviewer}:{},r.model?{model:r.model}:{},r.effort?{effort:r.effort}:{})),...(String(p.note||"").trim()?{note:String(p.note).trim()}:{})}}
function sgRvEdit(c,st){if(!st.rv){const p=sgRvPlan(c,st)||{mode:"review",rounds:[]};st.rv={mode:p.mode,rounds:(p.rounds||[]).map(r=>Object.assign({},r)),note:p.note||""}}return st.rv}
function sgRvHTML(c,st){
  const b=sgRvBlk(c);if(!b)return "";
  const p=sgRvPlan(c,st), pre=b.prefill, sug=pre.suggestion, mine=!!st.rv&&JSON.stringify(sgRvBody(st.rv))!==JSON.stringify(sgRvBody(Object.assign({note:""},pre)));
  const tag=mine?"你改过":SG_RVBY[pre.by]||pre.by;
  // 依据一行：预填就是 GIX 建议 → 只写依据；预填是项目默认或你改过、而建议不同 → 写出 GIX 建议什么、为什么
  const diff=sug&&JSON.stringify(sgRvBody(sug.plan))!==JSON.stringify(sgRvBody(p));
  const why=sug?(diff?`GIX 建议${SG_TIER[sug.tier]}：${sug.reasons.join("；")}`:`依据：${sug.reasons.join("；")}`):"";
  const opts=b.options||{}, ex=[b.executor,...(b.executor_maybe||[])].filter(Boolean);
  const ed=st.rvOpen?(()=>{const e=sgRvEdit(c,st);
    const kindSel=(r,k)=>`<select class="sel sm" data-sgc="rv-kind" data-c="${esc(c.code)}" data-k="${k}"><option value="">默认审核者</option>${Object.keys(opts).map(x=>`<option value="${x}" ${r.reviewer===x?"selected":""} ${ex.includes(x)?"disabled":""}>${esc(SG_RVK[x]||x)}${ex.includes(x)?"（和执行者同一种）":""}</option>`).join("")}</select>`;
    const modelSel=(r,k)=>{const o=r.reviewer&&opts[r.reviewer];return o&&o.models.length?`<select class="sel sm" data-sgc="rv-model" data-c="${esc(c.code)}" data-k="${k}"><option value="">默认模型${o.default_model?"（"+esc(o.default_model)+"）":""}</option>${o.models.map(m=>`<option ${r.model===m?"selected":""}>${esc(m)}</option>`).join("")}</select>`:`<span class="xs faint">默认模型</span>`};
    const effSel=(r,k)=>{const o=r.reviewer?opts[r.reviewer]:null, ef=o?o.efforts:Object.keys(SG_EFF);return ef.length?`<select class="sel sm" data-sgc="rv-eff" data-c="${esc(c.code)}" data-k="${k}"><option value="">默认强度</option>${ef.map(x=>`<option value="${x}" ${r.effort===x?"selected":""}>强度${esc(SG_EFF[x]||x)}</option>`).join("")}</select>`:`<span class="xs faint">这一种设不了强度</span>`};
    const rows=(e.rounds.length?e.rounds:[{}]);
    return `<div class="sg-rve">
      <div class="sg-pick"><label class="opt ${e.mode==="skip"?"on":""}"><input type="radio" name="rvm-${esc(c.code)}" data-sgc="rv-mode" data-c="${esc(c.code)}" value="skip" ${e.mode==="skip"?"checked":""}> 免审，我自己把关</label><label class="opt ${e.mode==="review"?"on":""}"><input type="radio" name="rvm-${esc(c.code)}" data-sgc="rv-mode" data-c="${esc(c.code)}" value="review" ${e.mode==="review"?"checked":""}> 要审</label></div>
      ${e.mode==="review"?`<ol class="sg-rvr">${rows.map((r,k)=>`<li><span class="xs faint">第 ${k+1} 轮</span>${kindSel(r,k)}${modelSel(r,k)}${effSel(r,k)}${rows.length>1?`<button class="tlink" data-sg="rv-del" data-c="${esc(c.code)}" data-k="${k}">去掉</button>`:""}</li>`).join("")}</ol>
        ${rows.length<10?`<button class="tlink" data-sg="rv-add" data-c="${esc(c.code)}">＋ 加一轮</button>`:""}
        <div class="xs faint">轮数是计划：审完还有没结论的阻塞意见，智能体仍可再审（沿用最后一行），只提示「超出你设的 N 轮」</div>
        <textarea class="ta" rows="2" data-sgi="rv-note" data-c="${esc(c.code)}" placeholder="给审核者的提示（可不写），会拼进审核提示词">${esc(e.note||"")}</textarea>`:`<div class="xs faint">合入前不拉起审核者，合入门不报审核缺项；放行门写「你在开始门选了免审」</div>`}
      <div class="sg-acts"><button class="btn sm" data-sg="rv-close" data-c="${esc(c.code)}">收起</button>${st.rv?`<button class="tlink" data-sg="rv-reset" data-c="${esc(c.code)}">恢复预填</button>`:""}</div></div>`})():"";
  return `<section class="card sg-blk sg-rv" id="sg-rv-${esc(c.code)}"><div class="sg-bh"><b>怎么审</b><small>换模型审核 · 随确认生效</small>${st.rvOpen?"":`<button class="tlink sp" data-sg="rv-open" data-c="${esc(c.code)}">改</button>`}</div>
    <p class="sg-rvl">${esc(sgRvText(p))} <span class="pill k">${esc(tag)}</span></p>${why?`<div class="xs faint">${esc(why)}</div>`:""}${ed}</section>`;
}

/* ── 确认清单：列出随这次确认生效的全部条文（有出处的也列，带出处），改过的加粗，删掉的划掉 ── */
function sgFinalHTML(c,st){
  const eff=sgEff(c,st).concat(sgDirItems(c,st));
  let n=0;
  const by=SG_ORDER.map(p=>{const xs=eff.filter(x=>x.part===p&&(sgKind(x)!=="agent"||x.mine));if(!xs.length)return "";
    return `<div class="xs faint sg-gh">${SG_PART[p]}</div><ul class="sg-fl">${xs.map(x=>{if(!x.del)n++;
      return `<li>${x.del?`<s>${esc(x.text)}</s> <span class="pill k">你删掉了</span>`:x.mine?`<b>${esc(x.text)}</b> <span class="pill k">你改过</span>`:x.dir?`<b>${esc(x.text)}</b> <span class="pill k">所选方向 ${esc(x.dir)}</span>`:esc(x.text)} <span class="sg-src ${x.mine?"":sgKind(x)}">${esc(x.dir?"随方向生效":x.mine?"按你写的":sgKind(x)==="inf"?"推断 → 你确认":sgSrcTxt(x.source))}</span></li>`}).join("")}</ul>`}).join("");
  const ag=eff.filter(x=>sgKind(x)==="agent"&&!x.del&&!x.mine); // 你改写过的「智能体定的」按你写的进你确认的条文（和服务端一致）
  return {n,html:by+(ag.length?`<div class="xs faint sg-gh">智能体自己定的（不在你确认的条文里，可推翻）</div><ul class="sg-fl">${ag.map(x=>`<li class="faint">${esc(x.text)}</li>`).join("")}</ul>`:"")};
}

/* ── gix#10018（L-47 / L-55）：确认前只列「这次确认会改变什么」——各一行人话、不带代码路径；什么都没变就写「照智能体的理解确认」 ── */
function sgChangeHTML(c,st,hard,rvMine){
  const eff=sgEff(c,st), rc=sgCounts(st);
  const inf=eff.filter(x=>sgKind(x)==="inf"&&!x.del&&!x.mine).length; // 改写过的按「你改了」算，不再算一遍推断
  const rep=sgRevs(st).filter(r=>r.mode==="rep"&&sgRevOK(r)).length, del=sgRevs(st).filter(r=>r.mode==="del").length;
  const qs=(c.questions||[]).filter(q=>(q.options||[]).length&&st.ans[q.id]);
  const lines=[
    inf?`${inf} 条推断将变成你确认的`:null,
    rep?`你改了 ${rep} 条（按你写的生效）`:null,
    del?`你删了 ${del} 条`:null,
    qs.length?`所选方向：${qs.map(q=>{const o=q.options.find(x=>x.id===st.ans[q.id]);return o?`${o.id} ${o.label}`:""}).join("；")}（那条「怎么算做到」跟着生效）`:null,
    rvMine?"怎么审按你改的生效":null,
    hard.length?`会动难撤回的：${hard.join("、")}`:null,
  ].filter(Boolean);
  if(!lines.length)return `<div class="sm sg-chg-none">照智能体的理解确认</div>`;
  return `<ul class="sg-chg">${lines.map(x=>`<li>${esc(x)}</li>`).join("")}</ul>`;
}

/* 决定栏提交按钮的字和能不能点（渲染和打字时共用：打字不重画，免得丢焦点，只就地改这个按钮——不然写完意见按钮还灰着，要点两下） */
function sgBtn(c,st,kind){
  const rc=sgCounts(st), un=sgUnanswered(c,st), nm=kind==="intake"?(rc.n?"按修订立项":"立项"):(rc.n?"按修订确认":"确认");
  if(st.dec==="go")return un.length?{label:`${nm}（方向题还没答）`,ok:false}:rc.bad?{label:`${nm}（${rc.bad} 条没写清）`,ok:false}:{label:nm,ok:true};
  if(st.dec==="back")return {label:"确认退回",ok:!!(sgRevs(st).filter(sgRevOK).length||st.why.trim())}; // 只认会随请求交上去的：空着的改写不算
  if(st.dec==="hold")return {label:"先放着",ok:true};
  if(st.dec==="drop")return st.why.trim()?{label:"不做",ok:true}:{label:"不做（先写理由）",ok:false};
  if(st.dec==="std")return {label:"改成标准档",ok:true};
  return {label:"先选决定",ok:false};
}
function sgBtnSync(code){
  const f=sgCardOf(code);if(!f)return;const st=sgSt(f.c), b=sgBtn(f.c,st,f.kind);
  const el=document.querySelector(`#sg-decide-${CSS.escape(code)} button[data-sg="submit"]`);if(!el)return;
  el.textContent=b.label;el.disabled=!(b.ok&&!st.busy);
  const go=document.querySelector(`#sg-go-${CSS.escape(code)}`);
  if(go&&st.dec==="go"){const d=go.querySelector("details.sg-all");go.innerHTML=sgGoHTML(f.c,st,!!(d&&d.open))}
  const bk=document.querySelector(`#sg-back-${CSS.escape(code)}`);
  if(bk&&st.dec==="back")bk.innerHTML=sgBackHTML(f.c,st);
  const why=document.querySelector(`#sg-decide-${CSS.escape(code)} textarea[data-sgi="why"]`);
  if(why&&st.dec==="back")why.placeholder=sgBackWhyPh(st);
}

/* 确认这一路按钮上方那块：变化几行 + 「查看全部条文」折叠。打字改条文时也就地重画这一块（不整页重画，免得丢焦点），点之前看到的就是要交的 */
function sgGoHTML(c,st,open){
  const s=c.start||{}, cost=s.cost||{}, fl=sgFinalHTML(c,st), qs=(c.questions||[]).filter(q=>(q.options||[]).length);
  const hard=sgHard(cost);
  const rvMine=!!st.rv&&sgRvBlk(c)&&JSON.stringify(sgRvBody(st.rv))!==JSON.stringify(sgRvBody(Object.assign({note:""},(sgRvBlk(c)||{}).prefill)));
  return `<div class="sg-k">这次确认会改变什么</div>${sgChangeHTML(c,st,hard,rvMine)}
      <details class="sg-all"${open?" open":""}><summary>查看全部条文 · ${fl.n} 条（含出处）</summary>${fl.html}
      ${qs.length?`<div class="sm">方向：${qs.map(q=>{const o=q.options.find(x=>x.id===st.ans[q.id]);return `<b>${esc(o?o.id+" "+o.label:"未答")}</b>`}).join("；")}（随确认生效）</div>`:""}
      ${sgRvBlk(c)?`<div class="sm">怎么审：${esc(sgRvText(sgRvPlan(c,st)))}（随确认生效）</div>`:""}</details>`;
}

/* 退回理由要不要写：有会交上去的逐条意见就可不写，否则必填（和按钮、预览同一份有效改写） */
const sgBackWhyPh=st=>sgRevs(st).filter(sgRevOK).length?"补一句（可不写）":"退回的理由（必填）";
/* 退回这一路的逐条改写预览（打字改条文时也就地重画，点「确认退回」之前看到的就是要交的） */
function sgBackHTML(c,st){
  const s=c.start||{}, rs=sgRevs(st);
  return rs.length?`<ol class="sm">${rs.map(r=>{const it=((s.items||[]).find(x=>x.id===r.id))||{text:r.id};return `<li>${esc(it.text)} → ${r.mode==="del"?"删掉":String(r.text||"").trim()?"「"+esc(r.text.trim())+"」":'<span class="warnt">没写清，这条不会交上去（写清改写，或撤回标错）</span>'}</li>`}).join("")}</ol>`:'<div class="sm">没有标错的条目，写一句哪里不对</div>';
}

/* 第三轮 S2：落点图的图例（立项卡、开始门、放行门三处同一个）——逐模块一行：名字、一句话、在哪一层，新建的再说放在哪下面；
   每行「架构台 ↗」去这个模块（深链 sel=m:<模块>），上面一句读图说明和「GIX 架构总览 ↗」。链接都在图解外面（G9 不变）。
   GIX 出卡时调架构台 arch summary 存好的；架构台没接上时只列名字、不给链接。 */
const SG_LGCHG={add:"新",change:"改",remove:"撤"};
function sgLegendHTML(lg,landing){
  const ms=lg&&(lg.modules||[]).length?lg.modules:null; if(!ms)return "";
  const ext=(t,u)=>`<a class="ext" href="${esc(u)}" target="_blank" rel="noopener">${esc(t)} ↗</a>`;
  const intro=`<p class="xs sg-lgi">这是 GIX 自己的模块地图：灰的没动，蓝的这次要动。${lg.connected&&lg.overview?" "+ext("GIX 架构总览",lg.overview):""}</p>`;
  const row=m=>`<li class="sg-lgr"><div class="grow"><b>${esc(m.name)}</b>${SG_LGCHG[m.change]?` <span class="pill k">${SG_LGCHG[m.change]}</span>`:""}${m.summary||m.stratum?` <span class="sm">${[m.summary,m.stratum].filter(Boolean).map(esc).join(" · ")}</span>`:""}${m.new_note?`<div class="xs faint">${esc(m.new_note)}</div>`:""}</div>${m.deep_link?`<span class="xs">${ext("架构台",m.deep_link)}</span>`:""}</li>`;
  return `<div class="sg-lg" aria-label="图例">${intro}<div class="xs faint sg-lgh">图例 · 这次动到的 ${ms.length} 个模块${lg.connected?"":"（架构台没接上，只列名字）"}</div><ul class="sg-lgl">${ms.map(row).join("")}</ul></div>`;
}

/* 第三轮 S3：档（GIX 判；旧卡没有为 null，照标准档画）。标题下写「小档 / 标准档」，小档再出一行 GIX 判的理由 */
const sgTier=c=>(c.start&&c.start.tier)||null;
const sgSmall=c=>{const t=sgTier(c);return !!(t&&t.level==="small")};
function sgTierPill(c){const t=sgTier(c);return t?(t.level==="small"?"小档":"标准档"):""}
const SG_STD_WHY="【改成标准档】按标准档补全任务模型（现在 → 做完 → 不做 → 怎么算做到，要人选的写成范围题）";
/* 第三轮 S1：代价一行（标题下）：「约 2~3 天 · 会动难撤回的：数据库表、技能」；右栏不再重复 */
function sgCostLine(c){
  const cost=(c.start&&c.start.cost)||{}, hard=sgHard(cost);
  return [cost.size||null,hard.length?`会动难撤回的：${hard.join("、")}`:null].filter(Boolean).join(" · ");
}
/* 拍板区三组（第三轮 S1-b，L-61）：要你定的（推断 + 方向题，逐条）/ 怎么验收（检查项草案 + 推断的验收 + 所选方向的验收，整组认可）/ 智能体替你定了 N 件（收成一行） */
function sgGroups(c){
  const items=((c.start&&c.start.items)||[]).filter(x=>!sgIsArch(x));
  const inf=items.filter(x=>sgKind(x)==="inf"), ag=items.filter(x=>sgKind(x)==="agent");
  const qs=(c.questions||[]).filter(q=>(q.options||[]).length);
  // 小档：「不做」的有出处条文直接一行列在拍板区里，不收进折叠
  const small=sgSmall(c), outs=small?items.filter(x=>x.part==="out"&&sgKind(x)==="src"):[];
  return {ask:inf.filter(x=>x.part!=="done"),acc:inf.filter(x=>x.part==="done"),ag,qs,outs,srcd:items.filter(x=>sgKind(x)==="src"&&!outs.includes(x))};
}
const sgAskN=c=>{const g=sgGroups(c);return g.ask.length+g.qs.length};

function sgSideHTML(c,st,kind){
  const s=c.start||{}, cost=s.cost||{}, rc=sgCounts(st);
  const hard=sgHard(cost);
  const intake=kind==="intake", p=intake&&c.intake&&c.intake.authorize||null, nDecided=p?(p.leads||[]).filter(l=>l.decided).length:0;
  const opts0=intake?[["go",rc.n?"按修订立项":"立项"],["back","退回重写"],["hold","先放着"],["drop","不做"]]:[["go",rc.n?"按修订确认":"确认"],["back","退回重写"]];
  // 第三轮 S3：小档卡上多一个「改成标准档」（退回给智能体按标准档重写，人不用写理由）
  const opts=sgSmall(c)?[opts0[0],["std","改成标准档"],...opts0.slice(1)]:opts0;
  // gix#10018（L-47 / L-54）：选了哪个决定就在下面就地出对应内容和一个提交按钮——确认上方只列「这次确认会改变什么」，
  // 退回就地出意见框（意见空着、也没逐条改，提交点不了），全部条文和出处收进「查看全部条文」折叠；不再另弹一层
  const btn=sgBtn(c,st,kind);
  let panel="";
  if(st.dec==="go")panel=`<div class="sg-golive" id="sg-go-${esc(c.code)}">${sgGoHTML(c,st)}</div>`;
  else if(st.dec==="std"){panel=`<div class="xs faint">退回给智能体按标准档重写：补全任务模型，要人选的写成范围题；之后这件事一直按标准档。</div><textarea class="ta" rows="2" data-sgi="why" data-c="${esc(c.code)}" placeholder="补一句为什么（可不写）">${esc(st.why)}</textarea>`}
  else if(st.dec==="back"){panel=`<div class="sg-k">退回重写</div><div id="sg-back-${esc(c.code)}">${sgBackHTML(c,st)}</div>
      <textarea class="ta" rows="2" data-sgi="why" data-c="${esc(c.code)}" placeholder="${sgBackWhyPh(st)}">${esc(st.why)}</textarea>
      <div class="xs faint">退回后这张卡作废；智能体重写回来的新卡只露出相对这张改了什么。</div>`}
  const decide=`<div class="sg-k">决定</div><div class="sg-opts">${opts.map(([k,l])=>`<label class="opt ${st.dec===k?"on":""}"><input type="radio" name="dec-${esc(c.code)}" data-sgc="dec" data-c="${esc(c.code)}" value="${k}" ${st.dec===k?"checked":""}> ${l}</label>`).join("")}</div>
    ${st.dec==="drop"||st.dec==="hold"?`<textarea class="ta" rows="2" data-sgi="why" data-c="${esc(c.code)}" placeholder="${st.dec==="drop"?"不做的理由（必填）":"补一句（可不写）"}">${esc(st.why)}</textarea>${nDecided?`<div class="xs faint">只对没决定的线索生效；已决定做的 ${nDecided} 条留在待立项。</div>`:""}`:""}
    ${panel}
    <button class="btn human block" data-sg="submit" data-c="${esc(c.code)}" ${btn.ok&&!st.busy?"":"disabled"}>${esc(btn.label)}</button>
    ${st.dec==="go"?`<div class="xs faint">${intake?"立项":"确认"}后成为开工约定，来历标「你确认过的」；要改得先撤销确认。</div>`:""}${st.hint?`<div class="errtxt">${esc(st.hint)}</div>`:""}`;
  // 第三轮 S1-c：代价不再整段重复（难撤回已在标题下一行）；尺寸、难撤回的来由、先放着 / 不做的后果、审法依据收进「代价与依据」
  const rvb=sgRvBlk(c), sug=rvb&&rvb.prefill&&rvb.prefill.suggestion;
  const basis=[
    cost.size?`<p>${esc(cost.size)}</p>`:"",
    hard.length?`<p>会动难撤回的：${esc(hard.join("、"))}${(cost.hard_auto||[]).length?` <span class="faint">（按预计改动路径 GIX 补：${esc(cost.hard_auto.join("、"))}）</span>`:""}${(cost.hard_arch||[]).length?` <span class="faint">（标「架构台判」的是智能体按架构台的判定写的）</span>`:""}</p>`:`<p>不动难撤回的东西</p>`,
    intake&&cost.hold?`<p>先放着：${esc(cost.hold)}</p>`:"", intake&&cost.drop?`<p>不做：${esc(cost.drop)}</p>`:"",
    sug&&(sug.reasons||[]).length?`<p>怎么审的依据：${esc(sug.reasons.join("；"))}</p>`:"",
    p?"":s.worth?`<p>值不值得做：${esc(s.worth)}</p>`:"",
  ].join("");
  return `<div class="sg-rail" id="sg-decide-${esc(c.code)}">
    ${p?`<div class="sg-k">要不要做</div><div class="sm">${esc(({high:"高",medium:"中",low:"低"})[(p.priority||{}).level]||"—")} · ${esc((p.priority||{}).reason||"")}${(p.depends_on||[]).length?` · 依赖 ${esc(p.depends_on.join("、"))}`:" · 无依赖"}</div>${nDecided?`<div class="xs faint">已决定的 ${nDecided} 条不用再拍要不要做。</div>`:""}`:""}
    ${rvb?`<div class="sg-k">怎么审</div><div class="sm">${esc(sgRvText(sgRvPlan(c,st)))} <span class="pill k">${esc(st.rv&&JSON.stringify(sgRvBody(st.rv))!==JSON.stringify(sgRvBody(Object.assign({note:""},rvb.prefill)))?"你改过":SG_RVBY[rvb.prefill.by]||rvb.prefill.by||"")}</span> · <button class="tlink" data-sg="rv-jump" data-c="${esc(c.code)}">改</button></div>`:""}
    <details class="sm sg-basis"><summary>代价与依据 ›</summary>${basis}</details>
    ${decide}</div>`;
}

function sgMainHTML(c,st,kind){
  const s=c.start||{}, rc=sgCounts(st);
  const items=s.items||[];
  const arch=items.filter(sgIsArch);
  const g=sgGroups(c);
  const rw=s.rewrite, rv=s.revoked_from;
  const banner=rv?`<div class="card sg-banner"><b>你撤销了${rv.card?` ${esc(rv.card)} 的`:""}确认</b><div class="sm">下面是撤销前生效的条文；改完再确认。等的时候智能体按撤销前的约定做，不扩大范围。</div></div>`:"";
  // gix#10018（L-45）：混批里已决定的线索在卡上标出来——那几条不用再拍「要不要做」，任务理解照样整份给人看
  const intakeLeads=kind==="intake"&&c.intake&&c.intake.authorize&&(c.intake.authorize.leads||[]).length?`<details class="card sg-blk sg-fold"><summary><b>线索原文</b> <span class="faint sm">${c.intake.authorize.leads.length} 条 ›</span></summary><ul class="sm">${c.intake.authorize.leads.map(l=>`<li><b>${esc(l.code)}</b> ${esc(l.text)}${l.decided?' <span class="pill k">已决定做</span>':""}${l.conclusion?`<div class="faint">当前结论：${esc(l.conclusion)}</div>`:""}</li>`).join("")}</ul></details>`:"";
  const dirs=sgDirItems(c,st);
  const xbtn=`<button class="btn sm" data-sg="xwant" data-c="${esc(c.code)}" title="退回给智能体，理由预填「请补一张图解」">要图</button><button class="btn sm" data-sg="xhuh" data-c="${esc(c.code)}" title="退回给智能体，写一句哪里看不懂">看不懂</button><span class="xs faint">点了就退回重写，理由预填好，你再确认</span>`;
  const row=it=>sgRowHTML(c,st,it);
  // ① 要你定的：推断（验收以外）逐条 ✓ ✕ + 方向题
  // 第三轮 S1 走查补丁：0 件且下面有验收组时不出这一组（标题下一行已写「要你定 0 件」）
  const accAny=(s.accept&&(s.accept.checks||[]).length)||g.acc.length||g.qs.some(q=>q.options.some(o=>o.verify));
  const ask=!(g.ask.length+g.qs.length)&&accAny?"":g.ask.length+g.qs.length?`<div class="sg-grp"><div class="sg-gh2">要你定的 · ${g.ask.length+g.qs.length} 件</div>${g.ask.length?`<ul class="sg-list">${g.ask.map(row).join("")}</ul>`:""}${sgDirHTML(c,st,false)}</div>`
    :`<div class="sg-grp"><div class="sg-gh2">要你定的 · 0 件</div><p class="sm faint">没有要你拍板的取舍${(s.accept&&(s.accept.checks||[]).length)||g.acc.length?"；看一眼下面的验收对不对":""}。</p></div>`;
  // ② 怎么验收：检查项草案 + 推断的验收 + 所选方向的验收；整组认可（某条不对点它 ✕）
  const acc=s.accept&&(s.accept.checks||[]).length?s.accept.checks:[];
  const accN=acc.length+g.acc.length+dirs.length;
  const accOk=g.acc.length&&g.acc.every(x=>st.ok[x.id]&&!st.rev[x.id]);
  const accHTML=accN||g.qs.some(q=>q.options.some(o=>o.verify))?`<div class="sg-grp sg-acc"><div class="sg-gh2">怎么验收 · ${accN} 项 ${g.acc.length?`<button class="btn sm ${accOk?"on":""}" data-sg="acc-all" data-c="${esc(c.code)}">${accOk?"已整组认可 ✓":"整组认可 ✓"}</button><span class="xs faint">某条不对点它 ✕</span>`:""}</div>
      ${acc.length?`<ul class="sg-list">${acc.map(k=>`<li class="sg-row"><span class="sg-part">${esc(k.code)}</span><div class="grow">${esc(k.name)}${k.criteria?` <span class="faint sm">· ${esc(k.criteria)}</span>`:""} <span class="pill">${esc(k.category_label||k.category)}</span>${k.when==="post_merge"?' <span class="pill">合入后</span>':""}${(k.run||[]).length?`<div class="xs"><code>${esc(k.run.join(" && "))}</code></div>`:' <span class="xs faint">· 没登记取证命令</span>'}</div></li>`).join("")}</ul>`:""}
      ${g.acc.length?`<ul class="sg-list">${g.acc.map(row).join("")}</ul>`:""}
      ${dirs.length?`<ul class="sg-list">${dirs.map(x=>`<li class="sg-row"><span class="sg-part">所选方向</span><div class="grow"><b>${esc(x.text)}</b> <span class="pill k">${esc(x.dir)}</span></div></li>`).join("")}</ul>`:g.qs.some(q=>q.options.some(o=>o.verify))?'<p class="xs faint">选了方向，对应那条验收会出现在这里。</p>':""}
      ${acc.length&&s.accept.note?`<div class="xs faint">${esc(s.accept.note)}</div>`:""}</div>`:"";
  // ③ 智能体替你定了 N 件：一行列出要点，展开看理由（不用点）
  const outHTML=g.outs.length?`<p class="sm sg-grp sg-outs"><b>不做：</b>${g.outs.map(x=>`${esc(x.text)} <span class="sg-src">${esc(sgSrcTxt(x.source))}</span>`).join("；")}</p>`:"";
  const agHTML=g.ag.length?`<details class="sg-grp sg-agent" ${st.agOpen?"open":""} data-sg-ag="${esc(c.code)}"><summary><span class="sg-gh2">智能体替你定了 ${g.ag.length} 件</span> <span class="sm faint">（${esc(g.ag.map(x=>x.gist||x.text).map(t=>t.length>16?t.slice(0,16)+"…":t).join("、"))}）· 看理由 ›</span></summary><ul class="sg-list">${g.ag.map(row).join("")}</ul></details>`:"";
  // 第三轮 S1-d：重写回来的卡——旧卡你看过 / 退回过才露差异，放在拍板区之后、默认一行；按条文配对
  const diff=rw&&rw.seen!==false?sgRewriteHTML(rw):"";
  return `${banner}
    <section class="card sg-blk sg-what"><div class="sg-bh"><b>这件事</b><small>智能体的理解</small></div>${sgPlainHTML(sgPlainOf(c,st),sgLine(c,st),sgRefsFn(c.code,items,s.checks||null,sgTaskKey(c)))}${rc.n?`<div class="sm">你改了 ${rc.n} 条，下面都按将生效的文本显示。</div>`:""}
      ${sgXHTML(c.explain_url,s.no_explain,xbtn)}${typeof sgLegendHTML==="function"?sgLegendHTML(s.legend,s.landing):""}</section>
    ${sgLandHTML(s.landing,arch.map(row),{id:`sg-arch-${c.code}`,legend:!!(s.legend&&(s.legend.modules||[]).length)})}
    <section class="card sg-blk sg-dec" id="sg-dec-${esc(c.code)}">${ask}${accHTML}${outHTML}${agHTML}</section>
    ${diff}
    ${st.rvOpen?sgRvHTML(c,st):""}
    ${g.srcd.length?`<details class="card sg-blk sg-srcd sg-fold" ${st.srcOpen?"open":""} data-sg-fold="${esc(c.code)}"><summary><b>有出处的 ${g.srcd.length} 条</b> <span class="faint sm">${sgCountTxt(g.srcd)} ›</span></summary>${sgTreeHTML(c,st,g.srcd,false,row)}</details>`:""}
    ${intakeLeads}`;
}
/* 第三轮 S1-d：差异一行「相对 K-n 改了 3 条：s4、s7、新增 a2 · 看对照 ›」，点开按条文配对 */
function sgRewriteHTML(rw){
  const ch=rw.changed||[], ad=rw.added||[], rm=rw.removed||[];
  const n=ch.length+ad.length+rm.length;
  const who=rw.of_status==="revise"?"你退回的":"";
  if(!n)return `<p class="sm faint sg-rwl">相对${who} ${esc(rw.of)} 没改条文${rw.title?`（只改了标题：${esc(rw.title.from)} → ${esc(rw.title.to)}）`:""}${rw.reason?` · 你当时的意见：「${esc(rw.reason)}」`:""}</p>`;
  const ids=[...ch.map(x=>x.id),...ad.map(x=>"新增 "+x.id),...rm.map(x=>"删去原 "+x.id)];
  return `<details class="card sg-blk sg-rw sg-fold"><summary><b>相对${who} ${esc(rw.of)} 改了 ${n} 条</b>：${esc(ids.join("、"))} <span class="faint sm">· 看对照 ›</span></summary>
    ${rw.reason?`<div class="sm">你当时的意见：「${esc(rw.reason)}」</div>`:""}
    ${rw.title?`<div class="sm">标题：<s class="muted">${esc(rw.title.from)}</s> → <b>${esc(rw.title.to)}</b></div>`:""}
    <ul class="sg-list sg-rwd">${ch.map(x=>`<li class="sg-row"><span class="sg-part">${esc(x.id)}</span><div class="grow"><s class="muted">${esc(x.from)}</s> → <b>${esc(x.to)}</b></div></li>`).join("")}
    ${ad.map(x=>`<li class="sg-row"><span class="sg-part">${esc(x.id)}</span><div class="grow">新增：<b>${esc(x.text)}</b></div></li>`).join("")}
    ${rm.map(x=>`<li class="sg-row"><span class="sg-part">原 ${esc(x.id)}</span><div class="grow">删去：<s class="muted">${esc(x.text)}</s></div></li>`).join("")}</ul>
    <div class="xs faint">其余 ${rw.same||0} 条没变。</div></details>`;
}
/* 「现在 3 · 做完 2」这样的分栏计数 */
function sgCountTxt(xs){return SG_ORDER.map(p=>{const n=xs.filter(x=>x.part===p).length;return n?`${SG_PART[p]} ${n}`:""}).filter(Boolean).join(" · ")}

/* 第三轮 S1-d：人打开过这张卡（只报一次）——智能体重写它时，新卡才露出差异对比 */
const SG_SEEN={};
function sgMarkSeen(c){
  if(SG_SEEN[c.code]||c.status&&c.status!=="pending"||typeof api!=="function")return;
  SG_SEEN[c.code]=1;const f=sgCardOf(c.code);if(!f)return;
  setTimeout(()=>{api("card_seen",{project:f.project,card:c.code}).catch(()=>{SG_SEEN[c.code]=0})},0);
}
function sgCardHTML(x,c,kind){
  const st=sgSt(c), t=x.t;
  sgMarkSeen(c);
  const head=`<div class="cardhead">${isMobile()?'<a class="btn sm" href="#/waiting">'+ICON.back+' 等你</a>':""}<span class="kt">${kind==="intake"?"立项 · 开始门":"开始门"}</span>${tyTag(kind==="intake"?((c.payload&&c.payload.draft&&c.payload.draft.kind)==="defect"?"bug":"req"):(t?t.type:"req"))}<h2>${esc(t?t.ref+" "+t.title:(c.payload&&c.payload.draft&&c.payload.draft.title)||c.title)}</h2>
    <span class="muted sm sg-sub">${esc([c.code,typeof sgTierPill==="function"?sgTierPill(c):"",`要你定 ${sgAskN(c)} 件`,sgCostLine(c)].filter(Boolean).join(" · "))} · 已等 ${esc(waitTxt(c.waited_minutes||0))}</span>
    ${sgSmall(c)?`<span class="sm sg-sub sg-tier"><span class="pill k">小档</span> ${esc(sgTier(c).text.replace(/^小档 · /,""))}</span>`:sgTier(c)&&sgTier(c).by_human?`<span class="xs faint sg-sub">标准档：你在 ${esc(sgTier(c).by_human)} 上改成了标准档</span>`:""}
    ${c.start&&c.start.rewrite&&c.start.rewrite.seen===false?`<span class="xs faint sg-sub">取代 ${esc(c.start.rewrite.of)}（你没打开过，已作废）</span>`:""}</div>`;
  const rc=sgCounts(st), un=sgUnanswered(c,st);
  const mbar=`<div class="sg-mbar">${un.length?`<button class="btn human" data-sg="jumpq" data-c="${esc(c.code)}">去答方向题 ↓</button>`:rc.bad?'<button class="btn human" disabled>修订没写清</button>':`<button class="btn human" data-sg="mgo" data-c="${esc(c.code)}">${rc.n?"按修订":""}${kind==="intake"?"去立项 ↓":"去确认 ↓"}</button>`}<button class="btn" data-sg="mother" data-c="${esc(c.code)}">其他决定</button></div>`;
  return `<div class="acard sg">${head}<div class="sg-grid"><div class="sg-main stack">${sgMainHTML(c,st,kind)}</div><aside class="sg-side">${sgSideHTML(c,st,kind)}</aside></div>${mbar}</div>`;
}

/* ── 开工约定页（确认后的唯一一份；回看、撤销确认都在这里） ── */
function sgContractHTML(t){
  const v=t._v||{}, k=v.start_contract;
  if(!k)return `<div class="page"><div class="empty"><h2>${esc(t.ref)} 还没有开工约定</h2><p>智能体领取后写任务理解；任务清楚就直接开工，否则出开始门卡。</p><p><a href="#/tasks/${esc(t.key)}">回任务</a></p></div></div>`;
  const pill={confirmed:"ok",unreviewed:"warn",pending:"hum",revoked:"bad"}[k.status]||"";
  const who=k.status==="confirmed"?` · ${esc(String(k.confirmed_by||"").replace(/^human:/,""))} ${esc(lvMd?lvMd(k.confirmed_at):k.confirmed_at)}`:k.status==="revoked"?` · ${esc(String(k.revoked_by||"").replace(/^(human|agent):/,""))} ${esc(lvMd?lvMd(k.revoked_at):k.revoked_at)}`:"";
  // gix#10014：每条只出现一次——推断过的（含你确认了的推断）和确认后改过的放「要你留意」展开；智能体定的单列；其余有出处的收进三栏图
  // gix#10017：每条带 id（上层指回编号跳过来）；写了要点、确认后没被改过的先显示要点，原文点开看
  // 第三轮 S1-c（L-64）：来历和整份约定的状态一样就不逐条挂（「你没确认过」只在状态里说一次）；不一样的（授权加的、智能体定的、确认后改的）照旧标
  const dflt=k.status==="confirmed"?"you":"agent";
  const row=x=>`<li class="sg-row ${x.changed?"rev":""}" id="sg-ct-${esc(t.key)}-${esc(x.id)}"><span class="sg-part">${SG_PART[x.part]||x.part}</span><div class="grow">${x.gist&&!x.changed&&!x.was?sgGistHTML(x):`${x.id.startsWith("dir:")?"<b>":""}${esc(x.text)}${x.id.startsWith("dir:")?"</b>":""}`}${x.changed?` <span class="pill k">${x.was?"确认后智能体改过":"确认后智能体改过或新加"}</span>`:""}${x.was?`<div class="xs faint">原来：${esc(x.was)}</div>`:""}${x.auth?`<div class="xs faint">来自回开始门授权 <a href="#/back/${esc(t.key)}/${esc(x.auth)}">${esc(x.auth)}</a></div>`:""}${x.gist&&!x.changed&&!x.was?"":sgMoreHTML(x)}</div>${x.origin===dflt&&!x.changed?"":`<span class="sg-org ${x.origin}">${esc(SG_ORIGIN[x.origin])}</span>`}${x.check?`<span class="sg-src">检查项 ${esc(x.check)}</span>`:""}</li>`;
  const arch=k.items.filter(sgIsArch), ki=k.items.filter(x=>!sgIsArch(x));
  const ag=ki.filter(x=>x.origin==="ai"), look=ki.filter(x=>x.origin!=="ai"&&(sgWasInf(x)||x.changed)), srcd=ki.filter(x=>x.origin!=="ai"&&!sgWasInf(x)&&!x.changed);
  const ch=k.changed_after_confirm, rm=(ch&&ch.removed)||[];
  const xbtn=`<button class="btn sm" data-sg="xq" data-k="${esc(t.key)}" data-anchor="intent:model" title="记成一条追问，推给领这个任务的智能体">要图</button>${qBtn(t,"intent:model","看不懂？追问")}`;
  const hist=(k.history||[]).map(h=>`<li>${esc(lvMd?lvMd(h.at):h.at)} · ${h.kind==="confirm"?`确认${h.card?" "+esc(h.card):""}${h.revised?`（按修订，改了 ${h.revised} 条）`:""} → 开工约定 v${h.doc_version}`:h.kind==="amend"?`回开始门授权 ${h.card?`<a href="#/back/${esc(t.key)}/${esc(h.card)}">${esc(h.card)}</a>`:""}${h.reason?"："+esc(h.reason):""} → 开工约定 v${h.doc_version}`:`撤销确认${h.reason?"："+esc(h.reason):""}`} · ${esc(String(h.by).replace(/^(human|agent):/,""))}</li>`).join("");
  const S0=sgSt({code:"ct-"+t.key,start:{}});
  return `<div class="page sg-ct"><div class="acard sg">
    <div class="cardhead"><span class="kt">开工约定</span>${tyTag(t.type)}<h2>${esc(t.ref)} ${esc(t.title)}</h2><span class="muted sm">放行门「当初要做的」只读这一份</span></div>
    <section class="card sg-blk"><div class="sg-bh"><b>状态</b></div><p><span class="sg-st ${pill}">${esc(k.status_label)}</span>${who}${k.card&&k.status!=="confirmed"?` · <a href="#/waiting/st-${esc(k.card)}">去开始门卡 ${esc(k.card)} →</a>`:""}</p>
      ${k.status==="confirmed"?'<p class="xs faint">已确认：方向和条文都锁住了；要改先撤销确认，GIX 会按这份出一张新开始门卡。</p>':k.status==="unreviewed"?'<p class="xs faint">任务清楚，智能体直接开工了，开始门只留了这一笔；放行门会写明「你没确认过」并把验收一并摆给你。</p>':""}</section>
    ${rm.length?`<section class="card sg-blk sg-banner"><b>确认后智能体去掉了 ${rm.length} 条你确认过的</b><ul class="sm">${rm.map(x=>`<li><s>${esc(SG_PART[x.part]||x.part)}：${esc(x.text)}</s></li>`).join("")}</ul></section>`:""}
    <section class="card sg-blk sg-what"><div class="sg-bh"><b>这件事</b></div>${sgPlainHTML(sgChangeOf(k.plain,(k.direction||[]).map(d=>d.change||null),false),k.goal_line,sgRefsFn("ct-"+t.key,k.items,(t.checks||[]).map(x=>x.id),t.key))}
      ${sgXHTML(k.explain_url,k.no_explain,xbtn)}${qThread(t,"intent:model")}</section>
    ${sgLandHTML(k.landing,arch.map(row),{id:`sg-ct-arch-${t.key}`,ro:true})}
    ${look.length||ag.length?`<section class="card sg-blk sg-dec"><div class="sg-bh"><b>要你留意的</b><small>推断过的 ${look.length} 条 · 智能体定的 ${ag.length} 条</small></div>
      ${look.length?`<ul class="sg-list">${look.map(row).join("")}</ul>`:""}
      ${ag.length?`<div class="sg-agent"><div class="xs faint">智能体自己定的（可推翻）</div><ul class="sg-list">${ag.map(row).join("")}</ul></div>`:""}</section>`:""}
    ${srcd.length?`<details class="card sg-blk sg-srcd"><summary><b>有出处的 ${srcd.length} 条 · 展开</b> <span class="faint sm">${sgCountTxt(srcd)}</span></summary>${sgTreeHTML(null,null,srcd,true,row)}</details>`:""}
    ${k.review_text?`<section class="card sg-blk"><div class="sm"><b>怎么审</b>　${esc(k.review_text)}</div><div class="xs faint">开工后要改审法，和改其他约定一样走回开始门请你授权</div></section>`:""}
    ${(k.direction||[]).length?`<section class="card sg-blk"><div class="sm">方向：${k.direction.map(d=>`${esc(d.text)} → <b>${esc(d.option)} ${esc(d.label)}</b>`).join("；")}</div></section>`:""}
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
  if(st.dec==="go"){body.decision="confirm";if(Object.keys(st.ans).length)body.answers=Object.assign({},st.ans);if(revs.length)body.revisions=revs;if(st.rv)body.review=sgRvBody(st.rv)}
  else if(st.dec==="back"){body.decision="revise";if(revs.length)body.revisions=revs;if(st.why.trim())body.reason=st.why.trim()}
  else if(st.dec==="std"){body.decision="revise";body.tier="standard";body.reason=st.why.trim()?`${SG_STD_WHY}：${st.why.trim()}`:SG_STD_WHY;if(revs.length)body.revisions=revs}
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
/* gix#10014：开工约定页 / 放行门的「要图」——记成一条追问（锚在任务模型或方案版本），预填「请补一张图解」，推给领任务的智能体 */
async function sgWantQ(key,anchor){
  const t=T(key);if(!t)return;
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  const [kind,...rest]=String(anchor||"").split(":"), ref=rest.join(":");
  const body={project:t.repo,task:t.code,text:sgWantText(kind,!!(kind==="plan"?t.x&&t.x.file:t._v&&t._v.start_contract&&t._v.start_contract.explain_url))};
  if(kind&&ref)body.anchor={kind,ref};
  try{const j=await api("review_question",body);toast(`已要图（${j.data.question}）· 智能体下次查看更新时会收到`);await reload()}
  catch(e){toast(`没记上：${e.message}`,{bad:true,line2:e.hint||""})}
}
function sgWantText(kind,has){return `${SG_XW}${kind==="plan"?"（方案图解，画在任务图解的同一副骨架上）":"（任务图解）"}${has?"：现在这张没讲清，请重画":""}`}
/* 指回编号跳到那一条：收在「有出处的 N 条」里的先展开（toggle 事件顺带记住展开状态） */
function sgJump(id){const el=document.getElementById(id);if(!el)return;const d=el.closest("details");if(d&&!d.open)d.open=true;sgScroll("#"+CSS.escape(id))}
/* C 编号没有绑定的条文：去任务页，定位并高亮那条检查项（任务页的检查项行 id 是 ck-C2） */
/* 任务页上「通过、和开始时一样」的检查项默认折叠：先展开全部（UI.ckAll），再等那一行渲染出来才定位（审核 RV-c7c269c1 第 3 条） */
function sgJumpCheck(key,ck){
  if(typeof UI==="object"&&UI){UI.ckAll[key]=true;UI.hlRow=key+ck}
  go("#/tasks/"+key);
  let n=0;const find=()=>{const el=document.getElementById("ck-"+ck);
    if(el){el.scrollIntoView({block:"center",behavior:"smooth"});el.classList.add("flash");setTimeout(()=>{el.classList.remove("flash");if(typeof UI==="object"&&UI&&UI.hlRow===key+ck)UI.hlRow=null},1600);return}
    if(++n<20)setTimeout(find,80)};
  setTimeout(find,80);
}
function sgScroll(sel){setTimeout(()=>{const el=document.querySelector(sel);if(el){el.scrollIntoView({block:"start",behavior:"smooth"});el.classList.add("sg-pulse");setTimeout(()=>el.classList.remove("sg-pulse"),900)}},40)}

document.addEventListener("click",e=>{
  const b=e.target.closest("[data-sg]");if(!b)return;
  const a=b.dataset.sg, code=b.dataset.c;
  if(a==="revoke"){sgRevoke(b.dataset.k);return}
  if(a==="xq"){sgWantQ(b.dataset.k,b.dataset.anchor);return}
  if(a==="ref"){sgJump(b.dataset.t);return}
  if(a==="refck"){sgJumpCheck(b.dataset.k,b.dataset.ck);return}
  const f=code?sgCardOf(code):null;if(!f)return;const c=f.c, st=sgSt(c), id=b.dataset.id;
  if(a==="ok"){delete st.rev[id];st.ok[id]=!st.ok[id]}
  else if(a==="no"){if(st.rev[id])delete st.rev[id];else{st.rev[id]={mode:"rep",text:""};st.ok[id]=false;const it=(c.start.items||[]).find(x=>x.id===id);if(it&&sgKind(it)==="src")st.srcOpen=true}}
  else if(a==="undo-rev")delete st.rev[id];
  else if(a==="acc-all"){const g=sgGroups(c), all=g.acc.every(x=>st.ok[x.id]&&!st.rev[x.id]);g.acc.forEach(x=>{if(!st.rev[x.id])st.ok[x.id]=!all})}
  else if(a==="xwant"||a==="xhuh"){st.dec="back";st.hint=null;st.why=a==="xwant"?(c.explain_url?SG_XW+"（现在这张没讲清，请重画）：":SG_XW+"："):SG_XU;render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="jumpdec"){sgScroll(`#sg-dec-${CSS.escape(code)}`);return}
  else if(a==="jumpq"){const q=sgUnanswered(c,st)[0]||(c.questions||[])[0];if(q)sgScroll(`#sg-q-${CSS.escape(code)}-${CSS.escape(q.id)}`);return}
  else if(a==="pickgo"){st.ans[b.dataset.q]=b.dataset.o;st.dec="go";st.hint=null;render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="goconfirm"||a==="mgo"){st.dec="go";st.hint=null;render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="mother"){render();sgScroll(`#sg-decide-${CSS.escape(code)}`);return}
  else if(a==="rv-open"){st.rvOpen=true;sgRvEdit(c,st)}
  else if(a==="rv-close")st.rvOpen=false;
  else if(a==="rv-reset"){st.rv=null;st.rvOpen=false}
  else if(a==="rv-add"){const e=sgRvEdit(c,st);if(!e.rounds.length)e.rounds.push({});e.rounds.push(Object.assign({},e.rounds[e.rounds.length-1]))}
  else if(a==="rv-del"){const e=sgRvEdit(c,st);e.rounds.splice(Number(b.dataset.k),1)}
  else if(a==="rv-jump"){st.rvOpen=true;sgRvEdit(c,st);render();sgScroll(`#sg-rv-${CSS.escape(code)}`);return}
  else if(a==="submit"){sgSubmit(code);return}
  render();
});
document.addEventListener("change",e=>{
  const el=e.target.closest("[data-sgc]");if(!el)return;const f=sgCardOf(el.dataset.c);if(!f)return;const st=sgSt(f.c);
  if(el.dataset.sgc==="mode"){const r=st.rev[el.dataset.id]||(st.rev[el.dataset.id]={});r.mode=el.value}
  else if(el.dataset.sgc==="ans"){st.ans[el.dataset.q]=el.value}
  else if(el.dataset.sgc==="dec"){st.dec=el.value;st.hint=null}
  else if(el.dataset.sgc.startsWith("rv-")){const e=sgRvEdit(f.c,st), k=Number(el.dataset.k||0), opts=(sgRvBlk(f.c)||{}).options||{};
    if(el.dataset.sgc==="rv-mode"){e.mode=el.value;if(e.mode==="review"&&!e.rounds.length)e.rounds.push({})}
    else{if(!e.rounds.length)e.rounds.push({});const r=e.rounds[k]||(e.rounds[k]={});
      if(el.dataset.sgc==="rv-kind"){r.reviewer=el.value||undefined;const o=r.reviewer&&opts[r.reviewer];if(!o||!o.models.includes(r.model))delete r.model;if(o&&!o.efforts.includes(r.effort))delete r.effort}
      else if(el.dataset.sgc==="rv-model"){r.model=el.value||undefined}
      else if(el.dataset.sgc==="rv-eff"){r.effort=el.value||undefined}}}
  render();
});
document.addEventListener("input",e=>{
  const el=e.target.closest("[data-sgi]");if(!el)return;const code=el.dataset.c;
  const st=code.startsWith("ct-")?sgSt({code,start:{}}):(sgCardOf(code)?sgSt(sgCardOf(code).c):null);if(!st)return;
  if(el.dataset.sgi==="text"){const r=st.rev[el.dataset.id]||(st.rev[el.dataset.id]={mode:"rep"});r.text=el.value}
  else if(el.dataset.sgi==="rv-note"){sgRvEdit(sgCardOf(code).c,st).note=el.value}
  else st.why=el.value;
  if(!code.startsWith("ct-"))sgBtnSync(code);
});
/* 改写框失焦再重画（打字时不重画，免得丢焦点）；按钮状态、清单跟着更新 */
/* 按住某个按钮时改写框先失焦（Safari 失焦时 relatedTarget 是 null）：这时不重画，免得按钮在松手前被换掉、第一下点击丢了；松手后（点击已经处理完）再补一次重画 */
let sgPress=false;
const sgDown=e=>{sgPress=!!(e.target&&e.target.closest&&e.target.closest("[data-sg]"))};
document.addEventListener("pointerdown",sgDown,true);document.addEventListener("mousedown",sgDown,true);
const sgUp=()=>{if(!sgPress)return;setTimeout(()=>{if(!sgPress)return;sgPress=false;if(!document.activeElement||!document.activeElement.closest("[data-sgi]"))render()},0)};
document.addEventListener("pointerup",sgUp,true);document.addEventListener("mouseup",sgUp,true);
document.addEventListener("focusout",e=>{const el=e.target.closest&&e.target.closest("[data-sgi]");if(el&&!e.relatedTarget?.closest?.("[data-sg]"))setTimeout(()=>{if(sgPress)return;if(!document.activeElement||!document.activeElement.closest("[data-sgi]"))render()},0)});
document.addEventListener("toggle",e=>{const d=e.target;if(!d||!d.dataset)return;
  if(d.dataset.sgFold){const f=sgCardOf(d.dataset.sgFold);if(f)sgSt(f.c).srcOpen=d.open}
  if(d.dataset.sgAg){const f=sgCardOf(d.dataset.sgAg);if(f)sgSt(f.c).agOpen=d.open}
  if(d.dataset.sgWhy){const f=sgCardOf(d.dataset.sgWhy);if(f){const st=sgSt(f.c);(st.whyOpen||(st.whyOpen={}))[d.dataset.q]=d.open}}},true);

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
.sg .sg-src{display:inline-block;max-width:100%;overflow-wrap:anywhere;font-size:11px;color:var(--fg-3);border:1px solid var(--line-2);border-radius:4px;padding:0 5px;margin-left:4px}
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
.sg .sg-fl{margin:0;padding-left:18px;font-size:13px;overflow-wrap:anywhere}.sg .sg-gh{margin-top:4px}
.sg .sg-chg{margin:0;padding-left:18px;font-size:13px;display:flex;flex-direction:column;gap:3px}.sg .sg-chg li::marker{color:var(--human)}
.sg .sg-chg-none{margin:0}
.sg .sg-all{border:1px solid var(--line-2);border-radius:8px;padding:6px 10px}.sg .sg-all>summary{cursor:pointer;font-size:12px;color:var(--fg-3)}.sg .sg-all[open]>summary{margin-bottom:6px}
.sg .sg-acts{display:flex;gap:8px;flex-wrap:wrap}
.sg .sg-banner{padding:12px 16px;border-color:var(--human)}
.sg .sg-st{display:inline-block;border-radius:6px;padding:2px 8px;font-weight:600}.sg .sg-st.ok{background:var(--ok-soft);color:var(--ok)}.sg .sg-st.warn{background:var(--warn-soft);color:var(--warn)}.sg .sg-st.hum{background:var(--human-soft);color:var(--human)}.sg .sg-st.bad{background:var(--danger-soft);color:var(--danger)}
.sg .sg-org{flex:none;font-size:11px;border-radius:4px;padding:0 6px}.sg .sg-org.you{background:var(--ok-soft);color:var(--ok)}.sg .sg-org.agent{background:var(--warn-soft);color:var(--warn)}.sg .sg-org.ai{border:1px dashed var(--line-2);color:var(--fg-3)}
.sg .sg-mbar{display:none}
.sg .sg-plain{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:4px 0 8px}.sg .sg-plain dt{font-size:12px;color:var(--fg-3);padding-top:3px;white-space:nowrap}.sg .sg-plain dd{margin:0;font-size:15px;line-height:1.55}
.sg .sg-each{list-style:none;margin:2px 0 8px;padding:0;border-top:1px solid var(--line)}.sg .sg-each li{display:grid;grid-template-columns:minmax(0,9em) minmax(0,1fr) auto minmax(0,1fr) auto;gap:4px 8px;align-items:baseline;padding:6px 0;border-bottom:1px solid var(--line);font-size:14px;line-height:1.5}
.sg .sg-each .sg-ew{font-weight:600}.sg .sg-each .sg-en{color:var(--fg-2)}.sg .sg-each .sg-ea{color:var(--fg-3)}.sg .sg-each li:not(:has(.sg-ew)){grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) auto}
.sg .sg-refs{display:inline-flex;gap:4px;margin-left:6px;vertical-align:baseline}.sg .sg-ref{font-size:11px;border:1px solid var(--line-2);border-radius:10px;padding:0 7px;background:var(--surface);color:var(--human);cursor:pointer;line-height:1.6}.sg .sg-ref.off{color:var(--fg-3);cursor:default;border-style:dashed}
.sg .sg-gist{font-weight:600}.sg .sg-orig[open]{margin-top:2px}
.sg .sg-x{margin-top:8px}.sg .sg-x .xslot{border:1px solid var(--line);border-radius:8px;overflow:hidden}
.sg .sg-nox{margin:0;padding:8px 10px;border-left:3px solid var(--line-2);background:var(--surface-2);border-radius:4px;font-size:13px}.sg .sg-nox.none{color:var(--fg-3)}
.sg .sg-xb{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
.sg .sg-dec{border:2px solid var(--warn)}.sg .sg-dec>.sg-bh b{color:var(--warn)}
.sg .sg-src.inf{font-weight:600}
.sg .sg-more{display:inline-block;margin-left:6px;font-size:12px}.sg .sg-more summary{cursor:pointer;color:var(--fg-3);list-style:none;display:inline}.sg .sg-more summary::-webkit-details-marker{display:none}.sg .sg-more[open]{display:block}
.sg .sg-srcd>summary{cursor:pointer}
.sg .sg-dia .sg-part{display:none}.sg .sg-dia .sg-list,.sg .sg-out .sg-list{flex:1}.sg .sg-dia .sg-row{padding:6px 0}
.sg .sg-bh .sp{margin-left:auto}
.sg .sg-pulse{outline:2px solid var(--human);outline-offset:2px}
.sg .sg-rvl{margin:2px 0 4px;font-size:14px;line-height:1.55}
.sg .sg-rve{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding-top:8px;border-top:1px solid var(--line)}
.sg .sg-rvr{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}.sg .sg-rvr li{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.sg .sg-rv .sel{border:1px solid var(--line-2);border-radius:6px;padding:3px 6px;background:var(--surface);color:var(--fg)}
.sg-ct{max-width:960px}
.sg-lg{margin-top:10px;padding-top:8px;border-top:1px dashed var(--line-2)}.sg-lgi{margin:0 0 4px;color:var(--fg-2)}.sg-lgh{margin-bottom:2px}
.sg-lg .pill.k{display:inline-block;font-size:11px;border-radius:4px;padding:0 5px;background:var(--human-soft);color:var(--human)}
.sg-lgl{list-style:none;margin:0;padding:0}.sg-lgr{display:flex;gap:8px;align-items:baseline;padding:4px 0;border-top:1px solid var(--line)}.sg-lgr:first-child{border-top:0}
.sg .sg-sub{display:block;margin-top:2px}
.sg .sg-grp{padding:8px 0;border-top:1px solid var(--line)}.sg .sg-grp:first-child{border-top:0;padding-top:0}
.sg .sg-gh2{font-weight:600;font-size:14px;display:inline-flex;gap:8px;align-items:center;margin-bottom:4px}.sg .sg-gh2 .btn.on{background:var(--ok-soft);color:var(--ok);border-color:var(--ok)}
.sg details.sg-agent{margin-top:0;border:0;padding:8px 0;border-top:1px solid var(--line);border-radius:0}.sg details.sg-agent>summary{cursor:pointer;list-style:none}
.sg .sg-q{padding:6px 0}.sg .sg-qt1{font-weight:600;margin:2px 0 6px}
.sg .sg-qopts{display:flex;flex-direction:column;gap:6px}.sg .sg-qo{display:flex;gap:6px;align-items:baseline;border:1px solid var(--line-2);border-radius:8px;padding:6px 10px;cursor:pointer}.sg .sg-qo.on{border-color:var(--human);background:var(--human-soft)}.sg .sg-qo.dis{opacity:.6}
.sg .sg-qs{color:var(--fg-2);font-size:13px}.sg .sg-qsug{margin:6px 0 2px}
.sg .sg-why{margin:4px 0 6px;font-size:13px}.sg .sg-why>summary{cursor:pointer;color:var(--fg-3)}
.sg .sg-fold>summary{cursor:pointer}.sg .sg-basis>summary{cursor:pointer;color:var(--fg-3);margin-top:6px}.sg .sg-basis p{margin:4px 0}
.sg sup.sg-refs{display:inline-flex;gap:2px;margin-left:2px;vertical-align:super;font-size:10px}.sg sup .sg-ref{font-size:10px;padding:0 4px;line-height:1.4}
.rgx-b{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}.rgx-nox p{margin:0;padding:8px 10px;border-left:3px solid var(--line-2);background:var(--surface-2);border-radius:4px}
@media (max-width:760px){
  .sg .sg-grid{grid-template-columns:minmax(0,1fr)}.sg .sg-side{position:static}
  .sg .sg-dia{flex-direction:column}.sg .sg-arr{transform:rotate(90deg);align-self:flex-start}
  .sg .sg-qt{display:none}.sg .sg-cards{display:block}
  .sg .sg-each li,.sg .sg-each li:not(:has(.sg-ew)){grid-template-columns:minmax(0,1fr)}.sg .sg-each .sg-ea{display:none}.sg .sg-each .sg-eb::before{content:"→ ";color:var(--fg-3)}
  .sg .sg-part{width:auto;display:block}.sg .sg-row{flex-wrap:wrap}.sg .sg-row .grow{flex-basis:calc(100% - 72px)}
  .sg .sg-mbar{display:flex;gap:8px;position:sticky;bottom:0;background:var(--surface);border-top:1px solid var(--line);padding:8px;margin:12px -8px 0;z-index:5}
  .sg .sg-mbar .btn{flex:1}
}`;document.head.appendChild(s)})();
