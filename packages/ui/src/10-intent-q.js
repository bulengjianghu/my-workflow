"use strict";
/* ════════════ 10-intent-q：任务模型质量（IQ，决策 IQ-D1..D5） ════════════
   ①「智能体定的」（source.kind=agent，带 why）单列一组，标「智能体定的 · 你可推翻」，视觉不重于普通陈述；旧数据 inferred + ref「智能体定」照样认；
   ② 代码出处定位不了（只到目录、没行号、提交时 GIX 核出来找不到 / 不完整）→ 标「待补到行」、按推断样式、不能点开；
   ③ 项目词表里的词在陈述里点一下看人话解释（手机上是底部弹层）。
   规则和服务端 packages/core/src/modules/plan/intent-lint.ts 同一套；服务端核过的以 intent.lint 为准。 */

const IQ_LEGACY=/^\s*智能体定(?:的)?\s*[：:·]?\s*/;
const IQ_WHY=/[。；;]?\s*(?:为什么这样定|理由)[：:]\s*/;
/** 旧数据兼容：inferred + ref「智能体定…」→ agent，text 里的理由拆到 why */
function iqNorm(s){
  s=s||{};const src=s.source||{kind:"inferred"};
  if(!(src.kind==="inferred"&&IQ_LEGACY.test(String(src.ref||""))))return s;
  const rest=String(src.ref).replace(IQ_LEGACY,"").trim(), out={...s,source:{kind:"agent",...(rest?{ref:rest}:{}),...(src.why?{why:src.why}:{})}};
  if(!src.why){const m=IQ_WHY.exec(s.text||"");if(m&&m.index>=4){out.text=s.text.slice(0,m.index).trim().replace(/[。；;]$/,"")+"。";const w=s.text.slice(m.index+m[0].length).trim();if(w)out.source.why=w}}
  return out;
}
/* 一段代码出处：path:line / path:a-b，可带括号说明；「；」分隔（「、」也拆） */
const IQ_PC="[^\\s:：；;、，,（）()]";
const IQ_SEG=new RegExp(`^(${IQ_PC}+?):(\\d+)(?:\\s*[-–]\\s*(\\d+))?\\s*(?:[（(][^（）()]*[)）])?$`);
/** 写法上能定位：每段都是「带扩展名的文件:行号」 */
function iqWellFormed(ref){
  const segs=String(ref||"").split(/[；;、]/).map(x=>x.trim()).filter(Boolean);
  return !!segs.length&&segs.every(x=>{const m=IQ_SEG.exec(x);if(!m)return false;const f=m[1].split("/").pop();return !m[1].endsWith("/")&&/\.[A-Za-z0-9]+$/.test(f)&&(!m[3]||+m[3]>=+m[2])});
}
/** 第 k 条陈述的代码出处定位不了？服务端核过（i.lint）以它为准，旧数据按写法判 */
function iqUnloc(i,k){
  const s=(i.statements||[])[k]; if(!s||!s.source||s.source.kind!=="code")return null;
  if(i.lint){const ds=(i.lint.problems||[]).filter(p=>p.kind==="source"&&p.i===k).map(p=>p.detail);return ds.length?ds:null}
  return iqWellFormed(s.source.ref)?null:["出处没写到文件和行号"];
}
/** 计数：服务端给了就用（含定位不了的）；否则本地算 */
function iqCounts(i){
  if(i&&i.inferred!=null&&i.agent!=null)return {inferred:i.inferred,agent:i.agent,unlocated:i.unlocated||0};
  const ss=(i.statements||[]).map(iqNorm);let un=0;
  ss.forEach((s,k)=>{if(iqUnloc({...i,statements:ss},k))un++});
  return {inferred:ss.filter(s=>s.source&&s.source.kind==="inferred").length+un,agent:ss.filter(s=>s.source&&s.source.kind==="agent").length,unlocated:un};
}

/* ── 术语：项目词表（glossary_get，11-live.js 读进 LV.glossary[project]） ── */
const IQ_GC={};
function iqGloss(project){
  const g=typeof LV!=="undefined"&&LV.glossary?LV.glossary[project||""]:null, es=(g&&g.entries)||[];
  const key=project+"|"+es.length; if(IQ_GC[key])return IQ_GC[key];
  const rx=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  return IQ_GC[key]=[...es].sort((a,b)=>b.word.length-a.word.length).map(e=>({...e,re:new RegExp(/^[\w-]+$/.test(e.word)?`(?<![A-Za-z0-9_])${rx(e.word)}(?![A-Za-z0-9_])`:rx(e.word),"g")}));
}
/** 陈述文字 → HTML：词表里的词变成可点的按钮（长词优先、不重叠） */
function iqText(text,project){
  const s=String(text||""), terms=project!=null?iqGloss(project):[]; if(!terms.length)return esc(s);
  const hits=[];
  for(const t of terms){t.re.lastIndex=0;let m;while((m=t.re.exec(s))){const a=m.index,b=a+m[0].length;if(!hits.some(h=>a<h.b&&b>h.a))hits.push({a,b,w:m[0],use:t.use||""});if(!m[0].length)t.re.lastIndex++}}
  hits.sort((x,y)=>x.a-y.a);let out="",p=0;
  for(const h of hits){out+=esc(s.slice(p,h.a))+`<button type="button" class="term" data-act="term" data-w="${esc(h.w)}" data-use="${esc(h.use)}" aria-haspopup="dialog" aria-expanded="false">${esc(h.w)}</button>`;p=h.b}
  return out+esc(s.slice(p));
}
/* 点词：弹出解释（宽屏贴在词下面，手机底部弹层）；再点、点别处、Esc 关 */
function iqPop(btn){
  let pop=document.getElementById("termpop");
  const was=pop&&pop.classList.contains("on")&&pop._for===btn;
  document.querySelectorAll('.term[aria-expanded="true"]').forEach(b=>b.setAttribute("aria-expanded","false"));
  if(!pop){pop=document.createElement("div");pop.id="termpop";pop.setAttribute("role","dialog");pop.setAttribute("aria-label","术语解释");document.body.appendChild(pop)}
  if(was){pop.classList.remove("on");pop._for=null;return}
  const d=btn.dataset;
  pop.innerHTML=`<div class="tp-h"><b>${esc(d.w)}</b><span class="xs faint">术语 · 人话</span><button type="button" class="iconbtn tp-x" data-tp-x aria-label="关闭">×</button></div><p>${d.use?esc(d.use):'<span class="faint">词表里没写人话解释；可以在「规则 → 技术名词表」补上</span>'}</p>`;
  pop._for=btn;btn.setAttribute("aria-expanded","true");pop.classList.add("on");
  if(window.innerWidth<=760){pop.classList.add("sheet");pop.style.left=pop.style.top="";return}
  pop.classList.remove("sheet");
  const r=btn.getBoundingClientRect(), w=Math.min(320,window.innerWidth-24);
  pop.style.width=w+"px";pop.style.left=Math.max(12,Math.min(r.left,window.innerWidth-w-12))+"px";pop.style.top=(r.bottom+6)+"px";
}
function iqPopClose(){const p=document.getElementById("termpop");if(p&&p.classList.contains("on")){p.classList.remove("on");if(p._for)p._for.setAttribute("aria-expanded","false");p._for=null}}
if(typeof document!=="undefined"){
  /* 捕获阶段处理，不走全局动作（不重绘，弹层留在原地） */
  document.addEventListener("click",e=>{
    const t=e.target&&e.target.closest&&e.target.closest('[data-act="term"]');
    if(t){e.preventDefault();e.stopImmediatePropagation();iqPop(t);return}
    if(e.target&&e.target.closest&&(e.target.closest("[data-tp-x]")||!e.target.closest("#termpop")))iqPopClose();
  },true);
  document.addEventListener("keydown",e=>{if(e.key==="Escape")iqPopClose()},true);
  if(typeof window!=="undefined"){
    window.addEventListener("scroll",()=>{const p=document.getElementById("termpop");if(p&&!p.classList.contains("sheet"))iqPopClose()},{passive:true});
    window.addEventListener("hashchange",iqPopClose);window.addEventListener("resize",iqPopClose);
  }
}

/* ── 渲染片段（intentRows 用） ── */
/** 定位不了的代码出处：不可点，按推断样式；title 里放 GIX 核出来的原因 */
function iqUnlocTag(s,why){
  const ref=String((s.source||{}).ref||"");
  return `<span class="isrc k-unloc" title="${esc((why||[]).join("；")||ref)}"><b>代码</b>${ref?` · <span class="unref">${esc(ref.length>36?ref.slice(0,36)+"…":ref)}</span>`:""}</span>`;
}
/** 「智能体定的」一组：放在各部分后面；每条 = 定了什么 + 理由（淡）+ 标签 */
function iqAgentGroup(rows,project,o){
  if(!rows.length)return "";
  return `<div class="igrp agrp"><div class="ipart">智能体定的</div><div class="ilist">${rows.map(({s,p,anc,t})=>{const w=s.source.why;
    return `<div class="istmt agd2"><span class="grow">${iqText(s.text,project)}${w?`<span class="agwhy">理由：${iqText(w,project)}</span>`:'<span class="agwhy">没写理由（旧数据）</span>'}</span><span class="agtag" title="有明显答案、可撤回的技术取舍，智能体自己定了并写了理由；不同意可以追问或推翻 · 属于「${esc(PART[p]||p)}」">智能体定的 · 你可推翻</span>${o.ask&&t?qBtn(t,anc,"追问 / 推翻"):""}</div>${o.ask&&t?qThread(t,anc):""}`}).join("")}</div></div>`;
}
