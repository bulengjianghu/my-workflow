"use strict";
/* ════════════ 12-review-policy：规则页「默认审法」（gix#10016，K-37） ════════════
   项目可以设一份默认审法：开始门「怎么审」先预填它（没设用 GIX 按风险算的建议），单个任务在开始门覆盖；已确认的任务不受影响。
   读写都走 review_policy（只给人）。和开始门同一套写法：免审 / 要审（每轮审核者、模型、推理强度）/ 一段给审核者的提示。 */

const RP={data:{},edit:{},busy:false};
function rpLoad(repo){
  if(!repo||RP.data[repo]!==undefined)return;
  RP.data[repo]=null;
  api("review_policy",{project:repo}).then(j=>{RP.data[repo]=j.data;render()}).catch(e=>{RP.data[repo]={error:e.message};render()});
}
function rpHTML(repo){
  rpLoad(repo);
  const d=RP.data[repo];
  if(!d)return `<div class="card pad"><p class="muted sm">读取中…</p></div>`;
  if(d.error)return `<div class="card pad"><p class="errtxt">读不到默认审法：${esc(d.error)}</p></div>`;
  const e=RP.edit[repo], opts=d.options||{};
  const cur=`<div class="card pad"><h3>现在：${d.policy?esc(sgRvText(d.policy)):"没设（开始门预填 GIX 按改动风险算的建议）"}</h3>
    <p class="sm" style="margin-top:4px">新出的开始门卡先按这里预填「怎么审」，你在卡上还能改；已经确认的任务不跟着变。GIX 的建议（免审 / 标准 / 加强和依据）照样显示在卡上。</p>
    ${e?"":`<button class="btn sm" data-act="rp-edit" data-repo="${esc(repo)}">改默认审法</button>`}</div>`;
  if(!e)return cur;
  const kind=(r,k)=>`<select class="sel" data-act="rp-f" data-repo="${esc(repo)}" data-k="${k}" data-f="reviewer"><option value="">默认审核者</option>${Object.keys(opts).map(x=>`<option value="${x}" ${r.reviewer===x?"selected":""}>${esc(SG_RVK[x]||x)}</option>`).join("")}</select>`;
  const model=(r,k)=>{const o=r.reviewer&&opts[r.reviewer];return o&&o.models.length?`<select class="sel" data-act="rp-f" data-repo="${esc(repo)}" data-k="${k}" data-f="model"><option value="">默认模型</option>${o.models.map(m=>`<option ${r.model===m?"selected":""}>${esc(m)}</option>`).join("")}</select>`:""};
  const eff=(r,k)=>{const o=r.reviewer?opts[r.reviewer]:null, ef=o?o.efforts:Object.keys(SG_EFF);return ef.length?`<select class="sel" data-act="rp-f" data-repo="${esc(repo)}" data-k="${k}" data-f="effort"><option value="">默认强度</option>${ef.map(x=>`<option value="${x}" ${r.effort===x?"selected":""}>强度${esc(SG_EFF[x])}</option>`).join("")}</select>`:`<span class="xs faint">这一种设不了强度</span>`};
  const rows=e.rounds.length?e.rounds:[{}];
  return cur+`<div class="card pad rp-ed"><h3>改成</h3>
    <div class="row wrap" style="gap:8px;margin-top:6px">${[["none","不设（用 GIX 建议）"],["skip","免审，我自己把关"],["review","要审"]].map(([k,l])=>`<label class="opt"><input type="radio" name="rp-${esc(repo)}" data-act="rp-mode" data-repo="${esc(repo)}" value="${k}" ${e.mode===k?"checked":""}> ${l}</label>`).join("")}</div>
    ${e.mode==="review"?`<ol class="rp-rows">${rows.map((r,k)=>`<li><span class="xs faint">第 ${k+1} 轮</span>${kind(r,k)}${model(r,k)}${eff(r,k)}${rows.length>1?`<button class="tlink" data-act="rp-del" data-repo="${esc(repo)}" data-k="${k}">去掉</button>`:""}</li>`).join("")}</ol>
      <button class="tlink" data-act="rp-add" data-repo="${esc(repo)}">＋ 加一轮</button>
      <textarea class="ta" rows="2" data-act="rp-note" data-repo="${esc(repo)}" placeholder="给审核者的提示（可不写）">${esc(e.note||"")}</textarea>`:""}
    <div class="row" style="gap:8px;margin-top:8px"><button class="btn human" data-act="rp-save" data-repo="${esc(repo)}" ${RP.busy?"disabled":""}>保存</button><button class="btn" data-act="rp-cancel" data-repo="${esc(repo)}">取消</button></div></div>`;
}
async function rpSave(repo){
  const e=RP.edit[repo];if(!e)return;
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  RP.busy=true;render();
  try{
    const j=await api("review_policy",{project:repo,policy:e.mode==="none"?null:sgRvBody(e)});
    toast(j.next&&j.next.text||"已保存");RP.data[repo]=j.data;delete RP.edit[repo];
  }catch(err){toast(`没保存：${err.message}`,{bad:true,line2:err.hint||""})}
  RP.busy=false;render();
}
document.addEventListener("click",ev=>{
  const b=ev.target.closest("[data-act^='rp-']");if(!b||b.tagName==="SELECT"||b.tagName==="TEXTAREA"||b.type==="radio")return;
  const repo=b.dataset.repo, a=b.dataset.act;
  if(a==="rp-edit"){const p=(RP.data[repo]||{}).policy;RP.edit[repo]=p?{mode:p.mode,rounds:(p.rounds||[]).map(r=>Object.assign({},r)),note:p.note||""}:{mode:"none",rounds:[],note:""}}
  else if(a==="rp-cancel")delete RP.edit[repo];
  else if(a==="rp-add"){const e=RP.edit[repo];if(!e.rounds.length)e.rounds.push({});e.rounds.push(Object.assign({},e.rounds[e.rounds.length-1]))}
  else if(a==="rp-del")RP.edit[repo].rounds.splice(Number(b.dataset.k),1);
  else if(a==="rp-save"){rpSave(repo);return}
  else return;
  render();
});
document.addEventListener("change",ev=>{
  const el=ev.target.closest("[data-act^='rp-']");if(!el)return;const e=RP.edit[el.dataset.repo];if(!e)return;
  if(el.dataset.act==="rp-mode"){e.mode=el.value;if(e.mode==="review"&&!e.rounds.length)e.rounds.push({})}
  else if(el.dataset.act==="rp-f"){const k=Number(el.dataset.k);if(!e.rounds.length)e.rounds.push({});const r=e.rounds[k];r[el.dataset.f]=el.value||undefined;
    if(el.dataset.f==="reviewer"){const o=r.reviewer&&((RP.data[el.dataset.repo]||{}).options||{})[r.reviewer];if(!o||!o.models.includes(r.model))delete r.model;if(o&&!o.efforts.includes(r.effort))delete r.effort}}
  else return;
  render();
});
document.addEventListener("input",ev=>{const el=ev.target.closest("[data-act='rp-note']");if(el&&RP.edit[el.dataset.repo])RP.edit[el.dataset.repo].note=el.value});
(function rpStyle(){const s=document.createElement("style");s.textContent=`.rp-ed .opt{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line-2);border-radius:8px;padding:4px 10px}.rp-rows{list-style:none;margin:8px 0;padding:0;display:flex;flex-direction:column;gap:6px}.rp-rows li{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.rp-ed .ta{width:100%;margin-top:6px}`;document.head.appendChild(s)})();
