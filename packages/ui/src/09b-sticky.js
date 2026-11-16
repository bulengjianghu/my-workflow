"use strict";
/* ════════════ V25 长页面吸附 ════════════
   · 页头一行（.stk）吸顶；手机上只吸 .stk-a（分段与筛选）
   · 表头（table[data-sth]）吸在页头下：宽表在自己容器里横滚，纯 CSS 吸不住，所以用一份表头副本，
     副本始终叠在真表头正上方（同宽同字，看不出两份），滚动时由 sticky 定住，不靠脚本逐帧挪位 → 不抖
   · 任务详情：.tstk 吸在紧凑吸顶条下方；吸住时吸顶条淡入（绝对定位，不改布局） */
const STK={ro:null,heads:[],bar:null,tstk:null,page:null,raf:0};
function stickyEl(page){
  const a=page.querySelector(":scope > .stk"); if(!a)return null;
  if(getComputedStyle(a).position==="sticky")return a;
  const b=a.querySelector(".stk-a"); return b&&getComputedStyle(b).position==="sticky"?b:null;
}
function mountSticky(){
  if(STK.ro){STK.ro.disconnect();STK.ro=null}
  STK.heads=[];STK.bar=null;STK.tstk=null;STK.page=null;
  const page=$("#view").querySelector(":scope > .page"); if(!page)return;
  STK.page=page; STK.tstk=page.querySelector(":scope > .tstk");
  $$("table[data-sth]",page).forEach(tbl=>{
    const tw=tbl.closest(".tw"); if(!tw||!tbl.tHead)return;
    const box=document.createElement("div"); box.className="sth-box"+(tbl.classList.contains("stackm")?" stackm":""); box.setAttribute("aria-hidden","true");
    const clip=document.createElement("div"); clip.className="sth-clip";
    const ct=document.createElement("table"); ct.className="sthc"+(tbl.classList.contains("mx")?" mx":"");
    ct.appendChild(tbl.tHead.cloneNode(true)); clip.appendChild(ct); box.appendChild(clip);
    tw.parentNode.insertBefore(box,tw);
    tw.addEventListener("scroll",()=>{clip.scrollLeft=tw.scrollLeft},{passive:true});
    STK.heads.push({tbl,tw,box,clip,ct});
  });
  STK.ro=new ResizeObserver(()=>requestAnimationFrame(syncSticky));
  STK.heads.forEach(h=>STK.ro.observe(h.tbl));
  const bar=page.querySelector(":scope > .stk"); if(bar)STK.ro.observe(bar);
  syncSticky();
}
function syncSticky(){
  const p=STK.page; if(!p||!p.isConnected)return;
  STK.bar=stickyEl(p);
  p.style.setProperty("--stk",(STK.bar?STK.bar.offsetHeight:0)+"px");
  STK.heads.forEach(h=>{
    if(!h.tbl.isConnected)return;
    const ths=[...h.tbl.tHead.rows[0].cells], cts=[...h.ct.tHead.rows[0].cells], hh=h.tbl.tHead.offsetHeight;
    h.box.style.height=hh+"px"; h.box.style.marginBottom=(-hh)+"px";
    h.ct.style.width=h.tbl.getBoundingClientRect().width+"px";
    ths.forEach((th,i)=>{if(cts[i])cts[i].style.width=th.getBoundingClientRect().width+"px"});
    h.clip.scrollLeft=h.tw.scrollLeft;
  });
  stickScroll();
}
function stickScroll(){
  const v=$("#view"), p=STK.page; if(!p||!p.isConnected)return;
  const vt=v.getBoundingClientRect().top, sc=v.scrollTop>0;
  if(STK.bar)STK.bar.classList.toggle("stuck",sc&&STK.bar.getBoundingClientRect().top-vt<1);
  const off=STK.bar?STK.bar.offsetHeight:0;
  STK.heads.forEach(h=>h.box.classList.toggle("on",sc&&h.tbl.getBoundingClientRect().top-vt<off-0.5));
  if(STK.tstk){
    const ts=STK.tstk, top=parseFloat(getComputedStyle(ts).top)||0, on=sc&&ts.getBoundingClientRect().top-vt<=top+0.5;
    if(on!==ts.classList.contains("stuck")){ts.classList.toggle("stuck",on);const tb=ts.querySelector(".tbar");if(tb)tb.inert=!on}
    LASTTD.stuck=on;
  }
}
$("#view").addEventListener("scroll",()=>{if(!STK.raf)STK.raf=requestAnimationFrame(()=>{STK.raf=0;stickScroll()})},{passive:true});
window.addEventListener("resize",()=>requestAnimationFrame(syncSticky));
