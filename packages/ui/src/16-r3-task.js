"use strict";
/* ════════════ 16-r3-task：第三轮 S4（89 号方案，原型 ⑤ 任务页与合入确认） ════════════
   · S4-a（L-81）：合入前，这个任务还有没答的卡（回开始门：授权、并入提案）时，确认条列出这几张、写明「现在合入，这几张会作废」，
     「先去答 K-n」/「照样合入」——只提醒、不拦（裁决 D3）；没有待答的卡时和原来一样。
   · S4-b（L-87）：任务页页头「⋯」：不做 / 先放着 / 改回进行中（已关的任务才有），必填理由，用 15-follow 的确认条；调 task_set_status（服务端只许人）。
   挂载：包一层 rgTopHTML（页头）、mergeLocal / clickGitlab（合入按钮）。 */

/* 合入时会作废的卡：没答的回开始门（setTaskStatus 合入时把它们作废；并入提案的线索退回待立项） */
function r3VoidOnMerge(t){
  return (typeof bkPending==="function"?bkPending(t):[]).map(b=>({code:b.code,title:b.title,case_label:b.case_label,leads:b.lead&&b.lead.leads||[]}));
}
function r3VoidHTML(cs){
  return `<ul>${cs.map(c=>`<li><b>${esc(c.code)}</b> ${esc(c.title||c.case_label||"")}（回开始门）—— 现在合入，这张会作废${c.leads.length?`，${esc(c.leads.join("、"))} 退回待立项`:""}</li>`).join("")}</ul>`;
}
/* 有待答的卡先出这一条；没有时返回 true（照原来走） */
function r3MergeGuard(t,lead){
  const cs=r3VoidOnMerge(t);
  if(!cs.length)return Promise.resolve(null);
  return confirmBar(`${lead}这个任务还有 ${cs.length} 张卡在等你：`,{html:r3VoidHTML(cs),ok:"照样合入",cancel:`先去答 ${cs[0].code}`,cancelHref:`#/back/${t.key}/${cs[0].code}`,danger:true});
}
const r3MergeLocal0=mergeLocal;
mergeLocal=function(t){
  if(S.offline||!t.mrIid||!r3VoidOnMerge(t).length)return r3MergeLocal0(t);
  // 一条确认条说完两件事：合入后不能撤销 + 哪几张卡会作废（不连弹两次）
  return r3MergeGuard(t,`在本机仓库把 ${t.mr} 合进目标分支？合入后不能撤销。`).then(ok=>{
    if(!ok)return;
    return api("mr_merge",{project:t.repo,mr_iid:t.mrIid})
      .then(j=>{toast(`已合入 ${t.mr}`,{line2:j.next&&j.next.text||""});return reload()})
      .catch(e=>toast(`合入没成：${e.message}`,{bad:true,line2:e.hint||""}));
  });
};
const r3ClickGitlab0=clickGitlab;
clickGitlab=function(t){
  if(t.forge==="local"||gate(t).k!=="green"||!r3VoidOnMerge(t).length)return r3ClickGitlab0(t);
  return r3MergeGuard(t,`去 ${lvForge(t.forge)} 合入 ${t.mr||""}？`).then(ok=>{if(ok)r3ClickGitlab0(t)});
};

/* ── S4-b 页头「⋯」 ── */
const R3={menu:null};
const R3_ST=[["dropped","不做…","不做","不做的理由（必填）"],["shelved","先放着…","先放着","先放着的理由（必填）"],["open","改回进行中","改回进行中","为什么改回进行中（必填）"]];
function r3Closed(t){return !!(t.dropped||t.shelf)}
function r3MenuItems(t){
  if(t.merged||t.done)return [];
  return R3_ST.filter(([k])=>k==="open"?r3Closed(t):k==="dropped"?!t.dropped:!t.shelf);
}
function r3MenuHTML(t){
  const xs=r3MenuItems(t); if(!xs.length)return "";
  const open=R3.menu===t.key;
  return `<span class="r3m"><button class="iconbtn r3dots" data-act="r3-menu" data-key="${esc(t.key)}" aria-haspopup="menu" aria-expanded="${open}" title="不做 / 先放着${r3Closed(t)?" / 改回进行中":""}">⋯</button>${open?`<span class="r3pop" role="menu">${xs.map(([k,l])=>`<button role="menuitem" data-act="r3-st" data-key="${esc(t.key)}" data-st="${k}">${esc(l)}</button>`).join("")}</span>`:""}</span>`;
}
const r3Top0=rgTopHTML;
rgTopHTML=function(t,from){
  const h=r3Top0(t,from), m=r3MenuHTML(t);
  return m?h.replace("</h1>",`</h1>${m}`):h;
};
async function r3SetStatus(t,st){
  const it=R3_ST.find(x=>x[0]===st); if(!it)return;
  R3.menu=null;render();
  const why=await confirmBar(`${it[2]} ${t.ref}？`,{input:{placeholder:it[3],required:true},ok:`确认${it[2]}`,cancel:"取消（Esc）",danger:st!=="open"});
  if(!why)return;
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  try{const j=await api("task_set_status",{project:t.repo,task:t.ref,status:st,reason:why});toast(j.next&&j.next.text||`已改成${it[2]}`);await reload()}
  catch(e){toast(`没改成：${e.message}`,{bad:true,line2:e.hint||""})}
}
document.addEventListener("click",e=>{
  const b=e.target.closest&&e.target.closest('[data-act="r3-menu"],[data-act="r3-st"]');
  if(!b){if(R3.menu&&!(e.target.closest&&e.target.closest(".r3m"))){R3.menu=null;render()}return}
  e.preventDefault();e.stopImmediatePropagation();
  const t=T(b.dataset.key); if(!t)return;
  if(b.dataset.act==="r3-menu"){R3.menu=R3.menu===t.key?null:t.key;render();return}
  r3SetStatus(t,b.dataset.st);
},true);

document.head.insertAdjacentHTML("beforeend",`<style id="r3-task-css">
.r3m{position:relative;display:inline-block;margin-left:8px;vertical-align:middle}
.r3dots{font-size:18px;line-height:1;padding:2px 8px;border:1px solid var(--line-2);border-radius:6px;background:var(--surface);color:var(--fg-2)}
.r3pop{position:absolute;top:calc(100% + 4px);left:0;z-index:20;display:flex;flex-direction:column;min-width:160px;background:var(--surface);border:1px solid var(--line);border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.15);padding:4px}
.r3pop button{text-align:left;padding:6px 10px;border:0;background:none;border-radius:6px;font-size:14px;color:var(--fg)}.r3pop button:hover{background:var(--surface-2)}
</style>`);
