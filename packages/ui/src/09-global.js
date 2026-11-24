/* ════════════ 外壳：侧栏、标签栏、面包屑 ════════════ */
function sideHTML(){
  const c=qcounts(), on=CUR.page, from=CUR.qs.get("from")==="waiting";
  const nav=(href,ic,lab,k,extra)=>`<a href="${href}" class="${k?"on":""}" title="${lab}">${ICON[ic]}<span class="lbl-t">${lab}</span>${extra||""}</a>`;
  const sugg=["ap-462","ap-470"].some(id=>!S.polDone[id]);
  const svc=[["GitLab",S.conn.gitlab],["Remote",S.conn.remote],["CI",S.conn.ci],["服务端",!S.offline]];
  return `<div class="brand"><div class="logo">GIX</div><div class="lbl-t"><b>GIX</b><small>h5player · media-platform</small></div></div>
    <button class="new-btn" data-act="new" title="新建（N）">${ICON.plus}<span class="lbl-t">新建</span><kbd class="lbl-t">N</kbd></button>
    <nav class="nav">${nav("#/waiting","inbox","等你",on==="waiting"||from,`<span class="count ${c.all?"":"zero"}" id="badge">${c.all}</span>`)}${nav("#/tasks","tasks","任务",on==="tasks"&&!from)}${nav("#/rules","rules","规则",on==="rules",sugg?'<span class="gdot" title="有待批的规则建议"></span>':"")}
    <div class="nav-sep lbl-t">不常用</div>${nav("#/releases","releases","发版",on==="releases")}${nav("#/stats","stats","统计",on==="stats")}</nav>
    <div class="side-foot"><a class="svc" href="#/settings/conn" title="服务状态">${svc.map(([n,ok])=>`<span><i class="dot ${ok?"":"bad"}"></i><span class="lbl-t">${n}</span></span>`).join("")}</a>
    <div class="nav">${`<a href="#" data-act="drill" title="演练：一条 issue 走到合入">${ICON.drill}<span class="lbl-t">演练</span></a>`}${nav("#/settings/conn","settings","设置",on==="settings")}</div></div>`;
}
function tabbarHTML(){
  const c=qcounts(),on=CUR.page,from=CUR.qs.get("from")==="waiting";
  return `<a href="#/waiting" class="${on==="waiting"||from?"on":""}">${ICON.inbox}等你<span class="count">${c.all}</span></a><a href="#/tasks" class="${on==="tasks"&&!from?"on":""}">${ICON.tasks}任务</a><a class="newb" data-act="new">${ICON.plus}新建</a><a href="#/rules" class="${on==="rules"?"on":""}">${ICON.rules}规则</a><a data-act="more" class="${["releases","stats","settings"].includes(on)?"on":""}">${ICON.more}更多</a>`;
}
function crumbHTML(){
  const p=CUR.page, k=CUR.parts[1];
  const N={waiting:"等你",tasks:"任务",rules:"规则",releases:"发版",stats:"统计",settings:"设置",explain:"图解"};
  if(p==="tasks"&&k&&k!=="leads"){const t=T(k);return `<a href="${CUR.qs.get("from")==="waiting"?"#/waiting":"#/tasks"}">${CUR.qs.get("from")==="waiting"?"等你":"任务"}</a><i>/</i><b>${esc(t?t.ref:k)}</b>`}
  if(p==="tasks"&&k==="leads")return `<a href="#/tasks">任务</a><i>/</i><b>线索</b>`;
  if(p==="waiting"&&k){const x=queue().find(i=>i.id===k);return `<a href="#/waiting">等你</a><i>/</i><b>${esc(x?(x.t?x.t.ref+" "+(x.f==="ask"?"发问":""):(x.p?.title??x.c?.title??x.title??k)):k)}</b>`}
  if(p==="releases"&&k)return `<a href="#/releases">发版</a><i>/</i><b>${esc(k)}</b>`;
  return `<b>${N[p]||p}</b>`;
}

/* ════════════ 渲染与路由 ════════════ */
let LASTPATH="";
function pageHTML(){
  const p=CUR.page;
  if(p==="waiting")return renderWaiting();
  if(p==="tasks"){
    const k=CUR.parts[1];
    if(k==="leads")return renderLeads();
    if(k){const t=T(k);if(!t)return `<div class="page"><div class="empty"><h2>没有这个任务</h2><p><a href="#/tasks">回任务列表</a></p></div></div>`;
      if(CUR.qs.get("from")==="waiting"&&!isMobile())return waitingPage("rv-"+t.key,`<div class="page rvwrap">${reviewHTML(t,true)}</div>`);
      return `<div class="page rvwrap">${reviewHTML(t,CUR.qs.get("from")==="waiting")}</div>`}
    return renderTasks();
  }
  if(p==="rules")return renderRules();
  if(p==="releases")return renderReleases();
  if(p==="stats")return renderStats();
  if(p==="settings")return renderSettings();
  if(p==="explain"){const t=T(CUR.parts[1]);return t?explainFull(t):`<div class="page">没有这个图解</div>`}
  return `<div class="page">没有这个页面</div>`;
}
function render(keepScroll=true){
  const v=$("#view"), y=v.scrollTop, wc=$("#wc"), wy=wc?wc.scrollTop:0;
  detachFrames();
  document.body.classList.toggle("fs",CUR.page==="explain");
  document.body.classList.toggle("is-offline",S.offline);
  document.body.classList.toggle("rv-m",CUR.page==="tasks"&&!!CUR.parts[1]&&CUR.parts[1]!=="leads");
  document.body.classList.toggle("ask-m",CUR.page==="waiting"&&!!CUR.parts[1]);
  $("#side").innerHTML=sideHTML(); $("#tabbar").innerHTML=tabbarHTML(); $("#crumb").innerHTML=crumbHTML();
  v.innerHTML=pageHTML();
  mountFrames(); restoreFrames(); bindSticky(); stickVars();
  if(keepScroll){v.scrollTop=y;const w2=$("#wc");if(w2)w2.scrollTop=wy}
  drawDrill();
  document.title="GIX · "+($("#crumb").innerText.replace(/\s+/g," ")||"原型");
}
function route(){
  const prev=CUR.path;
  CUR=parseHash();
  if(CUR.page==="inbox"){go("#/waiting"+(CUR.parts[1]?"/"+CUR.parts[1]:""),true);return}
  if(CUR.page==="merges"){const t=S.tasks.find(x=>x.mr===("!"+CUR.parts[1])||x.mr===CUR.parts[1]);go(t?"#/tasks/"+t.key:"#/tasks",true);return}
  if(CUR.page==="tasks"&&CUR.parts[1]&&CUR.parts[1]!=="leads"&&!T(CUR.parts[1])){const t=TN(CUR.parts[1].replace(/\D/g,""));if(t){go("#/tasks/"+t.key,true);return}}
  const same=prev===CUR.path;
  if(!same&&DR.mode&&DR.mode!=="new")closeDrawer();
  QOPEN=false;
  render(same);
  if(!same){$("#view").scrollTop=0;UI.sheet=false}
  if(CUR.anchor){setTimeout(()=>{const el=document.getElementById(CUR.anchor);if(el){if(el.tagName==="SECTION"){const d=el.querySelector("details");if(d)d.open=true}el.scrollIntoView({block:"start"})}},60)}
  if(CUR.page==="tasks"&&CUR.parts[1]&&!DR.mode){const t=T(CUR.parts[1]);if(t&&CUR.qs.get("ev"))openEv(t,CUR.qs.get("ev"));else if(t&&CUR.qs.get("code"))openCode(t,CUR.qs.get("code"))}
  if(CUR.page==="tasks"&&CUR.parts[1]&&DR.mode&&!CUR.qs.get("ev")&&!CUR.qs.get("code")&&(DR.mode==="ev"||DR.mode==="code"))closeDrawer();
}
window.addEventListener("hashchange",route);
window.addEventListener("resize",()=>{clearTimeout(window._rz);window._rz=setTimeout(()=>render(),120)});
function stickVars(){const s=$(".page .stk");if(s)s.closest(".page").style.setProperty("--stk",s.offsetHeight+"px")}
$("#view").addEventListener("scroll",()=>{const s=$(".page .stk");if(s)s.classList.toggle("stuck",$("#view").scrollTop>8)},{passive:true});

/* ════════════ 命令面板（⌘K） ════════════ */
const PAL={sel:0,items:[]};
function palItems(qs){
  const q=qs.trim().toLowerCase(), c=qcounts(), it=[];
  it.push({g:"页面",t:`等你 · ${c.all} 件`,href:"#/waiting"},{g:"页面",t:"任务",href:"#/tasks"},{g:"页面",t:"线索",href:"#/tasks/leads"},{g:"页面",t:"规则",href:"#/rules"},{g:"页面",t:"规则 · 图解标准",href:"#/rules?view=explain"},{g:"页面",t:"发版 5.2.8",href:"#/releases/5.2.8"},{g:"页面",t:"统计",href:"#/stats"},{g:"页面",t:"设置",href:"#/settings/conn"});
  S.tasks.forEach(t=>it.push({g:"任务（issue）",t:`${t.ref} ${t.title}`,r:STATUS[status(t)],href:"#/tasks/"+t.key}));
  S.tasks.filter(t=>t.mr).forEach(t=>it.push({g:"合入请求",t:`${t.mr} → ${t.ref} ${t.title}`,href:"#/tasks/"+t.key}));
  S.leads.forEach(l=>it.push({g:"线索",t:`${l.id} ${l.q.slice(0,30)}`,href:"#/tasks/leads/"+l.id}));
  it.push({g:"动作",t:"记一条线索",fn:()=>openNew("lead")},{g:"动作",t:"做一条已有 issue",fn:()=>openNew("issue")},{g:"动作",t:"演练：一条 issue 走到合入",fn:drillEnter},{g:"动作",t:"切换深浅色",fn:()=>setTheme(effTheme()==="dark"?"light":"dark")});
  return q?it.filter(x=>x.t.toLowerCase().includes(q)||(x.r||"").includes(q)):it.filter(x=>x.g!=="线索"&&x.g!=="合入请求");
}
function openPalette(){PAL.sel=0;$("#palInput").value="";$("#pal").classList.add("on");$("#palScrim").classList.add("on");drawPal();setTimeout(()=>$("#palInput").focus(),20)}
function closePalette(){$("#pal").classList.remove("on");$("#palScrim").classList.remove("on");if(document.activeElement===$("#palInput"))$("#palInput").blur()}
function drawPal(){PAL.items=palItems($("#palInput").value);let g=null;$("#palList").innerHTML=PAL.items.map((x,i)=>{const h=x.g!==g?`<div class="pal-g">${esc(x.g)}</div>`:"";g=x.g;return h+`<div class="pal-i ${i===PAL.sel?"on":""}" data-act="pal-go" data-i="${i}">${esc(x.t)}${x.r?`<span class="r">${esc(x.r)}</span>`:""}</div>`}).join("")||'<div class="pal-g">没有匹配的</div>';$(".pal-i.on")?.scrollIntoView({block:"nearest"})}
function palGo(i){const x=PAL.items[i];if(!x)return;closePalette();if(x.fn)x.fn();else go(x.href)}

/* ════════════ 新建（Z10：记一条线索 / 做一条已有 issue） ════════════ */
let NF={tab:store.get("gix-new-tab")||"lead",f:{type:"req",src:"对话"},iss:"",prev:null,err:null};
function openNew(tab){if(tab)NF.tab=tab;NF.err=null;openDrawer(newHTML(),"new",{cls:"newdr"});if(NF.iss)previewIssue()}
function drawNew(){const d=$("#drawer");if(DR.mode==="new"){const y=d.querySelector(".dr-b")?.scrollTop;d.innerHTML=newHTML();const b=d.querySelector(".dr-b");if(b)b.scrollTop=y||0}}
function newHTML(){
  const f=NF.f, tabs=`<div class="seg">${[["lead","记一条线索"],["issue","做一条已有 issue"]].map(([k,l])=>`<button class="${NF.tab===k?"on":""}" data-act="nf-tab" data-v="${k}">${l}</button>`).join("")}</div>`;
  let body,foot;
  if(NF.tab==="lead"){
    body=`<div class="field"><label class="f">类型</label><div class="seg">${[["req","需求"],["bug","缺陷"]].map(([k,l])=>`<button class="${f.type===k?"on":""}" data-act="nf-type" data-v="${k}">${l}</button>`).join("")}</div></div>
      <div class="field"><label class="f" for="nf-q">一句话（必填）</label><input class="inp ${NF.err?"err":""}" id="nf-q" data-act="nf" data-k="q" value="${esc(f.q||"")}" placeholder="比如：回看时进度条拖动太灵敏" data-autofocus>${NF.err?'<span class="errtxt">写一句话</span>':""}</div>
      <div class="field"><label class="f">来源</label><select class="sel" data-act="nf-src">${LEAD_SRC.map(s=>`<option ${f.src===s?"selected":""}>${s}</option>`).join("")}</select></div>
      <div class="field"><label class="f">链接（可选）</label><input class="inp" data-act="nf" data-k="link" value="${esc(f.link||"")}" placeholder="会议纪要、对话、文档的地址"></div>
      ${f.type==="bug"?`<div class="field"><label class="f">环境</label><input class="inp" data-act="nf" data-k="env" value="${esc(f.env||"")}" placeholder="比如：iPhone 15 · iOS 17.4 · Safari"></div><div class="field"><label class="f">频率</label><input class="inp" data-act="nf" data-k="freq" value="${esc(f.freq||"")}" placeholder="比如：10 次 3 次"></div>`:""}
      <label class="chk"><input type="checkbox" data-act="nf-decided" ${f.decided?"checked":""}> 已决定做</label>${f.decided?'<p class="tip">以后不出立项卡：智能体整理后直接新建 issue 开工</p>':""}`;
    foot=`<button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="nf-create" data-submit>${f.decided?"记下并定为要做":"记下"} <kbd>⌘↵</kbd></button>`;
  }else{
    const p=NF.prev;
    body=`<div class="field"><label class="f" for="nf-iss">issue 号或链接</label><input class="inp mono" id="nf-iss" data-act="nf-iss" value="${esc(NF.iss)}" placeholder="#520、media-platform#88 或 GitLab 链接" data-autofocus></div>
      <div class="ipv">${!NF.iss?'<p class="faint sm">输入后 0.5 秒预览 issue（标题、标签、指派人，实时取 GitLab）</p>':!p?'<p class="faint sm"><span class="spin"></span> 正在取 GitLab…</p>':p.none?'<p class="errtxt">GitLab 上没有这个 issue</p>':p.task?`<p class="sm"><b>${esc(p.ref)}</b> 已经是任务 · <a href="#/tasks/${p.task}" data-act="close-drawer-go" data-href="#/tasks/${p.task}">打开审阅页</a></p>`:`<div class="card pad16"><p><b>${esc(p.ref)} ${esc(p.title)}</b></p><p class="sm muted">${p.labels.map(l=>`<span class="lbl">${esc(l)}</span>`).join(" ")} · ${esc(p.who)}</p></div>`}</div>
      <p class="tip">已有 issue 不出立项卡，直接成为任务；生成后复制「做 #号」交给智能体。GIX 不启动智能体。</p>`;
    foot=`<button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="nf-gen" data-submit ${p&&!p.none&&!p.task?"":"disabled"}>生成任务 <kbd>⌘↵</kbd></button>`;
  }
  return `<div class="dr-h"><div class="grow"><h3>新建</h3></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div><div class="dr-b">${tabs}${body}</div><div class="dr-f"><span class="sp"></span>${foot}</div>`;
}
function parseIssue(v){v=v.trim();let m=/([a-z-]+)?#(\d+)/i.exec(v)||/\/([a-z-]+)\/-\/issues\/(\d+)/.exec(v);if(!m)return null;return {repo:m[1]||"h5player",num:+m[2]}}
function previewIssue(){
  const p=parseIssue(NF.iss); NF.prev=null; drawNew();
  clearTimeout(NF.tm); if(!p){if(NF.iss.trim()){NF.prev={none:true};drawNew()}return}
  NF.tm=setTimeout(()=>{const key=p.repo+"-"+p.num, ref=p.repo==="h5player"?"#"+p.num:p.repo+"#"+p.num;const g=GITLAB_ISSUES[key];
    NF.prev=T(key)?{ref,task:key}:g?Object.assign({ref,key},g):{none:true};drawNew();const i=$("#nf-iss");if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length)}},500);
}
function genTask(){
  const p=NF.prev; if(!p||p.none||p.task)return; const pr=parseIssue(NF.iss);
  const t=hydrate({key:p.key,repo:pr.repo,num:pr.num,type:p.type||"bug",title:p.title,mr:null,commit:null,now:"等智能体领取",ago:"刚刚",cost:0,dur:"0 分",tok:"0 token",asked:0,rounds:"没有审核",rel:null,relTxt:"未定",x:null,rules:[],model:"—",checks:[],files:null,comments:[],
    tl:[N("11-16 14:20","stage",`你「做 ${p.ref}」`,"新建 · 做一条已有 issue")],src:"GitLab issue "+p.ref,links:"—"});
  closeDrawer();
  withUndo(`已生成任务 ${p.ref}`,()=>{S.tasks.push(t)},{copy:`做 ${p.ref}`});
  NF.iss="";NF.prev=null;
}
function createLead(){
  const f=NF.f; if(!(f.q||"").trim()){NF.err=true;drawNew();$("#nf-q")?.focus();return}
  const id="L-"+S.nextLead;
  closeDrawer();
  withUndo(`已记线索 ${id}`,()=>{S.leads.push({id,src:f.src,type:f.type,q:"「"+f.q.trim()+"」",at:"11-16 14:20",by:"你",st:f.decided?"wait":"wait",decided:f.decided});S.nextLead++},{copy:f.decided?`做 ${id}`:`在 GIX 上给线索 ${id} 立项`});
  LHL=id; NF.f={type:"req",src:"对话"}; go("#/tasks/leads");
}

/* ════════════ 设置 ════════════ */
function renderSettings(){
  const sec=CUR.parts[1]||"conn";
  const nav=[["conn","连接"],["server","服务端"],["evidence","证据保存"],["notify","通知"],["look","外观"],["demo","演示"]];
  let body="";
  if(sec==="conn")body=`<div class="card">${[["gitlab","GitLab","gitlab.iptco.me · 读 issue、合入请求、流水线；把门的状态写到合入请求上"],["remote","Remote","真机平台 · 按作业号取原始报告"],["ci","CI","GitLab 流水线 · 自动测试结果"]].map(([k,n,d])=>`<div class="conn"><i class="dot ${S.conn[k]?"":"bad"}"></i><div><div class="nm">${n}</div><div class="sm muted">${d}</div></div><span class="${S.conn[k]?"okt":"badt"} sm">${S.conn[k]?"已连接":"断开"}</span>${S.conn[k]?"":`<div class="fix">怎么修：检查令牌是否过期，然后点「重试」</div>`}</div>`).join("")}</div><p class="xs faint" style="margin-top:12px">Meet、群聊机器人：二期。</p>`;
  if(sec==="server")body=`<div class="card pad"><h3>服务端</h3><div class="seg" style="margin:8px 0"><button class="${S.serverMode==="local"?"on":""}" data-act="server" data-v="local">本机开发</button><button class="${S.serverMode==="intranet"?"on":""}" data-act="server" data-v="intranet">内网</button></div><p class="sm muted">现阶段在本机（127.0.0.1:7312）；门的状态由 GIX 写到合入请求上，CI 里的门照着读。上内网放到二期。</p></div>`;
  if(sec==="evidence")body=`<div class="card pad"><h3>证据保存</h3><p class="sm">判定结论常驻；录屏、日志 14 天后归档，需要时在证据抽屉里取回。</p></div>`;
  if(sec==="notify")body=`<div class="card">${[["ask","等你的新事：发问"],["review","等你的新事：合入审阅"],["intake","等你的新事：立项"],["policy","等你的新事：审批与绕过"],["remind30","智能体停着等你超过 30 分钟再提醒一次"]].map(([k,l])=>`<div class="conn"><span></span><div class="nm">${l}</div><button class="sw ${S.notify[k]?"on":""}" data-act="notify" data-k="${k}" aria-label="${l}"></button></div>`).join("")}<div class="conn"><span></span><div class="nm">提醒（需要留意）每天上限 ${S.notify.cap} 条，每天 9:30 合并成一条</div><span></span></div></div><p class="xs faint" style="margin-top:12px">群聊机器人通知、手机提醒放到二期。</p>`;
  if(sec==="look")body=`<div class="card pad"><h3>外观</h3><div class="seg" style="margin-top:8px">${[["system","跟随系统"],["light","浅色"],["dark","深色"]].map(([k,l])=>`<button class="${themePref===k?"on":""}" data-act="theme" data-v="${k}">${l}</button>`).join("")}</div></div>`;
  if(sec==="demo")body=`<div class="card">${[["reset","重置示例数据","回到「现在 = 11-16 14:20」的样子"],["sim-offline","模拟断线",S.offline?"现在是断线状态，再点恢复":"所有提交按钮禁用；复制类按钮、「去 GitLab 合入」仍可用"],["sim-commit","模拟新提交（作用于 #505，看 S10）","#505 合入请求来了新提交 b19c → 重新判定 4 秒 → 回到可以合"],["sim-merge","模拟合入完成",`作用于最近一次点了「去 GitLab 合入」的任务${S.lastGitlab?"（"+T(S.lastGitlab).ref+"）":"（还没点过，默认 #505）"}`],["drill","打开演练","一条 issue 走到合入，五步"]].map(([k,l,d])=>`<div class="conn"><span></span><div><div class="nm">${l}</div><div class="sm muted">${d}</div></div><button class="btn sm" data-act="${k}">${k==="sim-offline"&&S.offline?"恢复":"执行"}</button></div>`).join("")}</div>`;
  return `<div class="page"><div class="setg"><nav class="setnav">${nav.map(([k,l])=>`<a class="${sec===k?"on":""}" href="#/settings/${k}">${l}</a>`).join("")}<p class="about xs faint">GIX · 智能体放手做，人凭证据放心合</p></nav><div class="setb"><h1 style="font-size:20px;margin-bottom:16px">${nav.find(n=>n[0]===sec)[1]}</h1>${body}</div></div></div>`;
}
function setOffline(v){S.offline=v;render()}

/* ════════════ 合入、要改、重新判定 ════════════ */
function clickGitlab(t){
  const g=gate(t); if(g.k!=="green")return;
  S.lastGitlab=t.key;
  if(DRILL.on&&t.key==="h5player-520"){toast("真实环境会打开 GitLab 合入请求 !311；这里模拟你点了合入",{line2:"2 秒后 GIX 同步到「已合入」"});setTimeout(()=>doMerge(t.key,true),2000);return}
  toast(`已在新标签页打开 GitLab 合入请求 ${t.mr}`,{line2:"在 GitLab 点合入后，GIX 同步状态（原型：可模拟）",action:{label:"模拟合入完成",fn:()=>doMerge(t.key)}});
}
function doMerge(key,silent){
  const t=T(key); if(!t||t.merged)return;
  t.merged={at:"11-16 14:2"+(silent?"6":"2"),by:"你"}; if(!postChecks(t).length)t.done=true;
  t.now=t.done?"合入后验收通过":"合入后验收中"; t.ago="刚刚";
  t.tl.push(N("11-16 14:2"+(silent?"6":"2"),"merge",`你在 GitLab 合入 ${t.mr}`,"GIX 已同步"));
  S.handled.unshift({lab:"合入审阅",text:`${t.ref} ${t.title} → 已合入`,at:"刚刚"});
  render(); toast(`${t.ref} 已合入（从 GitLab 同步）`);
}
function submitChange(key){
  const t=T(key), txt=(UI.chgText[key]||"").trim();
  if(!txt){UI.chgErr[key]=true;render();setTimeout(()=>$("#chg-"+key)?.focus(),20);return}
  const snapUI={o:UI.chg[key],t:UI.chgText[key]};
  const ok=withUndo("已记下你的意见",()=>{t.comments.push({t:txt,who:"你",c:"没结论"});t.tl.push(N("11-16 14:20","you","你：要改",`「${txt}」`));UI.chg[key]=false;UI.chgText[key]="";UI.chgErr[key]=false},{copy:`继续做 ${t.ref}：${txt}`,onUndo:()=>{UI.chg[key]=snapUI.o;UI.chgText[key]=snapUI.t}});
}
function simCommit(){
  const t=T("h5player-505");
  if(gate(t).k!=="green"){toast("#505 现在门不是绿的；先在「演示」里重置示例数据",{bad:true});return}
  S.recheck={key:t.key,commit:"b19c"}; go("#/tasks/h5player-505"); render();
  toast("#505 来了新提交 b19c（智能体改了一行注释），正在重新判定");
  setTimeout(()=>{if(!S.recheck)return;t.commit="b19c";S.recheck=null;t.tl.push(N("11-16 14:21","gate","新提交 b19c · 重新判定 · 可以合","测试没变、被测代码没变，证据复用"));render();toast("重新判定完：测试与真机证据按「测试没变」复用 · 可以合")},4000);
}

/* ════════════ 演练（Z16，五步） ════════════ */
const DRILL_ASK={mode:"stop",waited:1,q:"复现到了：只在 Safari 17 隐私窗口下丢音量，用哪种修法？",recIdx:0,
  bg:"在 Safari 17.4 隐私窗口里调了音量再刷新，6 次都变回默认；普通窗口 6 次都正常。隐私窗口不让播放器把音量存进本机，所以刷新后读不到。",
  why:"两种修法用户感受不同，要你定。",repro:[["Safari 17.4 · 普通窗口",6,"都记住了"],["Safari 17.4 · 隐私窗口",6,"6 次都丢"]],
  opts:[{t:"改用会话存储兜底",after:"存不进本机时改存到当前窗口；同一窗口刷新能记住，关掉窗口后照旧不记",rec:1},{t:"提示用户",after:"隐私窗口下弹一句「隐私模式下记不住音量」，不改存法"}],ph:"可选"};
const DRILL={on:false,step:0,min:false,after:[],before:null,ret:null,anim:null};
const DSTEP=[null,
 {t:"派活：做 #520",what:"GitLab 上有 issue #520。你在「新建 · 做一条已有 issue」里贴上 #520，生成任务，复制指令交给智能体。",who:"人",gix:"按 issue 生成任务，给出「做 #520」指令；已有 issue 不出立项卡",data:[["GitLab","issue 原文"],["GIX","任务与 issue 的对应"]],todo:'<button class="btn sm" data-act="drill-copy">复制「做 #520」</button>'},
 {t:"智能体领取，拿到任务包",what:"任务包里有：issue 原文 · 必须验什么（规则要求；方案定了影响范围后再匹配）· 真机怎么用（Remote 指南摘要）· 能用的自动测试。",who:"智能体",gix:"汇总任务包与能力目录，记领取（防两个智能体撞车）",data:[["GIX","任务包、领取记录"],["Remote","指南正文"]]},
 {t:"报阶段「复现中」→ 发问（停着等）",what:"智能体在隐私窗口复现到了，发问「用哪种修法」并停下。原型跳到等你，高亮这张卡；你回答后留在 #520。",who:"智能体 → 人",gix:"把发问摆成好答的卡，记下问答原话",data:[["GIX","过程记录（阶段、问答原话）"]],todo:"去等你回答这张卡后继续"},
 {t:"方案 + 图解、合入请求、测试与真机",what:"按你选的修法 A（会话存储兜底）写方案；图解核对通过；建合入请求 !311；CI 跑自动测试、本机冒烟；Remote 跑 iPhone 真机。审阅页上检查项逐条变绿。",who:"智能体 · CI · Remote",gix:"核对图解；按作业号去取报告；逐条判定；把门的状态写到合入请求上",data:[["GitLab","代码、合入请求、自动测试"],["Remote","真机原始报告"],["GIX","图解、证据副本、会话摘要"]]},
 {t:"门变绿 → 合入审阅 → 去 GitLab 合入",what:"等你出现「合入审阅 · #520」。你看审阅页，点「去 GitLab 合入 ↗」；原型不跳外链，2 秒后状态变「已合入」。",who:"人",gix:"整理审阅页；合入后同步状态、开始合入后验收",data:[["GitLab","合入记录"],["GIX","过程（合入节点）"]],todo:"点审阅页上的「去 GitLab 合入 ↗」"},
];
function drillEnter(){
  if(DRILL.on){DRILL.min=false;drawDrill();return}
  closeDrawer();closePalette();
  DRILL.on=true;DRILL.min=false;DRILL.before=clone(S);DRILL.ret=location.hash;DRILL.after=[];
  S.tasks=S.tasks.filter(t=>t.key!=="h5player-520");
  drillApply(1);
}
function drillExit(){clearInterval(DRILL.anim);DRILL.on=false;S=DRILL.before;DRILL.before=null;closeDrawer();const r=DRILL.ret||"#/waiting";DRILL.ret=null;go(r);render();toast("已退出演练，示例数据已恢复")}
function t520(){return T("h5player-520")}
function drillApply(n){
  clearInterval(DRILL.anim);
  DRILL.step=n;
  if(n===1){closeDrawer();NF.tab="issue";NF.iss="#520";openNew("issue");previewIssue();go("#/tasks",true)}
  if(n===2){closeDrawer();if(!t520())S.tasks.push(hydrate({key:"h5player-520",repo:"h5player",num:520,type:"bug",title:"Safari 17 下音量记忆失效",mr:null,commit:null,now:"领取 · 拿到任务包",ago:"刚刚",cost:0.2,dur:"2 分",tok:"约 0.4 万 token",asked:0,rounds:"没有审核",rel:null,relTxt:"未定",x:null,rules:[],model:"Claude Code · GLM",checks:[],files:null,comments:[],
      tl:[N("11-16 13:40","stage","你「做 #520」","新建 · 做一条已有 issue"),N("13:42","stage","领取","Claude Code · GLM · 拿到任务包")],src:"GitLab issue #520",links:"—"}));
    delete S.answers["520"];S.asks["520"].waited=0;S.asks["520"].hidden=true;go("#/tasks/h5player-520")}
  if(n===3){const t=t520();Object.assign(S.asks["520"],DRILL_ASK);S.asks["520"].hidden=false;Object.assign(t,{cost:0.9,dur:"25 分",tok:"约 2 万 token"});t.now="复现中";t.ago="刚刚";t.asked=1;if(!t.tl.some(x=>x.k==="ask"))t.tl.push(N("13:52","stage","复现中","普通窗口 6 次都正常，换隐私窗口试"),N("13:58","ask","发问 · 停着等你","",{q:DRILL_ASK.q,ask:"520"}));t.now="复现到了，等你选修法";go("#/waiting/ask-520")}
  if(n===4){const t=t520();Object.assign(t,{mr:"!311",commit:"d41e",now:"按修法 A 改好，跑测试与真机",ago:"刚刚",cost:3.8,dur:"1 小时 05 分",tok:"约 9 万 token",rules:["src/ui/**"],files:[["src/ui/volume/store.ts",24,6],["test/ui/volume.test.ts",30,0]],scope:["src/ui/volume/store.ts"],
      x:{size:"一屏版",version:"v1",words:96,limit:150,audit:true,summary:"Safari 17 隐私窗口存不进本机时，改用会话存储兜底：同一窗口里刷新，音量也能记住。"},
      checks:[C("C1","rule","miss",null,"CI 流水线 #48270",{name:"音量写入后重开页面读回",kind:"自动测试",why:"CI 在跑"}),C("C4","rule","post","hum","合入后由人勾选",{name:"音量滑块在深浅色下的样子",kind:"人工看"}),
              C("C2","self","miss",null,"本机冒烟封存报告 smoke-0423",{name:"Safari 17 隐私窗口刷新后音量保持",kind:"本机冒烟",why:"本机冒烟在跑"}),C("C3","self","miss",null,"Remote 作业 77171",{name:"iPhone Safari 隐私窗口刷新后音量保持 ×5",kind:"iPhone 真机",why:"Remote 作业 77171 在跑"})]});
    if(!t.tl.some(x=>x.title.startsWith("建合入请求")))t.tl.push(N("14:05","stage","方案 v1 + 一屏版图解","按你选的修法 A：会话存储兜底 · 核对通过 · 当前版"),N("14:08","stage","建合入请求 !311",""));
    go("#/tasks/h5player-520#checks");
    const order=["C1","C2","C3"];let i=0;
    DRILL.anim=setInterval(()=>{const c=t.checks.find(k=>k.id===order[i]);if(c){c.st="ok";c.tier=c.kind==="自动测试"?"ind":"seal";if(c.kind==="iPhone 真机")c.n="5/5";c.res=c.name+"：通过";UI.hlRow=t.key+c.id}i++;
      if(i>=order.length){clearInterval(DRILL.anim);t.tl.push(N("14:12","gate","门变绿","检查项 3/3 通过 · 图解核对通过 · 进等你"));t.now="门变绿，等你看";UI.hlRow=null}
      render();DRILL.after[4]=clone(S)},800);
  }
  if(n===5){const t=t520();Object.assign(t,{cost:4.6,dur:"1 小时 20 分",tok:"约 11 万 token"});t.checks.forEach(c=>{if(c.st==="miss"){c.st="ok";c.tier="ind"}});if(!t.tl.some(x=>x.k==="gate"))t.tl.push(N("14:12","gate","门变绿","检查项 3/3 通过 · 图解核对通过 · 进等你"));t.waited=1;go("#/tasks/h5player-520?from=waiting")}
  DRILL.after[n]=clone(S);
  render();
}
function drillNext(){if(DRILL.step===3&&!S.answers["520"])return;if(DRILL.step>=5){DRILL.step=6;drawDrill();return}drillApply(DRILL.step+1)}
function drillPrev(){if(DRILL.step<=1)return;clearInterval(DRILL.anim);const n=DRILL.step-1;S=clone(DRILL.after[n]);DRILL.step=n;const hrefs=[null,"#/tasks","#/tasks/h5player-520","#/waiting/ask-520","#/tasks/h5player-520#checks","#/tasks/h5player-520?from=waiting"];closeDrawer();if(n===1)openNew("issue");go(hrefs[n]);render()}
function drillAfter(){if(DRILL.on)drawDrill()}
function drawDrill(){
  const el=$("#drill"), bar=$("#drillbar");
  document.body.classList.toggle("drilling",DRILL.on);
  if(!DRILL.on){el.innerHTML="";el.className="drill";bar.className="drillbar";return}
  bar.className="drillbar on";bar.innerHTML=`演练中 · 数据是演示用的 · <button class="tlink" data-act="drill-exit">退出演练</button>`;
  if(DRILL.min){el.className="drill on min";el.innerHTML=`<button class="pill" data-act="drill-max">演练 ${Math.min(DRILL.step,5)} / 5</button>`;return}
  el.className="drill on"+(CUR.page==="waiting"&&CUR.parts[1]?" shift":"");
  if(DRILL.step>5){el.innerHTML=`<div class="dp-h"><b>演练完成</b><button class="tlink sp" data-act="drill-min">收起 ▾</button></div><p class="sm">#520 从 issue 走到了合入：人只在第 1 步派活、第 3 步回答、第 5 步看审阅页并去 GitLab 合入；中间智能体放手做，GIX 记下全过程、凭证据判门。</p><div class="dp-f"><button class="btn sm" data-act="drill-restart">再走一遍</button><span class="sp"></span><button class="btn sm primary" data-act="drill-exit">退出演练</button></div>`;return}
  const s=DSTEP[DRILL.step], blocked=DRILL.step===3&&!S.answers["520"];
  const pkg=DRILL.step===2?`<div class="pkg"><b>任务包</b><p>issue 原文：「Safari 17 下调了音量，刷新后变回默认」</p><p>必须验什么：规则要求（方案定了影响范围后再匹配）</p><p>真机怎么用：Remote 指南摘要（选 iPhone · Safari 17）</p><p>能用的自动测试：test/ui/**</p></div>`:"";
  el.innerHTML=`<div class="dp-h"><b>演练 · 第 ${DRILL.step} 步 / 5</b><button class="tlink sp" data-act="drill-min">收起 ▾</button></div>
    <div class="dots">${[1,2,3,4,5].map(i=>`<i class="${i<=DRILL.step?"on":""}"></i>`).join("")}</div>
    <h4>${esc(s.t)}</h4><p class="sm">${esc(s.what)}</p>${pkg}
    <dl class="three"><dt>谁在做</dt><dd>${esc(s.who)}</dd><dt>GIX 起什么作用</dt><dd>${esc(s.gix)}</dd><dt>数据存在哪</dt><dd>${s.data.map(([k,v])=>`<span class="dtag ${k}">${k}</span> ${esc(v)}`).join("<br>")}<small class="dnote">存放位置待定（会议未决问题 Q1），原型按方案页第 16 版：先存 GIX</small></dd></dl>
    ${s.todo?`<div class="todo ${blocked?"hum":""}">${s.todo.startsWith("<")?s.todo:esc(s.todo)}</div>`:""}
    <div class="dp-f"><button class="btn sm ghost" data-act="drill-prev" ${DRILL.step===1?"disabled":""}>上一步</button><button class="btn sm ghost" data-act="drill-restart">重来</button><button class="btn sm ghost" data-act="drill-exit">退出演练</button><span class="sp"></span><button class="btn sm primary" data-act="drill-next" ${blocked?'disabled title="去等你回答这张卡后继续"':""}>${DRILL.step===5?"完成":"下一步"}</button></div>`;
}

/* ════════════ 事件 ════════════ */
document.addEventListener("click",e=>{
  if(!e.target.closest("#morepop")&&!e.target.closest("[data-act=more]"))$("#morepop").classList.remove("on");
  if(QOPEN&&!e.target.closest(".queue")){QOPEN=false;render()}
  const el=e.target.closest("[data-act]");
  if(!el){const h=e.target.closest("[data-href]");if(h&&!e.target.closest("a,button,input,select,textarea,label")){go(h.dataset.href)}return}
  const a=el.dataset.act, d=el.dataset;
  if(el.tagName==="A"&&!["ext","drill","code","close-drawer-go","new","more"].includes(a)&&el.getAttribute("href")&&el.getAttribute("href")!=="#")return;
  if(el.tagName==="A"||el.tagName==="BUTTON")e.preventDefault();
  if(el.hasAttribute("disabled"))return;
  const t=d.key?T(d.key):null;
  if(typeof liveAct==="function"&&liveAct(a,d,el,e,t))return;   /* 真实界面：接服务端的分支（11-live.js） */
  switch(a){
    case "ext":toast(`原型：真实环境会新标签页打开 ${d.what}`);break;
    case "palette":openPalette();break;
    case "close-palette":closePalette();break;
    case "pal-go":palGo(+d.i);break;
    case "toggle-theme":setTheme(effTheme()==="dark"?"light":"dark");break;
    case "theme":setTheme(d.v);break;
    case "new":openNew();break;
    case "more":$("#morepop").classList.toggle("on");break;
    case "close-drawer":closeDrawer();if(CUR.qs.get("ev")||CUR.qs.get("code")){setQ("ev",null);setQ("code",null)}break;
    case "close-drawer-go":closeDrawer();go(d.href);break;
    case "dr-back":drBack();break;
    case "modal-cancel":closeModal();break;
    case "modal-ok":modalOk();break;
    case "reconnect":setOffline(false);toast("已恢复连接");break;
    /* 审阅页 */
    case "gitlab":clickGitlab(t);break;
    case "chg-open":if(isMobile()){UI.chg[d.key]=true;render();$("#concl")?.scrollIntoView();}else{UI.chg[d.key]=true;render()}setTimeout(()=>$("#chg-"+d.key)?.focus(),30);break;
    case "chg-cancel":UI.chg[d.key]=false;UI.chgErr[d.key]=false;UI.rej[d.key]=null;UI.rejErr[d.key]=false;render();break;
    /* S7 打回理由、追问；S6 任务模型展开、检查项 / 要你判断折叠 */
    case "rej-reason":UI.rej[d.key]=d.v;UI.rejErr[d.key]=false;render();setTimeout(()=>$("#chg-"+d.key)?.focus(),20);break;
    case "q-open":QUI.open=d.key+"|"+d.anchor;QUI.text="";QUI.err=false;render();setTimeout(()=>$("#qta")?.focus(),30);break;
    case "q-cancel":QUI.open=null;QUI.err=false;render();break;
    case "q-submit":submitQ(d.key,d.anchor);break;
    case "intent-toggle":{const i=t&&t.intent;UI.intentOpen[d.key]=!(UI.intentOpen[d.key]??(!!i&&i.readiness==="needs_alignment"&&gate(t).k==="none"));render();break}
    case "ck-all":UI.ckAll[d.key]=!UI.ckAll[d.key];render();break;
    case "j-all":UI.jAll[d.key]=!UI.jAll[d.key];render();break;
    case "chg-submit":submitChange(d.key);break;
    case "dunno":{const txt=`看 GIX 审阅页 http://127.0.0.1:7312/#/tasks/${t.key}：`;copyText(txt);t.tl.push(N("11-16 14:20","copy","你复制了追问","",{}));render();toast("已复制追问，去智能体里说一句",{sub:txt+"（在这里写你的问题）"});break}
    case "nudge":copyCmd(nudgeText(t));break;
    case "ev":openEv(t,d.id);break;
    case "ev-changed":openEv(t,d.id,true);break;
    case "code":openCode(t||(CUR.parts[1]&&T(CUR.parts[1]))||null,d.ref.replace(/^code:/,""));break;
    case "to-file":UI.rvOpen["files-"+t.key]=true;UI.hlFile=d.path;render();setTimeout(()=>{$(`tr[data-path="${CSS.escape(d.path)}"]`)?.scrollIntoView({block:"center"});setTimeout(()=>{UI.hlFile=null},1600)},40);break;
    case "to-process":UI.rvOpen["proc-"+t.key]=true;render();setTimeout(()=>$("#process")?.scrollIntoView({block:"start"}),40);break;
    case "scroll":{const id=d.to==="explain"?"explain":d.to;if(id.startsWith("cmt-"))UI.cmtAll[CUR.parts[1]]=true;render();setTimeout(()=>{const x=document.getElementById(id);if(x){x.scrollIntoView({block:"center"});x.classList.add("flash");setTimeout(()=>x.classList.remove("flash"),1600)}},40);break}
    case "show-failed":UI.showFailed[d.key]=true;render();break;
    case "cmt-all":UI.cmtAll[d.key]=true;render();break;
    case "node-cm":UI.rvOpen[d.k]=!UI.rvOpen[d.k];render();break;
    case "old-open":UI.oldOpen[d.key]=!UI.oldOpen[d.key];render();break;
    case "proc-qa":UI.procQA[d.key]=!UI.procQA[d.key];render();break;
    /* 等你 */
    case "wf":WF.f=d.f;setQ("f",d.f==="all"?null:d.f);{const q=$("#queue");if(q&&!q.closest(".rail:not(.ovl)"))q.innerHTML=queueHTML(CUR.parts[1]||(CUR.parts[0]==="tasks"?"rv-"+CUR.parts[1]:null))}break;
    case "qopen":QOPEN=true;render();break;
    case "opt":{const st=AN[d.id]||(AN[d.id]={});st.o=+d.o;st.hint=null;render();break}
    case "ask-submit":answerAsk(d.id);break;
    case "ask-agree":answerAsk(d.id,true);break;
    case "sheet":UI.sheet=!UI.sheet;render();break;
    case "in-do":{const st=AN[d.id]||(AN[d.id]={});st.d=d.v;st.hint=null;st.err=false;render();break}
    case "in-q":{const st=AN[d.id]||(AN[d.id]={});st.qa=Object.assign({},st.qa,{[d.q]:d.v});st.hint=null;render();break}
    case "in-scope":{const st=AN[d.id]||(AN[d.id]={});st.s=+d.v;render();break}
    case "in-submit":submitIntake(d.id);break;
    case "sm-do":{const st=AN[d.id]||(AN[d.id]={});st.d=d.v;st.hint=null;st.err=false;render();break}
    case "sm-submit":submitSelfMade(d.id);break;
    case "ap-do":{const st=AN[d.id]||(AN[d.id]={});st.d=d.v;st.hint=null;st.err=false;render();break}
    case "ap-submit":submitApproval(d.id);break;
    case "by-do":{const st=AN[d.id]||(AN[d.id]={});st.d=d.v;st.hint=null;st.err=false;render();break}
    case "by-submit":submitBypass(d.id);break;
    /* 线索 */
    case "lead-open":if(e.target.closest("input,button,select,a"))break;go(`#/tasks/leads${CUR.parts[2]===d.id?"":"/"+d.id}`,true);break;
    case "lead-withdraw":LFORM={id:d.id,k:"withdraw"};render();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);break;
    case "lead-dup":LFORM={id:d.id,k:"dup"};render();break;
    case "lf-cancel":LFORM=null;render();break;
    case "lf-ok":{const f=LFORM,l=L(f.id);
      if(f.k==="withdraw"){if(!(f.text||"").trim()){f.err=true;render();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);break}const why=f.text.trim();LFORM=null;withUndo(`已撤回 ${l.id}`,()=>{l.st="gone";l.why=why})}
      else{if(!f.to){f.err=true;render();break}const o=L(f.to);LFORM=null;withUndo(`已把 ${l.id} 标为 ${o.id} 的重复`,()=>{l.mark="重复 "+o.id;l.st=o.st;l.to=o.to})}
      break}
    case "copy-lx":copyCmd(`在 GIX 上给线索 ${[...LSEL].join("、")} 立项`,"已复制立项指令，去智能体里说一句");break;
    case "lead-clear":LSEL.clear();render();break;
    /* 规则 */
    case "rule-edit":openRuleEdit(d.id);break;
    case "scen":openScen(d.id);break;
    case "purpose-fold":store.set("gix-rules-purpose",store.get("gix-rules-purpose")==="closed"?"open":"closed");render();break;
    case "rf-save":closeDrawer();withUndo("规则已保存 · 之后的判定按新规则算",()=>{const r=S.rules.find(x=>x.id===RF.id);r.path=RF.path;r.src="手写 · 你改过";});break;
    case "term-add":toast("原型：在表尾加一行，填词和「改用」");break;
    /* 发版 */
    case "move-out":{const r=S.rel[d.ver],tk=T(d.key);withUndo(`已把 ${tk.ref} 移出 ${d.ver}`,()=>{r.moved.push(d.key);tk.rel=null;tk.relTxt="移出 "+d.ver})}break;
    case "mark-ok":openModal({title:`把 ${d.ver} 标记为可发？`,body:"<p>标记后发版群会收到通知，撤回不了。</p>",ok:"标记可发",onOk:()=>{S.rel[d.ver].marked=true;render();toast(`${d.ver} 已标记可发`)}});break;
    case "copy-vchk":copyCmd(`在 5.2.8 候选包 rc2 上补跑回归场景 ${d.name}`,"已复制补跑指令，去智能体里说一句");break;
    /* 设置 */
    case "notify":S.notify[d.k]=!S.notify[d.k];render();toast("通知设置已保存");break;
    case "server":if(d.v===S.serverMode)break;openModal({title:d.v==="intranet"?"切到内网服务端？":"切回本机开发服务端？",body:`<p>切换后 GIX 会重新连接并同步一次；内网服务端是二期的事，原型里只演示切换。</p>`,ok:"切换",onOk:()=>{S.serverMode=d.v;render();toast("服务端已切换")}});break;
    case "reset":{S=seed();for(const k in UI)if(typeof UI[k]==="object"&&UI[k])Object.keys(UI[k]).forEach(x=>delete UI[k][x]);for(const k in AN)delete AN[k];LSEL.clear();LFORM=null;TQ="";LQ="";DRILL.on=false;go("#/waiting",true);render();toast("示例数据已重置");break}
    case "sim-offline":setOffline(!S.offline);if(S.offline)toast("已模拟断线：提交按钮全部禁用",{bad:true});break;
    case "sim-commit":simCommit();break;
    case "sim-merge":doMerge(S.lastGitlab||"h5player-505");break;
    /* 演练 */
    case "drill":drillEnter();break;
    case "drill-next":drillNext();break;
    case "drill-prev":drillPrev();break;
    case "drill-restart":{clearInterval(DRILL.anim);const b=DRILL.before,r=DRILL.ret;S=clone(b);DRILL.on=false;DRILL.before=null;drillEnter();DRILL.before=b;DRILL.ret=r;break}
    case "drill-exit":drillExit();break;
    case "drill-min":DRILL.min=true;drawDrill();break;
    case "drill-max":DRILL.min=false;drawDrill();break;
    case "drill-copy":copyCmd("做 #520");break;
    /* 新建 */
    case "nf-tab":NF.tab=d.v;store.set("gix-new-tab",d.v);drawNew();break;
    case "nf-type":NF.f.type=d.v;drawNew();break;
    case "nf-create":createLead();break;
    case "nf-gen":genTask();break;
  }
});
document.addEventListener("input",e=>{
  const el=e.target,a=el.dataset.act,d=el.dataset;if(!a)return;
  if(a==="q-text"){QUI.text=el.value;if(el.value.trim()&&QUI.err){QUI.err=false;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="chg-text"){UI.chgText[d.key]=el.value;if(el.value.trim()&&UI.chgErr[d.key]){UI.chgErr[d.key]=false;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="ask-note"){(AN[d.id]||(AN[d.id]={})).note=el.value}
  else if(a==="in-why"||a==="ap-why"||a==="by-why"||a==="sm-why"){const st=AN[d.id]||(AN[d.id]={});st.why=el.value;if(el.value.trim()&&st.err){st.err=false;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="by-note"){(AN[d.id]||(AN[d.id]={})).note=el.value}
  else if(a==="lf-text"){LFORM.text=el.value}
  else if(a==="rf-path"){RF.path=el.value}
  else if(a==="nf"){NF.f[d.k]=el.value;if(NF.err&&el.value.trim()){NF.err=null;el.classList.remove("err");el.parentNode.querySelector(".errtxt")?.remove()}}
  else if(a==="nf-iss"){NF.iss=el.value;previewIssue()}
  else if(a==="tsearch"){TQ=el.value;const pos=el.selectionStart;render();const n=$("#tsearch");if(n){n.focus();n.setSelectionRange(pos,pos)}}
  else if(a==="lsearch"){LQ=el.value;const pos=el.selectionStart;render();const n=$("#lsearch");if(n){n.focus();n.setSelectionRange(pos,pos)}}
  else if(el.id==="palInput"){PAL.sel=0;drawPal()}
});
document.addEventListener("change",e=>{
  const el=e.target,a=el.dataset.act,d=el.dataset;if(!a)return;
  if(a==="tfilter"){setQ(d.k,el.value||null);render()}
  else if(a==="lfilter"){setQ(d.k,el.value||null);render()}
  else if(a==="lead-sel"){if(LSEL.has(d.id))LSEL.delete(d.id);else LSEL.add(d.id);render()}
  else if(a==="lf-dup"){LFORM.to=el.value;LFORM.err=false}
  else if(a==="rule-repo"){go(`#/rules?view=${CUR.qs.get("view")||"paths"}&repo=${el.value}`)}
  else if(a==="nf-src"){NF.f.src=el.value}
  else if(a==="nf-decided"){NF.f.decided=el.checked;drawNew()}
  else if(a==="by-link"){(AN[d.id]||(AN[d.id]={})).link=el.value}
});
document.addEventListener("toggle",e=>{const el=e.target;if(el.dataset&&el.dataset.act==="fold")UI.rvOpen[el.dataset.k]=el.open},true);
$("#palInput").addEventListener("input",()=>{PAL.sel=0;drawPal()});

/* ════════════ 键盘（INTERACTION C 节） ════════════ */
document.addEventListener("keydown",e=>{
  const typing=/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName||"");
  const pal=$("#pal").classList.contains("on");
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();pal?closePalette():openPalette();return}
  if(pal){if(e.key==="ArrowDown"){PAL.sel=Math.min(PAL.items.length-1,PAL.sel+1);drawPal();e.preventDefault()}else if(e.key==="ArrowUp"){PAL.sel=Math.max(0,PAL.sel-1);drawPal();e.preventDefault()}else if(e.key==="Enter"){palGo(PAL.sel);e.preventDefault()}else if(e.key==="Escape")closePalette();return}
  if(e.key==="Escape"){if(MD){closeModal();return}if(DR.mode){closeDrawer();setQ("ev",null);setQ("code",null);return}if(CUR.page==="explain"){go("#/tasks/"+CUR.parts[1]+"#explain");return}if(QOPEN){QOPEN=false;render();return}if(UI.sheet){UI.sheet=false;render()}return}
  if((e.metaKey||e.ctrlKey)&&e.key==="Enter"){
    if(DR.mode==="new"){NF.tab==="lead"?createLead():genTask();e.preventDefault();return}
    const id=CUR.page==="waiting"&&CUR.parts[1];if(!id)return;e.preventDefault();
    if(id.startsWith("ask-"))answerAsk(id);else if(id.startsWith("in-"))submitIntake(id);else if(id.startsWith("by-"))submitBypass(id);else if(id.startsWith("sm-"))submitSelfMade(id);else submitApproval(id);return;
  }
  if(typing||e.metaKey||e.ctrlKey||e.altKey)return;
  const k=e.key.toLowerCase();
  if(k==="n"){openNew();e.preventDefault();return}
  if((k==="j"||k==="k")&&(CUR.page==="waiting"||CUR.qs.get("from")==="waiting")){const q=queue().filter(x=>WF.f==="all"||x.f===WF.f);const cur=CUR.page==="waiting"?CUR.parts[1]:"rv-"+CUR.parts[1];let i=q.findIndex(x=>x.id===cur);i=Math.max(0,Math.min(q.length-1,i+(k==="j"?1:-1)));if(q[i])go(q[i].href);return}
  if((k==="j"||k==="k")&&CUR.page==="tasks"){const rows=$$(".ck,.tbl.tasks tr.click,.ldt tr.click");if(!rows.length)return;let i=rows.indexOf(document.activeElement);i=Math.max(0,Math.min(rows.length-1,i+(k==="j"?1:-1)));rows[i].focus();return}
  if(/^[1-3]$/.test(k)&&CUR.page==="waiting"&&CUR.parts[1]){const b=$$(".ac-side .opt")[+k-1];b?.click();return}
  if(k==="f"&&CUR.page==="tasks"&&CUR.parts[1]){const t=T(CUR.parts[1]);if(t&&t.x&&t.x.size==="大版")go("#/explain/"+t.key);return}
  if(k==="e"&&CUR.page==="tasks"&&CUR.parts[1]){const key=CUR.parts[1],o=!(UI.rvOpen["files-"+key]&&UI.rvOpen["proc-"+key]);UI.rvOpen["files-"+key]=o;UI.rvOpen["proc-"+key]=o;render();return}
  if(k==="x"&&CUR.page==="tasks"&&CUR.parts[1]==="leads"){const r=document.activeElement.closest?.("tr");const c=r&&r.querySelector("input.cbx:not([disabled])");if(c)c.click();return}
  if(e.key==="Enter"){const r=document.activeElement;if(r&&r.dataset&&r.dataset.href){go(r.dataset.href);e.preventDefault()}}
});

/* ════════════ 启动 ════════════ */
applyTheme();
if(!location.hash)history.replaceState(null,"","#/waiting");
const q0=new URLSearchParams(location.hash.split("?")[1]||"");
/* 真实界面：首次 route() 由 11-live.js 读完数据后调；演练只在原型里有 */
void q0;
