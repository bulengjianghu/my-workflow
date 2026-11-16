"use strict";
/* ════════════ 派生计算 ════════════ */
const T=id=>S.tasks[id];
const L=id=>S.leads.find(x=>x.id===id);
const cardOf=id=>S.cards.find(c=>c.id===id);
const cardsOfTask=tid=>S.cards.filter(c=>c.task===tid);
const STAGE_KINDS=["lx","plan","verify","pv"];
const stageCardOf=tid=>S.cards.find(c=>STAGE_KINDS.includes(c.kind)&&c.task===tid);
const badgeCount=()=>S.cards.length;
const curTasks=()=>Object.values(S.tasks).filter(t=>t.cur&&!t.shelved&&!t.rejected);
const KIND_FULL={lx:"立项卡",plan:"方案卡",verify:"验证卡",pv:"方案与验证卡",attr:"归因卡",bypass:"绕过卡"};
const KIND_SHORT={lx:"立项",plan:"方案",verify:"验证",pv:"方案与验证",attr:"归因",bypass:"绕过"};
const APPR_SUB={standard:"改标准",waiver:"豁免",rule:"规则变更"};
function cardKindLabel(c,short){if(c.kind==="appr")return `${short?"审批":"审批卡"} · ${APPR_SUB[c.sub]}`;return (short?KIND_SHORT:KIND_FULL)[c.kind]}
const FILTERS=[["all","全部"],["lx","立项"],["pvg","方案与验证"],["attr","归因"],["appr","审批"],["bypass","绕过"]];
const inFilter=(c,f)=>f==="all"||(f==="pvg"?["plan","verify","pv"].includes(c.kind):c.kind===f);
/* 档位与关 */
function lxGate(t){return !(t.lxSkip||t.level==="XS")}
function confirmTotal(t){return (lxGate(t)?1:0)+({L:2,M:1,S:1,XS:0})[t.level]}
function hasPlanGate(t){return t.level==="L"||t.level==="M"}
function hasVerifyGate(t){return t.level!=="XS"}
/* 检查项类别（规则表六种） */
function kindCats(k){if(k==="弱网真机")return ["iPhone 真机","Android 真机"];return [k]}
function ruleObjs(t){return S.rules.filter(r=>r.repo===t.repo&&t.rules.includes(r.path))}
function ruleReq(t){
  const cats=new Set(), scen=new Set();
  ruleObjs(t).forEach(r=>{r.checks.forEach(c=>cats.add(c));r.scen.forEach(s=>scen.add(s))});
  return {cats:[...cats],scen:[...scen]};
}
const isExplainTask=id=>!!EXPLAIN[id];
/* 验证清单（来自验证图解 JSON） */
function verifyList(t){
  const X=EXPLAIN[t.id]; if(!X)return [];
  return X.checks.map(c=>{
    const cats=kindCats(c.kind), sid=c.regression?t.id:null;
    let req=c.need_tier||"独立";
    if(c.kind==="单测"&&c.before&&c.before.result==="red")req+=" · 要改前红";
    else if(c.kind==="单测"&&c.role==="护栏")req+=" · 护栏（改前改后都要绿）";
    if(c.when==="合入后验收")req+=" · 合入后验收";
    return {id:c.id,name:c.name,cats,sid,req,sub:`${cats.join(" · ")}${sid?` · ↺${sid}`:""} · ${req}`,raw:c};
  });
}
function coverage(t,items){
  const R=ruleReq(t), have=new Set(); items.forEach(x=>{(x.cats||[x.cat]).forEach(c=>have.add(c));if(x.sid)have.add("↺"+x.sid)});
  const need=R.cats.concat(R.scen.map(s=>"↺"+s));
  const miss=need.filter(n=>!have.has(n));
  const tagged=new Set(items.filter(x=>(x.cats||[x.cat]).some(c=>R.cats.includes(c))||(x.sid&&R.scen.includes(x.sid))).map(x=>x.id));
  return {need,miss,tagged,rules:ruleObjs(t).map(r=>r.path)};
}
function covLine(t,items){
  const cv=coverage(t,items); if(!cv.need.length)return "";
  const nm=s=>s.startsWith("↺")?`${s} ${(S.scen[s.slice(1)]||SCEN_DEF[s.slice(1)]||{}).name?.replace(/^B-\d+ /,"")||""}`:s;
  if(!cv.miss.length)return `<p class="rok" style="margin-top:8px">规则要求（<span class="mono">${esc(cv.rules.join(" + "))}</span>）：${esc(cv.need.join(" · "))} —— 都已覆盖</p>`;
  return `<div class="rmiss" style="margin-top:8px" data-rmiss>✕<div>规则要求 · 清单里没有：${esc(cv.miss.map(nm).join("、"))}<small>规则 <span class="mono">${esc(cv.rules.join(" + "))}</span> 要求 ${esc(cv.need.join(" + "))}；不拦确认，也可以「要改」让智能体补上。</small></div></div>`;
}
/* 检查项页签行 */
function explainRows(t){
  const X=EXPLAIN[t.id]; if(!X)return [];
  const lockFp=t.lock.test?.fp;
  return verifyList(t).map(v=>{const c=v.raw, ev=c.evidence;
    const accept=c.when==="合入后验收";
    const row={id:c.id,name:c.name,cat:v.cats.join(" · "),cats:v.cats,sid:v.sid,req:v.req.replace(" · 合入后验收",""),st:"idle",note:accept?"合入后验收":t.stage<=3?"等确认后实现":"实现中",tier:null,fromX:true,accept};
    if(!ev){row.ev={empty:accept?"合入后在验收环境里由人勾选（浅色 / 深色 × 宽屏 / 窄屏四格）。":"还没有证据。"};return row}
    const src=ev.source;
    row.ev={source:"—",got:"—",store:"active",assert:c.expect,fp:"—",
      snippet:{path:src.file,range:`L${src.start}–${src.start+src.lines.length-1}`,note:lockFp?`截自测试 ${lockFp} · 已锁定`:(src.state||"草稿")==="草稿"?"草稿 · 还没写进代码，实现时照它先写":t.type==="bug"?"现有 · 复现时写的 · 还没锁定":`现有 · 截自提交 ${src.commit} · 还没锁定`,start:src.start,hl:src.highlight,lines:src.lines},
      runs:(ev.runs||[]).map(r=>({title:`${r.label} · 记录 ${r.record}`,tier:TIER_OF[r.tier]||null,verdict:r.result==="red"?"✕ 红 · 在判断条件上":"● 绿",lines:r.output,expected:r.expected,actual:r.actual}))};
    return row;
  });
}
function checkData(t){
  if(isExplainTask(t.id)){if(!t.designReady&&t.id==="B-17")return null;return {commits:["当前"],rows:{"当前":explainRows(t)}}}
  return t.checks;
}
function rowsOf(t,commit){const d=checkData(t);if(!d)return [];return d.rows[commit||d.commits[0]]||[]}
function verifyRows(t){return rowsOf(t).filter(r=>r.cat!=="兜底"&&!r.waiver&&!r.accept)}
function covItems(t,rows){return rows.filter(r=>!r.ruleMiss).map(r=>({id:r.id,cats:r.cats||[r.cat],sid:r.sid})).concat((t.acceptItems||[]).map((x,i)=>({id:"验收"+i,cats:[x.name.split(" · ")[0]]})))}
function ruleMissRows(t){
  const rows=rowsOf(t); if(!rows.length)return [];
  const cv=coverage(t,covItems(t,rows));
  return cv.miss.map(m=>({id:"规则要求",name:m.startsWith("↺")?`${m} ${(S.scen[m.slice(1)]||{}).name?.replace(/^B-\d+ /,"")||""}`:m,cat:m.startsWith("↺")?"回归场景":m,req:"规则要求",st:"miss",note:"清单里没有",tier:null,ruleMiss:true,ev:{empty:`命中规则 ${cv.rules.join(" + ")} 要求「${m}」，但验证清单里没有对应检查项；合入前关口计为缺证据。`}}));
}
const ST_ORDER={ok:0,miss:1,part:2,fail:3,env:4,conf:5,idle:6};
function verifyOf(t){
  if(t.level==="XS"&&!checkData(t))return {txt:"不要求",dots:""};
  if(t.observing)return {txt:`复现 ${t.repro.hits.length}/${t.repro.n}`,dots:""};
  if(t.type==="bug"&&t.stage<=2&&t.repro)return {txt:`复现 ${t.repro.hits.length}/${t.repro.n}`,dots:""};
  const rows=verifyRows(t).concat(ruleMissRows(t));
  if(!rows.length||t.stage<=3)return {txt:"未开始",dots:""};
  const ok=rows.filter(r=>r.st==="ok").length;
  const sorted=rows.slice().sort((a,b)=>ST_ORDER[a.st]-ST_ORDER[b.st]);
  return {txt:`${ok}/${rows.length}`,dots:`<span class="vdots">${sorted.map(r=>`<i class="${r.st}"></i>`).join("")}</span>`,rows:sorted};
}
const pendingApprOf=(t,check)=>S.cards.find(c=>c.kind==="appr"&&c.task===t.id&&(!check||c.check===check));
/* 关口四段：确认卡 · 合入前 · 任务验收 · 发版 */
function gateOf(t,noRel){
  const g={};
  const sc=stageCardOf(t.id), total=confirmTotal(t);
  const skip=[]; if(t.lxSkip)skip.push(`立项 免 · ${t.lxSkip.k}`); if(t.level==="XS")skip.push("规则免确认");
  g.confirm={passed:t.cardsPassed,total,skip,pending:!!sc,recheck:sc&&sc.recheck};
  const byp=S.bypasses.find(b=>b.task===t.id);
  const m={mr:t.mr||(byp&&byp.mr),items:[],missing:0,commit:t.checks?.commits?.[0]||""};
  if(byp){m.state="byp";m.label=`绕过 · ${byp.mr} · ${byp.state==="registered"?"已补登记，补跑中":"未处理"}`;m.byp=byp}
  else if(t.merged){m.state="merged";m.label="已合入"}
  else{
    m.items=verifyRows(t).map(r=>({r,pend:r.pend&&cardOf(r.pend)})).concat(ruleMissRows(t).map(r=>({r})));
    m.missing=m.items.filter(x=>x.r.st!=="ok").length;
    m.pendN=m.items.filter(x=>x.pend).length;
    if(!t.mr){m.state="none";m.label="还没有合入请求"}
    else if(sc&&sc.recheck){m.state="block";m.label="受阻 · 等重新确认"}
    else if(m.missing){m.state="block";m.label=`受阻 · ${m.missing} 项${m.pendN?`（${m.pendN} 项审批中，驳回仍阻塞）`:""}`}
    else{m.state="ok";m.label="通过 · 可合入"}
  }
  g.merge=m;
  const a={items:t.acceptItems||[]};
  if(t.done){a.state="ok";a.label="通过"}
  else if(t.merged||byp){const n=a.items.filter(x=>x.st!=="ok").length;a.state=n?"wait":"ok";a.label=n?`${n} 项待跑`:"通过"}
  else{a.state="na";a.label="还没到"}
  g.accept=a;
  const rel=t.ver&&S.releases[t.ver];
  g.release={ver:t.ver,rel,label:!t.ver?"版本未定":!rel?"不进版本":rel.status==="已发"?"已发":rel.status==="可发"?"可发":`${rel.status}${rel.status==="准备中"&&!noRel?` · ${relBlocks(rel).length} 项阻塞`:""}`};
  if(sc||t.stage<=3)g.cur="confirm";
  else if(byp)g.cur="accept";
  else if(!t.merged)g.cur="merge";
  else g.cur="accept";
  return g;
}
function gateCls(s){return s==="ok"||s==="merged"?"ok":s==="block"?"fail":s==="byp"?"byp":s==="wait"?"miss":"idle"}
function gateTag(t){
  const g=gateOf(t);
  if(t.level==="XS"&&g.cur==="confirm")return '<span class="faint">—</span>';
  if(g.cur==="confirm"){const c=g.confirm;return `<span class="sm"><span class="muted">确认卡</span> <b class="num">${c.passed} / ${c.total}</b>${c.pending?' <span style="color:var(--human);font-weight:600">· 等你</span>':t.observing?' <span class="faint">· 观测中</span>':""}</span>`}
  if(g.cur==="merge"){const m=g.merge;if(m.state==="none")return `<span class="sm"><span class="muted">合入前</span> <span class="faint">还没有合入请求</span></span>`;return `<span class="sm muted">合入前</span> <span class="st ${gateCls(m.state)}">${m.state==="block"?"✕ ":""}${esc(m.mr)} ${esc(m.label.replace(/（.*）/,""))}</span>`}
  const a=g.accept,m=g.merge;
  if(m.state==="byp")return `<span class="st byp">⤳ ${esc(m.label)}</span>`;
  return `<span class="sm muted">任务验收</span> <span class="st ${gateCls(a.state)}">${a.state==="wait"?"○ ":""}${esc(a.label)}</span>`;
}
/* ── 阶段条（一生八格） ── */
function humCells(t){
  const c=stageCardOf(t.id); if(!c)return [];
  return c.kind==="lx"?[1]:c.kind==="plan"?[2]:c.kind==="verify"?[3]:[2,3];
}
function stageCells(t){
  const hum=humCells(t), st=t.stage;
  return STAGES.map((n,i)=>{
    let cls="",label=n,dot=null;
    if(i===1){dot=lxGate(t)?"on":"off";if(t.lxSkip){cls="skip";label=`免 · ${t.lxSkip.k}`}else if(t.level==="XS"){cls="skip";label="免 · 极小档"}}
    if(i===2){dot=hasPlanGate(t)?"on":"off";if(t.level==="S"){cls="skip";label="不出方案"}else if(t.level==="XS"){cls="skip";label="免 · 极小档"}}
    if(i===3){dot=hasVerifyGate(t)?"on":"off";if(t.level==="XS"){cls="skip";label="免 · 极小档"}}
    if(cls!=="skip"){
      if(t.done)cls=i===7?"alldone":"done";
      else if(hum.includes(i))cls="hum";
      else if(t.observing&&i===st){cls="obs";label="方案 · 观测中"}
      else if(i<st&&!(hum.length&&i>=Math.min(...hum)))cls="done";
      else if(i===st&&!hum.length)cls="cur";
    }
    return {cls,label,dot,i,name:n};
  });
}
function lxSkipTitle(t){return t.lxSkip?`立项 免 · ${t.lxSkip.k}：${t.lxSkip.why}`:t.level==="XS"?"按规则 docs/** 极小档：规则免确认（立项也免）":""}
function stageBar(t,mini){
  const cells=stageCells(t);
  const subs=t.type==="bug"&&t.sub&&!mini;
  const subTxt=subs?["repro","cause","trace"].map((k,i)=>{const nm=["复现","根因","查来源"][i],s=t.sub[k];return s==="done"?`<span class="ok">${nm} ✓</span>`:s==="cur"?`<b>${nm}</b>`:nm}).join(" · "):"";
  const tip=cells.map(c=>`${c.label}${c.cls==="done"||c.cls==="alldone"?" ✓":c.cls==="hum"?"（等你）":c.cls==="cur"?"（现在）":c.cls==="obs"?"（观测中）":""}`).join(" · ");
  const skips=!mini&&cells.some(c=>c.cls==="skip");
  return `<div class="stg ${mini?"mini":""} ${subs||skips?"has-subs":""}" ${mini?`title="${esc(tip)}"`:""} role="img" aria-label="一生八格：${esc(tip)}">${cells.map(c=>`<div class="s ${c.cls}" ${c.cls==="skip"&&c.i===1?`title="${esc(lxSkipTitle(t))}"`:""}><div class="sc">${esc(c.cls==="skip"&&!mini?c.name:c.label)}</div>${c.cls==="skip"&&!mini?`<div class="skn">${esc(c.label)}</div>`:""}${c.dot?`<span class="hd ${c.dot==="off"?"off":""}" title="${c.dot==="on"?"人关：这一格要你确认":"人关：本任务免"}"></span>`:""}${subs&&c.i===2?`<div class="subs">${subTxt}</div>`:""}</div>`).join("")}</div>${mini?"":`<div class="stg-names">${cells.filter(c=>c.cls==="hum"||c.cls==="cur"||c.cls==="obs").map(c=>`<span>现在：${esc(c.label)}</span>`).join("")}</div>`}`;
}
function stageName(t){if(t.done)return "已验收";if(t.observing)return "方案 · 观测中";const h=humCells(t);if(h.length===2)return "方案 + 验证设计";return STAGES[h[0]??t.stage]}
function stageCap(t){
  const sc=stageCardOf(t.id), lv=t.levelFrom?`档位 ${esc(LVS[t.levelFrom][0])} → ${lvTag(t.level)}`:lvTag(t.level);
  if(sc){const w=sc.recheck?(sc.recheck==="plan"?"方案有改动，等你重新确认":"测试有改动，等你重新确认"):({lx:"等你立项",plan:"等你确认方案",verify:"等你确认验证设计",pv:"等你确认方案与验证"})[sc.kind];return `<div class="stg-cap hum">${w} · ${lv}</div>`}
  const at=S.cards.find(c=>c.kind==="attr"&&c.task===t.id);
  if(at)return `<div class="stg-cap hum">${esc(stageName(t))} · 等你确认归因</div>`;
  const ap=pendingApprOf(t);
  if(ap)return `<div class="stg-cap hum">${esc(stageName(t))} · ${ap.sub==="waiver"?"发版豁免待批":ap.sub==="standard"?`等你批 ${esc(ap.check)} 判据`:"规则变更待批"}</div>`;
  if(t.observing)return `<div class="stg-cap"><span class="ag">观测中</span> 方案 · 复现 ${t.repro.hits.length}/${t.repro.n}</div>`;
  if(t.done)return `<div class="stg-cap">已验收</div>`;
  if(t.claim)return `<div class="stg-cap">${esc(STAGES[t.stage])} · <span class="ag soft">等领取第 ${t.claim.n} 轮</span> · ${lvTag(t.level)}</div>`;
  if(t.level==="XS")return `<div class="stg-cap">${esc(STAGES[t.stage])} · ${lvTag("XS")} <span title="${esc(lxSkipTitle(t))}">规则免确认</span></div>`;
  return `<div class="stg-cap">${esc(STAGES[t.stage])} · ${lv}</div>`;
}
/* ── 下一步提示条：紫 > 红 > 橙 > 绿 > 灰蓝 ── */
function nextOf(t){
  const sc=stageCardOf(t.id), g=gateOf(t), nr=(t.round?.n||t.roundEnded||0)+1;
  if(sc){
    const qn=questionsOf(sc).length;
    const txt=sc.recheck?(sc.recheck==="plan"?`方案有改动（${sc.from} → ${sc.to}），要你重新确认`:`测试有改动（${sc.fromFp} → ${sc.toFp}），只重看验证图解`)
      :sc.kind==="lx"?`立项：做不做 · 范围 · 档位（立项卡 · 已等 ${waitTxt(sc.wait)}）`
      :sc.kind==="plan"?`确认方案（方案卡 · ${qn} 个问题，含归类）`
      :sc.kind==="verify"?`确认验证设计（验证卡 · ${qn?qn+" 个问题":"没有要你回答的问题"}）`
      :`确认方案与验证（方案与验证卡 · ${qn} 个问题）`;
    const nx=sc.kind==="lx"?`智能体（第 ${nr} 轮 ${t.level==="L"?"方案":t.level==="S"?"验证设计":"方案与验证设计"}）`:sc.kind==="plan"?`智能体（第 ${nr} 轮 验证设计）`:`智能体（第 ${nr} 轮 实现）`;
    return {k:"hum",tag:"等你",text:txt,href:"#/inbox/"+sc.id,go:"去卡片",who:`你 → ${nx}`};
  }
  const ap=pendingApprOf(t);
  if(ap){
    if(ap.sub==="standard"){const m=g.merge;return {k:"hum",tag:"等你",text:`批：${ap.check} 判据 ${ap.before.v.replace(/ /g,"")} → ${ap.after.v.replace(/ /g,"")} · 另外合入前受阻（${m.mr} ${m.missing} 项：${ap.check} 等你批，驳回仍阻塞；${m.items.filter(x=>!x.pend&&x.r.st!=="ok").map(x=>x.r.id).join("、")} 已带入第 ${t.round?.n||nr} 轮）`,href:"#/inbox/"+ap.id,go:"去审批卡",who:`你（审批）→ 智能体（第 ${t.round?.n} 轮补 ${m.items.filter(x=>!x.pend&&x.r.st==="miss").map(x=>x.r.id).join("、")||"缺项"}）→ 证据（Remote）`}}
    if(ap.sub==="waiver")return {k:"hum",tag:"等你",text:`批：5.2.8 豁免 · ${t.id} 不补 Android 真机（发版关口）· 合入前已通过，可以合入 ${t.mr}`,href:"#/inbox/"+ap.id,go:"去审批卡",who:`你（审批）→ 合入 ${t.mr}`};
    return {k:"hum",tag:"等你",text:`批：${ap.title}`,href:"#/inbox/"+ap.id,go:"去审批卡",who:"你（审批）"};
  }
  const at=S.cards.find(c=>c.kind==="attr"&&c.task===t.id);
  if(at)return {k:"hum",tag:"等你",text:"确认漏网归因（智能体建议：漏写检查项）",href:"#/inbox/"+at.id,go:"去卡片",who:"你（确认归因）→ 你（任务验收：合入后人工看 1 项，你勾）"};
  const rows=verifyRows(t);
  const fail=rows.find(r=>r.st==="fail"&&!(r.pend&&cardOf(r.pend)));
  if(fail&&!t.merged)return {k:"bad",tag:"未通过",text:`${fail.id} ${fail.name} · ${fail.note||""}`,href:`#/tasks/${t.id}/checks?row=${fail.id}`,go:"看检查项",who:`智能体（第 ${t.round?.n||nr} 轮）`};
  if(g.merge.state==="block")return {k:"warn",tag:"受阻",text:`合入前受阻：${g.merge.mr} ${g.merge.label.replace("受阻 · ","")}，已带入第 ${t.round?.n||nr} 轮接手资料`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:`智能体（第 ${t.round?.n||nr} 轮）→ 证据（CI、Remote）`};
  if(g.merge.state==="byp")return {k:"warn",tag:"绕过",text:`${g.merge.mr} 没走合入技能直接合入 · ${g.merge.byp.state==="registered"?"已补登记，正在补跑必需检查":"等你处理绕过卡"}`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"证据（CI）"};
  if(g.merge.state==="ok")return {k:"ok",tag:"可合入",text:`合入前通过，可以合入 ${g.merge.mr}`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"你（在 GitLab 合入）"};
  if(t.done)return {k:"ok",tag:"已验收",text:"合入后的任务验收全部通过",who:"—（已结束）"};
  if(g.accept.state==="wait")return {k:"warn",tag:"缺证据",text:`任务验收：${g.accept.label}（合入后跑）`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"你（任务验收：合入后人工看，你勾）"};
  const ag=agentState(t);
  if(ag==="unpushed")return {k:"agent",tag:"做完未推送",text:`等智能体推送并建合入请求 · ${t.watch.text.split(" · ").slice(1).join(" · ")}`,copy:t.id,who:`你（在智能体里说一句）→ 智能体（推送、建合入请求）`};
  if(t.claim)return {k:"agent",tag:"等领取",text:`在智能体里领取 ${t.id} 第 ${t.claim.n} 轮（${t.claim.label}）`,copy:t.id,who:`你（去智能体里说一句）→ 智能体（第 ${t.claim.n} 轮）`};
  if(t.observing)return {k:"agent",tag:"观测中",text:`已加观测，等下次出现（复现 ${t.repro.hits.length}/${t.repro.n}）`,who:"证据（线上观测埋点）→ 智能体（有新记录时 GIX 提醒你再领下一轮）"};
  if(ag==="stuck")return {k:"agent",tag:"卡住",text:`第 ${t.round.n} 轮 ${t.round.label} · ${t.round.rep.replace("前","")}没汇报（超过 6 小时）`,copy:t.id,who:`你（去智能体里看看，或重新领取）→ 智能体（第 ${t.round.n} 轮）`};
  if(t.round)return {k:"agent",tag:"智能体在做",text:`第 ${t.round.n} 轮 ${t.round.label} · ${t.round.rep}汇报`,who:`智能体（第 ${t.round.n} 轮）`};
  return {k:"idle",tag:"下一步",text:`${stageName(t)}`,who:"—"};
}
function nextBar(n,t){
  if(!n)return "";
  const dep=n.copy&&t&&depsOpen(t).length?`<span class="dephint" title="依赖的任务合入前，实现轮会被挡住">依赖 ${esc(depsOpen(t).join("、"))} 还没合入</span>`:"";
  const right=dep+(n.copy?`<button class="btn sm" data-act="copy-claim" data-task="${esc(n.copy)}">${ICON.copy}复制领取指令</button>`:n.href?`<a class="btn sm" href="${esc(n.href)}">${esc(n.go||"去处理")} →</a>`:"");
  const w=t&&t.watch?`<span class="wl">⚠ 需要留意：${esc(t.watch.text)} · <a href="#/tasks/${t.id}/overview#xp">${esc(t.watch.detail)}</a></span>`:"";
  return `<div class="nextwrap"><div class="next ${n.k}"><span class="ic">${esc(n.tag)}</span><span class="t">${esc(n.text)}</span>${right}</div><div class="next-sub"><span>下一步等谁：${esc(n.who||"—")}</span>${w}</div></div>`;
}
function repMinOf(t){const r=t.round&&t.round.rep||"";const m=/(\d+)\s*(小时|分钟)/.exec(r);return m?(+m[1])*(m[2]==="小时"?60:1):0}
/* 全站统一：做完未推送 > 超过 6 小时没汇报 = 卡住 > 智能体在做 */
function agentState(t){if(t.watch&&t.watch.k==="unpushed")return "unpushed";if(t.round&&repMinOf(t)>360)return "stuck";return t.round?"working":null}
const WM_ICON={stale:"⚠",stuck:"⌛",unpushed:"⏸"};
function watchTag(t){if(!t.watch)return "";return `<a class="wm" href="#/tasks/${t.id}/overview" title="${esc(t.watch.detail)}"><i>${WM_ICON[t.watch.k]}</i>${esc(t.watch.text)}</a>`}
const waitTxt=m=>m>=1440?`${Math.round(m/1440)} 天`:m>=60?`${Math.round(m/60)} 小时`:m>0?`${m} 分钟`:"刚刚";

/* ════════════ 统计口径 ════════════ */
function poolOf(range,repo){return Object.values(S.tasks).filter(t=>t.ver&&S.releases[t.ver]&&t.hist.days!=null&&t.hist.days<=range&&(repo==="all"||t.repo===repo)&&!t.shelved&&!t.rejected)}
function bypOf(range,repo){return S.bypasses.filter(b=>b.days<=range&&(repo==="all"||b.repo===repo))}
function escOf(range,repo){return S.escapes.filter(e=>e.days<=range&&(repo==="all"||repo==="h5player"))}
const g3=(list,k)=>[0,1,2].map(i=>list.reduce((a,t)=>a+((t.hist[k]||[0,0,0])[i]||0),0));
function agg(list){
  const ended=list.filter(t=>t.hist.ended), pass=ended.filter(t=>t.hist.pass);
  const sum=k=>list.reduce((a,t)=>a+(t.hist[k]||0),0);
  const lx=g3(list,"lx"),pv=g3(list,"pv"),mg=g3(list,"mg");
  return {n:list.length,ended:ended.length,pass:pass.length,dev:sum("dev"),rerun:sum("rerun"),reuse:sum("reuse"),cost:list.reduce((a,t)=>a+(t.cost||0),0),
    lx,pv,mg,veto:lx[1]+pv[1]+mg[1],real:lx[2]+pv[2]+mg[2],evT:list.filter(t=>t.hist.ev===1).length,evN:list.filter(t=>t.hist.ev===0||t.hist.ev===1).length,
    rounds:ended.reduce((a,t)=>a+(t.hist.rounds||1),0),endedCost:ended.reduce((a,t)=>a+(t.cost||0),0)};
}
const ATTR={kept:"有检查项仍漏",missed:"漏写检查项",orig:"原本就有",ext:"外部变化",pending:"待确认"};
const ATTR_DO={kept:"就地填新判据，提交后生成审批卡 · 改标准",missed:"生成审批卡 · 规则变更，在待确认里批",orig:"只入档",ext:"只入档"};

/* ════════════ 图解 iframe ════════════ */
const XPS={};      // 每个任务的图解页签状态（界面状态，不进撤销快照）
const HL={};       // iframe 回传的高亮检查项
function xpState(id){return XPS[id]||(XPS[id]={tab:null,focus:null})}
function refreshFrames(){$$("iframe.xpf").forEach(f=>{const base=f.dataset.base;if(!base)return;if(f.dataset.lazy){f.dataset.lazy=f.dataset.lazy.replace(/theme=(light|dark)/,"theme="+effTheme());return}if(!f.getAttribute("src"))return;let h="";try{h=f.contentWindow.location.hash}catch(e){}f.src=`${base}?theme=${effTheme()}${h||""}`})}
/* 卡片 / 全屏里能看的页签：按卡种或档位 */
function xpTabs(t,card){
  const pv=t.plan?.ver, dv=t.design?.ver, fp=t.lock.test?.fp;
  const P=lab=>["plan",lab||`方案图解 · 方案 ${pv}`], V=lab=>["verify",lab||`验证图解 · 验证设计 ${dv}${fp?` · 测试 ${fp}`:""}`];
  if(card){
    if(card.recheck==="plan")return {tabs:[P(`方案图解 · ${card.from} → ${card.to}`),V()]};
    if(card.recheck==="test")return {tabs:[V(`验证图解 · 测试 ${card.fromFp} → ${card.toFp}`)],def:"verify",note:`方案 ${pv} 已确认 · 未变（只重看验证图解）`};
    if(card.kind==="plan")return {tabs:[P()],note:"验证图解：方案确认后出"};
    if(card.kind==="verify")return {tabs:[V()],note:t.level==="S"?"这个档位不出方案图解":`方案 ${pv} 已确认 · 回看去任务概览`};
    return {tabs:[P(),V()]};
  }
  if(t.level==="S")return {tabs:[V()],note:"这个档位不出方案图解"};
  if(t.level==="L"&&!t.designReady)return {tabs:[P()],note:"验证图解：方案确认后出"};
  return {tabs:[P(),V()]};
}
function xpBox(t,o={}){
  const card=o.card, st=xpState(t.id), X=xpTabs(t,card), tabs=X.tabs;
  if(!st.tab||!tabs.some(x=>x[0]===st.tab))st.tab=X.def||tabs[0][0];
  const fsHref=`#/explain/${t.id}/${st.tab}${o.ro?"?ro=1":""}`;
  const frames=tabs.map(([k])=>{
    const on=st.tab===k, base=DEMO_FILES[k][t.id];
    if(!base)return `<div class="xp-ph" data-tab="${k}" style="${on?"":"display:none"}"><div><div class="ic">◫</div><b>${esc(t.id)} ${k==="plan"?"方案图解":"验证图解"}</b><p class="muted sm" style="margin-top:4px">原型只附了 R-41、B-17 的方案图解和 R-41、B-17、R-43 的验证图解；${esc(t.id)} 的图解在真实客户端里同样在这里呈现。</p><p class="sm" style="margin-top:12px"><a href="#/explain/R-41/${k}?ro=1">看一份示例（R-41）</a></p></div></div>`;
    const hash=k==="verify"&&st.focus?"check-"+st.focus:k==="plan"&&st.planHash?st.planHash:"";
    const src=`explain/${base}?theme=${effTheme()}${hash?"#"+hash:""}`;
    return `<iframe class="xpf ${on?"on":""}" data-task="${t.id}" data-tab="${k}" data-base="explain/${base}" title="${esc(t.id)} ${k==="plan"?"方案图解":"验证图解"}" ${on||o.eager?`src="${src}"`:`data-lazy="${src}"`}></iframe>`;
  }).join("");
  const cmp=card&&card.recheck&&card.diff&&((card.recheck==="plan"&&st.tab==="plan")||(card.recheck==="test"&&st.tab==="verify"))?`<div class="cmpbox"><div class="side-b"><small>${esc(card.recheck==="plan"?card.from:card.fromFp)}</small>${card.diff.before.map(x=>`<div>${esc(x)}</div>`).join("")}</div><div class="side-b after"><small>${esc(card.recheck==="plan"?card.to:card.toFp)}</small>${card.diff.after.map(x=>`<div>${esc(x)}</div>`).join("")}</div><div class="note2">${esc(card.diff.note)}</div></div>`:"";
  return `<section class="xp" data-xp="${t.id}">
    <div class="xp-bar"><div class="seg" role="tablist">${tabs.map(([k,l])=>`<button role="tab" aria-selected="${st.tab===k}" class="${st.tab===k?"on":""}" data-act="xp-tab" data-task="${t.id}" data-tab="${k}">${esc(l)}</button>`).join("")}</div>
      ${X.note?`<span class="note">${esc(X.note)}</span>`:""}${o.ro?'<span class="note">只读</span>':""}
      <span class="sp"></span>
      ${o.noFs?"":`<a class="btn sm" href="${fsHref}" title="全屏（F）">${ICON.full}全屏 <kbd>F</kbd></a>`}
      ${DEMO_FILES[st.tab][t.id]?`<a class="btn sm ghost hide-m" href="explain/${DEMO_FILES[st.tab][t.id]}" target="_blank" rel="noopener">${ICON.ext}新窗口</a>`:""}
    </div>${cmp}
    <div class="xp-body">${S.frameFail?`<div class="xp-err"><div><b>${st.tab==="plan"?"方案":"验证"}图解没加载出来</b><span class="muted sm">${esc(DEMO_FILES[st.tab][t.id]||t.id)} 读取失败（GIX 服务返回 502）</span><div style="margin-top:12px"><button class="btn sm" data-act="xp-retry">重试</button></div></div></div>`:frames}</div></section>`;
}
function xpSetTab(id,tab){
  const st=xpState(id); st.tab=tab;
  if(CUR.page==="explain"){go(`/explain/${id}/${tab}${CUR.r.qs.get("ro")?"?ro=1":""}`,true);return}
  if(S.cards.some(c=>c.task===id&&c.recheck))return refresh();
  $$(`[data-xp="${id}"]`).forEach(box=>{
    $$(".xp-bar .seg button",box).forEach(b=>{b.classList.toggle("on",b.dataset.tab===tab);b.setAttribute("aria-selected",b.dataset.tab===tab)});
    $$(".xp-body>iframe,.xp-body>.xp-ph",box).forEach(f=>{const on=f.dataset.tab===tab;if(f.tagName==="IFRAME"){f.classList.toggle("on",on);if(on&&f.dataset.lazy){f.src=f.dataset.lazy;delete f.dataset.lazy}}else f.style.display=on?"":"none"});
    const fs=$(".xp-bar a[title^=全屏]",box);if(fs)fs.setAttribute("href",`#/explain/${id}/${tab}`);
    const nw=$(".xp-bar a[target=_blank]",box);if(nw&&DEMO_FILES[tab][id])nw.setAttribute("href",`explain/${DEMO_FILES[tab][id]}`);
  });
}
/* 点检查项名 → 左侧切到验证图解并定位 #check-Cx */
function focusCheck(id,cid){
  const st=xpState(id); st.focus=cid; HL[id]=[cid];
  if(st.tab!=="verify")xpSetTab(id,"verify");
  const f=$(`iframe.xpf[data-task="${id}"][data-tab="verify"]`);
  if(f){
    if(f.dataset.lazy){f.src=`${f.dataset.base}?theme=${effTheme()}#check-${cid}`;delete f.dataset.lazy}
    else{try{f.contentWindow.postMessage({type:"gix-focus-check",id:cid},"*")}catch(e){f.src=`${f.dataset.base}?theme=${effTheme()}#check-${cid}`}}
  }
  markClist(id);
}
function markClist(id){const ids=HL[id]||[];$$(`.clist[data-task="${id}"] .ci`).forEach(r=>r.classList.toggle("hl",ids.includes(r.dataset.cid)))}
window.addEventListener("message",e=>{
  const f=$$("iframe.xpf").find(x=>x.contentWindow===e.source); if(!f)return;
  const d=e.data||{}, id=f.dataset.task;
  if(d.type==="gix-verify-highlight"&&Array.isArray(d.ids)){HL[id]=d.ids.slice();if(d.ids.length===1)xpState(id).focus=d.ids[0];markClist(id)}
  else if(d.type==="gix-open"&&(d.kind==="verify"||d.kind==="cases")){if($(`[data-xp="${id}"] [data-tab="verify"]`))xpSetTab(id,"verify");else toast("验证图解要等方案确认后才出")}
});

/* ════════════ 路由 ════════════ */
let CUR={r:null,key:null,page:null}, skT=null, firstLoad=true;
function parseHash(){
  let h=location.hash.slice(1)||"/inbox"; let anchor="";
  const ai=h.indexOf("#"); if(ai>=0){anchor=h.slice(ai+1);h=h.slice(0,ai)}
  const qi=h.indexOf("?");
  const p=qi<0?h:h.slice(0,qi), q=qi<0?"":h.slice(qi+1);
  return {parts:p.split("/").filter(Boolean).map(s=>{try{return decodeURIComponent(s)}catch(e){return s}}),qs:new URLSearchParams(q),raw:h,anchor};
}
function go(h,replace){
  if(h.startsWith("#"))h=h.slice(1);
  if(replace){history.replaceState(null,"","#"+h);route()} else if(location.hash==="#"+h)route(); else location.hash=h;
}
function pageKey(r){const p=r.parts;if(p[0]==="tasks"&&p[1]==="leads")return "leads";if(p[0]==="tasks"&&p[1])return "task:"+p[1];if(p[0]==="releases"&&p[1])return "rel:"+p[1];if(p[0]==="explain")return "explain:"+p[1];if(p[0]==="inbox")return "inbox";if(p[0]==="rules")return "rules";return p[0]||"inbox"}
const OLD_CARD={"card-b17":"card-b17-plan","card-b14":"card-b14-attr"};
const REDIRECT=r=>{
  const p=r.parts;
  if(p[0]==="merges"){if(p[1]){const mr=p[1].startsWith("!")?p[1]:"!"+p[1];const t=Object.values(S.tasks).find(x=>x.mr===mr);if(t)return `/tasks/${t.id}/overview#gate`;const b=S.bypasses.find(x=>x.mr===mr);if(b)return b.task?`/tasks/${b.task}/overview#gate`:"/inbox/card-mr299"}return "/tasks"}
  if(p[0]==="calibrate")return "/stats?dim=attribution";
  if(p[0]==="leads")return "/tasks/leads"+(p[1]?"/"+p[1]:"");
  if(p[0]==="explain"&&p[1]&&p[2]==="cases")return `/explain/${p[1]}/verify${r.qs.toString()?"?"+r.qs:""}`;
  if(p[0]==="explain"&&p[1]&&T(p[1])&&!["plan","verify"].includes(p[2]||""))return `/explain/${p[1]}/${T(p[1]).level==="S"?"verify":"plan"}`;
  if(p[0]==="inbox"&&OLD_CARD[p[1]]&&!cardOf(p[1]))return "/inbox/"+OLD_CARD[p[1]];
  return null;
};
function route(){
  const r=parseHash();
  const red=REDIRECT(r); if(red){toastOnce("旧地址已跳到新位置");go(red,true);return}
  const key=pageKey(r);
  closePalette(true); closeCpop(); closeMenu(); if(MD)closeModal();
  if(DR.mode&&DR.mode!=="new"&&!(r.parts[0]==="rules"&&r.parts[1]))closeDrawer(true);
  renderShell(r);
  if(key!==CUR.key&&!firstLoad){
    CUR.key=key; CUR.r=r; document.body.classList.toggle("fs",r.parts[0]==="explain");
    $("#view").innerHTML=r.parts[0]==="explain"||r.parts[0]==="inbox"?"":skel(); $("#view").scrollTop=0;
    clearTimeout(skT); skT=setTimeout(()=>renderRoute(r),r.parts[0]==="inbox"?0:160);
  } else {firstLoad=false;CUR.key=key;clearTimeout(skT);renderRoute(r)}
}
let lastToastOnce=0;function toastOnce(t){if(Date.now()-lastToastOnce>1500){lastToastOnce=Date.now();setTimeout(()=>toast(t),50)}}
const PAGES={};
function renderRoute(r,keepScroll){
  CUR.r=r; const v=$("#view"); const sc=v.scrollTop;
  document.body.classList.toggle("fs",r.parts[0]==="explain");
  document.body.dataset.page=r.parts[0]||"inbox";
  const fn=PAGES[r.parts[0]];
  if(!fn){go("/inbox",true);return}
  CUR.page=r.parts[0];
  if(r.parts[0]!=="explain")S.lastSrc="#"+r.raw;
  fn(r);
  mountSticky();
  if(keepScroll){v.scrollTop=sc;stickScroll()}
  else if(r.anchor){setTimeout(()=>{const a=document.getElementById(r.anchor);if(a){a.scrollIntoView({block:"start"});a.classList.add("flashbox");setTimeout(()=>a.classList.remove("flashbox"),1600)}},30)}
}
function refresh(){
  const r=parseHash();
  renderShell(r);
  if(CUR.page==="inbox"&&r.parts[0]==="inbox"){renderInbox(r,true);return}
  renderRoute(r,true);
}

/* ════════════ 外壳 ════════════ */
const NAV_MAIN=[["inbox","待确认"],["tasks","任务"],["rules","规则"]], NAV_LOW=[["releases","发版"],["stats","统计"]];
function renderShell(r){
  const a=r.parts[0]||"inbox", n=badgeCount(), sug=S.suggestions.length;
  const svcBad=k=>k==="server"?S.offline:!S.conn[k];
  const navA=([k,t])=>`<a href="#/${k}" class="${a===k?"on":""}" title="${t}" aria-label="${t}${k==="inbox"?` ${n} 张`:""}">${ICON[k]}<span class="lbl-t">${t}</span>${k==="inbox"?`<span class="count ${n?"":"zero"}" id="badge">${n}</span>`:""}${k==="rules"&&sug?'<span class="gdot" title="有规则变更建议等你批（在待确认里批）"></span>':""}</a>`;
  $("#side").innerHTML=`<div class="brand"><div class="logo">GIX</div><div><b>GIX</b><small>${S.serverMode==="local"?"本机开发":"内网"} · h5player</small></div></div>
  <button class="new-btn" data-act="new" title="新建：记一条线索（N）">${ICON.plus}<span class="lbl-t">新建</span><kbd>N</kbd></button>
  <nav class="nav" aria-label="主导航">${NAV_MAIN.map(navA).join("")}</nav>
  <div class="nav-sep">不常用</div>
  <nav class="nav">${NAV_LOW.map(navA).join("")}</nav>
  <div class="side-foot">
    <div class="svc" data-href="#/settings/connections" title="服务状态 · 点击看连接">${[["gitlab","GitLab"],["remote","Remote"],["ci","CI"],["server","服务端"]].map(([k,t])=>`<span title="${t} ${svcBad(k)?"断开":"已连接"}"><i class="dot ${svcBad(k)?"bad":""}"></i>${t}</span>`).join("")}</div>
    <nav class="nav"><a href="#/settings/connections" class="${a==="settings"?"on":""}" title="设置">${ICON.settings}<span class="lbl-t">设置</span></a></nav>
  </div>`;
  $("#tabbar").innerHTML=[["inbox","待确认"],["tasks","任务"]].map(([k,t])=>`<a href="#/${k}" class="${a===k?"on":""}">${ICON[k]}<span>${t}</span>${k==="inbox"&&n?`<span class="count">${n}</span>`:""}</a>`).join("")
    +`<a class="newb" data-act="new">${ICON.plus}<span>新建</span></a><a href="#/rules" class="${a==="rules"?"on":""}">${ICON.rules}<span>规则</span></a><a data-act="more" class="${["releases","stats","settings"].includes(a)?"on":""}">${ICON.more}<span>更多</span></a>`;
  $("#morepop").innerHTML=`<a href="#/releases">${ICON.releases.replace("<svg",'<svg width="18" height="18"')}发版</a><a href="#/stats">${ICON.stats.replace("<svg",'<svg width="18" height="18"')}统计</a><a href="#/settings/connections">${ICON.settings.replace("<svg",'<svg width="18" height="18"')}设置 · 服务状态</a>`;
  $("#crumb").innerHTML=crumbOf(r);
  $("#themeBtn").innerHTML=effTheme()==="dark"?ICON.sun:ICON.moon;
  document.body.classList.toggle("is-offline",S.offline);
  document.title=`${n?`(${n}) `:""}GIX · ${crumbText(r)}`;
}
const CRUMB={inbox:"待确认",tasks:"任务",rules:"规则",releases:"发版",stats:"统计",settings:"设置",explain:"图解"};
function crumbText(r){return r.parts[0]==="tasks"&&r.parts[1]==="leads"?"线索":CRUMB[r.parts[0]]||"GIX"}
function cardTitleShort(c){
  if(!c)return "已处理";
  if(c.kind==="bypass")return `${c.mr} 绕过`;
  if(c.kind==="appr")return c.sub==="waiver"?"5.2.8 豁免":c.sub==="standard"?`${c.task} ${c.check} 改标准`:`${c.task} 规则变更`;
  return `${c.task} ${KIND_SHORT[c.kind]}${c.recheck?" · 重新确认":""}`;
}
function crumbOf(r){
  const p=r.parts;
  if(p[0]==="inbox"&&p[1]){const c=cardOf(p[1])||S.handled.find(h=>h.id===p[1])||(DEMO_CARDS[p[1]]&&DEMO_CARDS[p[1]]());return `<a href="#/inbox">待确认</a><i>/</i><b>${esc(c?(c.label?c.title:cardTitleShort(c)):p[1])}</b>`}
  if(p[0]==="tasks"&&p[1]==="leads")return `<a href="#/tasks">任务</a><i>/</i><b>线索</b>`;
  if(p[0]==="tasks"&&p[1])return `<a href="#/tasks">任务</a><i>/</i><b>${esc(p[1])}</b>`;
  if(p[0]==="releases"&&p[1])return `<a href="#/releases">发版</a><i>/</i><b>${esc(p[1])}</b>`;
  if(p[0]==="rules")return `<b>规则</b><i>·</i><span class="faint">${esc(r.qs.get("repo")||"h5player")}${p[1]==="scenarios"||r.qs.get("view")==="scenarios"?" · 回归场景":""}</span>`;
  if(p[0]==="stats")return `<b>统计</b><i>·</i><span class="faint">只看不改</span>`;
  return `<b>${esc(crumbText(r))}</b>`;
}

/* ════════════ 小浮层 / 菜单 ════════════ */
function openCpop(anchor,html){closeCpop();const el=document.createElement("div");el.className="cpop";el.id="cpop";el.innerHTML=html;document.body.appendChild(el);const b=anchor.getBoundingClientRect();let x=Math.min(b.left,innerWidth-316),y=b.bottom+8;if(y+el.offsetHeight>innerHeight-8)y=b.top-el.offsetHeight-8;el.style.left=Math.max(8,x)+"px";el.style.top=Math.max(8,y)+"px"}
function closeCpop(){$("#cpop")?.remove()}
function openMenu(anchor,html){closeMenu();const el=document.createElement("div");el.className="menu";el.id="menu";el.innerHTML=html;document.body.appendChild(el);const b=anchor.getBoundingClientRect();el.style.position="fixed";el.style.top=(b.bottom+8)+"px";el.style.left=Math.max(8,Math.min(b.right-el.offsetWidth,innerWidth-el.offsetWidth-8))+"px"}
function closeMenu(){$("#menu")?.remove()}
