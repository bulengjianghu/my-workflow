"use strict";
/* ════════════ 15-follow：交负责人前的收尾（65 号裁决 G-7、G-8） ════════════
   · G-8 页面内的确认条 confirmBar：取代原生 window.confirm。内嵌浏览器（含 Claude 应用的预览面板）里它不弹、直接当「取消」，
     合入按钮点了没反应。确认条挂在页面底部，不随 render() 重画；Esc / 取消 = 不做，回车 / 确认 = 做；同一时刻只有一条，新的顶掉旧的（旧的当取消）。
   · G-7 跟上智能体的动作：GIX 没有推送通道，在「等你」和任务页（列表、任务页）上，窗口重新获得焦点时、以及每 10 秒，
     各调一次 event_cursor（只取最新一条事件的号）；号变了（有人做了事、或库重置了）才整页重读。
     正在撤销窗口里、开着弹层 / 确认条、正在输入、在读的时候不重读，免得冲掉人手上的东西。 */

/* ── G-8 确认条 ── */
let CB=null;
function confirmBar(text,o){
  o=o||{};
  if(CB)CB.done(false);
  return new Promise(resolve=>{
    const el=document.createElement("div");
    el.className="cbar"+(o.danger?" danger":"");
    el.setAttribute("role","alertdialog");
    el.setAttribute("aria-label",text);
    // 第三轮 S4：o.html 是确认条上多出的一块（调用方已转义），如合入前列出会作废的卡；o.input 要人写一句（必填时没写确认点不了），确认时 resolve 写的那句；
    // o.cancelHref：取消按钮是「先去处理」，点了跳过去（Esc 仍只是取消）
    const inp=o.input?`<textarea class="ta cbar-in" rows="2" data-cb-in placeholder="${esc(o.input.placeholder||"")}"></textarea>`:"";
    el.innerHTML=`<span class="cbar-t">${esc(text)}${o.html?`<span class="cbar-x">${o.html}</span>`:""}</span>${inp}<span class="cbar-b"><button class="btn sm" data-cb="no">${esc(o.cancel||"取消")}</button><button class="btn sm ${o.danger?"danger":"human"}" data-cb="yes" ${o.input&&o.input.required?"disabled":""}>${esc(o.ok||"确认")}</button></span>`;
    const prev=document.activeElement;
    const ta=()=>el.querySelector("[data-cb-in]"), val=()=>ta()?ta().value.trim():"";
    const yesV=()=>o.input?(val()||(o.input.required?false:"")):true;
    const me={el,done(v){if(CB!==me)return;CB=null;el.remove();document.removeEventListener("keydown",key,true);try{prev&&prev.focus&&prev.focus()}catch(e){}resolve(v)}};
    const key=e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();me.done(false)}
      else if(e.key==="Enter"&&!e.shiftKey&&el.contains(document.activeElement)&&(document.activeElement.dataset.cb==="yes"||(o.input&&document.activeElement===ta()))){e.preventDefault();const v=yesV();if(v!==false)me.done(v)}};
    el.addEventListener("click",e=>{const b=e.target.closest&&e.target.closest("[data-cb]");if(!b)return;e.preventDefault();
      if(b.dataset.cb==="yes"){const v=yesV();if(v!==false)me.done(v);return}
      me.done(false);if(o.cancelHref)location.hash=o.cancelHref});
    el.addEventListener("input",()=>{const y=el.querySelector('[data-cb="yes"]');if(y&&o.input&&o.input.required)y.disabled=!val()});
    document.addEventListener("keydown",key,true);
    CB=me;
    document.body.appendChild(el);
    const yes=el.querySelector('[data-cb="yes"]');if(ta())ta().focus();else if(yes)yes.focus();
  });
}

/* ── G-7 跟上动作 ── */
const FL={cursor:null,busy:false,ms:10000};
/* 只在「等你」和任务页（列表、任务页、线索页）上跟 */
function flFollows(){return !!(CUR&&(CUR.page==="waiting"||CUR.page==="tasks"))}
function flQuiet(){
  if(!LV.loaded||LOADING||PENDING.size||MD||CB||(typeof DR!=="undefined"&&DR.mode))return false;
  const a=document.activeElement;
  if(a&&(a.tagName==="TEXTAREA"||(a.tagName==="INPUT"&&a.type!=="checkbox"&&a.type!=="radio")||a.isContentEditable)&&String(a.value||a.textContent||"").trim())return false;
  return true;
}
async function flCheck(why){
  if(FL.busy||!flFollows()||!flQuiet())return false;
  FL.busy=true;
  try{
    const j=await api("event_cursor",{});
    const c=j&&j.data?String(j.data.cursor):null;
    const was=FL.cursor;FL.cursor=c;
    if(was===null||c===was)return false;
    if(!flQuiet())return false;
    await reload();
    return true;
  }catch(e){return false}
  finally{FL.busy=false}
}
/* 先记下当前的号（启动时读到的数据就是这个号之前的） */
api("event_cursor",{}).then(j=>{if(FL.cursor===null&&j&&j.data)FL.cursor=String(j.data.cursor)}).catch(()=>null);
setInterval(()=>{if(document.visibilityState==="visible")flCheck("tick")},FL.ms);
window.addEventListener("focus",()=>flCheck("focus"));
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")flCheck("focus")});

document.head.insertAdjacentHTML("beforeend",`<style id="fl-css">
.cbar{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:60;display:flex;align-items:center;gap:12px;flex-wrap:wrap;max-width:min(640px,calc(100vw - 32px));
  padding:10px 14px;border-radius:10px;background:var(--surface);border:1px solid var(--line);box-shadow:0 6px 24px rgba(0,0,0,.18)}
.cbar.danger{border-color:var(--danger)}
.cbar-t{flex:1 1 240px;font-size:14px;overflow-wrap:anywhere}
.cbar-b{display:flex;gap:8px;margin-left:auto}
.cbar-x{display:block;margin-top:6px;font-size:13px}.cbar-x ul{margin:4px 0 0;padding-left:18px}
.cbar-in{flex:1 1 100%;min-height:48px}
.btn.danger{background:var(--danger);color:#fff;border-color:var(--danger)}
@media (max-width:760px){.cbar{bottom:72px}}
</style>`);
