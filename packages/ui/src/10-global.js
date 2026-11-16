"use strict";
/* ════════════ P9 设置 ════════════ */
const SETS=[["connections","连接"],["server","服务端"],["evidence","证据保存"],["notify","通知"],["appearance","外观"],["demo","演示（仅原型）"]];
let RETRYING=null;
PAGES.settings=r=>{
  const sec=SETS.some(s=>s[0]===r.parts[1])?r.parts[1]:"connections";
  const bad=Object.entries(S.conn).filter(([,v])=>!v).map(([k])=>({gitlab:"GitLab",remote:"Remote",ci:"CI"})[k]).concat(S.offline?["GIX 服务端"]:[]);
  let body="";
  if(sec==="connections"){
    const row=(k,nm,okTxt,badTxt,fix,btn)=>{const ok=k==="server"?!S.offline:S.conn[k];return `<div class="conn"><i class="dot ${ok?"":"bad"}"></i><div><span class="nm">${nm}</span> <span class="sm ${ok?"muted":""}" style="${ok?"":"color:var(--danger)"}">${ok?"已连接":"断开"}</span><div class="sm muted">${ok?okTxt:badTxt}</div></div>${RETRYING===k?`<span class="btn sm"><span class="spin"></span>重试中</span>`:ok?(btn||""):`<button class="btn sm" data-act="conn-retry" data-k="${k}">重试</button>`}${!ok&&fix?`<div class="fix"><b>怎么修：</b>${fix}</div>`:""}</div>`};
    body=`<div class="card">${row("gitlab","GitLab","内网 · 最近同步 2 分钟前（绕过核对、issue 同步靠它）","内网 GitLab 连不上","检查内网连接；绕过核对会暂停，恢复后自动补查。",`<button class="btn sm" data-act="sync">立即同步</button>`)}
    ${row("remote","Remote","本机 · 设备 6 台在线","本机 · 3 分钟前断开","本机 Remote 没在运行。打开 Remote 应用点「启动」；仍不行就看「诊断日志」。修好后这里自动变绿。")}
    ${row("ci","CI","最近一次流水线 5 分钟前","CI 连不上","")}
    ${row("server","GIX 服务端",S.serverMode==="local"?"本机 127.0.0.1:7312":"内网 gix.iptco.me","本机 127.0.0.1:7312 连不上","每 10 秒自动重连；也可以点重试。")}</div>`;
  } else if(sec==="server"){
    body=`<div class="card pad"><div class="sec-h"><h3>当前模式</h3></div><div class="seg">${[["local","本机开发"],["intranet","内网"]].map(([k,l])=>`<button class="${S.serverMode===k?"on":""}" data-act="server-mode" data-v="${k}">${l}</button>`).join("")}</div><p class="tip">切换需重启客户端，会弹二次确认（不可撤回）。</p></div>`;
  } else if(sec==="evidence"){
    body=`<div class="card pad"><div class="sec-h"><h3>证据保存</h3></div><dl class="kv"><dt>常驻</dt><dd>判定结论、判断条件摘要、测试指纹 / 包指纹</dd><dt>14 天后归档</dt><dd>录屏、日志等大文件；需要时在任务「检查项」页签行内「取回」，取回后 24 小时回到归档。</dd></dl></div>`;
  } else if(sec==="notify"){
    const N=S.notify;
    body=`<div class="card"><div class="conn" style="grid-template-columns:1fr"><b>通知什么</b></div>${[["inbox","新的待确认（立项、方案与验证、归因、审批、绕过）"],["blocked","合入受阻"],["round","每轮结束"]].map(([k,l])=>`<div class="conn" style="grid-template-columns:1fr auto"><span>${l}</span><button class="sw ${N[k]?"on":""}" data-act="notify" data-k="${k}" role="switch" aria-checked="${!!N[k]}" aria-label="${l}"></button></div>`).join("")}</div>
    <div class="card pad" style="margin-top:16px"><div class="sec-h"><h3>提醒</h3><small>需要留意：做完未推送 · 卡住 · 可能过期</small></div>
      <div class="row wrap" style="gap:12px"><label class="sm" for="ncap">每天最多</label><input id="ncap" class="inp" type="number" min="1" max="50" data-act="ncap" value="${N.cap}" style="width:80px"><span class="sm">条</span>
      <label class="chk" style="margin-left:16px"><input type="checkbox" data-act="nmerge" ${N.merge?"checked":""}><span>每天 9:30 合并成一条</span></label></div>
      <p class="tip" style="margin-top:12px">卡片口径：要你决定的卡不限量，但同一时段的合并成一条通知；提醒（不是决定）每天有上限，只在任务页标出，不进待确认、不占徽标。</p></div>`;
  } else if(sec==="appearance"){
    body=`<div class="card pad"><div class="sec-h"><h3>外观</h3></div><div class="seg">${[["light","浅色"],["dark","深色"],["system","跟随系统"]].map(([k,l])=>`<button class="${themePref===k?"on":""}" data-act="theme" data-v="${k}">${l}</button>`).join("")}</div><p class="tip">图解跟着一起切（通过地址参数 ?theme= 传入）。</p></div>`;
  } else {
    const r41=T("R-41"), can=r41.lock.plan&&!stageCardOf("R-41");
    body=`<div class="stack"><div class="card pad"><div class="sec-h"><h3>示例数据</h3></div><div class="row wrap"><button class="btn" data-act="reset">重置示例数据</button><span class="sm muted">回到初始的 10 张待确认卡、11 条线索、5.2.8 六个任务等。</span></div></div>
    <div class="card pad"><div class="sec-h"><h3>全局状态</h3></div><div class="row wrap"><button class="btn" data-act="sim-offline">${S.offline?"结束模拟断线":"模拟断线"}</button><button class="btn" data-act="sim-frame">${S.frameFail?"恢复图解加载":"模拟图解加载失败"}</button><button class="btn" data-act="sim-empty">${S.cards.length?"清空待确认（看空状态）":"已清空"}</button></div></div>
    <div class="card pad"><div class="sec-h"><h3>改动后再确认</h3><small>R-41 确认方案与验证后，智能体又改了方案或测试</small></div><div class="row wrap"><button class="btn" data-act="sim-recheck" data-k="plan" ${can?"":"disabled"}>让 R-41 方案改到 v4</button><button class="btn" data-act="sim-recheck" data-k="test" ${can?"":"disabled"}>让 R-41 测试改到 b02d77</button>${can?"":`<span class="sm muted">${stageCardOf("R-41")?"R-41 还在待确认里，先确认它":"—"}</span>`}</div><p class="tip">不触发也能看状态示意：<a href="#/inbox/card-r41-v4">方案有改动</a> · <a href="#/inbox/card-r41-t2">测试有改动</a>。</p></div>
    <div class="card pad"><div class="sec-h"><h3>版本级检查</h3><small>智能体在 5.2.8 候选包上补跑了缺的回归场景</small></div><div class="row wrap"><button class="btn" data-act="sim-vcheck" ${vchkSum(S.releases["5.2.8"]).bad.length?"":"disabled"}>让 5.2.8 候选包补跑 ↺B-14（通过）</button><a class="sm" href="#/releases/5.2.8#vchk">看就绪一览 →</a></div></div></div>`;
  }
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>设置</h1><p class="concl-line">${bad.length?`<b style="color:var(--danger)">${bad.join("、")} 断开</b> · 其他正常`:"全部连接正常"}</p></div></div>
  <div class="setg"><nav class="setnav">${SETS.map(([k,l])=>`<a class="${sec===k?"on":""}" href="#/settings/${k}">${l}</a>`).join("")}<p class="xs faint about">GIX · 几分钟看懂、拍板，只凭证据放行</p></nav><div>${body}</div></div></div>`;
};
let OFFT=null, OFFN=10;
function setOffline(v){
  S.offline=v; clearInterval(OFFT);
  if(v){OFFN=10;OFFT=setInterval(()=>{OFFN=OFFN<=1?10:OFFN-1;const e=$("#offTxt");if(e)e.textContent=`操作暂时禁用 · 每 10 秒自动重连（下次 ${OFFN} 秒）· 复制领取指令、立项指令仍可用`},1000)}
  else{const e=$("#offTxt");if(e)e.textContent="操作暂时禁用，已读到的内容仍可看；复制领取指令、立项指令仍可用"}
  refresh();
}
function simRecheck(k){
  const card=DEMO_CARDS[k==="plan"?"card-r41-v4":"card-r41-t2"]();
  withUndo(k==="plan"?"R-41 方案改到 v4，方案与验证卡回到待确认":"R-41 测试改到 b02d77，验证卡回到待确认",()=>{S.cards.push(card);T("R-41").claim=null;note("R-41",k==="plan"?"智能体改了方案 v3 → v4（省流模式不升档）":"智能体改了测试 a91f3c → b02d77")},{action:{label:"去看",fn:()=>go("/inbox/"+card.id)}});
}

/* ════════════ P8 新建抽屉（默认记一条线索） ════════════ */
let NF=null;
function loadDraft(){try{return JSON.parse(store.get("gix-draft")||"null")}catch(e){return null}}
function saveDraft(){if(NF)store.set("gix-draft",JSON.stringify(NF))}
function draftEmpty(){if(!NF)return true;const f=NF.f;return !((f.one||"").trim()||(f.link||"").trim()||(f.env||[]).length)}
function openNew(o={}){
  NF=loadDraft()||{type:"feature",f:{src:"chat",env:[],freq:"",decided:false}};
  if(o.decided)NF.f.decided=true;
  drawNew(); setTimeout(()=>$("#drawer [data-first]")?.focus(),60);
}
function drawNew(){
  const k=NF.type,f=NF.f,e=NF.err||{};
  const body=`<div class="field"><label class="f">类型</label><div class="seg">${[["feature","需求"],["bug","缺陷"]].map(([v,l])=>`<button class="${k===v?"on":""}" data-act="nf-type" data-v="${v}">${l}</button>`).join("")}</div></div>
    <div class="field"><label class="f" for="nf-one">一句话（原文照记）</label><textarea id="nf-one" class="ta ${e.one?"err":""}" data-act="nf" data-k="one" data-first rows="3" placeholder="${k==="bug"?"线上 5.2.8 灰度：Safari 17 回直播后进度条不动":"客户说点播拖动后要等好几秒才有画面"}">${esc(f.one||"")}</textarea>${e.one?'<div class="errtxt" style="margin-top:4px">写一句话</div>':""}</div>
    <div class="field"><label class="f">来源</label><div class="ckset" role="radiogroup">${Object.entries(SRC).map(([v,s])=>`<label class="${f.src===v?"on":""}" style="height:28px"><input type="radio" name="nfsrc" data-act="nf-src" data-v="${v}" ${f.src===v?"checked":""} style="display:none">${s[1]}</label>`).join("")}</div></div>
    <div class="field"><label class="f" for="nf-link">链接（可选）</label><input id="nf-link" class="inp" data-act="nf" data-k="link" value="${esc(f.link||"")}" placeholder="客户反馈文档 / issue / 会议纪要链接"></div>
    ${k==="bug"?`<div class="field"><label class="f">环境 · 频率（可选）</label><div class="row wrap"><div class="ckset">${["Mac Safari","iPhone","Android","Chrome"].map(x=>`<label class="${(f.env||[]).includes(x)?"on":""}" style="height:28px"><input type="checkbox" data-act="nf-env" data-v="${x}" ${(f.env||[]).includes(x)?"checked":""}>${x}</label>`).join("")}</div><div class="seg">${[["always","必现"],["rare","偶发"]].map(([v,l])=>`<button class="${f.freq===v?"on":""}" data-act="nf-set" data-k="freq" data-v="${v}">${l}</button>`).join("")}</div></div></div>`:""}
    <label class="chk" style="margin-top:4px"><input type="checkbox" data-act="nf-decided" ${f.decided?"checked":""}><span><b>已决定做</b></span></label>
    ${f.decided?`<div class="obsbox" style="margin-top:-4px">以后不出立项卡：智能体立项时直接定范围和档位，阶段条立项格显示「免 · 已决定做」。适合你已经明说要做、严重或线上回归的缺陷、已排期的 issue。</div>`:`<p class="tip" style="margin-top:-8px">不勾：只记下，等智能体立项时整合，会出立项卡给你。</p>`}`;
  const sc=$("#drawer .dr-b")?.scrollTop||0, was=DR.mode==="new";
  openDrawer(`<div class="dr-h"><div class="grow"><h3>${f.decided?"新建已决定做的任务":"记一条线索"}</h3><div class="sub">草稿存在本机，关掉再开还在</div></div><button class="iconbtn" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
  <div class="dr-b">${body}</div>
  <div class="dr-f"><span class="xs faint">只记来源和原文，不加工</span><span class="sp"></span><button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="nf-create" data-primary data-submit>${f.decided?"记下并定为要做":"记下"} <kbd>⌘↵</kbd></button></div>`,"new",{onClose:()=>{NF=null}});
  if(was)$("#drawer .dr-b").scrollTop=sc;
}
function createNew(){
  if(S.offline)return;
  const k=NF.type,f=NF.f;
  if(!(f.one||"").trim()){NF.err={one:1};drawNew();setTimeout(()=>$("#nf-one")?.focus(),30);return}
  const one=f.one.trim();
  store.del("gix-draft"); DR.onClose=null; closeDrawer(true);
  if(f.decided){
    const P=k==="bug"?"B":"R", id=`${P}-${S.seq[P]}`;
    withUndo(`已建 ${id}`,()=>{
      S.seq[P]++;
      S.tasks[id]=Object.assign(clone(S.tasks["R-44"]),{id,type:k,title:one.split("\n")[0].slice(0,40),branch:"",mr:null,stage:1,level:"M",rules:[],lxSkip:{k:"已决定做",why:"新建时你勾了「已决定做」"},issue:null,watch:null,round:null,roundEnded:0,claim:{n:1,label:"立项"},cost:0,upd:"刚刚",updMin:0,cardsPassed:0,
        rounds:[],archiveNotes:[{when:now(),text:`你新建（已决定做）· 来源：${SRC[f.src][1]}${f.link?" · "+f.link:""}`}],hist:{},checks:null,acceptItems:[],decisions:[],feedback:[]});
    },{next:{text:`下一步：在智能体里领取 ${id} 第 1 轮（立项）`,task:id}});
    go(`/tasks/${id}/overview`);
    return;
  }
  const id=`L-${S.seq.L}`;
  withUndo(`已记线索 ${id}`,()=>{
    S.seq.L++;
    S.leads.push({id,src:f.src,type:k,q:`「${one.split("\n")[0]}」`,full:one+(k==="bug"&&((f.env||[]).length||f.freq)?`（${(f.env||[]).join(" · ")}${f.freq?` · ${f.freq==="always"?"必现":"偶发"}`:""}）`:""),when:now(),by:"你",status:"wait",link:f.link||null,ord:Math.max(...S.leads.map(x=>x.ord))+1});
    S.hlLead=id;
  },{action:{label:"复制立项指令",fn:()=>{copyText(`在 GIX 上给线索 ${id} 立项`);toast("已复制立项指令，去智能体里说一句")}}});
  go("/tasks/leads");
}
function tryCloseDrawer(){
  if(DR.mode==="new"&&!draftEmpty()){askDiscard("放弃这条草稿？",()=>{store.del("gix-draft");closeDrawer()});return}
  if(DR.mode==="rule"&&DR.dirty){askDiscard("放弃改动？",()=>closeDrawer());return}
  closeDrawer();
}

/* ════════════ G1 ⌘K 命令面板 ════════════ */
let PAL={items:[],sel:0}; const RECENT=[];
function palItems(q){
  q=(q||"").trim().toLowerCase();
  const mrs=Object.values(S.tasks).filter(t=>t.mr&&t.cur).map(t=>{const g=gateOf(t);return {g:"合入请求",t:`${t.mr}`,r:`→ ${t.id} 概览 · 关口（${g.cur==="accept"?"任务验收":"合入前"}）${t.merged?" · 已合入":" · "+g.merge.label}`,href:`#/tasks/${t.id}/overview#gate`,k:t.mr+" "+t.id}})
    .concat(S.bypasses.map(b=>({g:"合入请求",t:b.mr,r:b.task?`→ ${b.task} 概览 · 关口（绕过）`:b.state==="open"?"→ 绕过卡（未处理）":"→ 绕过卡只读页",href:b.task?`#/tasks/${b.task}/overview#gate`:"#/inbox/card-mr299",k:b.mr+" "+b.title})));
  const tasks=Object.values(S.tasks).filter(t=>!t.rejected).sort((a,b)=>(b.cur?1:0)-(a.cur?1:0)).map(t=>({g:"任务",t:`${t.id} ${t.title}`,ty:t.type,r:stageName(t),href:`#/tasks/${t.id}/overview`,k:t.id+" "+t.title+" "+(t.issue?.main||"")}));
  const leads=S.leads.map(l=>({g:"线索",t:`${l.id} ${l.q}`,src:SRC[l.src][1],r:LST_TXT[l.status]+(l.to?" "+l.to:""),href:`#/tasks/leads/${l.id}`,k:l.id+" "+l.q}));
  const pages=[["待确认","#/inbox"],["任务","#/tasks"],["线索","#/tasks/leads"],["规则","#/rules"],["发版","#/releases"],["统计","#/stats"],["设置","#/settings/connections"]].map(([t,h])=>({g:"页面",t,href:h,k:t}));
  const acts=[{g:"动作",t:"记一条线索",r:"N",fn:()=>openNew(),k:"记一条线索 新建 new lead"},{g:"动作",t:"新建已决定做的任务",fn:()=>openNew({decided:true}),k:"新建已决定做的任务 task"},{g:"动作",t:"切换深浅色",fn:()=>setTheme(effTheme()==="dark"?"light":"dark"),k:"切换深浅色 主题 theme"}];
  if(!q)return RECENT.slice(0,5).map(x=>Object.assign({},x,{g:"最近打开"})).concat(pages,acts);
  const m=x=>x.k.toLowerCase().includes(q)||x.t.toLowerCase().includes(q)||(q.replace("!","")&&x.k.replace(/!/g,"").toLowerCase().includes(q.replace("!","")));
  return [].concat(mrs.filter(m),tasks.filter(m).slice(0,8),leads.filter(m).slice(0,5),pages.filter(m),acts.filter(m));
}
function openPalette(){PAL.sel=0;$("#palInput").value="";drawPal();$("#pal").classList.add("on");$("#palScrim").classList.add("on");$("#palInput").focus();setTimeout(()=>$("#palInput").focus(),20)}
function closePalette(silent){if(document.activeElement===$("#palInput"))$("#palInput").blur();$("#pal").classList.remove("on");$("#palScrim").classList.remove("on")}
function drawPal(){
  PAL.items=palItems($("#palInput").value); let g=null;
  $("#palList").innerHTML=PAL.items.map((x,i)=>{const head=x.g!==g?`<div class="pal-g">${esc(x.g)}</div>`:"";g=x.g;return head+`<div class="pal-i ${i===PAL.sel?"on":""}" data-act="pal-go" data-i="${i}" role="option" aria-selected="${i===PAL.sel}">${x.ty?tyTag(x.ty):""}${x.src?`<span class="srct">${esc(x.src)}</span>`:""}<span class="${x.g==="合入请求"?"mono":""} ellip">${esc(x.t)}</span>${x.r?`<span class="r">${esc(x.r)}</span>`:""}${i===PAL.sel?"<kbd>↵</kbd>":""}</div>`}).join("")||'<p class="faint sm" style="padding:16px">没有匹配的</p>';
  $(".pal-i.on")?.scrollIntoView({block:"nearest"});
}
function palGo(i){const x=PAL.items[i];if(!x)return;closePalette();if(x.fn)x.fn();else{RECENT.unshift({t:x.t,href:x.href,r:x.r,ty:x.ty,k:x.k});go(x.href)}}

/* ════════════ 事件 ════════════ */
function leadToggleSel(id){if(LSEL.has(id))LSEL.delete(id);else LSEL.add(id);refresh()}
document.addEventListener("click",e=>{
  const rr=e.target.closest(".rail-r");if(rr&&isMobile()&&!rr.classList.contains("open")&&!e.target.closest("button,a,input,textarea,select")){S.sheetOpen=true;rr.classList.add("open");const sm=rr.querySelector(".sheet-h small");if(sm)sm.textContent="点这里收起";return}
  const el=e.target.closest("[data-act]");
  if(!e.target.closest("#cpop")&&!e.target.closest("[data-act=mx-cell]"))closeCpop();
  if(!e.target.closest("#menu")&&!e.target.closest("[data-act=views]"))closeMenu();
  if(QOPEN&&(e.target.closest(".inbox.ovl .qi")||!e.target.closest(".inbox.ovl .queue")))closeQOverlay();
  if(!e.target.closest("#morepop")&&!e.target.closest("[data-act=more]"))$("#morepop").classList.remove("on");
  if(!el){const h=e.target.closest("[data-href]");if(h){const inner=e.target.closest("a,input,select,textarea,label,button");if(!inner||inner===h||!h.contains(inner))go(h.dataset.href)}return}
  const a=el.dataset.act, d=el.dataset;
  if(el.tagName==="A"&&!["noop","reuse","atf"].includes(a)&&el.getAttribute("href")&&el.getAttribute("href")!=="#")return;
  if(["noop","reuse","atf"].includes(a)||el.tagName==="A")e.preventDefault();
  if(el.hasAttribute("disabled"))return;
  if(typeof liveAct==="function"&&liveAct(a,d,el,e))return;
  switch(a){
    case "noop":toast("原型：外链到 GitLab");break;
    case "palette":openPalette();break;
    case "close-palette":closePalette();break;
    case "pal-go":palGo(+d.i);break;
    case "toggle-theme":setTheme(effTheme()==="dark"?"light":"dark");break;
    case "theme":setTheme(d.v);break;
    case "new":openNew();break;
    case "more":$("#morepop").classList.toggle("on");break;
    case "close-drawer":tryCloseDrawer();break;
    case "modal-cancel":closeModal();break;
    case "modal-ok":modalOk();break;
    case "reconnect":setOffline(false);toast("已恢复连接");break;
    case "copy-claim":copyClaim(d.task);break;
    case "itask-clear":ITASK=null;{const q=$("#qlist");if(q)$(".queue").innerHTML=queueHTML(CUR.r.parts[1])}break;
    case "copy-vcheck":{const rel=S.releases[d.ver];copyText(vchkCmd(rel));toast("已复制补跑指令，去智能体里说一句")}break;
    case "sim-vcheck":{const rel=S.releases["5.2.8"];if(!vchkSum(rel).bad.length)break;withUndo("5.2.8 候选包补跑 ↺B-14 通过，版本级检查 4 / 4",()=>{rel.vchecks.forEach(v=>{if(v.st!=="ok"){v.st="ok";v.tier="seal";v.note="Remote · 5/5 通过 · 刚刚"}})},{action:{label:"去看",fn:()=>go("/releases/5.2.8#vchk")}})}break;
    /* 待确认 */
    case "ifilter":S.inboxFilter=d.f;{const q=$("#qlist");if(q){$(".queue").innerHTML=queueHTML(CUR.r.parts[1])}}break;
    case "qrail":{if(qNarrow()){QOPEN=!QOPEN}else{store.set("gix-queue",railOn()?"open":"closed")}hideQtip();refresh()}break;
    case "byp-pick":{const x=A(d.cid);x.byp="reg";x.link="exist";x.task=d.task;x.errTask=false;x.hint=null;updRail();refresh()}break;
    case "sheet":S.sheetOpen=!S.sheetOpen;$("#rail")?.classList.toggle("open",S.sheetOpen);$("#rail .sheet-h small")&&($("#rail .sheet-h small").textContent=S.sheetOpen?"点这里收起":"点开");break;
    case "ans":if(S.offline)break;{const c=cardOf(d.cid);if(!c)break;A(d.cid)[d.q]=+d.o;A(d.cid).hint=null;updRail()}break;
    case "lxdo":if(S.offline)break;{const x=A(d.cid);x.do=["go","shelf","no"][+d.o];x.hint=null;x.errReason=false;updRail()}break;
    case "lxlv":if(S.offline)break;{const c=cardOf(d.cid);if(!c)break;const t=T(c.task),rl=lxRuleLv(t);if(LV_ORDER.indexOf(d.v)<LV_ORDER.indexOf(rl)){toast("要降档去改规则（规则页）");break}const x=A(d.cid);x.lv=d.v;x.hint=null;updRail()}break;
    case "attr":if(S.offline)break;{const x=A(d.cid);x.attr=["kept","missed","orig","ext"][+d.o];x.hint=null;updRail()}break;
    case "appr":if(S.offline)break;{const x=A(d.cid);x.appr=+d.o?"reject":"approve";x.hint=null;updRail()}break;
    case "byp":if(S.offline)break;{const x=A(d.cid);x.byp=+d.o?"known":"reg";x.hint=null;updRail()}break;
    case "byp-link":A(d.cid).link=d.k;updRail();break;
    case "req-change":{const x=A(d.cid);x.reqChange=!x.reqChange;x.hint=null;x.errChange=false;if(x.reqChange&&!x.changeText){const c=cardOf(d.cid);if(c&&coverage(T(c.task),verifyList(T(c.task))).miss.length)x.changeText="验证清单补 "+coverage(T(c.task),verifyList(T(c.task))).miss.join("、")+" 长暂停恢复"}updRail();if(x.reqChange)setTimeout(()=>$("textarea[data-act=chgtext]")?.focus(),30)}break;
    case "submit-change":doSubmitChange(d.cid);break;
    case "confirm-lx":doConfirmLx(d.cid);break;
    case "confirm-stage":doConfirmStage(d.cid);break;
    case "confirm-attr":doConfirmAttr(d.cid);break;
    case "confirm-appr":doConfirmAppr(d.cid);break;
    case "confirm-bypass":doConfirmByp(d.cid);break;
    case "dunno":doDunno(d.task,d.c,d.n);break;
    case "focus-check":focusCheck(d.task,d.c);break;
    case "xp-tab":xpSetTab(d.task,d.tab);break;
    case "xp-retry":S.frameFail=false;refresh();toast("图解已重新加载");break;
    case "fs-back":break;
    /* 任务 */
    case "ck-row":{const r=CUR.r,q=new URLSearchParams(r.qs);if(q.get("row")===d.row)q.delete("row");else q.set("row",d.row);go(`/tasks/${d.task}/checks${q.toString()?"?"+q:""}`,true)}break;
    case "reuse":{const q=new URLSearchParams(CUR.r.qs);q.set("commit",d.c);q.set("row",d.row);go(`/tasks/${d.task}/checks?${q}`,true)}break;
    case "retrieve":{const k=d.k;RETR[k]={pct:0};refresh();const tm=setInterval(()=>{RETR[k].pct=Math.min(100,RETR[k].pct+25);if(RETR[k].pct>=100){clearInterval(tm);RETR[k]={done:true};toast("已取回，24 小时后回到归档")}if(CUR.page==="tasks")refresh()},400)}break;
    case "copy-missing":{const t=T(d.task);const g=gateOf(t);const txt=g.merge.items.filter(x=>x.r.st!=="ok").map(x=>`${x.r.id} ${x.r.name}：${x.pend?"判据审批中":ST[x.r.st][2]}${x.r.note?"（"+x.r.note+"）":""}`).join("\n");copyText(txt);toast(`已复制 ${g.merge.missing} 项`)}break;
    case "req-reconfirm":{const t=T(d.task);if(S.offline)break;const w=(t.wording||[])[t.wording.length-1];const from=t.lock.plan.v,to=w?w.to:t.plan.ver+".1";const card={id:`card-${cidOf(t.id)}-recheck`,kind:t.level==="L"?"plan":"pv",task:t.id,recheck:"plan",from,to,wait:0,block:true,fresh:true,
        why:`你要求重新确认方案 ${from} → ${to}${t.watch&&t.watch.k==="stale"?`（${t.watch.detail}）`:"（不同意「只改措辞」的声明）"}。上次的回答已带入。期间合入前关口「受阻 · 等重新确认」。`,diff:{before:[`方案 ${from}「背景」一段的原说法`],after:[`方案 ${to}：${w?w.what:"按 main 上的新代码重写影响范围"}`]},newQ:[]};
      withUndo(`已要求重新确认 ${t.id}，生成「方案有改动」卡`,()=>{S.cards.push(card);note(t.id,`你要求重新确认（方案 ${from} → ${to}）`)},{action:{label:"去卡片",fn:()=>go("/inbox/"+card.id)}})}break;
    case "dec-jump":{const id=d.task;xpState(id).tab="plan";go(`/explain/${id}/${T(id).level==="S"?"verify":"plan"}?ro=1&at=questions`)}break;
    case "repro-run":{const t=T(CUR.r.parts[1]);const i=+d.i, hit=t.repro.hits.includes(i);$$(".repro button").forEach(b=>b.classList.toggle("on",b===el));$("#reproRun").innerHTML=`<div style="margin-top:12px">${code({title:`第 ${i} 次 · ${t.repro.rec.split("…")[0].replace(/\d+$/,m=>String(+m+i-1).padStart(m.length,"0"))}`,tier:"seal",out:true,lines:hit?[`#${i}  FAIL  ${t.id==="B-14"?"delayMs=-3120 < 0":t.id==="B-15"?"no frame in 5000ms (audio trak first)":"firstProgressAfter(back): expected <= 3000, got none in 8000ms"}`]:[`#${i}  PASS  ${t.id==="B-16"?"blank 120ms":"firstProgressAfter(back) = 410ms"}`]})}</div>`}break;
    /* 线索 */
    case "lead-open":{if(e.target.closest("input,button,select,a"))break;const open=CUR.r.parts[2]===d.id;go(`/tasks/leads${open?"":"/"+d.id}${CUR.r.qs.toString()?"?"+CUR.r.qs:""}`,true)}break;
    case "lead-sel":break;
    case "lead-clear":LSEL.clear();refresh();break;
    case "copy-lx":{const ids=[...LSEL].map(L).filter(l=>l&&(l.status==="wait"||l.status==="shelf")).map(l=>l.id);copyText(`在 GIX 上给线索 ${ids.join("、")} 立项`);toast("已复制立项指令，去智能体里说一句")}break;
    case "lead-withdraw":LFORM={id:d.id,k:"withdraw"};refresh();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);break;
    case "lead-dup":LFORM={id:d.id,k:"dup"};refresh();setTimeout(()=>$("select[data-act=lf-dup]")?.focus(),30);break;
    case "lf-cancel":LFORM=null;refresh();break;
    case "lf-ok":{if(S.offline)break;const f=LFORM, l=L(f.id);
      if(f.k==="withdraw"){if(!(f.text||"").trim()){f.err=true;refresh();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);break}const why=f.text.trim();LFORM=null;withUndo(`已撤回 ${l.id}`,()=>{l.status="gone";l.reason=why;l.reasonBy="你 · "+now();LSEL.delete(l.id)})}
      else{if(!f.to){f.err=true;refresh();break}const o=L(f.to);LFORM=null;withUndo(`已把 ${l.id} 标为 ${o.id} 的重复`,()=>{l.dup=o.id;l.dupMine=true;if(o.status==="merged"){l.status="merged";l.to=o.to}LSEL.delete(l.id)})}}break;
    /* 规则 */
    case "purpose-fold":store.set("gix-rules-purpose",store.get("gix-rules-purpose")==="closed"?"open":"closed");refresh();break;
    case "rf-when":RF.when=d.v;DR.dirty=true;drawRule();break;
    case "rf-level":RF.level=d.v;DR.dirty=true;drawRule();break;
    case "rf-save":saveRule();break;
    /* 发版 */
    case "move-out":moveOut(d.ver,d.task);break;
    case "mark-ok":markOk(d.ver);break;
    case "mx-cell":{const t=T(d.task);const rows=mxRows(t,d.col);openCpop(el,`<div class="row" style="margin-bottom:8px"><b>${esc(d.task)} · ${esc(d.col)}</b><span class="sp faint xs">${esc(t.title)}</span></div>${rows.length?rows.map(x=>`<div class="row sm" style="padding:4px 0">${x.st==="todo"?'<span class="st idle">还没到</span>':stTag(x.st,x.note)}<span class="grow ellip">${esc(x.id)} ${esc(x.name)}</span><a href="#/tasks/${t.id}/checks?row=${encodeURIComponent(x.id)}">打开</a></div>`).join(""):`<p class="sm muted">这一类的明细在任务检查项里。</p><a class="sm" href="#/tasks/${t.id}/checks">打开检查项 →</a>`}`)}break;
    /* 统计 */
    case "atf":ATF=(!d.k||ATF===d.k)?null:d.k;refresh();break;
    case "views":openViews(el);break;
    case "view-go":closeMenu();go(d.id==="overview"?"/stats":`/stats/views/${d.id}`);break;
    case "ai-view":closeMenu();openAiView();break;
    /* 设置 */
    case "conn-retry":if(d.k==="server"){setOffline(false);toast("已恢复连接");break}RETRYING=d.k;refresh();setTimeout(()=>{RETRYING=null;S.conn[d.k]=true;refresh();toast(`${({gitlab:"GitLab",remote:"Remote",ci:"CI"})[d.k]} 已连接`)},900);break;
    case "sync":toast("已同步 GitLab，没有新的绕过");break;
    case "server-mode":if(d.v===S.serverMode)break;openModal({title:d.v==="intranet"?"切到内网服务端？":"切回本机开发服务端？",body:`<p>将连到${d.v==="intranet"?"内网":"本机"}服务端，需要重启客户端。</p><p class="sm" style="color:var(--danger)">这一步不能撤销；本机草稿会保留。</p>`,ok:"切换并重启",onOk:()=>{S.serverMode=d.v;refresh();toast(`已切到${d.v==="intranet"?"内网":"本机开发"}服务端（原型里不真的重启）`)}});break;
    case "notify":S.notify[d.k]=!S.notify[d.k];refresh();toast("通知设置已保存");break;
    case "reset":{S=seed();for(const k in XPS)delete XPS[k];for(const k in HL)delete HL[k];TQ="";LQ="";ATF=null;LSEL.clear();LFORM=null;setOffline(false);go("/inbox",true);toast("示例数据已重置")}break;
    case "sim-offline":setOffline(!S.offline);if(S.offline)toast("已模拟断线：提交按钮全部禁用",{bad:true});break;
    case "sim-frame":S.frameFail=!S.frameFail;refresh();toast(S.frameFail?"已模拟图解加载失败":"图解加载已恢复");break;
    case "sim-empty":if(!S.cards.length)break;withUndo("已清空待确认（演示）",()=>{S.cards=[]},{action:{label:"去看",fn:()=>go("/inbox")}});break;
    case "sim-recheck":simRecheck(d.k);break;
    /* 新建 */
    case "nf-type":NF.type=d.v;NF.err=null;saveDraft();drawNew();break;
    case "nf-set":NF.f[d.k]=NF.f[d.k]===d.v?"":d.v;saveDraft();drawNew();break;
    case "nf-create":createNew();break;
  }
});
document.addEventListener("input",e=>{
  const el=e.target, a=el.dataset.act, d=el.dataset; if(!a)return;
  const clr=(x,k)=>{if(el.value.trim()&&x[k]){x[k]=false;x.hint=null;el.classList.remove("err");$(".abar .hintline:not(.offhint)")?.remove()}};
  if(a==="crit")A(d.cid).crit=el.value;
  else if(a==="chgtext"){const x=A(d.cid);x.changeText=el.value;clr(x,"errChange")}
  else if(a==="reason"){const x=A(d.cid);x.reason=el.value;clr(x,"errReason")}
  else if(a==="lvwhy"){const x=A(d.cid);x.lvWhy=el.value;clr(x,"errUp")}
  else if(a==="byp-note")A(d.cid).note=el.value;
  else if(a==="lf-text"){LFORM.text=el.value;if(el.value.trim()&&LFORM.err){LFORM.err=false;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="rf-path"){RF.path=el.value;DR.dirty=true}
  else if(a==="rf-reason"){RF.reason=el.value;DR.dirty=true}
  else if(a==="nf"){NF.f[d.k]=el.value;saveDraft();if(NF.err&&el.value.trim()){NF.err=null;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="ncap"){S.notify.cap=Math.max(1,+el.value||1)}
  else if(a==="tsearch"){TQ=el.value;const pos=el.selectionStart;refresh();const n=$("#tsearch");if(n){n.focus();n.setSelectionRange(pos,pos)}}
  else if(a==="lsearch"){LQ=el.value;const pos=el.selectionStart;refresh();const n=$("#lsearch");if(n){n.focus();n.setSelectionRange(pos,pos)}}
});
document.addEventListener("change",e=>{
  const el=e.target, a=el.dataset.act, d=el.dataset; if(!a)return;
  if(a==="regress"){const x=A(d.cid);x.regress=el.checked;updRail()}
  else if(a==="byp-task"){const x=A(d.cid);x.task=el.value;x.errTask=false;x.hint=null}
  else if(a==="lead-sel"){leadToggleSel(d.id)}
  else if(a==="lf-dup"){LFORM.to=el.value;LFORM.err=false}
  else if(a==="tfilter"){const q=new URLSearchParams(CUR.r.qs);if(el.value)q.set(d.k,el.value);else q.delete(d.k);go("/tasks"+(q.toString()?"?"+q:""),true)}
  else if(a==="lfilter"){const q=new URLSearchParams(CUR.r.qs);if(el.value)q.set(d.k,el.value);else q.delete(d.k);go("/tasks/leads"+(q.toString()?"?"+q:""),true)}
  else if(a==="commit"){const q=new URLSearchParams(CUR.r.qs);q.set("commit",el.value);q.delete("row");go(`/tasks/${d.task}/checks?${q}`,true)}
  else if(a==="rule-repo")go(`/rules?repo=${el.value}`);
  else if(a==="stats-repo"){const q=new URLSearchParams(CUR.r.qs);q.set("repo",el.value);go(`/stats${CUR.r.parts[1]==="views"?"/views/"+CUR.r.parts[2]:""}?${q}`,true)}
  else if(a==="rf-cat"){RF.checks=el.checked?RF.checks.concat(d.v):RF.checks.filter(x=>x!==d.v);RF.checks=CATS.filter(c=>RF.checks.includes(c));DR.dirty=true;drawRule()}
  else if(a==="rf-scen"){RF.scen=el.checked?RF.scen.concat(d.v):RF.scen.filter(x=>x!==d.v);DR.dirty=true;drawRule()}
  else if(a==="nf-env"){const f=NF.f;f.env=el.checked?(f.env||[]).concat(d.v):(f.env||[]).filter(x=>x!==d.v);saveDraft();drawNew()}
  else if(a==="nf-src"){NF.f.src=d.v;saveDraft();drawNew()}
  else if(a==="nf-decided"){NF.f.decided=el.checked;saveDraft();drawNew()}
  else if(a==="nmerge"){S.notify.merge=el.checked;toast("通知设置已保存")}
  else if(a==="ncap"){toast("通知设置已保存")}
});
document.addEventListener("toggle",e=>{const el=e.target;if(el.dataset&&el.dataset.act==="chain-fold")A(el.dataset.cid).chainOpen=el.open;if(el.dataset&&el.dataset.act==="draft-fold"){if(el.open)DRAFTS.add(el.dataset.k);else DRAFTS.delete(el.dataset.k)}},true);
/* 键盘：外层页面与图解 iframe 里（同源）的按键都走这里；iframe 里输入框聚焦时不触发 */
function onKey(e,fromFrame){
  const ae=fromFrame?e.target:document.activeElement;
  const typing=(/INPUT|TEXTAREA|SELECT/.test(ae?.tagName||"")&&ae?.type!=="checkbox")||!!ae?.isContentEditable;
  const mod=e.metaKey||e.ctrlKey;
  if(mod&&e.key.toLowerCase()==="k"){e.preventDefault();$("#pal").classList.contains("on")?closePalette():openPalette();return}
  if($("#pal").classList.contains("on")){
    if(e.key==="Escape"){e.preventDefault();closePalette()}
    else if(e.key==="ArrowDown"){e.preventDefault();PAL.sel=Math.min(PAL.items.length-1,PAL.sel+1);drawPal()}
    else if(e.key==="ArrowUp"){e.preventDefault();PAL.sel=Math.max(0,PAL.sel-1);drawPal()}
    else if(e.key==="Enter"){e.preventDefault();palGo(PAL.sel)}
    return;
  }
  if(mod&&e.key==="Enter"){if(submitCurrent())e.preventDefault();return}
  if(e.key==="Enter"&&MD&&!typing){e.preventDefault();modalOk();return}
  if(e.key==="Escape"){
    if(MD){closeModal();return}
    if(DR.mode){tryCloseDrawer();return}
    if($("#cpop")){closeCpop();return}
    if($("#menu")){closeMenu();return}
    if(QOPEN){closeQOverlay();return}
    if(typing){ae.blur();return}
    if(S.sheetOpen&&$("#rail")){S.sheetOpen=false;$("#rail").classList.remove("open");return}
    if(CUR.page==="explain"){const b=$("[data-act=fs-back]");if(b)go(b.getAttribute("href"));return}
    if(CUR.page==="tasks"&&CUR.r.qs.get("row")){const q=new URLSearchParams(CUR.r.qs);q.delete("row");go(`/tasks/${CUR.r.parts[1]}/checks${q.toString()?"?"+q:""}`,true);return}
    if(LFORM){LFORM=null;refresh();return}
    return;
  }
  if(e.key==="Enter"&&!typing&&!mod&&ae&&ae.matches&&ae.matches("tr[data-href]")){e.preventDefault();go(ae.dataset.href);return}
  if(typing||mod||e.altKey||MD||DR.mode)return;
  const k=e.key.toLowerCase();
  if(k==="n"){e.preventDefault();openNew();return}
  if(k==="f"){
    let id=null;
    if(CUR.page==="inbox"){const c=cardOf(CUR.r.parts[1]);if(c&&["plan","verify","pv"].includes(c.kind))id=c.task}
    else if(CUR.page==="tasks"&&CUR.r.parts[1]&&CUR.r.parts[1]!=="leads"&&(CUR.r.parts[2]||"overview")==="overview")id=CUR.r.parts[1];
    if(id){const t=T(id);if(t.level!=="XS"){const X=xpTabs(t,CUR.page==="inbox"?cardOf(CUR.r.parts[1]):null);const tab=xpState(id).tab&&X.tabs.some(x=>x[0]===xpState(id).tab)?xpState(id).tab:X.tabs[0][0];go(`/explain/${id}/${tab}${CUR.page==="tasks"?"?ro=1":""}`)}}
    return;
  }
  if(k==="j"||k==="k"){
    const dir=k==="j"?1:-1;
    if(CUR.page==="inbox"){const l=filteredCards();const i=l.findIndex(c=>c.id===CUR.r.parts[1]);const n=l[Math.max(0,Math.min(l.length-1,i+dir))];if(n)go("/inbox/"+n.id,true);return}
    if(CUR.page==="tasks"&&CUR.r.parts[2]==="checks"){const rows=$$("tr.ckr[data-row]").map(r=>r.dataset.row);const cur=CUR.r.qs.get("row");const i=rows.indexOf(cur);const n=rows[Math.max(0,Math.min(rows.length-1,(i<0?-1:i)+dir))];if(n){const q=new URLSearchParams(CUR.r.qs);q.set("row",n);go(`/tasks/${CUR.r.parts[1]}/checks?${q}`,true)}return}
    if(CUR.page==="tasks"&&CUR.r.parts[1]==="leads"){const rows=$$("tr[data-lid]").map(r=>r.dataset.lid);const i=rows.indexOf(LFOCUS);LFOCUS=rows[Math.max(0,Math.min(rows.length-1,(i<0?-1:i)+dir))];$$("tr[data-lid]").forEach(r=>r.classList.toggle("kfocus",r.dataset.lid===LFOCUS));$(`tr[data-lid="${LFOCUS}"]`)?.scrollIntoView({block:"nearest"});return}
  }
  if(k==="x"&&CUR.page==="tasks"&&CUR.r.parts[1]==="leads"&&LFOCUS){leadToggleSel(LFOCUS);return}
  if(/^[1-4]$/.test(e.key)){
    const rail=$("#rail"); if(!rail||rail.dataset.ro==="1")return;
    const c=cardOf(rail.dataset.cid); if(!c||S.offline)return;
    const n=+e.key-1, a=A(c.id);
    if(c.kind==="lx"){if(!a.do){if(n<3){a.do=["go","shelf","no"][n];updRail()}return}const qs=questionsOf(c);const q=qs.find(x=>a[x.id]==null);if(q&&n<q.o.length){a[q.id]=n;a.hint=null;updRail()}return}
    if(STAGE_KINDS.includes(c.kind)){const qs=questionsOf(c);const q=qs.find(x=>x.attr?!a.attr:a[x.id]==null)||qs[qs.length-1];if(!q)return;if(q.attr){if(n<4){a.attr=["kept","missed","orig","ext"][n];updRail()}}else if(n<q.o.length){a[q.id]=n;a.hint=null;updRail()}}
    else if(c.kind==="attr"&&n<4){a.attr=["kept","missed","orig","ext"][n];updRail()}
    else if(c.kind==="appr"&&n<2){a.appr=n?"reject":"approve";updRail()}
    else if(c.kind==="bypass"&&n<2){a.byp=n?"known":"reg";updRail()}
  }
}
document.addEventListener("keydown",e=>onKey(e,false));
function hookFrame(f){try{const d=f.contentDocument;if(!d||d.__gixKeys)return;d.__gixKeys=1;d.addEventListener("keydown",e=>onKey(e,true))}catch(err){}}
document.addEventListener("load",e=>{if(e.target&&e.target.tagName==="IFRAME")hookFrame(e.target)},true);
let QT=null;function hideQtip(){QT?.remove();QT=null}
document.addEventListener("mouseover",e=>{const q=e.target.closest&&e.target.closest(".inbox.rail:not(.ovl) .qi");if(!q){hideQtip();return}if(QT&&QT._for===q)return;hideQtip();QT=document.createElement("div");QT.className="qtip";QT._for=q;QT.textContent=q.dataset.tip;document.body.appendChild(QT);const b=q.getBoundingClientRect();QT.style.left=(b.right+8)+"px";QT.style.top=(b.top+b.height/2-QT.offsetHeight/2)+"px"});
$("#palInput").addEventListener("input",()=>{PAL.sel=0;drawPal()});
let rzT=null, lastMob=isMobile(), lastNarrow=window.innerWidth<1600;window.addEventListener("resize",()=>{clearTimeout(rzT);rzT=setTimeout(()=>{const m=isMobile(),n=window.innerWidth<1600;if(m!==lastMob||n!==lastNarrow){lastMob=m;lastNarrow=n;refresh()}},200)});

/* ════════════ 启动 ════════════ */
window.addEventListener("hashchange",route);
applyTheme();
/* 首次渲染由 11-live.js 读完数据后调 route() */
