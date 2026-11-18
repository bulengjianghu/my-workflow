"use strict";
/* ════════ 立项卡 v3：范围题固定结构 · 线索原文分块 · 抽屉开着直接切出处 ════════ */

/* ── 线索原文分块（IC-D9）：按「原话：」「补充原话：」「当前结论（…）：」「讨论结论：」等段落标记切块；没有标记返回 null（照旧整段） ── */
const LQ_MARK=/^[ \t]*(原话|补充原话|补充|当前结论(?:[（(][^）)\n]*[）)])?|讨论结论|补充结论|结论)[ \t]*[：:][ \t]*/;
function lvLeadChunks(text){
  const lines=String(text||"").split("\n"), out=[]; let cur=null, pre=[], hit=false;
  for(const ln of lines){
    const m=LQ_MARK.exec(ln);
    if(m){hit=true;
      const lab=m[1], k=/^当前结论/.test(lab)?"cur":/结论$/.test(lab)?"concl":"quote";
      cur={k,label:lab.replace(/\(/g,"（").replace(/\)/g,"）"),text:ln.slice(m[0].length)};out.push(cur)}
    else if(cur)cur.text+="\n"+ln;
    else pre.push(ln);
  }
  if(!hit)return null;
  const head=pre.join("\n").trim();
  out.forEach(c=>c.text=c.text.trim());
  if(head)out.unshift({k:"other",label:"",text:head});
  /* 当前结论放最前（人先看结论，再看原话）；其余保持原顺序 */
  return out.filter(c=>c.k==="cur").concat(out.filter(c=>c.k!=="cur"));
}
/* 线索正文：有标记分块、当前结论突出；l.conclusion（服务端的「当前结论」字段，有就用）也放最前 */
function leadBodyHTML(l){
  let ch=lvLeadChunks(l&&l.text);
  if(l&&l.conclusion){ch=ch||[{k:"quote",label:"原话",text:String(l.text||"")}];if(!ch.some(c=>c.k==="cur"&&c.text===l.conclusion))ch.unshift({k:"cur",label:"当前结论",text:l.conclusion})}
  if(!ch)return `<blockquote>${esc((l&&l.text)||"")}</blockquote>`;
  return `<div class="lqc">${ch.map(c=>c.k==="other"?`<blockquote>${esc(c.text)}</blockquote>`
    :`<div class="lqk ${c.k}"><span class="lqlab">${esc(c.label)}</span>${c.k==="quote"?`<blockquote>${esc(c.text)}</blockquote>`:`<p>${esc(c.text)}</p>`}</div>`).join("")}</div>`;
}

/* ── 范围题 v3（IC-D7）：情境 → 对比小图 → 选项按「做法 / 会怎样 / 好处 / 代价」对齐 → 建议 → 选错的代价 ── */
function iqIsV3(q){return !!(q&&(q.situation||q.wrong_cost||q.compare_html||(q.options||[]).some(o=>o.effect||o.pros||o.cons)))}
const IQ_ROWS=[["effect","会怎样"],["pros","好处"],["cons","代价"]];
/* 右栏：只留选择（做法一句 + 建议标记），对比在左边 */
function iqSideHTML(q,x,qa){
  const sug=q.suggestion||null;
  return `<div class="dq" style="margin-top:14px"><span class="lbl hum">范围题</span> <b>${esc(q.text)}</b></div><div class="opts">${q.options.map(o=>`<button class="opt ${qa[q.id]===o.id?"on":""}" data-act="in-q" data-id="${x.id}" data-q="${esc(q.id)}" data-v="${esc(o.id)}"><span class="rd"></span><span class="grow"><b>${esc(o.label)}</b>${sug&&sug.option===o.id?`<small>建议选这个（理由见左边）</small>`:""}</span></button>`).join("")}</div>
    <button class="tlink iqjump" data-act="iq-jump" data-to="iq-${esc(x.id)}-${esc(q.id)}">情境、每个选项会怎样 / 好处 / 代价、选错的代价 ← 看左边「范围题」</button>`;
}
/* 左栏：每题一块，宽，选项并排对齐（窄了自动上下排） */
function iqMainHTML(qs,x,qa,p){
  const v3=qs.filter(iqIsV3); if(!v3.length)return "";
  return v3.map((q,qi)=>{
    const sug=q.suggestion||null, so=sug?(q.options.find(o=>o.id===sug.option)||null):null;
    const pic=q.compare_html&&p&&p.project&&p.code?`<div class="ixwrap iqx">${xslot(`${p.project}/intake/${p.code}/${encodeURIComponent(q.id)}`,"full","ix",true)}</div>`:"";
    const opt=o=>`<div class="iqopt ${qa[q.id]===o.id?"on":""} ${so&&so.id===o.id?"rec":""}">
        <button class="iqpick" data-act="in-q" data-id="${x.id}" data-q="${esc(q.id)}" data-v="${esc(o.id)}"><span class="rd"></span><span class="grow"><i class="iqk">做法</i><b>${esc(o.label)}</b></span>${so&&so.id===o.id?'<span class="tg rec">建议</span>':""}</button>
        ${IQ_ROWS.map(([k,l])=>`<div class="iqr ${k}"><i class="iqk">${l}</i><p>${o[k]?esc(o[k]):'<span class="faint">没写</span>'}</p></div>`).join("")}</div>`;
    return `<div class="ablk iqblk" id="iq-${esc(x.id)}-${esc(q.id)}"><div class="bh"><b>范围题${v3.length>1?" "+(qi+1):""} · 要你定</b><small>建议不预选；两边的代价摆在同一把尺子上</small></div><div class="bb">
      <p class="iqq">${esc(q.text)}</p>
      ${q.situation?`<p class="iqsit"><i class="iqk">情境</i>${esc(q.situation)}</p>`:""}
      ${pic}
      <div class="iqgrid" style="--n:${q.options.length}">${q.options.map(opt).join("")}</div>
      ${so?`<p class="iqsug"><b>建议选「${esc(so.label)}」</b>${sug.reason?"："+esc(sug.reason):""}</p>`:""}
      ${q.wrong_cost?`<p class="iqwrong"><i class="iqk">选错的代价</i>${esc(q.wrong_cost)}</p>`:""}
    </div></div>`}).join("");
}

/* 捕获阶段：①右栏「看左边」跳到对应范围题；②出处抽屉开着时点卡上另一个出处——遮罩下面是出处链接就直接切过去，不只关抽屉 */
document.addEventListener("click",e=>{
  const j=e.target&&e.target.closest&&e.target.closest('[data-act="iq-jump"]');
  if(j){e.preventDefault();e.stopImmediatePropagation();const el=document.getElementById(j.dataset.to);
    if(el){if(typeof UI!=="undefined"&&UI.sheet){UI.sheet=false;render();}const t=document.getElementById(j.dataset.to)||el;t.scrollIntoView({behavior:"smooth",block:"start"});t.classList.remove("iqflash");void t.offsetWidth;t.classList.add("iqflash")}return}
  const s=e.target; if(!s||s.id!=="drScrim"||!["lead","snip","src"].includes(DR.mode))return;
  const under=(document.elementsFromPoint(e.clientX,e.clientY)||[]).find(n=>n!==s&&!(n.closest&&n.closest("#drawer")));
  const a=under&&under.closest&&under.closest('[data-act="src-lead"],[data-act="src-code"],[data-act="src-text"]');
  if(!a)return;
  e.preventDefault();e.stopImmediatePropagation();
  DR.hist=[];DR.cur=null;   // 从卡上点的是新的一次下钻：不留「返回」
  a.click();
},true);
