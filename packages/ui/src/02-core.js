"use strict";
/* ════════════ 工具 ════════════ */
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const clone=o=>JSON.parse(JSON.stringify(o));
const isMobile=()=>window.matchMedia("(max-width:760px)").matches;
const store={get(k){try{return localStorage.getItem(k)}catch(e){return null}},set(k,v){try{localStorage.setItem(k,v)}catch(e){}},del(k){try{localStorage.removeItem(k)}catch(e){}}};
const cidOf=id=>String(id).toLowerCase().replace("-","");
const pct=(a,b)=>b?Math.round(a*100/b)+"%":"—";
const yuan=n=>"¥"+(Math.round(n*10)/10).toFixed(1);
function now(){const d=new Date();return `今天 ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`}
const ICON={
  inbox:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13h4l1.5 3h5L16 13h4"/><path d="M5.5 5h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/></svg>',
  tasks:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg>',
  rules:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h10M4 12h16M4 18h7"/><circle cx="17" cy="6" r="2"/><circle cx="14" cy="18" r="2"/></svg>',
  releases:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3 4 7v10l8 4 8-4V7z"/><path d="m4 7 8 4 8-4M12 11v10"/></svg>',
  stats:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/></svg>',
  settings:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  more:'<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  sun:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  lock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  full:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  ext:'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  x:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  copy:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>',
};
const arrow='<span class="carr">→</span>';

/* ════════════ 组件 ════════════ */
const ST={ok:["ok","✓","通过"],fail:["fail","✕","未通过"],miss:["miss","","缺证据"],part:["part","","证据不完整"],env:["env","⚠","环境异常"],conf:["conf","⇄","冲突"],idle:["idle","","还没到"],na:["idle","","不要求"]};
function stTag(k,note,label){const s=ST[k]||ST.idle;return `<span class="st ${s[0]}"><i>${s[1]}</i>${esc(label||s[2])}${note?`<span class="stn">· ${esc(note)}</span>`:""}</span>`}
function tierTag(k){
  if(k==="ind")return '<span class="tier ind"><span class="sq"></span>独立</span>';
  if(k==="seal")return `<span class="tier seal"><span class="sq"></span>${ICON.lock}工具封存</span>`;
  if(k==="self")return '<span class="tier self">自述 · 只作参考</span>';
  return '<span class="faint">—</span>';
}
const TIER_OF={"独立":"ind","工具封存":"seal","自述":"self"};
const TIER_TXT={ind:"独立",seal:"工具封存",self:"自述"};
function tyTag(t){return t==="feature"?'<span class="ty req">需求</span>':t==="bug"?'<span class="ty bug">缺陷</span>':`<span class="ty gen">${esc(t)}</span>`}
/* 档位：大 / 中 / 小 / 极小 */
const LVS={L:["大","◆◆"],M:["中","◆"],S:["小","◇"],XS:["极小","—"]};
const LV_ORDER=["XS","S","M","L"];
const LV_CARDS={L:"立项卡 → 方案卡 → 验证卡",M:"立项卡 → 方案与验证卡",S:"立项卡 → 验证卡",XS:"规则免确认（立项也免）"};
const LV_N={L:3,M:2,S:2,XS:0};
function lvTag(k,title){const l=LVS[k]||LVS.M;return `<span class="lv ${k}" ${title?`title="${esc(title)}"`:""}>${l[1]} ${l[0]}</span>`}
function lvUp(a,b,title){return `<span class="lvup" ${title?`title="${esc(title)}"`:""}>档位 ${lvTag(a)} → ${lvTag(b)}</span>`}
function ktTag(t){return `<span class="kt">${esc(t)}</span>`}
function chgTag(k){return `<span class="chg">△ ${k==="plan"?"方案有改动":"测试有改动"}</span>`}
const RTAG='<span class="rtag" title="满足命中规则的「必须有」">规则</span>';
function scnTag(sid,o={}){const s=S.scen[sid]||SCEN_DEF[sid];if(!s)return "";return `<a class="scn ${o.pend?"pend":""}" href="#/rules/scenarios/${sid}" title="回归场景 · 来源 ${esc(s.bug)}">↺ ${esc(s.name)} <small>${esc(s.platform)}</small></a>`}
function catTag(c){return `<span class="cat">${esc(c)}</span>`}
function code(o){
  const hl=new Set(o.hl||[]);
  const body=o.lines.map((l,i)=>{const n=(o.start||1)+i;const cls=hl.has(n)?"hl":o.out?(/FAIL|✕|×|error|Error|失败/.test(l)&&!/PASS/.test(l)?"bad":/✓|PASS|passed/.test(l)?"good":""):"";return `<div class="ln ${cls}"><i>${n}</i>${esc(l)}</div>`}).join("");
  return `<div class="code ${o.out?"out":""}"><div class="code-h">${o.path?`<span class="p">${esc(o.path)}</span>`:""}${o.range?`<span>${esc(o.range)}</span>`:""}${o.title?`<b>${esc(o.title)}</b>`:""}${o.tier?tierTag(o.tier):""}${o.note?`<span>${esc(o.note)}</span>`:""}${o.verdict||""}${o.gitlab?`<span class="sp"><a href="#" data-act="noop">在 GitLab 打开完整文件 ↗</a></span>`:""}</div><div class="code-b">${body}</div></div>`;
}
/* 一生八格 */
const STAGES=["线索","立项","方案","验证设计","实现","审核验证","合入","验收"];
function skel(){return `<div class="page"><div class="sk" style="height:24px;width:240px;margin-bottom:8px"></div><div class="sk" style="height:16px;width:400px;margin-bottom:32px"></div>${[0,1,2,3,4].map(()=>`<div class="sk" style="height:56px;margin-bottom:8px"></div>`).join("")}</div>`}
/* 复制到剪贴板（原型：失败也当成功） */
function copyText(t){try{navigator.clipboard?.writeText(t).catch(()=>{})}catch(e){}LASTCOPY=t}
let LASTCOPY="";
const claimCmd=id=>`领取 GIX 任务 ${id}`;
function copyClaim(id){copyText(claimCmd(id));toast(`已复制领取指令「${claimCmd(id)}」`)}

/* ════════════ 主题 ════════════ */
let themePref=store.get("gix-theme")||"system";
const mq=window.matchMedia("(prefers-color-scheme: dark)");
function effTheme(){return themePref==="system"?(mq.matches?"dark":"light"):themePref}
function applyTheme(){
  if(themePref==="system")document.documentElement.removeAttribute("data-theme");else document.documentElement.setAttribute("data-theme",themePref);
  if($("#themeBtn"))$("#themeBtn").innerHTML=effTheme()==="dark"?ICON.sun:ICON.moon;
  refreshFrames();
}
function setTheme(p,silent){themePref=p;store.set("gix-theme",p);applyTheme();if(!silent)toast(p==="system"?"外观：跟随系统":p==="dark"?"已切到深色":"已切到浅色");if(CUR.page==="settings")refresh()}
mq.addEventListener?.("change",()=>{if(themePref==="system")applyTheme()});

/* ════════════ toast ════════════ */
/* o.next = {text:"下一步：在智能体里领取 R-41 第 2 轮（实现）", task:"R-41"} → 第二行 + 复制领取指令 */
let toastSeq=0;
function toast(text,o={}){
  const box=$("#toasts"); const id=++toastSeq; const ms=o.ms||(o.undo?5000:4000);
  const el=document.createElement("div"); el.className="toast"+(o.next?" two":""); el.dataset.id=id;
  const l1=`<span class="${o.bad?"badm":"okm"}">${o.bad?"!":"✓"}</span><span class="tx">${esc(text)}</span>${o.action?`<button class="ta-btn" data-ta>${esc(o.action.label)}</button>`:""}${o.undo?`<button class="ta-btn" data-undo style="${o.action?"margin-left:0":""}">撤销</button><span class="cd">5 秒</span>`:""}`;
  el.innerHTML=o.next?`<div class="l1">${l1}</div><div class="l2"><span>${esc(o.next.text)}</span><button class="cp" data-cp>复制领取指令</button></div>${o.undo?'<span class="tbar"></span>':""}`:l1+(o.undo?'<span class="tbar"></span>':"");
  box.prepend(el);
  while(box.children.length>3){const last=box.lastElementChild;last._kill?.(true)}
  let left=ms, done=false;
  const bar=el.querySelector(".tbar"); if(bar){bar.style.width="100%";bar.style.transition=`width ${ms}ms linear`;requestAnimationFrame(()=>requestAnimationFrame(()=>bar.style.width="0%"))}
  const tick=o.undo?setInterval(()=>{left-=1000;const cd=el.querySelector(".cd");if(cd)cd.textContent=`${Math.max(0,Math.ceil(left/1000))} 秒`},1000):null;
  const kill=(expire)=>{if(done)return;done=true;clearInterval(tick);clearTimeout(tm);el.remove();if(expire&&o.onExpire)o.onExpire()};
  el._kill=kill;
  const tm=setTimeout(()=>kill(true),ms);
  el.querySelector("[data-undo]")?.addEventListener("click",()=>{done=true;clearInterval(tick);clearTimeout(tm);el.remove();o.undo()});
  el.querySelector("[data-ta]")?.addEventListener("click",()=>{kill(false);o.action.fn()});
  el.querySelector("[data-cp]")?.addEventListener("click",()=>{copyText(claimCmd(o.next.task));const b=el.querySelector("[data-cp]");b.textContent="已复制";toast(`已复制领取指令「${claimCmd(o.next.task)}」`)});
  return id;
}
/* 可撤销动作：apply 立即生效；撤销把快照整体还原（所有联动数字一起回去） */
function withUndo(text,apply,o={}){
  if(S.offline&&!o.force)return;
  const snap=clone(S);
  apply();
  refresh();
  toast(text,{undo:()=>{S=snap;if(o.onUndo)o.onUndo();refresh();toast("已撤销")},action:o.action,next:o.next});
}

/* ════════════ 弹层 ════════════ */
let MD=null, MDRET=null;
function openModal(o){
  if(!MD)MDRET=document.activeElement;
  MD=o; const m=$("#modal"); m.inert=false;
  m.style.width=o.width||"";
  m.innerHTML=`<div class="md-h">${esc(o.title)}</div><div class="md-b">${o.body||""}</div><div class="md-f">${o.foot||""}${o.cancel===false?"":`<button class="btn" data-act="modal-cancel">${esc(o.cancel||"再看看")}</button>`}${o.ok?`<button class="btn ${o.okClass||"primary"}" data-act="modal-ok" ${o.submit!==false?"data-submit":""}>${esc(o.ok)} <kbd>↵</kbd></button>`:""}</div>`;
  m.classList.add("on");$("#mdScrim").classList.add("on");
  setTimeout(()=>{(m.querySelector("[data-autofocus]")||m.querySelector("[data-act=modal-ok]"))?.focus()},30);
}
function retFocus(el){try{if(el&&document.contains(el)&&el.offsetParent!==null)el.focus({preventScroll:true})}catch(e){}}
function closeModal(){if($("#modal").contains(document.activeElement))document.activeElement.blur();const cb=MD&&MD.onCancel;MD=null;$("#modal").classList.remove("on");$("#modal").inert=true;$("#mdScrim").classList.remove("on");retFocus(MDRET);return cb}
function modalOk(){if(!MD)return;if(MD.submit!==false&&S.offline)return;const f=MD.onOk;const keep=f&&f($("#modal"))===false;if(!keep&&MD===null)return;if(!keep){MD=null;$("#modal").classList.remove("on");$("#modal").inert=true;$("#mdScrim").classList.remove("on");retFocus(MDRET)}}

/* ════════════ 抽屉 ════════════ */
const DR={mode:null,onClose:null,dirty:false};
function openDrawer(html,mode,o={}){
  const d=$("#drawer"); if(!d.classList.contains("on"))DR.ret=document.activeElement; d.inert=false; d.innerHTML=html; d.classList.toggle("narrow",!!o.narrow); d.classList.add("on"); $("#drScrim").classList.add("on");
  DR.mode=mode; DR.onClose=o.onClose||null; DR.dirty=false;
}
function closeDrawer(silent){
  const cb=DR.onClose;
  if($("#drawer").contains(document.activeElement))document.activeElement.blur();
  $("#drawer").classList.remove("on");$("#drawer").inert=true;$("#drScrim").classList.remove("on");retFocus(DR.ret);DR.ret=null;DR.mode=null;DR.onClose=null;DR.dirty=false;
  if(!silent&&cb)cb();
}
/* 有未保存内容时关闭：页面内弹层询问（不用 confirm()） */
function askDiscard(title,yes){
  openModal({title,body:`<p class="muted">关掉后这次填的内容不保留。</p>`,ok:"放弃",okClass:"",cancel:"继续编辑",submit:false,onOk:()=>{yes()}});
}
