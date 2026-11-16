"use strict";
/* ════════════ P4 规则 ════════════ */
const CATS=["iPhone 真机","Android 真机","单测","本机冒烟","人工看"];
function ruleRepo(r){return r.qs.get("repo")||"h5player"}
PAGES.rules=r=>{
  const p=r.parts, view=p[1]==="scenarios"||r.qs.get("view")==="scenarios"?"scenarios":"paths", repo=ruleRepo(r);
  const rules=S.rules.filter(x=>x.repo===repo), sugs=S.suggestions.filter(()=>repo==="h5player");
  const scs=Object.values(S.scen);
  const fold=store.get("gix-rules-purpose")==="closed";
  const purpose=`<div class="card pad16 purpose" style="margin-bottom:16px"><div class="row" style="align-items:flex-start"><h2 class="grow">改到哪里，至少要怎么证明，人要看几张卡。每个任务开工和合入时都对照这里。</h2><button class="btn sm ghost" data-act="purpose-fold" aria-expanded="${!fold}">${fold?"展开 ▾":"收起 ▴"}</button></div>
    ${fold?"":`<div class="icons"><span><i>▣</i>守下限：漏写检查项时提醒，合入门拦下</span><span><i>⑂</i>没有任务卡的合入也知道该验什么</span><span><i>◆</i>决定人看几张卡（档位）</span><span><i>↺</i>漏网教训落在这里</span><span><i>▤</i>统计按改动类型分组</span></div>`}</div>`;
  const head=`<div class="page-h"><div><h1>规则</h1><p class="concl-line"><b>${rules.length}</b> 条路径规则 · <b>${scs.length}</b> 个回归场景${sugs.length?` · <b>${sugs.length}</b> 条规则变更等你批（在待确认里批）`:""}</p></div></div>${purpose}
  <div class="stk"><div class="seg"><a class="${view==="paths"?"on":""}" href="#/rules?repo=${repo}">路径规则 <span class="n">${rules.length}</span></a><a class="${view==="scenarios"?"on":""}" href="#/rules?view=scenarios&repo=${repo}">回归场景 <span class="n">${scs.length}</span></a></div>
  <select class="sel" data-act="rule-repo" aria-label="仓库">${["h5player","media-platform"].map(x=>`<option ${x===repo?"selected":""}>${x}</option>`).join("")}</select><span class="sp"></span><a class="btn" href="#/rules/new?repo=${repo}">${ICON.plus.replace("<svg",'<svg width="14" height="14"')}新规则</a></div>`;
  let body="";
  if(view==="paths"){
    const sg=sugs.length?`<div class="card pad" style="margin-bottom:16px;border-color:var(--line-2)"><div class="sec-h"><h3>建议 · ${sugs.length} 条待批</h3><small>只读；批准 / 驳回在待确认的审批卡里做</small></div>${sugs.map(sugRow).join("")}<p class="xs faint" style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)">${S.cards.some(c=>c.id==="card-b14-attr")||S.cards.some(c=>c.id==="card-b17-plan")?"B-14、B-17 的规则建议要等它们的归因卡 / 方案卡确认后才生成审批卡，那时也会列在这里。":"建议来自「漏写检查项」归因和无规则可挂的回归场景。"}</p></div>`:"";
    body=sg+`<div class="card"><div class="tw"><table class="tbl" data-sth><thead><tr><th>改到哪里</th><th>必须有</th><th>什么时候验</th><th title="大：立项卡 + 方案卡 + 验证卡 · 中：立项卡 + 方案与验证卡 · 小：立项卡 + 验证卡 · 极小：规则免确认">档位 <span class="faint">ⓘ</span></th><th>来源</th><th class="r">近 30 天命中</th></tr></thead><tbody>
    ${rules.map(x=>`<tr class="click" data-href="#/rules/${x.id}?repo=${repo}"><td><span class="pathc">${esc(x.path)}</span></td><td><div class="tagset">${x.checks.length?x.checks.map(catTag).join(""):'<span class="faint sm">无</span>'}${x.scen.map(s=>scnTag(s)).join("")}</div></td><td class="sm" style="white-space:nowrap">${x.when==="merge"?"合入前":x.when==="accept"?"合入后验收":"—"}</td><td>${lvTag(x.level,LV_CARDS[x.level])}</td><td class="sm muted">${esc(x.src)}</td><td class="r num">${x.hits}</td></tr>`).join("")||`<tr><td colspan="6" class="faint" style="padding:32px;text-align:center">这个仓库还没有规则</td></tr>`}</tbody></table></div></div>
    <p class="xs faint" style="margin-top:12px">也按方案里写的影响范围匹配（例：B-17 改的是 foreground.ts，方案影响后台恢复 → 命中 <span class="mono">src/fhls/background*</span>）；命中多条取并集、档位取最高。没有规则命中的改动默认中档。人手改规则直接生效、留历史；智能体提出的改动走待确认里的审批卡。</p>`;
  } else {
    body=`<div class="card"><div class="tw"><table class="tbl" data-sth><thead><tr><th>场景</th><th>来源缺陷</th><th>平台</th><th>挂在</th><th>最近一次</th></tr></thead><tbody>${scs.map(s=>{const on=S.rules.filter(x=>x.scen.includes(s.id));return `<tr class="click" data-href="#/rules/scenarios/${s.id}"><td>${scnTag(s.id,{pend:!!s.pending})}</td><td><a href="#/tasks/${s.bug}/repro">${esc(s.bug)}</a> <span class="sm muted">${esc(s.bugTitle)}</span></td><td class="sm">${esc(s.platform)}</td><td class="sm">${on.length?on.map(x=>`<span class="pathc">${esc(x.path)}</span>`).join(" "):`<span class="muted">${esc(s.pending||"—")}</span>`}</td><td class="sm">${esc(s.last)} ${s.lastShort&&s.lastShort!=="—"?`<span class="faint">· ${esc(s.lastShort)}</span>`:""}</td></tr>`}).join("")}</tbody></table></div></div>
    ${S.scen["B-17"]?"":`<p class="xs faint" style="margin-top:12px">↺B-17 切后台 20 秒回来：等 B-17 修好、规则变更批准后出现在这里。</p>`}
    <p class="xs faint" style="margin-top:8px">缺陷修好后留下的复现场景；单测 / 本机冒烟在仓库 CI 本来就跑，不在这里记。要改挂载 → 去对应规则的编辑抽屉。</p>`;
  }
  $("#view").innerHTML=`<div class="page">${head}${body}</div>`;
  if(p[1]==="scenarios"&&p[2]){if(DR.mode!=="scen")openScenario(p[2])}
  else if(p[1]&&p[1]!=="scenarios"){if(!(DR.mode==="rule"&&RF))openRule(p[1]==="new"?null:p[1],repo)}
};
function sugRow(sg){
  const s=sg.scen.map(x=>S.scen[x]||SCEN_DEF[x]).filter(Boolean);
  return `<div class="sugg2"><div><div class="row wrap sm"><span class="kt">${sg.from==="attr"?"来自归因 · 漏写检查项":"来自缺陷修复 · 回归场景"}</span><a class="tid" href="#/tasks/${sg.bug}/repro">${esc(sg.bug)}</a>${s.map(x=>`<span class="scn pend">↺ ${esc(x.name)} <small>${esc(x.platform)}</small></span>`).join("")}<span class="faint">→</span><span class="pathc">${esc(sg.path)}</span><span>${sg.was?`由 <span class="mono">${esc(sg.was)}</span> 扩大`:"还没有规则：新建规则并挂上"}</span><span class="st hum">待你批</span></div></div><a class="dl sm" href="#/inbox/${sg.card}">去批 →</a></div>`;
}
/* 编辑抽屉 */
let RF=null;
function openRule(id,repo){
  const r=id?S.rules.find(x=>x.id===id):null;
  if(id&&!r){go("/rules",true);return}
  RF=r?clone(r):{id:null,repo,path:"",checks:[],scen:[],when:"merge",level:"M",src:"手写",hits:0,hist:[]};
  RF.reason=r?.reason||"";
  drawRule();
}
function drawRule(){
  const r=RF;
  const scs=Object.values(S.scen);
  const html=`<div class="dr-h"><div class="grow"><h3>${r.id?"编辑规则":"新规则"}</h3><div class="sub mono">${esc(r.path||"（还没填路径）")} · ${esc(r.repo)}</div></div><button class="iconbtn" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
  <div class="dr-b">
    <div class="field"><label class="f" for="rf-path">改到哪里</label><input id="rf-path" class="inp mono ${RF.err?"err":""}" data-act="rf-path" value="${esc(r.path)}" placeholder="src/player/switch/**">${RF.err?'<div class="errtxt" style="margin-top:4px">写一个路径模式</div>':""}</div>
    <div class="field"><label class="f">必须有 · 类别</label><div class="ckset">${CATS.map(c=>`<label class="${r.checks.includes(c)?"on":""}"><input type="checkbox" data-act="rf-cat" data-v="${c}" ${r.checks.includes(c)?"checked":""}>${c}</label>`).join("")}</div></div>
    <div class="field"><label class="f">必须有 · 具体回归场景</label><div class="scl">${scs.filter(s=>!s.pending).map(s=>`<label><input type="checkbox" data-act="rf-scen" data-v="${s.id}" ${r.scen.includes(s.id)?"checked":""}>↺ ${esc(s.name)} <span class="faint xs">${esc(s.platform)}</span><small>来源 ${esc(s.bug)}</small></label>`).join("")}${scs.filter(s=>s.pending).map(s=>`<label class="pendrow">↺ ${esc(s.name)}：${esc(s.pending)}</label>`).join("")}${S.scen["B-17"]?"":'<label class="pendrow">↺ B-17 切后台 20 秒回来：随 B-17 规则变更审批卡批准后挂上</label>'}</div><p class="tip">单测 / 本机冒烟在仓库 CI 本来就跑，不挂场景。</p></div>
    <div class="field"><label class="f">什么时候验</label><div class="seg">${[["merge","合入前"],["accept","合入后验收"]].map(([k,l])=>`<button class="${r.when===k?"on":""}" data-act="rf-when" data-v="${k}">${l}</button>`).join("")}</div></div>
    <div class="field"><label class="f">档位：人要看几张卡</label><div class="lvpick" role="radiogroup">${LV_ORDER.slice().reverse().map(k=>`<button class="lvo acc ${r.level===k?"on":""}" data-act="rf-level" data-v="${k}" role="radio" aria-checked="${r.level===k}"><span class="lvt"><span class="rd"></span>${LVS[k][0]}</span><small>${({L:"立项 + 方案 + 验证",M:"立项 + 方案与验证",S:"立项 + 验证",XS:"规则免确认"})[k]}</small></button>`).join("")}</div><p class="tip">改档位只影响之后新出的卡，已在队列里的卡不变。</p></div>
    <div class="field"><label class="f" for="rf-reason">理由</label><textarea id="rf-reason" class="ta" data-act="rf-reason" rows="2" placeholder="为什么这样定">${esc(r.reason||"")}</textarea></div>
    ${r.hist.length?`<div class="field"><label class="f">历史</label><div class="bul">${r.hist.map(h=>`<div class="b">${esc(h.text)}<span class="who">${esc(h.when)}</span></div>`).join("")}</div></div>`:""}
  </div>
  <div class="dr-f"><span class="xs faint">人手改直接生效，留历史</span><span class="sp"></span><button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="rf-save" data-primary data-submit>保存 <kbd>⌘↵</kbd></button></div>`;
  const wasOn=$("#drawer").classList.contains("on")&&DR.mode==="rule";
  const sc=$("#drawer .dr-b")?.scrollTop||0, dirty=DR.dirty;
  openDrawer(html,"rule",{onClose:()=>{const repo=RF.repo;RF=null;go(`/rules?repo=${repo}`)}});
  DR.dirty=dirty; if(wasOn)$("#drawer .dr-b").scrollTop=sc; else setTimeout(()=>$("#rf-path")?.focus(),60);
}
function saveRule(){
  if(S.offline)return;
  const r=RF; if(!r.path.trim()){r.err=true;drawRule();return}
  const isNew=!r.id; const repo=r.repo;
  const data=clone(r); delete data.err;
  DR.onClose=null; closeDrawer(true); RF=null;
  withUndo(isNew?`已新建规则 ${data.path}`:"规则已更新",()=>{
    if(isNew){data.id="rule-"+data.path.replace(/[^a-z0-9]+/gi,"-").replace(/^-|-$/g,"");data.hist=[{when:now(),text:`你 · 新建，必须有：${data.checks.join(" + ")||"无"} · ${LVS[data.level][0]}档`}];S.rules.push(data)}
    else{const o=S.rules.find(x=>x.id===data.id);const diff=[];if(o.path!==data.path)diff.push(`路径 → ${data.path}`);if(o.checks.join()!==data.checks.join())diff.push(`必须有 → ${data.checks.join(" + ")||"无"}`);if(o.scen.join()!==data.scen.join())diff.push(`回归场景 → ${data.scen.join("、")||"无"}`);if(o.when!==data.when)diff.push(`什么时候验 → ${data.when==="merge"?"合入前":"合入后验收"}`);if(o.level!==data.level)diff.push(`档位 → ${LVS[data.level][0]}`);
      data.hist=[{when:now(),text:`你 · 修改：${diff.join("；")||"无改动"}${data.reason?`（${data.reason}）`:""}`}].concat(o.hist);Object.assign(o,data)}
  });
  go(`/rules?repo=${repo}`);
}
function openScenario(sid){
  const s=S.scen[sid]; if(!s){go("/rules?view=scenarios",true);return}
  const on=S.rules.filter(x=>x.scen.includes(sid));
  openDrawer(`<div class="dr-h"><div class="grow"><h3>↺ ${esc(s.name)}</h3><div class="sub">回归场景 · 只读</div></div><button class="iconbtn" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
  <div class="dr-b"><dl class="kv"><dt>来源缺陷</dt><dd><a href="#/tasks/${s.bug}/repro">${esc(s.bug)}</a> ${esc(s.bugTitle)}${s.mountedAt?` · <span class="faint">${esc(s.mountedAt)}</span>`:""}</dd><dt>平台</dt><dd>${esc(s.env)}</dd><dt>判据</dt><dd>${esc(s.crit)}</dd><dt>最近一次结果</dt><dd>${esc(s.last)} ${s.lastTier?tierTag(s.lastTier):""} <span class="faint">${esc(s.lastNote||"")}</span></dd><dt>挂在哪些规则上</dt><dd>${on.length?on.map(x=>`<a class="pathc" href="#/rules/${x.id}">${esc(x.path)}</a>`).join(" "):`<span class="muted">${esc(s.pending||"还没挂")}</span>`}</dd>
  <dt>最近 ${s.recent.length} 次</dt><dd><span class="vdots">${s.recent.map(x=>`<i class="${x?"ok":"idle"}" title="${x?"通过":"那次环境异常"}"></i>`).join("")||'<span class="faint sm">还没有</span>'}</span>${s.recent.length?'<span class="xs faint">实心 = 通过；空心 = 那次环境异常</span>':""}</dd></dl>
  <p class="xs faint">要改挂载 → 去对应规则的编辑抽屉。</p></div>`,"scen",{narrow:true,onClose:()=>go("/rules?view=scenarios")});
}

/* ════════════ P5 发版 ════════════ */
const MX_COLS=["单测","本机冒烟","iPhone 真机","Android 真机","人工看","改前红"];
function relTasks(rel){return rel.tasks.filter(id=>!rel.moved[id]&&T(id))}
/* 依赖：还没合入的前置任务（V23） */
function depsOpen(t){return (t.deps||[]).filter(d=>T(d)&&!(T(d).merged||T(d).done))}
function depTxt(t){return (t.deps||[]).filter(d=>T(d)).map(d=>`${d}（${T(d).merged||T(d).done?"已合入":"未合入"}）`).join("、")}
/* 版本级检查（V24） */
function vchkSum(rel){const v=rel.vchecks||[];return {n:v.length,ok:v.filter(x=>x.st==="ok").length,bad:v.filter(x=>x.st!=="ok")}}
function vchkCmd(rel){const b=vchkSum(rel).bad;return `在 ${rel.ver} 候选包 ${rel.vpkg.fp} 上补跑${b.map(x=>x.sid?`回归场景 ↺${x.sid} ${x.name}`:x.name).join("、")}`}
function vchkCard(rel){
  if(rel.status==="规划中")return `<div class="card pad" id="vchk"><div class="sec-h"><h3>版本级检查</h3><small>进入「准备中」、出候选包后，在候选包上跑回归场景全集 + 发版冒烟</small></div><p class="sm faint">还没到。</p></div>`;
  if(!rel.vchecks)return "";
  const s=vchkSum(rel), ro=rel.status!=="准备中";
  return `<div class="card pad" id="vchk"><div class="sec-h"><h3>版本级检查</h3><small>每个任务的证据只证明它自己；多个改动合在一起的影响，在发版候选包上再验一次</small><span class="sp sm">${s.ok===s.n?stTag("ok",null,`${s.ok} / ${s.n} 通过`):`<span class="st ${s.bad.some(x=>x.st==="fail")?"fail":"miss"}">${s.ok} / ${s.n} 通过</span>`}</span></div>
  <p class="sm muted" style="margin-bottom:8px">发版包指纹 <span class="mono fpv">${esc(rel.vpkg.fp)}</span> · ${esc(rel.vpkg.name)} · ${esc(rel.vpkg.when)} 出包 · 下面的证据都绑定这个包指纹</p>
  <div class="tw"><table class="tbl nw vck"><thead><tr><th style="width:44px"></th><th>检查</th><th>类别</th><th>状态</th><th>证据</th><th>说明</th></tr></thead><tbody>
  ${rel.vchecks.map(v=>`<tr><td class="mono sm">${v.id}</td><td>${v.sid?scnTag(v.sid):`<b>${esc(v.name)}</b>`}</td><td class="sm" style="white-space:nowrap">${esc(v.cat)} · ${esc(v.plat)}</td><td>${stTag(v.st)}</td><td>${tierTag(v.tier)}</td><td class="sm muted">${esc(v.note)}</td></tr>`).join("")}</tbody></table></div>
  ${s.bad.length&&!ro?`<div class="carrybox" style="margin-top:12px"><span>缺的 ${s.bad.length} 项算阻塞。GIX 不跑检查：复制补跑指令，去智能体里说一句 · <code class="mono xs">${esc(vchkCmd(rel))}</code></span><button class="btn sm ghost sp" data-act="copy-vcheck" data-ver="${rel.ver}">${ICON.copy}复制补跑指令</button></div>`:""}
  <p class="xs faint" style="margin-top:8px">回归场景全集 = 规则页的全部回归场景（含还没挂上规则的）；发版冒烟 = 本机冒烟封存报告。候选包换了（又合入了任务、移出了任务），要在新包上重跑。未通过 / 缺证据都算阻塞。</p></div>`;
}
function relBlocks(rel){
  if(rel.status==="规划中"||rel.status==="已发")return [];
  const items=[];
  for(const id of relTasks(rel)){const t=T(id), dp=depsOpen(t);
    if(t.merged||t.done){if(dp.length)items.push({id,kind:"dep",text:`${id} 依赖 ${dp.join("、")} 未合入`,why:"依赖的任务合入前，这个任务不能单独发"});continue}
    const g=gateOf(t,true);let why;
    if(g.merge.state==="block")why=`合入前受阻 ${g.merge.missing} 项：${g.merge.items.filter(x=>x.r.st!=="ok").map(x=>`${x.r.id} ${x.pend?"判据审批中":ST[x.r.st][2]}`).join("、")}`;
    else if(g.merge.state==="ok")why="合入前已通过，等合入";
    else if(t.observing)why="观测中";
    else why=stageCardOf(id)?`${KIND_SHORT[stageCardOf(id).kind]}等你确认`:`${stageName(t)}中`;
    if(dp.length)why+=`；依赖 ${dp.join("、")} 未合入`;
    items.push({id,kind:"task",text:`${id} 未合入`,why});}
  for(const w of rel.waivers){if(rel.moved[w.task]||!rel.tasks.includes(w.task))continue;
    if(w.state==="pending")items.push({id:w.task,kind:"waiver",text:`${w.task} 豁免 · 待批`,why:`Android 真机（${w.gate}）`,card:w.card});
    if(w.state==="rejected")items.push({id:w.task,kind:"waiver-r",text:`${w.task} Android 真机缺证据`,why:"豁免被驳回，发版前要补"});}
  for(const v of rel.vchecks||[]){if(v.st==="ok")continue;
    items.push({id:v.id,kind:"vcheck",text:`版本级检查 ${v.sid?"↺"+v.sid+" ":""}${v.name}`,why:`${ST[v.st][2]} · ${v.note}`,href:`#/releases/${rel.ver}#vchk`});}
  return items;
}
function mxRows(t,col){
  let rows=rowsOf(t).filter(x=>x.cat!=="兜底");
  rows=col==="改前红"?rows.filter(x=>/改前红/.test(x.req||"")):rows.filter(x=>(x.cats||[x.cat]).includes(col));
  /* 口径：类别列看改后结果；「改前红」列只看改前红是否合格（红在编译错误上 = ◐）；同一条不在两列重复计 */
  rows=rows.map(x=>{const idle=t.stage>=4?"miss":"todo";
    if(col==="改前红")return Object.assign({},x,{st:x.redBad?"part":x.st==="idle"||x.st==="miss"?idle:"ok",note:x.redBad?"改前红不算数（红在编译错误上）":"改前红合格"});
    if(x.redBad&&x.st==="part")return Object.assign({},x,{st:"ok",note:"改后绿 · 改前红问题计在「改前红」列"});
    if(x.accept)return Object.assign({},x,{st:t.merged?"miss":"todo",note:"合入后验收"});
    return Object.assign({},x,{st:x.st==="idle"?idle:x.st});});
  if(col==="人工看")rows=rows.concat((t.acceptItems||[]).filter(a=>/^人工看/.test(a.name)).map(a=>({id:"验收",name:a.name.replace(/^人工看 · /,""),cat:"人工看",note:"任务验收 · 合入后跑",st:a.st==="ok"?"ok":(t.merged||t.done)?"miss":"todo"})));
  return rows;
}
function mxCell(rel,id,col){
  const t=T(id), at=`data-act="mx-cell" data-task="${id}" data-col="${col}"`;
  if(rel.status==="已发")return `<span class="cell ok" ${at}>●</span>`;
  const rows=mxRows(t,col);
  if(!rows.length)return (!checkData(t)&&!t.done)?'<span class="cell todo" title="还没到：还没写检查项">·</span>':'<span class="cell na" title="不要求这一类">—</span>';
  const wv=rows.find(x=>x.waiver), w=wv&&rel.waivers.find(x=>x.id===wv.waiver);
  if(w&&w.state==="pending")return `<span class="cell wv" ${at}>豁免 · 待批</span>`;
  if(w&&w.state==="approved")return `<span class="cell wvok" ${at}>豁免 · 已批</span>`;
  if(rows.every(x=>x.st==="todo"))return `<span class="cell todo" ${at} title="还没到">·</span>`;
  const n=k=>rows.filter(x=>x.st===k).length, f=n("fail"), m=n("miss"), p=n("part");
  if(!f&&!m&&!p)return `<span class="cell ok" ${at}>●</span>`;
  return `<span class="cell ${f?"fail":m?"miss":"part"}" ${at}>${[f?`✕${f}`:"",m?`○${m}`:"",p?`◐${p}`:""].filter(Boolean).join(" ")}</span>`;
}
PAGES.releases=r=>{
  if(r.parts[1])return relDetail(r.parts[1],r);
  const vs=Object.values(S.releases).sort((a,b)=>b.ver.localeCompare(a.ver,undefined,{numeric:true}));
  const cur=S.releases["5.2.8"], bl=relBlocks(cur);
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>发版</h1><p class="concl-line">5.2.8 ${esc(cur.status)}${cur.status==="可发"?"":` · 还有 <b>${bl.length}</b> 项阻塞`}${cur.waivers.some(w=>w.state==="pending"&&!cur.moved[w.task])?" · 1 个豁免待你批":""} · 5.2.9 规划中（不算阻塞）</p></div></div>
  <div class="card"><div class="tw"><table class="tbl"><thead><tr><th>版本</th><th>状态</th><th class="r">任务数</th><th class="r">阻塞</th><th>版本级检查</th><th>待你批</th><th>更新</th></tr></thead><tbody>
  ${vs.map(v=>{const b=relBlocks(v);const wp=v.waivers.filter(w=>w.state==="pending"&&!v.moved[w.task]);return `<tr class="click" data-href="#/releases/${v.ver}"><td><b class="mono">${v.ver}</b></td><td>${v.status==="已发"?stTag("ok",null,"已发"):v.status==="可发"?stTag("ok",null,"可发"):`<span class="st idle">${esc(v.status)}</span>`}</td><td class="r num">${relTasks(v).length}</td><td class="r num">${v.status==="规划中"?'<span class="faint">—</span>':b.length}</td><td class="sm">${v.vchecks&&v.status!=="规划中"?(s=>s.ok===s.n?stTag("ok",null,`${s.ok} / ${s.n} 通过`):`<span class="st miss">${s.ok} / ${s.n} 通过</span>`)(vchkSum(v)):'<span class="faint">—</span>'}</td><td>${wp.length?`<a class="st hum" href="#/inbox/${wp[0].card}" style="text-decoration:none">${wp.length} 个豁免</a>`:'<span class="faint">—</span>'}</td><td class="sm faint">${esc(v.upd)}</td></tr>`}).join("")}</tbody></table></div></div>
  <p class="xs faint" style="margin-top:12px">规划中的版本不算阻塞；已发版本只读，显示当时的矩阵快照。花费、真机次数在 <a href="#/stats?dim=release">统计 · 版本</a>。</p></div>`;
};
function relDetail(ver,r){
  const rel=S.releases[ver]; if(!rel){go("/releases",true);return}
  const ids=relTasks(rel), bl=relBlocks(rel), wp=rel.waivers.filter(w=>w.state==="pending"&&!rel.moved[w.task]&&rel.tasks.includes(w.task));
  const unm=bl.filter(x=>x.kind==="task").length;
  const markBtn=rel.status!=="准备中"?"":`<button class="btn ${bl.length?"":"primary"}" data-act="mark-ok" data-ver="${ver}" ${bl.length?"disabled":"data-submit"}>${bl.length?`标记可发（还有 ${bl.length} 项阻塞）`:"标记可发"}</button>`;
  let concl;
  if(rel.status==="已发")concl=`<div class="concl ok"><div class="grow"><b>${ver} 已发</b><div class="sub">${esc(rel.marked.who)} · ${esc(rel.marked.when)} 标记可发；下面是当时的矩阵快照（只读）。</div></div></div>`;
  else if(rel.status==="规划中")concl=`<div class="concl warn"><div class="grow"><b>${ver} 规划中 · ${ids.length} 个任务</b><div class="sub">规划中的版本不算发版阻塞；进入「准备中」后才按未合入、待批豁免算阻塞。</div></div></div>`;
  else if(rel.status==="可发")concl=`<div class="concl ok"><div class="grow"><b>${ver} 已标记可发</b><div class="sub">${esc(rel.marked.who)} · ${esc(rel.marked.when)} · 已通知发版负责人</div></div></div>`;
  else if(!bl.length)concl=`<div class="concl ok"><div class="grow"><b>没有阻塞，可以标记可发</b><div class="sub">${ids.length} 个任务全部已合入${rel.vchecks?` · 版本级检查 ${vchkSum(rel).n} 项通过`:""}${Object.keys(rel.moved).length?` · 已移出 ${Object.keys(rel.moved).length} 个`:""}</div></div>${markBtn}</div>`;
  else concl=`<div class="concl ${wp.length?"hum":"warn"}"><div class="grow"><b>还有 ${bl.length} 项阻塞：${[unm?`${unm} 个任务未合入`:"",wp.length?`${wp.length} 个豁免待你批`:"",bl.filter(x=>x.kind==="waiver-r").length?"1 项豁免被驳回要补":"",(n=>n?`${n} 个任务的依赖未合入`:"")(bl.filter(x=>x.kind==="dep").length),(n=>n?`版本级检查 ${n} 项${bl.filter(x=>x.kind==="vcheck").every(x=>/^缺证据/.test(x.why))?"缺证据":"没通过"}`:"")(bl.filter(x=>x.kind==="vcheck").length)].filter(Boolean).join("，")}</b><div class="sub">口径：未合入的任务一律算阻塞（观测中的也算，依赖未合入的也算）；待批的豁免也算，直到批准；版本级检查未通过 / 缺证据也算。不打算发的任务可以移出本版。</div></div>${wp.length?`<a class="btn human" href="#/inbox/${wp[0].card}">去批豁免 →</a>`:""}</div>`;
  const ro=rel.status!=="准备中";
  const mx=`<div class="card pad"><div class="sec-h"><h3>就绪矩阵</h3><small>行 = 任务，列 = 检查类别（格内为该类检查项汇总）· 点格子看明细</small></div><div class="tw"><table class="tbl mx" data-sth><thead><tr><th>任务</th><th>阶段</th><th>关口</th>${MX_COLS.map(c=>`<th>${c}</th>`).join("")}<th></th></tr></thead><tbody>
  ${ids.map(id=>{const t=T(id);return `<tr><td><a href="#/tasks/${id}/overview" style="color:inherit;white-space:nowrap">${tyTag(t.type)} <span class="tid">${id}</span></a><div class="xs faint ellip" style="max-width:160px">${esc(t.title)}</div>${depsOpen(t).length?`<div class="xs" style="color:var(--warn)">依赖 ${esc(depsOpen(t).join("、"))} 未合入</div>`:""}</td><td class="sm" style="white-space:nowrap">${esc(stageName(t))}${stageCardOf(id)?' <span style="color:var(--human)">（等你）</span>':""}</td><td><a href="#/tasks/${id}/overview#gate" style="text-decoration:none;white-space:nowrap">${gateTag(t)}</a></td>${MX_COLS.map(c=>`<td>${mxCell(rel,id,c)}</td>`).join("")}<td class="r">${ro?"":t.merged||t.done?'<span class="faint sm">已合入</span>':`<button class="btn sm" data-act="move-out" data-ver="${ver}" data-task="${id}" data-submit>移出本版</button>`}</td></tr>`}).join("")}</tbody></table></div>
  <div class="legend"><span><span class="cell ok" style="min-width:28px;height:20px">●</span>全部通过</span><span><span class="cell miss" style="min-width:28px;height:20px">○</span>缺证据（数字 = 条数）</span><span><span class="cell part" style="min-width:28px;height:20px">◐</span>证据不完整</span><span><span class="cell fail" style="min-width:28px;height:20px">✕</span>未通过</span><span><span class="cell wv" style="min-width:28px;height:20px"> </span>豁免待批</span><span>— 不要求</span><span>· 还没到（没写检查项，或人工看在合入后验收）</span></div>
  ${rel.waivers.length&&!ro?`<p class="xs faint" style="margin-top:8px">B-15 的豁免申请的是发版关口，所以它的合入前关口照常「通过」。</p>`:""}
  ${Object.keys(rel.moved).length?`<p class="sm muted" style="margin-top:12px">已移出本版：${Object.entries(rel.moved).map(([id,v])=>`<a href="#/tasks/${id}/overview">${id}</a> → ${v}`).join("、")}</p>`:""}</div>`;
  const side=`<div class="stack">
  ${ro?"":`<div class="card pad16"><div class="rc-h">阻塞项 · ${bl.length}</div>${bl.length?`<div class="blk">${bl.map((b,i)=>`<a href="${b.card?"#/inbox/"+b.card:b.href||`#/tasks/${b.id}/overview#gate`}"><span class="n">${i+1}.</span><span><b>${esc(b.text)}</b> <span class="muted">— ${esc(b.why)}</span></span></a>`).join("")}</div>`:'<p class="sm faint">没有阻塞。</p>'}${pendingApprOf(T("R-38"),"C1")&&ids.includes("R-38")?'<p class="xs faint" style="margin-top:8px">R-38 C1 判据审批中，批准后不再单独阻塞。</p>':""}</div>`}
  <div class="${wp.length?"decide":"card pad16"}">${wp.length?`<div class="dh"><span class="tag">要你拍板</span><b>豁免清单</b></div><div class="db">`:'<div class="rc-h">豁免清单</div>'}
    ${rel.waivers.filter(w=>rel.tasks.includes(w.task)&&!rel.moved[w.task]).map(w=>`<div class="sm"><b>${esc(w.task)} ${esc(w.what)}</b> · ${esc(w.gate)} · 理由：${esc(w.why)}<div style="margin-top:4px">${w.state==="pending"?`<a href="#/inbox/${w.card}">待批 → 去待确认批</a>`:w.state==="approved"?stTag("ok",null,"已批"):stTag("fail",null,"已驳回")}</div></div>`).join("")||'<p class="sm faint">无</p>'}
    ${wp.length?"</div>":""}</div>
  <div class="card pad16"><div class="rc-h">花费、真机次数、复用省下</div><a href="#/stats?dim=release&ver=${ver}">看 ${ver} 的统计 →</a></div>
  ${markBtn&&bl.length?`<div class="card pad16">${markBtn.replace('class="btn ','class="btn lg ').replace("<button","<button style=\"width:100%\"")}</div>`:""}
  </div>`;
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>${ver} 就绪一览</h1><p class="concl-line">${ids.length} 个任务 · <a href="#/releases">全部版本</a></p></div></div>${concl}<div class="rgrid" style="margin-top:24px"><div class="rmain">${mx}${vchkCard(rel)}</div>${side}</div></div>`;
}
function moveOut(ver,id){
  if(S.offline)return;
  withUndo(`已把 ${id} 移出 ${ver}`,()=>{
    const rel=S.releases[ver], nv=ver.replace(/(\d+)$/,m=>+m+1);
    rel.moved[id]=nv;
    if(!S.releases[nv])S.releases[nv]={ver:nv,status:"规划中",upd:"刚刚",tasks:[],moved:{},waivers:[],marked:null};
    S.releases[nv].tasks.push(id); T(id).ver=nv; note(id,`移出 ${ver} → ${nv}`);
  });
}
function markOk(ver){
  const rel=S.releases[ver]; if(relBlocks(rel).length||S.offline)return;
  const ids=relTasks(rel), mv=Object.entries(rel.moved), wv=rel.waivers.filter(w=>w.state==="approved"&&!rel.moved[w.task]);
  openModal({title:`标记 ${ver} 可发？`,okClass:"primary",ok:"标记可发",
    body:`<div class="md-blk"><small>版本内容</small>${ids.length} 个任务（${ids.join("、")}）· 全部已合入 · 0 项阻塞</div>
    <div class="md-blk"><small>已移出本版</small>${mv.length?mv.map(([id,v])=>`${id} → ${v}`).join("、"):"无"}</div>
    ${rel.vchecks?`<div class="md-blk"><small>版本级检查</small>${vchkSum(rel).n} 项全部通过 · 发版包指纹 <span class="mono">${esc(rel.vpkg.fp)}</span></div>`:""}
    <div class="md-blk"><small>豁免（已批）</small>${wv.length?wv.map(w=>`${w.task} ${w.what}`).join("、"):"无"}</div>
    <p class="sm" style="color:var(--danger)">标记后通知发版负责人，不能撤销。</p>`,
    onOk:()=>{rel.status="可发";rel.marked={who:"你",when:now()};refresh();toast(`${ver} 已标记可发，已通知发版负责人`)}});
}
