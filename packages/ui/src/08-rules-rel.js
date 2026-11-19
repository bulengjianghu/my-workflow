/* ════════════ 规则（Z8：路径规则 / 回归场景 / 图解标准） ════════════ */
let RF=null;
function renderRules(){
  const q=CUR.qs, view=q.get("view")||"paths", repo=q.get("repo")||"h5player";
  const sugg=[S.pol["ap-462"],S.pol["ap-470"]].filter(p=>!S.polDone[p.id]);
  const seg=`<div class="seg">${[["paths","路径规则"],["scenarios","回归场景"],["explain","图解标准"]].map(([k,l])=>`<a class="${view===k?"on":""}" href="#/rules?view=${k}&repo=${repo}">${l}</a>`).join("")}</div>
    <select class="sel" data-act="rule-repo" aria-label="仓库"><option ${repo==="h5player"?"selected":""}>h5player</option><option ${repo==="media-platform"?"selected":""}>media-platform</option></select>`;
  let body="";
  if(view==="paths"){
    const rs=S.rules.filter(r=>r.repo===repo);
    body=`${sugg.length&&repo==="h5player"?`<div class="card pad sugg"><h3>建议 · ${sugg.length} 条待批 <small class="faint">只读；批准 / 驳回在等你的审批卡里做</small></h3>${sugg.map(p=>`<div class="sugg2"><span><b>${esc(p.title)}</b> · ${esc(p.one)}</span><a class="golink" href="#/waiting/${p.id}">去批 →</a></div>`).join("")}</div>`:""}
      <div class="card"><table class="tbl rules"><thead class="sthead"><tr><th>改到哪里</th><th>必须有</th><th>什么时候验</th><th>高风险</th><th>来源</th><th class="r">近 30 天命中</th></tr></thead><tbody>
      ${rs.map(r=>`<tr class="click" data-act="rule-edit" data-id="${r.id}" tabindex="0"><td class="mono">${esc(r.path)}</td><td>${esc(r.need)}</td><td>${esc(r.when)}${r.whenNote?`<br><small class="faint">${esc(r.whenNote)}</small>`:""}</td><td>${r.risk?`<span class="chg">高风险 · ${esc(r.risk)}</span>`:'<span class="faint">—</span>'}</td><td class="sm">${esc(r.src)}</td><td class="r num">${r.hits}</td></tr>`).join("")}</tbody></table></div>
      <p class="xs faint" style="margin-top:12px">也按方案里写的影响范围匹配；命中多条取并集。「高风险」是图解用大版的依据。人手改直接生效、留历史；智能体提的改动走等你里的审批卡。</p>`;
  }else if(view==="scenarios"){
    body=`<div class="card"><table class="tbl"><thead class="sthead"><tr><th>场景</th><th>来源缺陷</th><th>平台</th><th>判据</th><th>最近一次</th><th>挂在哪</th></tr></thead><tbody>
      ${SCENARIOS.map(s=>`<tr class="click" data-act="scen" data-id="${s.id}" tabindex="0"><td><span class="scn">${esc(s.name)}</span></td><td>${esc(s.bug)}</td><td>${esc(s.plat)}</td><td class="sm">${esc(s.crit)}</td><td class="sm">${esc(s.last)}</td><td class="sm">${esc(s.on)}</td></tr>`).join("")}</tbody></table></div>
      <p class="xs faint" style="margin-top:12px">回归场景可以挂在规则上合入前跑，也可以只在发版候选包上跑（如 ↺#431）。</p>`;
  }else{
    // 第 17 版 X4：卡片和图解不限字数、不限格式；这里只讲原则，看不看得懂由人反馈
    body=`<div class="card pad"><h3>图解只给原则，不限字数</h3>
      <ul class="bul2"><li><b>开始门的任务图解</b>讲任务：现在怎样 → 做完怎样、不做什么、怎么算做到；推断出来要人确认的就地标出来。</li>
      <li><b>放行门的方案图解</b>画在任务图解的同一副骨架上，每个节点写这次怎么解决的；并发、加锁这类机制画出来；和约定不一样的地方标在图上。</li>
      <li><b>多图少文</b>：能画的不写段落；对得上的一句话带过，不一样的才展开。</li>
      <li><b>通俗易懂</b>：对着没看过代码的人讲；代码位置放进可点的引用，正文写大白话。</li>
      <li><b>篇幅跟着事情走</b>：事情复杂就写长，不凑字、也不为显短硬删内容。没有字数上限。</li></ul>
      <p class="xs faint">GIX 只核对两类事实：引用点得到（代码位置格式、检查项真实存在）、页面能用（有内容、不引外部资源）。讲没讲清楚由人看了反馈：看不懂就追问，问了还不懂就打回。</p></div>
      <div class="card"><div class="sec-h pad16"><h3>技术名词表 · ${TERMS.length} 行</h3><small>只是改写建议，不拦；项目可编辑，改了立即生效、留历史</small><button class="btn sm sp" data-act="term-add">＋ 加词</button></div>
        <table class="tbl"><thead><tr><th>名词</th><th>改用</th></tr></thead><tbody>${TERMS.map(r=>`<tr><td>${esc(r[0])}</td><td class="sm">${esc(r[1])}</td></tr>`).join("")}</tbody></table></div>`;
  }
  const fold=store.get("gix-rules-purpose")==="closed";
  return `<div class="page"><div class="purpose"><h2>改到哪里，至少要怎么证明。每个合入请求都对照这里。</h2>${fold?"":`<div class="icons"><span><i>▣</i>守下限：规则要求的检查项自动带上、智能体删不掉</span><span><i>◇</i>没有任务的合入也知道该验什么</span><span><i>↺</i>漏网教训落在这里</span><span><i>✎</i>图解按这里的标准核对</span></div>`}<button class="tlink" data-act="purpose-fold">${fold?"展开说明":"收起说明"}</button></div>
    <div class="stk">${seg}</div>${body}</div>`;
}
function openRuleEdit(id){
  const r=S.rules.find(x=>x.id===id); if(!r)return;
  RF={id,path:r.path,need:r.need,when:r.when,risk:r.risk,reason:""};
  openDrawer(`<div class="dr-h"><div class="grow"><h3>编辑路径规则</h3><div class="sub">人手改直接生效、留历史；之后的判定按新规则算</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>
    <div class="dr-b"><div class="field"><label class="f">改到哪里</label><input class="inp mono" value="${esc(r.path)}" data-act="rf-path"></div>
    <div class="field"><label class="f">必须有</label><div class="row wrap">${CATS.filter(c=>c!=="弱网真机").map(c=>`<label class="chk"><input type="checkbox" ${r.need.includes(c)?"checked":""}> ${c}</label>`).join("")}</div></div>
    <div class="field"><label class="f">什么时候验</label><div class="seg">${["合入前","合入后","发版时"].map(w=>`<button class="${r.when.startsWith(w)?"on":""}">${w}</button>`).join("")}</div></div>
    <div class="field"><label class="chk"><input type="checkbox" ${r.risk?"checked":""}> 高风险（命中它的任务图解用大版）</label></div>
    <div class="field"><label class="f">理由</label><textarea class="ta" data-act="rf-reason" placeholder="为什么改"></textarea></div>
    <div class="field"><label class="f">历史</label><p class="sm muted">${esc(r.src)} · 近 30 天命中 ${r.hits} 次</p></div></div>
    <div class="dr-f"><span class="sp"></span><button class="btn" data-act="close-drawer">取消</button><button class="btn primary" data-act="rf-save" data-submit>保存</button></div>`,"rule",{cls:"narrow"});
}
function openScen(id){const s=SCENARIOS.find(x=>x.id===id);openDrawer(`<div class="dr-h"><div class="grow"><h3>${esc(s.name)}</h3><div class="sub">来源缺陷 ${esc(s.bug)} · ${esc(s.plat)}</div></div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div><div class="dr-b"><dl class="kv"><dt>判据</dt><dd>${esc(s.crit)}</dd><dt>最近一次</dt><dd>${esc(s.last)}</dd><dt>挂在哪</dt><dd>${esc(s.on)}</dd></dl></div>`,"scen",{cls:"narrow"})}

/* ════════════ 发版（Z11） ════════════ */
const MXCOL=["自动测试","本机冒烟","iPhone 真机","Android 真机","人工看","改前红"];
function mxCell(v){
  const m={ok:'<span class="mxo ok">●</span>',na:'<span class="faint">—</span>',rmiss:'<span class="mxo miss">○</span> <small>规则要求没有</small>',miss1:'<span class="mxo miss">○</span> <small>1</small>',fail1:'<span class="mxo bad">✕</span> <small>1</small>',post:'<span class="faint">· 合入后</span>',waiver:'<span class="chg">豁免 · 待批</span>',waiverok:'<span class="okt">豁免 · 已批</span>'};
  return m[v]||esc(v);
}
function renderReleases(){
  const ver=CUR.parts[1];
  if(!ver){
    const rows=Object.values(S.rel).sort((a,b)=>b.ver.localeCompare(a.ver,undefined,{numeric:true})).map(r=>{const b=blockSplit(r.ver);const vc=r.vchk?`${r.vchk.filter(v=>v.st==="ok").length} / ${r.vchk.length} 通过`:r.planning?"还没到":"4 / 4 通过";const n=r.tasks?r.tasks.length-r.moved.length:r.count;
      return `<tr class="click" data-href="#/releases/${r.ver}" tabindex="0"><td><b>${r.ver}</b></td><td>${esc(r.st)}</td><td class="r num">${n}</td><td class="r num">${r.planning?'<span class="faint">规划中不算</span>':r.shipped?"—":`<b class="badt">${b.n}</b>`}</td><td>${vc}</td><td>${r.waivers&&r.waivers.some(w=>w.st==="pending")?`<a class="golink" href="#/waiting/wv-496">待你批 1 个豁免 →</a>`:'<span class="faint">—</span>'}</td></tr>`}).join("");
    return `<div class="page"><div class="page-h"><div><h1>发版</h1><p class="concl-line">5.2.8 ${esc(blockSentence("5.2.8"))}</p></div></div><div class="card"><table class="tbl"><thead><tr><th>版本</th><th>状态</th><th class="r">任务数</th><th class="r">阻塞</th><th>版本级检查</th><th>待你批</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
  const r=S.rel[ver]; if(!r)return `<div class="page"><p>没有版本 ${esc(ver)}</p></div>`;
  if(r.shipped)return `<div class="page"><div class="page-h"><div><h1>${ver} · 已发</h1><p class="concl-line">${r.count} 个任务 · ${r.shipped} 发版 · 版本级检查 4 / 4 通过</p></div></div><p><a href="#/releases">回发版列表</a></p></div>`;
  const tasks=r.tasks.filter(k=>!r.moved.includes(k)).map(T);
  if(r.planning)return `<div class="page"><div class="page-h"><div><h1>${ver} · 规划中</h1><p class="concl-line">${tasks.length} 个任务 · 规划中的版本不算阻塞 · 版本级检查还没到</p></div></div><div class="card"><table class="tbl"><thead><tr><th>任务</th><th>门</th></tr></thead><tbody>${tasks.map(t=>`<tr class="click" data-href="#/tasks/${t.key}" tabindex="0"><td><span class="tid">${esc(t.ref)}</span> ${esc(t.title)}</td><td>${gateTag(gate(t),true)}</td></tr>`).join("")}</tbody></table></div></div>`;
  const b=blockers(ver), bs=blockSentence(ver), wv=r.waivers.find(w=>w.st==="pending");
  const mx=tasks.map(t=>{const row=r.mx[t.key].slice();const w=r.waivers.find(w=>w.task===t.key);if(w&&w.st==="approved")row[3]="waiverok";
    const dep=(t.deps||[]).filter(d=>!T(d).merged);
    return `<tr><td class="mxf"><a href="#/tasks/${t.key}"><span class="tid">${esc(t.ref)}</span> ${esc(t.title)}</a>${dep.length?`<br><small class="warnt">依赖 ${T(dep[0]).ref} 未合入</small>`:""}</td><td>${t.merged?gateTag({k:"merged"},true):gateTag(gate(t),true)}</td>${row.map(v=>`<td class="c">${mxCell(v)}</td>`).join("")}<td class="r">${t.merged?"":`<button class="btn sm ghost" data-act="move-out" data-ver="${ver}" data-key="${t.key}">移出本版</button>`}</td></tr>`}).join("");
  const vok=r.vchk.filter(v=>v.st==="ok").length;
  return `<div class="page"><div class="page-h"><div><h1>${ver} 就绪一览</h1><p class="concl-line">${tasks.length} 个任务 · <b class="${b.length?"badt":"okt"}">${esc(bs)}</b></p></div><div class="sp row"><a class="sm" href="#/stats?range=90">看 ${ver} 的统计 →</a><button class="btn primary" data-act="mark-ok" data-ver="${ver}" ${b.length?"disabled":""} data-submit>标记可发</button></div></div>
    <div class="cbar ${b.length?"bad":"ok"}">${esc(bs)}${wv?` · <a class="golink" href="#/waiting/wv-496">去批豁免</a>`:""}</div>
    <div class="card"><div class="tw"><table class="tbl mx"><thead><tr><th>任务</th><th>门</th>${MXCOL.map(c=>`<th class="c">${c}</th>`).join("")}<th></th></tr></thead><tbody>${mx}</tbody></table></div></div>
    <div class="card pad" id="vchk" style="margin-top:16px"><div class="sec-h"><h3>版本级检查 · ${vok} / ${r.vchk.length} 通过</h3><small>验的是 ${ver} ${esc(r.rc)}</small></div>
      <table class="tbl"><thead><tr><th>编号</th><th>检查</th><th>类别 · 平台</th><th>状态</th><th>证据</th><th>说明</th><th></th></tr></thead><tbody>${r.vchk.map(v=>`<tr><td class="mono">${v.id}</td><td>${esc(v.name)}</td><td class="sm">${esc(v.cat)}</td><td>${stTag(v.st)}</td><td>${tierTag(v.tier)}</td><td class="sm">${esc(v.note)}</td><td>${v.st!=="ok"?`<button class="btn sm" data-act="copy-vchk" data-name="${esc(v.name)}">复制补跑指令</button>`:""}</td></tr>`).join("")}</tbody></table>
      <p class="xs faint">GIX 不跑检查；候选包换了要在新包上重跑。</p></div>
    <div class="rgrid2" style="margin-top:16px"><div class="card pad"><h3>阻塞项 · ${b.length}</h3><ol class="blk">${b.map(x=>`<li>${x.k==="task"?`<a href="#/tasks/${x.task}">${esc(x.text)}</a> — ${esc(x.why)}`:x.k==="waiver"?`${esc(x.text)} → <a class="golink" href="#/waiting/${x.id}">去批</a>`:`${esc(x.text)} → <button class="tlink" data-act="copy-vchk" data-name="↺#470 回直播延迟不为负">复制补跑指令</button>`}</li>`).join("")}</ol></div>
      <div class="card pad"><h3>豁免</h3>${r.waivers.map(w=>`<p class="sm">${esc(w.text)} · ${w.st==="pending"?'<span class="chg">待批</span>':'<span class="okt">已批</span>'}</p>`).join("")}${r.moved.length?`<h3 style="margin-top:12px">已移出本版</h3>${r.moved.map(k=>`<p class="sm">${esc(T(k).ref)} ${esc(T(k).title)}</p>`).join("")}`:""}</div></div></div>`;
}

/* ════════════ 统计（Z12，只看不改） ════════════ */
function renderStats(){
  const q=CUR.qs, dim=q.get("dim")||"release", range=q.get("range")||"90";
  const drill=(label,qs)=>`#/tasks?from=stats&label=${encodeURIComponent(label)}&${qs}`;
  const DRL={pass:"ids=505,498,470,496,511",evid:"ids=470,480",reuse:"ids=488",leak:"ids=470,501",ask:"ids=501,520,521,480"};
  const cards=STATS.cards.map(c=>`<div class="mcard"><small>${c.t}</small><a class="big dl" href="${c.k==="byp"?"#/waiting/by-299":drill(c.t+"（当前列表里的）",DRL[c.k])}">${esc(c.big)}</a><span class="n">${esc(c.n)}</span><p>${esc(c.note)}</p></div>`).join("");
  const tabs=[["release","版本"],["attribution","归因"],["model","模型"],["change","改动类型"],["cost","花费分布"]];
  let tbl="";
  const bar=(v,max)=>`<span class="hbar"><i style="width:${Math.round(v*100/max)}%"></i></span>`;
  if(dim==="release"){const max=Math.max(...STATS.release.map(r=>r[5]));tbl=`<table class="tbl"><thead><tr><th>版本</th><th class="r">任务</th><th>首轮过门</th><th class="r">复用</th><th>花费</th><th class="r">漏网</th></tr></thead><tbody>${STATS.release.map(r=>`<tr><td><a href="${drill("版本 "+r[0],r[0].startsWith("5.2.8")||r[0].startsWith("5.2.9")?"rel="+r[0]:"ids=511,520")}">${esc(r[0])}</a></td><td class="r num">${r[1]}</td><td>${r[2]}${r[3]?` <small class="faint">${esc(r[3])}</small>`:""}</td><td class="r num">${r[4]}</td><td>${bar(r[5],max)} ${yuan(r[5])}</td><td class="r num">${r[6]}</td></tr>`).join("")}<tr class="sum"><td>合计</td><td class="r">44</td><td>27/42</td><td class="r">23</td><td>¥251.1</td><td class="r">8</td></tr></tbody></table>`}
  if(dim==="attribution")tbl=`<table class="tbl"><thead><tr><th>归因</th><th class="r">漏网</th><th>任务</th><th></th></tr></thead><tbody>${STATS.attr.map(a=>`<tr><td>${a[0]}</td><td class="r num">${bar(a[1],4)} ${a[1]}</td><td class="sm">${esc(a[2])}</td><td>${a[0]==="漏写检查项"?'<a class="golink" href="#/waiting/ap-470">去批 →</a>':""}</td></tr>`).join("")}<tr class="sum"><td>合计</td><td class="r">8</td><td></td><td></td></tr></tbody></table>`;
  if(dim==="model")tbl=`<table class="tbl"><thead><tr><th>执行端主要模型</th><th class="r">判定过的任务</th><th>首轮过门</th></tr></thead><tbody>${STATS.model.map(m=>`<tr><td>${m[0]}</td><td class="r num">${m[1]}</td><td>${bar(+m[2].split("/")[0],+m[2].split("/")[1])} ${m[2]}</td></tr>`).join("")}</tbody></table>`;
  if(dim==="change")tbl=`<table class="tbl"><thead><tr><th>改动类型（按命中规则）</th><th class="r">任务</th><th>首轮过门</th></tr></thead><tbody>${STATS.change.map(m=>`<tr><td class="mono">${m[0]}</td><td class="r num">${m[1]}</td><td>${bar(+m[2].split("/")[0],+m[2].split("/")[1])} ${m[2]}</td></tr>`).join("")}<tr class="sum"><td>合计</td><td class="r">42</td><td>27/42</td></tr></tbody></table>`;
  if(dim==="cost"){const ts=S.tasks.filter(t=>t.cost).slice().sort((a,b)=>b.cost-a.cost);tbl=`<p class="sm" style="margin-bottom:12px">44 个任务，中位 1 小时 40 分 · 约 ¥5.6；九成 ≤ 4 小时 · ≤ ¥15；当前最长 #488（5 小时 20 分 · ¥18.6）。</p><table class="tbl"><thead><tr><th>任务</th><th>耗时</th><th>花费</th></tr></thead><tbody>${ts.map(t=>`<tr class="click" data-href="#/tasks/${t.key}" tabindex="0"><td><span class="tid">${esc(t.ref)}</span> ${esc(t.title)}</td><td>${esc(t.dur)}</td><td>${bar(t.cost,18.6)} ${yuan(t.cost)}</td></tr>`).join("")}</tbody></table>`}
  return `<div class="page"><div class="page-h"><div><h1>统计</h1><p class="concl-line">近 ${range} 天 · 含 5.2.5–5.2.9 与不进版本的任务 · 只看不改</p></div></div>
    <div class="stk"><div class="seg">${["7","30","90"].map(r=>`<a class="${range===r?"on":""}" href="#/stats?range=${r}&dim=${dim}">${r} 天</a>`).join("")}</div><select class="sel" aria-label="仓库"><option>全部仓库</option><option>h5player</option><option>media-platform</option></select><select class="sel" aria-label="视图"><option>内置视图</option><option disabled>让 AI 定制视图…（二期）</option></select></div>
    <div class="mcards">${cards}</div>
    <div class="card" style="margin-top:16px"><div class="tabs">${tabs.map(([k,l])=>`<a class="${dim===k?"on":""}" href="#/stats?range=${range}&dim=${k}">${l}</a>`).join("")}</div><div class="pad16">${tbl}</div></div>
    <details class="fold" style="margin-top:16px"><summary>指标与维度说明</summary><div class="sm muted" style="padding:8px 0 0 16px">首轮过门率 = 第一次请求判定就过门的任务 / 期内至少判定过一次的任务。问人 = 方案阶段发问过的任务；打回 = 合入审阅时被「要改」的任务（分母 = 已合入）。0 样本写「—」，样本少于 3 加「样本少」。</div></details></div>`;
}
