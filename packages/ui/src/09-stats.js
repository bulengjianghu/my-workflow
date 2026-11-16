"use strict";
/* ════════════ P6 统计（只看不改：本页没有改变状态的按钮） ════════════ */
const DIMS=[["release","版本"],["attribution","归因"],["model","模型"],["change","改动类型"]];
const BUILTIN_VIEWS=[{id:"overview",name:"总览",dim:"release",group:"内置视图"},{id:"release-review",name:"发版复盘（版本 × 全部指标）",dim:"release",group:"内置视图"},{id:"model-compare",name:"模型对比（模型 × 首轮 / 花费）",dim:"model",group:"内置视图"},
  {id:"glm-rerun",name:"GLM 重跑（11-12 生成）",dim:"release",filter:{model:"GLM"},metrics:"首轮通过率 · 验证花费（重跑）",group:"我的视图"}];
const allViews=()=>BUILTIN_VIEWS.concat(S.views);
let ATF=null;
function statsCtx(r){
  const view=r.parts[1]==="views"?allViews().find(v=>v.id===r.parts[2]):null;
  const range=+(r.qs.get("range")||90), repo=r.qs.get("repo")||"all";
  const dim=r.qs.get("dim")||(view?view.dim:"release");
  let pool=poolOf(range,repo), escs=escOf(range,repo);
  const vf=view&&view.filter;
  if(vf&&vf.model){pool=pool.filter(t=>t.hist.model===vf.model);escs=escs.filter(e=>e.model===vf.model)}
  return {view,range,repo,dim,pool,escs,vf};
}
PAGES.stats=r=>{
  const C=statsCtx(r), {range,repo,dim,pool,escs,view}=C;
  const base={from:"stats",dim,range,repo}; if(C.vf&&C.vf.model)base.model=C.vf.model.toLowerCase();
  const dl=(extra,txt,cls)=>{const q=new URLSearchParams(Object.assign({},base,extra));return `<a class="drill ${cls||""}" href="#/tasks?${q}">${txt}</a>`};
  const a=agg(pool), bps=bypOf(range,repo), byp=bps.length, merges=a.evN+byp;
  const escAtt=escs.filter(e=>e.attr!=="pending").length;
  const fewer=n=>n>0&&n<3?'<span class="small-n">样本少</span>':"";
  const link=(k,v)=>{const q=new URLSearchParams(r.qs);if(v==null)q.delete(k);else q.set(k,v);return `#/stats${view?"/views/"+view.id:""}?${q}`};
  const W=S.WAITH;
  const gRow=(k,nm,g,wait)=>`<tr><td>${nm}</td><td>${g[2]?dl({gate:k,gv:"real"},g[2]):"0"}</td><td>${g[0]?`${dl({gate:k,gv:"veto"},pct(g[1],g[0]))} <span class="faint">${g[1]}/${g[0]}</span>`:"—"}</td><td>${wait}</td></tr>`;
  const cards=[
    {t:"首轮通过率",v:a.ended?dl({fp:"yes"},pct(a.pass,a.ended)):"—",s:a.ended?dl({ended:1},`${a.pass} / ${a.ended} 个任务`):"0 个任务",x:"第 1 个实现轮就过合入前关口的比例"},
    {t:"每道关",wide:true,v:`${dl({gv:"real"},a.real)}<span class="u">个真问题</span>`,s:`共否决 ${a.veto} 次`,x:`<table class="gtbl"><thead><tr><th></th><th>真问题</th><th>否决率</th><th>平均等人</th></tr></thead><tbody>${gRow("lx","立项",a.lx,a.lx[0]?W.lx.toFixed(1)+" 小时":"—")}${gRow("pv","方案与验证",a.pv,a.pv[0]?W.pv.toFixed(1)+" 小时":"—")}${gRow("mg","合入前",a.mg,"不等人")}</tbody></table>`},
    {t:"验证花费",v:dl({dev:1},a.dev)+'<span class="u">次真机</span>',s:`${a.n} 个任务`,x:`重跑 ${dl({rerun:1},a.rerun)} · 复用省下 ${dl({reuse:1},a.reuse)} 次`},
    {t:"有证据的合入",v:merges?dl({ev:1},pct(a.evT,merges)):"—",s:`${a.evT} / ${merges} 次合入`,x:"证据绑定最终提交"},
    {t:"漏网缺陷",v:dl({escaped:1},escs.length),s:`${escs.length} 个缺陷`,x:`已归因 ${escAtt} · 待确认 ${escs.length-escAtt}`},
    {t:"绕过次数",v:dl({bypass:1},byp),s:`${byp} / ${merges} 次合入`,x:bps.map(b=>`${b.mr}${b.state==="registered"?" · 已补登记":b.state==="known"?" · 已标记已知":""}`).join("、")||"—"},
  ];
  const tabs=`<nav class="tabs" style="margin:0 0 16px" role="tablist">${DIMS.map(([k,l])=>`<a role="tab" aria-selected="${dim===k}" class="${dim===k?"on":""}" href="${link("dim",k)}">${l}</a>`).join("")}${dim==="repo"?'<a class="on">仓库（视图）</a>':""}</nav>`;
  let dimHTML="";
  if(dim==="release"){
    const vers=[...new Set(pool.map(t=>t.ver))].sort((x,y)=>y.localeCompare(x,undefined,{numeric:true}));
    const hlv=r.qs.get("ver");
    const rows=vers.map(v=>{const LV2=pool.filter(t=>t.ver===v),g=agg(LV2),es=escs.filter(e=>e.found===v).length,rel=S.releases[v];const unrel=!rel||rel.status!=="已发";
      return `<tr class="${hlv===v?"hl":""}"><td><b class="mono">${v}</b> ${unrel?`<span class="faint xs">${esc(rel?.status||"规划中")}</span>`:""}</td><td class="r">${dl({ver:v},g.n)}</td><td class="r">${g.ended?`${dl({ver:v,fp:"yes"},pct(g.pass,g.ended))} <span class="faint">${dl({ver:v,ended:1},`${g.pass}/${g.ended}`)}</span>${fewer(g.ended)}`:"—"}</td><td class="r">${g.dev?dl({ver:v,dev:1},g.dev):"0"}</td><td class="r">${g.rerun?dl({ver:v,rerun:1},g.rerun):"0"}</td><td class="r">${g.reuse?dl({ver:v,reuse:1},g.reuse+" 次"):"—"}</td><td class="r">${yuan(g.cost)}</td><td class="r">${unrel?'<span class="faint">— 未发</span>':es?dl({escaped:1,found:v},es):"—"}</td></tr>`}).join("");
    const max=Math.max(1,...vers.map(v=>agg(pool.filter(t=>t.ver===v)).dev));
    dimHTML=`<div class="dimgrid"><div class="tw"><table class="tbl nw"><thead><tr><th>版本</th><th class="r">任务数</th><th class="r">首轮通过率 <span class="faint">分母 = 已结束第 1 个实现轮</span></th><th class="r">真机次数</th><th class="r">重跑</th><th class="r">复用省下</th><th class="r">费用</th><th class="r">漏网数</th></tr></thead><tbody>${rows}
    <tr class="sum"><td>合计</td><td class="r">${a.n}</td><td class="r">${pct(a.pass,a.ended)} <span class="faint">${a.pass}/${a.ended}</span></td><td class="r">${a.dev}</td><td class="r">${a.rerun}</td><td class="r">${a.reuse} 次</td><td class="r">${yuan(a.cost)}</td><td class="r">${escs.filter(e=>S.releases[e.found]?.status==="已发").length}</td></tr></tbody></table></div>
    <div><div class="sec-h"><h3>真机次数 · 按版本</h3><small>深 = 重跑</small></div><div class="bars">${vers.map(v=>{const g=agg(pool.filter(t=>t.ver===v));return `<div class="br"><span class="mono">${v}</span><span class="track"><i style="width:${(g.dev-g.rerun)*100/max}%"></i><i class="k" style="width:${g.rerun*100/max}%"></i></span><span class="lbx">${g.dev} · 重跑 ${g.rerun}</span></div>`}).join("")}</div><p class="xs faint" style="margin-top:16px">不做趋势折线大屏；每个维度一张表 + 一张简单条形图。</p></div></div>`;
  } else if(dim==="attribution"){
    const cats=["kept","missed","orig","ext","pending"], cnt=k=>escs.filter(e=>e.attr===k).length, tot=escs.length||1;
    const cls={kept:"k",missed:"m",orig:"",ext:"",pending:"p"};
    const list=escs.filter(e=>!ATF||e.attr===ATF);
    dimHTML=`<div class="stackbar">${cats.filter(k=>cnt(k)).map(k=>`<button class="${cls[k]} ${ATF&&ATF!==k?"dim":""}" style="flex:${cnt(k)}" data-act="atf" data-k="${k}" title="只看这一类">${ATTR[k]} ${cnt(k)}</button>`).join("")}</div>
    <div class="slegend">${cats.map(k=>`<span><i style="background:${k==="kept"?"var(--fg)":k==="missed"?"var(--mid)":k==="pending"?"transparent;box-shadow:inset 0 0 0 1.5px var(--human)":"var(--surface-3)"}"></i>${ATTR[k]} ${cnt(k)?dl({escaped:1,attr:k},cnt(k)):"—"}${k!=="pending"&&cnt(k)?` <span class="faint">${pct(cnt(k),tot)}</span>`:""}</span>`).join("")}${ATF?`<a href="#" data-act="atf" data-k="">看全部</a>`:""}</div>
    <div class="tw" style="margin-top:16px"><table class="tbl nw"><thead><tr><th>缺陷</th><th>发现于</th><th>归因</th><th>谁定的</th><th>引入任务</th><th>改了哪一环</th><th></th></tr></thead><tbody>
    ${list.map(e=>{const c=e.attr==="pending"?S.cards.find(x=>(x.kind==="attr"||x.kind==="plan"||x.kind==="pv")&&x.task===e.bug):null;const direct=(e.attr==="orig"||e.attr==="ext")&&e.who&&e.who.startsWith("智能体");
      return `<tr><td><a href="#/tasks/${e.bug}/repro"><span class="tid">${e.bug}</span></a> ${esc(e.title)}</td><td class="mono sm">${e.found}</td><td>${e.attr==="pending"?`<span style="color:var(--human);font-weight:600">建议：${ATTR[e.sug]}</span>`:esc(ATTR[e.attr])}</td><td class="sm">${e.attr==="pending"?'<span style="color:var(--human)">待你确认</span>':esc(e.who)}</td><td>${e.intro?(T(e.intro)?`<a class="tid" href="#/tasks/${e.intro}/checks">${e.intro}</a>`:`<span class="tid">${e.intro}</span>`):'<span class="faint">—</span>'}</td><td class="sm">${esc(e.change||"—")}</td><td class="r">${c?`<a href="#/inbox/${c.id}">去卡片 →</a>`:direct?`<a href="#/inbox/card-${cidOf(e.bug)}-attr">改归类 →</a>`:""}</td></tr>`}).join("")}</tbody></table></div>
    <p class="xs faint" style="margin-top:12px">智能体建议「原本就有 / 外部变化」的直接入档，不进待确认；「改归类 →」会在待确认里现场生成一张归因卡，在卡里选。B-17 的归类并在它的方案卡里。统计页本身不改任何状态。</p>`;
  } else if(dim==="model"){
    const ms=["Opus","GLM"];
    const row=m=>{const LV2=pool.filter(t=>t.hist.model===m),g=agg(LV2),es=escs.filter(e=>e.model===m).length,k=m.toLowerCase();const ended=LV2.filter(t=>t.hist.ended);
      return `<tr><td><b>${m}</b></td><td class="r">${dl({model:k,ended:1},g.ended)}</td><td class="r">${g.ended?`${dl({model:k,fp:"yes"},pct(g.pass,g.ended))} <span class="faint">${g.pass}/${g.ended}</span> · ${dl({model:k,fp:"no"},`没过 ${g.ended-g.pass}`,"xs")}${fewer(g.ended)}`:"—"}</td><td class="r">${g.ended?(g.rounds/g.ended).toFixed(1):"—"}</td><td class="r">${ended.length?yuan(g.endedCost/ended.length):"—"}</td><td class="r">${g.veto?dl({model:k,gv:"veto"},g.veto):"—"}</td><td class="r">${es?dl({escaped:1,model:k},es):"—"}</td></tr>`};
    dimHTML=`<div class="dimgrid"><div class="tw"><table class="tbl nw"><thead><tr><th>模型 <span class="faint">= 第 1 个实现轮的模型</span></th><th class="r">任务数 <span class="faint">已结束第 1 个实现轮</span></th><th class="r">首轮通过率</th><th class="r">平均轮次</th><th class="r">单任务费用</th><th class="r">否决次数</th><th class="r">漏网数</th></tr></thead><tbody>${ms.map(row).join("")}</tbody></table></div>
    <div><div class="sec-h"><h3>首轮通过率 · 按模型</h3></div><div class="bars">${ms.map(m=>{const g=agg(pool.filter(t=>t.hist.model===m));return `<div class="br"><span>${m}</span><span class="track"><i class="k" style="width:${g.ended?g.pass*100/g.ended:0}%"></i></span><span class="lbx">${pct(g.pass,g.ended)} · ${g.pass}/${g.ended}</span></div>`}).join("")}</div><p class="xs faint" style="margin-top:16px">平均轮次含立项、方案轮；后续轮次换了模型，仍记在第 1 个实现轮的模型下（例：R-38 第 1 个实现轮 = 第 2 轮，是 Opus）。否决次数合计 = 每道关卡片的否决总数。</p></div></div>`;
  } else if(dim==="change"){
    const pgs=["core","bg","stats","ui","other"];
    const ruleOf=pg=>S.rules.find(x=>x.path===PATHG[pg]);
    const row=pg=>{const LV2=pool.filter(t=>t.hist.pg===pg&&t.hist.ended),g=agg(LV2),es=escs.filter(e=>e.pg===pg).length,rl=ruleOf(pg);
      return `<tr><td>${rl?`<a class="pathc" href="#/rules/${rl.id}">${esc(PATHG[pg])}</a>`:`<span class="muted">${esc(PATHG[pg])}</span>`}</td><td>${rl?lvTag(rl.level):'<span class="faint">中（默认）</span>'}</td><td class="r">${dl({pg,ended:1},g.ended)}</td><td class="r">${g.ended?`${dl({pg,fp:"yes"},pct(g.pass,g.ended))} <span class="faint">${g.pass}/${g.ended}</span>${fewer(g.ended)}`:"—"}</td><td class="r">${g.veto?`${dl({pg,gv:"veto"},g.veto)} <span class="faint">（真 ${g.real}）</span>`:"—"}</td><td class="r">${es?dl({escaped:1,pg},es):"—"}</td></tr>`};
    const tot=agg(pool.filter(t=>t.hist.ended));
    dimHTML=`<div class="dimgrid"><div class="tw"><table class="tbl nw"><thead><tr><th>改到哪里</th><th>档位</th><th class="r">任务数 <span class="faint">已结束第 1 个实现轮</span></th><th class="r">首轮通过率</th><th class="r">否决（真问题）</th><th class="r">漏网数</th></tr></thead><tbody>${pgs.map(row).join("")}<tr class="sum"><td>合计</td><td></td><td class="r">${tot.ended}</td><td class="r">${pct(tot.pass,tot.ended)} <span class="faint">${tot.pass}/${tot.ended}</span></td><td class="r">${tot.veto}（${tot.real}）</td><td class="r">${escs.length}</td></tr></tbody></table></div>
    <div><div class="sec-h"><h3>首轮通过率 · 按改动类型</h3></div><div class="bars">${pgs.map(pg=>{const g=agg(pool.filter(t=>t.hist.pg===pg&&t.hist.ended));return `<div class="br"><span class="mono xs">${esc(PATHG[pg].replace("src/","").replace("/**","").replace("*",""))}</span><span class="track"><i class="k" style="width:${g.ended?g.pass*100/g.ended:0}%"></i></span><span class="lbx">${pct(g.pass,g.ended)} · ${g.pass}/${g.ended}</span></div>`}).join("")}</div><p class="xs faint" style="margin-top:16px">路径名可点 → 规则页看 / 改；统计页本身无编辑。样本少于 3 的行加「样本少」。</p></div></div>`;
  } else if(dim==="repo"){
    const repos=[...new Set(pool.map(t=>t.repo))];
    dimHTML=`<div class="tw"><table class="tbl nw"><thead><tr><th>仓库</th><th class="r">任务数</th><th class="r">首轮通过率</th><th class="r">重跑</th></tr></thead><tbody>${repos.map(rp=>{const g=agg(pool.filter(t=>t.repo===rp));return `<tr><td class="mono">${rp}</td><td class="r">${g.n}</td><td class="r">${pct(g.pass,g.ended)} <span class="faint">${g.pass}/${g.ended}</span>${fewer(g.ended)}</td><td class="r">${g.rerun}</td></tr>`}).join("")}</tbody></table></div>`;
  }
  const vbar=view&&view.id!=="overview"?`<div class="fromstats" style="border-style:dashed"><b>视图：${esc(view.name)}</b>${view.metrics?`<span class="chip">指标：${esc(view.metrics)}</span>`:""}<span class="chip">维度：${esc((DIMS.find(d=>d[0]===view.dim)||["","仓库"])[1])}</span>${view.filter?`<span class="chip">筛选：模型 = ${esc(view.filter.model)}</span>`:""}<span class="sp xs faint">视图只影响你看什么，不改任何任务状态</span><a class="btn sm ghost" href="#/stats">回到总览</a></div>`:"";
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>统计</h1><p class="concl-line">近 ${range} 天${repo!=="all"?` · ${repo}`:""} · <b>${a.ended}</b> 个任务结束第 1 个实现轮，首轮通过 <b>${pct(a.pass,a.ended)}</b> · 漏网 <b>${escs.length}</b> · 只看不改</p></div></div>
  <div class="filters stk"><span class="lab">时间</span><div class="seg">${[7,30,90].map(d=>`<a class="${range===d?"on":""}" href="${link("range",d)}">${d} 天</a>`).join("")}</div>
    <select class="sel" data-act="stats-repo" aria-label="仓库"><option value="all">仓库：全部</option>${["h5player","media-platform"].map(x=>`<option ${repo===x?"selected":""}>${x}</option>`).join("")}</select>
    <span class="sp"></span><button class="btn" data-act="views" aria-haspopup="menu">视图：${esc(view?view.name:"总览（内置）")} ▾</button></div>
  ${vbar}
  <div class="mcards">${cards.map(c=>`<div class="mcard ${c.wide?"wide":""}"><div class="mt">${c.t}</div><div class="mv">${c.v}</div><div class="ms">${c.s}</div><div class="mx">${c.x}</div></div>`).join("")}</div>
  <p class="xs faint" style="margin:8px 0 24px">每个数字可点 → 下钻到符合条件的任务列表（带「来自统计」条）。</p>
  <div class="card pad">${tabs}${dimHTML}</div>
  <details class="card pad fold" style="margin-top:24px"><summary><b style="color:var(--fg)">指标与维度说明</b><span class="faint">每个指标的口径和可用维度（这是 AI 定制视图能用的全部材料）</span></summary>
  <div class="tw" style="margin-top:16px"><table class="tbl nw"><thead><tr><th>指标</th><th>口径</th><th>样本单位</th><th>可用维度</th></tr></thead><tbody>
  ${[["首轮通过率","第 1 个实现轮结束时就过合入前关口的任务 ÷ 期内已结束第 1 个实现轮的任务（立项、方案轮不算首轮）","任务","版本 · 模型 · 改动类型 · 仓库"],["每道关","立项 / 方案与验证 / 合入前三道关：拦下真问题（事后确实改了范围或代码）、否决率（卡被「先放着 / 不做 / 要改」或合入前受阻 ÷ 经过这道关的次数）、平均等人（卡进队列到人处理；合入前由 GIX 判，不等人）","卡 / 次","版本 · 模型 · 改动类型"],["验证花费","真机次数、重跑次数、复用省下的次数；费用按模型计","任务","版本 · 模型 · 改动类型"],["有证据的合入","合入时证据绑定最终提交的合入请求 ÷ 全部合入（含绕过）","合入","版本 · 改动类型 · 仓库"],["漏网缺陷","发版后发现、溯源到期内合入任务的缺陷","缺陷","版本 · 归因 · 改动类型"],["绕过次数","没走合入技能直接合入的合入请求","合入","版本 · 仓库"]].map(x=>`<tr><td><b>${x[0]}</b></td><td class="sm" style="white-space:normal;min-width:320px">${x[1]}</td><td class="sm">${x[2]}</td><td class="sm">${x[3]}</td></tr>`).join("")}</tbody></table></div>
  <p class="sm muted" style="margin-top:12px">维度口径：模型 = 第 1 个实现轮的模型 · 版本 = 任务所属发版（规划中的 5.2.9 也算）· 改动类型 = 命中的规则路径 · 归因 = 漏网缺陷的四类 + 待确认。统计范围：已排进版本的任务（R-45、B-18 版本未定，R-44 不进版本，都不计入任务类指标）。</p></details></div>`;
};
function openViews(btn){
  const r=CUR.r, cur=r.parts[1]==="views"?r.parts[2]:"overview";
  const grp=g=>allViews().filter(v=>v.group===g).map(v=>`<button class="${v.id===cur?"on":""}" data-act="view-go" data-id="${v.id}">${v.id===cur?"✓ ":""}${esc(v.name)}</button>`).join("");
  openMenu(btn,`<div class="mg">内置视图</div>${grp("内置视图")}<div class="mg">我的视图</div>${grp("我的视图")}<hr><button data-act="ai-view">✦ 让 AI 定制视图…</button>`);
}
function openAiView(){
  openModal({title:"让 AI 定制视图（原型占位）",ok:"生成视图（示意）",submit:false,width:"560px",
    body:`<input class="inp" id="aiq" data-autofocus value="按仓库看 GLM 的首轮通过率和重跑次数" aria-label="想看什么">
    <div class="md-blk"><small>将组合成</small>指标：<span class="cat">首轮通过率</span> <span class="cat">验证花费 · 重跑</span><br>维度：<span class="cat">仓库</span> · 筛选：<span class="cat">模型 = GLM</span> <span class="cat">30 天</span></div>
    <p class="sm muted">AI 只能组合「指标与维度说明」里列出的指标和维度，不能新造口径；视图只影响你看什么，不改任何任务状态。</p>`,
    onOk:()=>{const id="ai-"+(S.views.length+1);S.views.push({id,name:"GLM 按仓库（AI 生成）",dim:"repo",filter:{model:"GLM"},metrics:"首轮通过率 · 验证花费（重跑）",group:"我的视图"});go(`/stats/views/${id}`);toast("已生成（示意），在「我的视图」里")}});
}
