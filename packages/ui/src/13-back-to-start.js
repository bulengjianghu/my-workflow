
/* ════════════ 13-back-to-start：中间（P2，第 17 版 M1–M7、验收项 a） ════════════
   - 回开始门页 #/back/<任务>/<K-n>：哪一种情况 → 改前改后并排 → 四段出题（情境 → 每个选项的做法 / 会怎样 / 好处 / 代价 → 选错的代价和能否撤回 → 建议，不预选）→ 你选。
     待答 / 已授权（选了什么）/ 已作废都读任务视图的 back_to_start（同一份记录），界面不另算。
   - 停在对话里等你回答（chat_wait）：任务页顶部、任务列表一行只显示状态、等了多久、去哪里答；不出题、不放回答按钮。
   - 「等你」只加最小入口（回开始门待答的提案，和开始门同一组）；分组重排是 P4。
   挂载：11-live.js 只加了读卡（S.backCards）和 queue() 一段；这里包一层 pageHTML / crumbHTML / rgTopHTML / lvSelfTag。 */

const BK={};
const BK_CASES=[["loosen","① 验收删了，或改松了"],["direction","② 方向变了"],["scope","③ 范围或内容变了"],["premise","④ 前提被推翻：复现不了、代价远超预期"],["hard","⑤ 要做开始时没提到的难撤回动作"]];
const bkSt=code=>BK[code]||(BK[code]={pick:null,busy:false,hint:null});
const bkWho=s=>String(s||"").replace(/^(human|agent):/,"");
const bkTime=x=>x?(typeof lvMd==="function"?lvMd(x):x):"";
function bkOf(t,code){return ((t&&t._v&&t._v.back_to_start)||[]).find(b=>b.code===code)||null}
function bkPending(t){return ((t&&t._v&&t._v.back_to_start)||[]).filter(b=>b.status==="pending")}

/* ── 停在对话里等你回答：一句话 + 去哪里答（原话 / 转述分开标） ── */
function bkChatHTML(t,cls){
  const cw=t&&t._v&&t._v.chat_wait; if(!cw||!cw.waiting)return "";
  const q=cw.question?`<div class="xs faint bk-q">问的是${cw.question.quoted?"（原话）":"（智能体转述）"}：${esc(cw.question.text)}</div>`:"";
  return `<div class="bk-chat ${cls||""}" role="status"><span class="bk-pill">● ${esc(cw.text)}</span><span class="sm">${esc(cw.where_text||"")}</span><span class="xs faint">GIX 不出题，回答仍在对话里</span>${q}</div>`;
}
/* ── 回开始门待答：一行一个，去授权 ── */
function bkPendingHTML(t){
  const ps=bkPending(t); if(!ps.length)return "";
  return `<div class="bk-pend card">${ps.map(b=>`<div class="bk-pl"><span class="tg hum">回开始门 · 待你授权</span><span class="grow sm"><b>${esc(b.code)}</b> ${esc(b.case_label)}：${esc(b.title)} <span class="faint">· 等了 ${esc(waitTxt(b.waited_minutes||0))} · 期间智能体照原约定做；按原约定合入时这道题自动作废</span></span><a class="btn human sm" href="#/back/${esc(t.key)}/${esc(b.code)}">去授权 →</a></div>`).join("")}</div>`;
}

/* ── 回开始门页 ── */
function bkPageHTML(t,code){
  const b=bkOf(t,code);
  if(!b)return `<div class="page"><div class="empty"><h2>${esc(t.ref)} 没有 ${esc(code)} 这笔回开始门的提案</h2><p><a href="#/tasks/${esc(t.key)}">回任务</a></p></div></div>`;
  const st=bkSt(code), q=b.question||{options:[]}, opts=q.options||[], k=t._v.start_contract;
  const head=b.status==="pending"?`<span class="sg-st hum">待你授权</span> <span class="sm muted">已等 ${esc(waitTxt(b.waited_minutes||0))} · 智能体照原约定继续做，没答就按原约定合入时这道题自动作废</span>`
    :b.status==="authorized"?`<span class="sg-st ok">已答 · ${esc(bkWho(b.answer.by))} ${esc(bkTime(b.answer.at))} 选了 ${esc(b.answer.option)}「${esc(b.answer.label||"")}」</span> <span class="sm muted">已写进开工约定（来历「你确认过的」，注明来自 ${esc(b.code)}）</span>`
    :`<span class="sg-st bad">已作废</span> <span class="sm muted">${esc(bkTime(b.void&&b.void.at))}${b.void&&b.void.why?" · "+esc(b.void.why):""}</span>`;
  const cases=`<p class="xs faint">五种情况：${BK_CASES.map(([id,l])=>id===b.case?`<b class="bk-case on">${esc(l)}</b>`:`<span class="bk-case">${esc(l)}</span>`).join(" · ")}</p>`;
  /* gix#10016：有选项改审法时，改前改后都按结构化的审法显示（不靠选项文字，审核 RV-1731e6dc 第 2 条） */
  const rvB=b.review_before?`<p class="sm bk-rv"><b>怎么审：</b>${esc(b.review_before)}</p>`:"";
  const rvA=o=>{const a=b.after[o.id]||{};return b.review_before?`<p class="sm bk-rv"><b>怎么审：</b>${a.review_text?`<b>改成 ${esc(a.review_text)}</b>`:"不变"}</p>`:""};
  const before=(b.before.length?b.before.map(x=>`<p class="sm">${esc(x.text)}${x.check?` <span class="tg">检查项 ${esc(x.check)}</span>`:""}</p>`).join(""):b.review_before?"":`<p class="sm faint">（约定里没有这一条：这次是要加上去的）</p>`)+rvB;
  const chosen=b.answer&&b.answer.option;
  const afters=opts.map(o=>`<div class="bk-col bk-after ${chosen===o.id?"on":""} ${chosen&&chosen!==o.id?"off":""}"><div class="xs faint">改后 · 选 ${esc(o.id)}${chosen===o.id?" · 你选的":""}</div><p class="sm">${esc((b.after[o.id]||{}).text||"")}</p>${rvA(o)}</div>`).join("");
  const row=(lab,f)=>`<tr><th>${lab}</th>${opts.map(o=>`<td class="${chosen===o.id?"on":""}">${esc(o[f]||"—")}</td>`).join("")}</tr>`;
  const table=`<div class="tw bk-qt"><table class="tbl"><thead><tr><th></th>${opts.map(o=>`<th>${esc(o.id)} ${esc(o.label)}</th>`).join("")}</tr></thead><tbody>${row("做法","label")}${row("会怎样","effect")}${row("好处","pros")}${row("代价","cons")}</tbody></table></div>
    <div class="bk-cards">${opts.map(o=>`<div class="bk-oc ${chosen===o.id?"on":""}"><b>${esc(o.id)} ${esc(o.label)}</b><p><span class="faint">会怎样</span> ${esc(o.effect||"—")}</p>${o.pros?`<p><span class="faint">好处</span> ${esc(o.pros)}</p>`:""}<p><span class="faint">代价</span> ${esc(o.cons||"—")}</p></div>`).join("")}</div>`;
  const sug=q.suggestion?`<p class="sm"><b>建议 ${esc(q.suggestion.option)}：</b>${esc(q.suggestion.reason)} <span class="xs faint">（只是建议，没替你选）</span></p>`:"";
  const pick=b.status==="pending"?`<section class="card sg-blk" id="bk-pick"><div class="sg-bh"><b>你选</b><small>不预选；选一个再提交</small></div>
      <div class="sg-pick">${opts.map(o=>`<label class="opt ${st.pick===o.id?"on":""}"><input type="radio" name="bk-${esc(code)}" data-bkc="pick" data-c="${esc(code)}" data-k="${esc(t.key)}" value="${esc(o.id)}" ${st.pick===o.id?"checked":""}> ${esc(o.id)} ${esc(o.label)}</label>`).join("")}</div>
      ${st.pick?`<p class="xs faint">授权后：开工约定追加一版，改了的条文来历「你确认过的」并注明来自 ${esc(code)}；新的或改过判据的验收要有这一版的通过记录才能合。</p>`:""}
      ${st.hint?`<p class="sm badt">${esc(st.hint)}</p>`:""}
      <div class="sg-acts"><button class="btn human" data-bk="submit" data-c="${esc(code)}" data-k="${esc(t.key)}" ${!st.pick||st.busy||S.offline?"disabled":""}>授权 ${st.pick?esc(st.pick):""}</button></div></section>`:"";
  return `<div class="page sg-ct bk"><div class="acard sg">
    <div class="cardhead">${isMobile()?`<a class="btn sm" href="#/tasks/${esc(t.key)}">${ICON.back} 任务</a>`:""}<span class="kt">回开始门 · 重新授权</span>${tyTag(t.type)}<h2>${esc(t.ref)} ${esc(b.title)}</h2>
      <div class="bk-st">${head}</div>
      <p class="sm">这个任务：${esc(k?k.goal_line:t.title)} <a href="#/contract/${esc(t.key)}">看任务和开工约定 ›</a></p></div>
    <section class="card sg-blk"><div class="sg-bh"><b>哪一种情况</b></div><p><span class="bk-case on">${esc(b.case_label)}</span></p>${cases}</section>
    <section class="card sg-blk"><div class="sg-bh"><b>改前改后</b><small>摆在一起看</small></div>
      <div class="bk-cmp"><div class="bk-col bk-before"><div class="xs faint">改前（开工约定里现在写的）</div>${before}</div><div class="bk-afters">${afters}</div></div></section>
    <section class="card sg-blk"><div class="sg-bh"><b>要你定</b><small>情境 → 每个选项 → 选错的代价 → 建议</small></div>
      <p class="sm"><b>情境：</b>${esc(q.situation||"")}</p>${table}
      <p class="sm"><b>选错的代价和能否撤回：</b>${esc(q.wrong_cost||"")}</p>${sug}</section>
    ${pick}
    <p class="xs faint">发起：${esc(bkWho(b.asked_by))} · ${esc(bkTime(b.asked_at))}${b.lead?` · 由线索 ${esc(b.lead.leads.join("、"))} 发起的并入：授权「并入」后线索才并进来`:""}</p>
  </div></div>`;
}
async function bkSubmit(code,key){
  const t=T(key);if(!t)return;const st=bkSt(code);if(!st.pick)return;
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  st.busy=true;st.hint=null;render();
  try{
    const j=await api("card_decide",{project:t.repo,card:code,decision:"confirm",answers:{q:st.pick},via:"ui"});
    toast(j.next&&j.next.text||"已授权");delete BK[code];S.polDone["bk-"+code]={d:"go"};
    await reload();go(`#/back/${key}/${code}`,true);
  }catch(e){st.busy=false;st.hint=`没提交成功：${e.message}${e.hint?"（"+e.hint+"）":""}`;render()}
}

/* ── 挂载 ── */
const bkPageHTML0=pageHTML;
pageHTML=function(){if(CUR.page==="back"){const t=T(CUR.parts[1]);return t?bkPageHTML(t,CUR.parts[2]):`<div class="page"><div class="empty"><h2>没有这个任务</h2></div></div>`}return bkPageHTML0()};
const bkCrumb0=crumbHTML;
crumbHTML=function(){if(CUR.page==="back"){const t=T(CUR.parts[1]);return `<a href="#/waiting">等你</a><i>/</i><a href="#/tasks/${esc(CUR.parts[1])}">${esc(t?t.ref:CUR.parts[1])}</a><i>/</i><b>回开始门 ${esc(CUR.parts[2]||"")}</b>`}return bkCrumb0()};
/* 开工约定页：这个任务的全部回开始门提案（待答 / 已授权 · 选了什么 / 已作废），和放行门、等你读同一份 */
const bkCt0=sgContractHTML;
sgContractHTML=function(t){
  const html=bkCt0(t), bs=(t._v&&t._v.back_to_start)||[]; if(!bs.length)return html;
  const cls={pending:"hum",authorized:"ok",void:"bad"};
  const sec=`<section class="card sg-blk bk-list"><div class="sg-bh"><b>回开始门</b><small>中途动到约定的每一次（只追加）</small></div><ul class="sg-list">${bs.map(b=>`<li class="sg-row"><div class="grow"><a href="#/back/${esc(t.key)}/${esc(b.code)}"><b>${esc(b.code)}</b></a> ${esc(b.case_label)}：${esc(b.title)}<div class="xs faint">发起 ${esc(bkTime(b.asked_at))}${b.void?` · 作废 ${esc(bkTime(b.void.at))}${b.void.why?"："+esc(b.void.why):""}`:""}${b.answer?` · ${esc(bkWho(b.answer.by))} ${esc(bkTime(b.answer.at))} 授权`:""}</div></div><span class="sg-st ${cls[b.status]||""}">${esc(b.status_label)}</span></li>`).join("")}</ul></section>`;
  return html.replace(/<\/div><\/div>$/,sec+"</div></div>");
};
/* 任务页顶部：停在对话里等你回答、回开始门待答 */
const bkTop0=rgTopHTML;
rgTopHTML=function(t,from){return bkTop0(t,from)+bkChatHTML(t,"top")+bkPendingHTML(t)};
/* 任务列表一行：同一份记录的两个标记 */
const bkSelf0=lvSelfTag;
lvSelfTag=function(t){
  const cw=t&&t._v&&t._v.chat_wait, ps=bkPending(t);
  return bkSelf0(t)+(cw&&cw.waiting?`<span class="tg hum bk-tag" title="${esc(cw.where_text||"")}">停在对话里等你回答 · 等了 ${esc(waitTxt(cw.waited_minutes||0))}</span>`:"")
    +(ps.length?`<a class="tg hum bk-tag" href="#/back/${esc(t.key)}/${esc(ps[0].code)}">回开始门待答${ps.length>1?" ×"+ps.length:""}</a>`:"");
};

document.addEventListener("click",e=>{
  const b=e.target.closest("[data-bk]");if(!b)return;
  if(b.dataset.bk==="submit"){e.preventDefault();bkSubmit(b.dataset.c,b.dataset.k)}
});
document.addEventListener("change",e=>{
  const el=e.target.closest("[data-bkc]");if(!el)return;
  if(el.dataset.bkc==="pick"){bkSt(el.dataset.c).pick=el.value;render()}
});

(function bkStyle(){const s=document.createElement("style");s.textContent=`
.bk-chat{display:block;flex:none;height:auto;padding:10px 14px;border:1px solid var(--warn);border-radius:var(--r-lg);background:var(--warn-soft);margin:8px 0;overflow-wrap:anywhere;line-height:1.6}
.bk-chat>span{margin-right:12px}.bk-chat .bk-pill{font-weight:600;color:var(--warn)}.bk-chat .bk-q{display:block;margin-top:2px}
.bk-pend{flex:none;height:auto}
.bk-pend{padding:8px 14px;margin:8px 0;border-color:var(--human)}.bk-pl{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:4px 0}
.bk-tag{margin-left:4px;font-size:11px}
.bk .bk-st{margin:6px 0}
.bk .bk-case{display:inline-block;color:var(--fg-3)}.bk .bk-case.on{color:var(--human);background:var(--human-soft);border-radius:4px;padding:1px 6px;font-weight:600}
.bk .bk-cmp{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.bk .bk-afters{display:flex;flex-direction:column;gap:8px}
.bk .bk-col{border:1px solid var(--line-2);border-radius:8px;padding:10px;overflow-wrap:anywhere}.bk .bk-before{background:var(--surface-2,var(--bg))}
.bk .bk-after{border-color:var(--human)}.bk .bk-after.on{background:var(--human-soft)}.bk .bk-after.off{opacity:.55}
.bk .bk-qt td.on{background:var(--human-soft)}.bk .bk-qt th{white-space:nowrap}
.bk .bk-cards{display:none}.bk .bk-oc{border:1px solid var(--line-2);border-radius:8px;padding:8px;margin-top:6px}.bk .bk-oc.on{border-color:var(--human);background:var(--human-soft)}.bk .bk-oc p{margin:2px 0;font-size:13px}
@media (max-width:760px){
  .bk .bk-cmp{grid-template-columns:minmax(0,1fr)}
  .bk .bk-qt{display:none}.bk .bk-cards{display:block}
  .bk-pl .btn{flex-basis:100%}
}`;document.head.appendChild(s)})();
