/* ════════════ 工具 ════════════ */
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const clone=o=>JSON.parse(JSON.stringify(o));
const isMobile=()=>window.matchMedia("(max-width:760px)").matches;
const store={get(k){try{return localStorage.getItem(k)}catch(e){return null}},set(k,v){try{localStorage.setItem(k,v)}catch(e){}}};
const yuan=n=>"¥"+(Math.round(n*10)/10).toFixed(1);
function waitTxt(m){if(m>=2880)return Math.round(m/1440)+" 天";if(m>=1440)return "1 天";if(m>=60){const h=Math.floor(m/60),r=m%60;return h+" 小时"+(r?" "+r+" 分":"")}return m+" 分钟"}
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
Object.assign(ICON,{
  drill:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 6h7a3 3 0 0 1 0 6H10a3 3 0 0 0 0 6h7"/></svg>',
  back:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 6l-6 6 6 6"/></svg>',
});

/* ════════════ 小组件 ════════════ */
/* 六种状态 + 合入后（灰）+ 还没到 */
const ST={ok:["ok","✓","通过"],fail:["fail","✕","未通过"],miss:["miss","","缺证据"],part:["part","","证据不完整"],env:["env","⚠","环境异常"],conf:["conf","⇄","冲突"],post:["idle","","合入后由人看"],idle:["idle","","还没到"]};
function stTag(k,note,label){const s=ST[k]||ST.idle;return `<span class="st ${s[0]}"><i>${s[1]}</i>${esc(label||s[2])}${note?`<span class="stn"> · ${esc(note)}</span>`:""}</span>`}
function tierTag(k){
  if(k==="ind")return '<span class="tier ind"><span class="sq"></span>独立</span>';
  if(k==="seal")return `<span class="tier seal"><span class="sq"></span>工具封存</span>`;
  if(k==="self")return '<span class="tier self">自述 · 只作参考</span>';
  if(k==="hum")return '<span class="tier ind"><span class="sq"></span>人工勾选</span>';
  return '<span class="faint xs">—</span>';
}
function tyTag(t){return t==="req"?'<span class="ty req">需求</span>':t==="bug"?'<span class="ty bug">缺陷</span>':`<span class="ty gen">${esc(t)}</span>`}
/* 门状态标签（大 / 小号同一组件） */
function gateTag(g,sm){
  const m={green:["green","●","可以合"],red:["red","✕","还不能合"],none:["none","○","还没到"],re:["re","↻","重新判定中"],merged:["merged","✓","已合入"],bypass:["bypass","⤳","已合入 · 绕过"]}[g.k]||["none","○","还没到"];
  return `<span class="gate ${m[0]} ${sm?"sm":""}" data-gate="${g.k}"><i>${m[1]}</i>${m[2]}${g.why&&g.k==="red"?`<small> · ${esc(g.why)}</small>`:""}</span>`;
}

/* ════════════ 复制 ════════════ */
let LASTCOPY="";
function copyText(t){LASTCOPY=t;try{navigator.clipboard?.writeText(t).catch(()=>{})}catch(e){}}
function copyCmd(t,msg){copyText(t);toast(msg||"已复制，去智能体里说一句",{sub:t})}

/* ════════════ 主题 ════════════ */
let themePref=store.get("gix-theme")||"system";
const mq=window.matchMedia("(prefers-color-scheme: dark)");
function effTheme(){return themePref==="system"?(mq.matches?"dark":"light"):themePref}
function applyTheme(){
  if(themePref==="system")document.documentElement.removeAttribute("data-theme");else document.documentElement.setAttribute("data-theme",themePref);
  if($("#themeBtn"))$("#themeBtn").innerHTML=effTheme()==="dark"?ICON.sun:ICON.moon;
  $$("iframe.xframe").forEach(f=>{try{f.contentWindow.postMessage({type:"gix-theme",theme:effTheme()},"*")}catch(e){}});
}
function setTheme(p,silent){themePref=p;store.set("gix-theme",p);applyTheme();if(!silent)toast(p==="system"?"外观：跟随系统":p==="dark"?"已切到深色":"已切到浅色");if(CUR.page==="settings")render()}
mq.addEventListener?.("change",()=>{if(themePref==="system")applyTheme()});

/* ════════════ toast（左下，最多 3 条；可撤销 5 秒，其他 4 秒；带指令的两行） ════════════ */
let toastSeq=0;
function toast(text,o={}){
  const box=$("#toasts"); const id=++toastSeq; const ms=o.ms||(o.undo?5000:4000);
  const el=document.createElement("div"); el.className="toast"+(o.copy||o.sub||o.line2?" two":""); el.dataset.id=id;
  const l1=`<span class="${o.bad?"badm":"okm"}">${o.bad?"!":"✓"}</span><span class="tx">${esc(text)}</span>${o.action?`<button class="ta-btn" data-ta>${esc(o.action.label)}</button>`:""}${o.undo?`<button class="ta-btn" data-undo>撤销 <span class="cd">5 秒</span></button>`:""}`;
  let l2="";
  if(o.line2)l2+=`<div class="l2"><span>${esc(o.line2)}</span></div>`;
  if(o.copy)l2+=`<div class="l2"><code>${esc(o.copy)}</code><button class="cp" data-cp>${esc(o.copyLabel||"复制「"+o.copy+"」")}</button></div>`;
  else if(o.sub)l2+=`<div class="l2"><code>${esc(o.sub)}</code></div>`;
  el.innerHTML=l2?`<div class="l1">${l1}</div>${l2}${o.undo?'<span class="tbar"></span>':""}`:l1+(o.undo?'<span class="tbar"></span>':"");
  box.prepend(el);
  while(box.children.length>2){box.lastElementChild._kill?.(true)}
  let left=ms, done=false;
  const bar=el.querySelector(".tbar"); if(bar){bar.style.width="100%";bar.style.transition=`width ${ms}ms linear`;requestAnimationFrame(()=>requestAnimationFrame(()=>bar.style.width="0%"))}
  const tick=o.undo?setInterval(()=>{left-=1000;const cd=el.querySelector(".cd");if(cd)cd.textContent=`${Math.max(0,Math.ceil(left/1000))} 秒`},1000):null;
  const kill=(expire)=>{if(done)return;done=true;clearInterval(tick);clearTimeout(tm);el.remove();if(expire&&o.onExpire)o.onExpire()};
  el._kill=kill;
  const tm=setTimeout(()=>kill(true),ms);
  el.querySelector("[data-undo]")?.addEventListener("click",()=>{done=true;clearInterval(tick);clearTimeout(tm);el.remove();o.undo()});
  el.querySelector("[data-ta]")?.addEventListener("click",()=>{kill(false);o.action.fn()});
  el.querySelector("[data-cp]")?.addEventListener("click",()=>{copyText(o.copy);const b=el.querySelector("[data-cp]");b.textContent="已复制";});
  return id;
}
/* 可撤销动作：apply 立即生效；撤销把快照整体还原（联动数字一起回去） */
function withUndo(text,apply,o={}){
  if(S.offline&&!o.force){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return false}
  const snap=clone(S);
  apply();
  render();
  toast(text,Object.assign({},o,{undo:()=>{S=snap;if(o.onUndo)o.onUndo();render();toast("已撤销")}}));
  return true;
}

/* ════════════ 弹层（只给不可撤回的动作） ════════════ */
let MD=null, MDRET=null;
function openModal(o){
  if(!MD)MDRET=document.activeElement;
  MD=o; const m=$("#modal"); m.inert=false;
  m.innerHTML=`<div class="md-h">${esc(o.title)}</div><div class="md-b">${o.body||""}</div><div class="md-f"><button class="btn" data-act="modal-cancel">${esc(o.cancel||"再看看")}</button>${o.ok?`<button class="btn ${o.okClass||"primary"}" data-act="modal-ok">${esc(o.ok)}</button>`:""}</div>`;
  m.classList.add("on");$("#mdScrim").classList.add("on");
  setTimeout(()=>{m.querySelector("[data-act=modal-ok]")?.focus()},30);
}
function retFocus(el){try{if(el&&document.contains(el)&&el.offsetParent!==null)el.focus({preventScroll:true})}catch(e){}}
function closeModal(){const m=$("#modal");if(m.contains(document.activeElement))document.activeElement.blur();MD=null;m.classList.remove("on");m.inert=true;$("#mdScrim").classList.remove("on");retFocus(MDRET)}
function modalOk(){if(!MD)return;const f=MD.onOk;closeModal();f&&f()}

/* ════════════ 抽屉（证据 / 代码 / 新建 / 规则编辑） ════════════ */
const DR={mode:null,ret:null,hist:[],dirty:false};
function openDrawer(html,mode,o={}){
  const d=$("#drawer"); if(!d.classList.contains("on"))DR.ret=document.activeElement;
  d.inert=false; d.innerHTML=html; d.className="drawer on "+(o.cls||""); $("#drScrim").classList.add("on"); document.body.classList.add("dr-open");
  DR.mode=mode; DR.dirty=false; d.scrollTop=0; const b=d.querySelector(".dr-b"); if(b)b.scrollTop=0;
  setTimeout(()=>{(d.querySelector("[data-autofocus]")||d.querySelector(".dr-x"))?.focus({preventScroll:true})},40);
}
function closeDrawer(){
  const d=$("#drawer"); if(!d.classList.contains("on"))return;
  if(d.contains(document.activeElement))document.activeElement.blur();
  d.classList.remove("on");d.inert=true;$("#drScrim").classList.remove("on");document.body.classList.remove("dr-open");retFocus(DR.ret);DR.ret=null;DR.mode=null;DR.hist=[];DR.dirty=false;
}
