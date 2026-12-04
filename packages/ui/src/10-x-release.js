"use strict";
/* ════════════ 10-x-release：放行门（gix#10019 首屏五块；docs/决策.md RG-D*、19-D*） ════════════
   人决定合不合只问：能不能合、做成了什么、要我判断什么。首屏从上往下只有五块，每个事实只说一次：
   ① 顶部常驻条：一句结论（能不能合、你现在要做什么）+ 合入 / 打回 / 回退；检查和偏离不再另做标签
   ② 当初要做的 + 改完会怎样
   ③ 方案图解（图上标偏离角标，点卡片滚到锚点高亮）
   ④ 要你判断的：每件一句人话「改成 → 为什么 → 最坏 → 建议」，带追问 / 打回这处；检查、审核有问题的也各成一件
   ⑤ 能信吗一行：都没问题时压成一句，加上回退要不要另做
   其余（检查项、审核意见、动了哪里、和约定逐条对照、路径范围、提交号、过程与花费）收进一个「证据」折叠。
   写给智能体的格式提示不上页面（改在 plan_submit / gate_check 的返回里）。
   数据只用服务端 task_get full 的 brief（task/release.ts）和 release_state（task/release-state.ts）；样式在本文件里注入，不改 01-head.html。
   本文件排在 11-live.js 之前：11-live 的 reviewHTML 调这里的 releaseGateHTML，liveAct 先交给 rgAct。 */

const RG={wording:{},ck:{},cmt:{},hl:{},back:{},rej:{},busy:{}};
const rgB=t=>(t&&t._v&&t._v.brief)||null;
/* 放行状态：服务端 task/release-state.ts 算好的唯一一份（第 17 版 R3 / X1）；界面只渲染，不在客户端另算 */
const rgRS=t=>(t&&t._v&&t._v.release_state)||null;
const rgNum=n=>n==null?"—":String(n);
const RG_TONE={ok:"ok",blocked:"bad",back:"bad",rejected:"bad",merged:"done",none:"idle"};

/* ── ① 顶部条：一句结论（能不能合、你现在要做什么）+ 操作；读服务端 release_state.headline ── */
function rgVerdict(rs){
  if(!rs)return `<span class="rgv idle">还没到合入</span>`;
  const cls=rs.k==="ok"&&rs.dev?"okdev":RG_TONE[rs.k]||"idle";
  const hl=rs.headline||`${rs.main}${rs.sub?" · "+rs.sub:""}`, i=hl.indexOf(" · "), rest=i>=0?hl.slice(i+3):"";
  return `<span class="rgv ${cls}">${esc(rs.main)}</span>${rest?`<span class="rgsub">${esc(rest)}</span>`:""}`;
}
function rgActions(t,rs){
  if(!rs)return "";
  if(rs.k==="ok")return `${qBtn(t,"task:all","看不懂？追问")}<button class="btn" data-act="rg-rejall" data-key="${t.key}">整单打回…</button><button class="btn human" data-act="gitlab" data-key="${t.key}">${mergeBtnLabel(t)}</button>`;
  if(rs.k==="rejected"&&rs.rejects.whole)return `<button class="btn" data-act="rg-undo" data-key="${t.key}" data-id="${esc(rs.rejects.whole.id)}">撤销整单打回</button>`;
  if(rs.k==="merged")return `<button class="btn" data-act="rg-revert" data-key="${t.key}">回退怎么做 ›</button>`;
  if(rs.k==="blocked"||rs.k==="back")return `${qBtn(t,"task:all","看不懂？追问")}${rs.k==="blocked"&&rs.blocker&&rs.blocker.who==="agent"&&rs.blocker.kind!=="conflict"?`<button class="btn" data-act="nudge" data-key="${t.key}">复制催办指令</button>`:""}`;
  if(rs.k==="none"&&askOpen(t))return `<a class="btn human" href="#/waiting/ask-${askOpen(t).id}">它在等你回答 →</a>`;
  return "";
}
/* 整单打回：就地确认，写清后果和大概时长（第 17 版 R5） */
function rgRejAllHTML(t){
  if(!RG.rej[t.key])return "";
  return `<div class="card pad rgconfirm" role="group" aria-label="整单打回"><b>整单打回</b><p class="sm">这次合入停止，本轮结束，任务回到执行中；智能体按你的意见改，预计半天起（看意见要改多少；只打回某一处通常要短得多）。现有改动留在 ${esc(t.mr||"合入请求")} 的分支上，不删。打回后能撤销。</p>
    <select class="sel" id="rg-rej-reason-${t.key}" aria-label="理由">${Object.entries(LV_REJ).map(([k,l])=>`<option value="${k}">${esc(l)}</option>`).join("")}</select>
    <textarea class="ta" id="rg-rej-in-${t.key}" placeholder="打回的意见（智能体按这句改）"></textarea>
    <div class="row"><button class="btn primary" data-act="rg-rejallyes" data-key="${t.key}" ${RG.busy[t.key]?"disabled":""}>确认整单打回</button><button class="btn" data-act="rg-rejallno" data-key="${t.key}">取消</button></div></div>`;
}
function rgTopHTML(t,from){
  const rs=rgRS(t);
  const mr=t.mr?`合入请求 ${extA(t.mr,t.mrUrl)}`:"还没有合入请求";
  const nxt=from?nextAfter("rv-"+t.key):null;
  const gl=t.glFail?`<p class="watchl">⚠ 门的结果没写到托管端：${esc(t.glFail)}（下次判定再写）</p>`:"";
  // PA-D1：归档项目只读（任务历史照常可查，写操作服务端一律拒绝）
  const archivedNote=t.archived?`<p class="watchl">⛔ 项目 ${esc(t.repo)} 已归档：只读，历史照常查；要继续用先恢复（gix3 project unarchive ${esc(t.repo)}）</p>`:"";
  // 融合 W2 G9：去架构台的深链只放在页面外框（图解里禁外部链接），地址由服务端按配置拼好
  const b=rgB(t), archLink=b&&b.arch_link?` · ${extA("在架构台里看",b.arch_link)}`:"";
  return `<header class="rghead" id="concl"><div class="trow">${tyTag(t.type)}<h1><span class="ref">${esc(t.ref)}</span> ${esc(t.title)}</h1><span class="meta">${esc(t.repo)} · ${mr} · issue ${t.issueUrl?`<a class="ext" href="${esc(t.issueUrl)}" target="_blank" rel="noopener">↗</a>`:"—"}${archLink}${nxt?` · <a class="nextone" href="${nxt.href}">下一件 →</a>`:""}</span></div></header>
    <div class="rgstrip card" id="rgstrip"><div class="rgs-l">${rgVerdict(rs)}</div><div class="rgs-r">${rgActions(t,rs)}</div></div>
    ${rgRejAllHTML(t)}${qThread(t,"task:all")}${gl}${archivedNote}`;
}

const rgS=x=>x?String(x).slice(0,7):"";
function rgRegressHTML(t,b){
  const rs=(b&&b.regressions)||[]; if(!rs.length||t.merged)return "";
  /* gix#10019：回归挂在「要你判断的」检查那一件下面；提交号和失败报告在证据里（点进去看） */
  // 审核 RV-4ef27485 第 5 条：「回归了」已在这一件的说法里，这里只留看失败报告和相关改动的入口
  return rs.map(r=>`<p class="rgreg xs">${esc(r.check)}「${esc(r.name)}」：
    <button class="tlink" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">失败报告 ›</button><button class="tlink" data-act="rg-regdiff" data-key="${t.key}" data-id="${esc(r.check)}">相关改动 ›</button></p>`).join("");
}
function rgOpenRegDiff(t,id){
  const r=((rgB(t)||{}).regressions||[]).find(x=>x.check===id); if(!r)return;
  const from=r.passed_commit||(r.fixed&&r.fixed.commit)||null, to=r.head;
  const how=!from?`<p class="sm muted">没有通过过的提交可比，看这个合入请求的全部改动。</p>`:t.forge==="local"
    ?`<p class="sm">在本机仓库看两次提交之间改了什么：</p><pre class="code">git diff ${esc(rgS(from))}..${esc(rgS(to))}</pre>`
    :t.base?`<p>${extA(`在 ${lvForge(t.forge)} 比较 ${rgS(from)}…${rgS(to)}`,lvCompareUrl(t.base,t.forge,from,to))}</p>`:`<pre class="code">git diff ${esc(rgS(from))}..${esc(rgS(to))}</pre>`;
  openDrawer(rgDrawerHead(`回归相关改动 · ${esc(r.name)}`,`${from?`${esc(rgS(from))} 通过 → `:""}${esc(rgS(to))} 未通过`)+`<div class="dr-b">${how}
    ${r.fixed?`<p class="sm">审核时修过：「${esc(cutT(r.fixed.text,120))}」${r.fixed.commit?`（提交 <span class="mono">${esc(rgS(r.fixed.commit))}</span>）`:""}</p>`:""}
    <p><button class="btn sm" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">看失败报告（${esc(r.check)}）</button>${(rgB(t)||{}).areas?` <button class="btn sm" data-act="rg-area" data-key="${t.key}" data-i="all">这次合入请求的全部改动</button>`:""}</p></div>`,"rg");
}

/* ── ② 当初要做的 + 改完会怎样 ── */
const RG_ORIGIN={you:["you","你确认过的"],agent:["agent","开工时智能体的理解 · 你没确认过"],ai:["ai","智能体自己定的"]};
const RG_CSTAT={confirmed:"你确认过的",unreviewed:"开工时智能体的理解，你没确认过",revoked:"约定已撤销确认，等重新确认",pending:"开始门还在等你确认"};
function rgContract(t){return (t._v&&t._v.start_contract)||null}
function rgTaskHTML(t,b){
  const sc=rgContract(t), rs=rgRS(t);
  const st=sc?`<span class="tg ${sc.status==="confirmed"?"you":"agent"}">${esc(RG_CSTAT[sc.status]||sc.status)}</span>`:"";
  const goal=sc?esc(sc.goal_line):`<span class="faint">没有开始档案：${esc(t.title)}</span>`;
  // 没人确认过：把验收一并摆出（落地文档 P3）
  const done=sc&&sc.status!=="confirmed"?(sc.items||[]).filter(i=>i.part==="done"):[];
  // 每条按自己的来历标：回开始门授权过的那条是「你确认过的」，不能一概写成「你没确认过」
  // 第三轮 S1-c（L-64）：「你没确认过」只在标题旁出现一次；来历和整份不一样的（如回开始门授权过的）才逐条标
  const dflt=sc&&sc.status==="confirmed"?"you":"agent";
  const doneHTML=done.length?`<div class="rgdone"><span class="xs faint">怎么算做到</span><ul>${done.map(i=>{const o=RG_ORIGIN[i.origin]||RG_ORIGIN.agent;return `<li>${esc(i.text)}${(i.origin||"agent")===dflt?"":` <span class="tg ${o[0]}">${o[1]}</span>`}</li>`}).join("")}</ul></div>`:"";
  const link=sc?`<button class="tlink xs" data-act="rg-contract" data-key="${t.key}">看开工时的完整任务理解 ›</button>`:"";
  const outcome=rs&&rs.k==="none"?`<h3 class="rgh3">现在进行到哪</h3><p class="rgout2">${esc(rs.sub)}</p>`:`<h3 class="rgh3">改完会怎样</h3>${rgOutcomeHTML(t,b)}`;
  return `<section class="rgtask card" id="rg-task"><div class="rgt-h"><h3 class="rgh3">当初要做的</h3>${st}${link}</div><p class="rggoal">${goal}</p>${doneHTML}${outcome}</section>`;
}
function rgOutcomeHTML(t,b){
  const o=b&&b.outcome;
  if(!t.x)return `<p class="rgout"><span class="faint">智能体还没交方案</span></p>`;
  // gix#10019：方案格式提示（「这一版方案没按新格式写」）不再摆给人，改在智能体交方案 / 判门的返回里
  return o?`<p class="rgout">${esc(o.text)}</p>`:`<p class="rgout"><span class="faint">—</span></p>`;
}
function rgOpenContract(t){
  const sc=rgContract(t); if(!sc)return;
  const parts=["now","goal","out","done","how"], lab={now:"现在怎样",goal:"做完怎样",out:"不做什么",done:"怎么算做到",how:"大致怎么做"};
  const how=sc.from==="intent"?`取自开始档案 v${esc(sc.version??"—")}（${esc(lvMd(sc.at||""))}）：任务清楚、直接开工，开始门只记了一笔，没找你确认。`:sc.status==="confirmed"?`${esc(sc.confirmed_by||"你")} ${esc(lvMd(sc.confirmed_at||""))} 在开始门确认的`:esc(RG_CSTAT[sc.status]||"");
  const body=parts.map(p=>{const xs=(sc.items||[]).filter(i=>i.part===p);return xs.length?`<h4 class="rgdh">${lab[p]}</h4>${xs.map(i=>{const o=RG_ORIGIN[i.origin]||RG_ORIGIN.agent;return `<p class="sm rgitem">${esc(i.text)} <span class="tg ${o[0]}">${o[1]}</span></p>`}).join("")}`:""}).join("");
  openDrawer(rgDrawerHead("开工时的完整任务理解",esc(RG_CSTAT[sc.status]||""))+`<div class="dr-b"><p class="sm"><b>怎么定下来的</b>　${how}</p>${body}</div>`,"rg");
}
function rgExplainHTML(t){
  const x=t.x;
  if(!x)return `<div class="xempty">交了方案，这里显示图解</div>`;
  const head=`<div class="rgx-h"><span class="xs faint">图解</span>${x.audit===false?'<span class="xs badt">核对没过</span>':""}<span class="sp"></span>${x.file?`<a class="tlink xs" href="#/explain/${t.key}">全屏 ↗</a>`:""}</div>`;
  if(x.audit===false&&!UI.showFailed[t.key])return head+`<div class="xfail">图解没通过核对：${esc((x.auditWhy||[]).join(" · ")||"—")} · 已退回智能体</div><div class="xfold"><button class="btn sm" data-act="show-failed" data-key="${t.key}">仍然看这一版</button></div>`;
  // gix#10014：没画图时显示智能体写的理由；图的位置都有「要图 / 看不懂」，回给智能体（追问锚在这一版方案）
  const anc=`plan:${t.planVer||String(x.version||"").replace(/^v/,"")}`;
  const fb=`<div class="rgx-b"><button class="btn sm" data-sg="xq" data-k="${t.key}" data-anchor="${esc(anc)}" title="记成一条追问，推给领这个任务的智能体">要图</button>${qBtn(t,anc,"看不懂？追问")}</div>${qThread(t,anc)}`;
  return head+(x.file?xslot(x.file,"full","",true):x.noExplain?`<div class="xnative rgx-nox"><p class="sm">智能体判断不需要图解：${esc(x.noExplain)}</p></div>`:`<div class="xnative"><p class="faint xs">这一版方案没有附图解文件，智能体也没写为什么不画</p></div>`)+fb;
}
/* ── ④ 要你判断的：一件一句人话「改成 → 为什么 → 最坏 → 建议」（gix#10019 s11）；约定 / 实际 / 路径范围 / 核实的提交号收进证据 ── */
function rgCardHTML(t,c,i,nAnchor){
  const hl=RG.hl[t.key]===c.id;
  const row=(k,v,cls)=>v?`<dt>${k}</dt><dd class="${cls||""}">${v}</dd>`:"";
  if(c.type==="ask")return `<div class="rgc ask" id="rgc-${c.id}"><div class="rgc-h"><span class="rgn q">?</span><b>${esc(c.what)}</b></div><p class="sm">「${esc(c.actual)}」</p><a class="golink" href="#/waiting/ask-${esc(c.ref)}">去回答 →</a></div>`;
  const anc=`deviation:${c.id}`, decided=c.group==="decided", st=(c.structure||[]).length?c.structure:null;
  // 融合 W2 G7：结构偏离（架构台草图核对）标「结构」；只提示、不拦合入；出处（架构台原文、模块）收在卡底
  const tag=decided?`<span class="tg ai">智能体自己定的 · 可推翻</span>`:st?`<span class="tg warn">${st.every(r=>r.code==="sketch.unplanned")?"约定外的连线":"结构和约定的草图对不上"} · 只提示</span>`:`<span class="tg warn">和开始时定的不一样</span>`;
  // 改了什么：GIX 对照出来的「改到了方案没提的地方」标题已经说了，路径清单在证据里；其余写改成什么（智能体没解释的再写原来是什么）
  const scope=!c.explained&&(c.gix||[]).some(x=>x.key==="scope");
  const changed=scope?"":c.actual?row("改成",esc(c.actual))+(!c.explained&&c.agreed?row("原来",esc(c.agreed)):""):c.agreed?row("去掉了",esc(c.agreed)):"";
  const why=c.why?esc(c.why):c.explained?"":'<span class="warnt">智能体没说为什么</span>';
  // 旧写法只有「影响」总述，不冒充「最坏」
  const worst=c.worst?row("最坏",esc(c.worst)):c.impact?row("影响",esc(c.impact)):"";
  const done=(rgRS(t)||{}).k==="merged";
  const advice=c.advice||(done||c.explained?"":"智能体没说为什么，建议追问：为什么改、会不会出事");
  const src=st?`<p class="xs faint rgsrc">出处：架构检查${st[0].check?" "+esc(st[0].check):""} 的草图核对 · ${st.map(x=>esc(x.message||x.code)).join("；")}</p>`:"";
  const back=c.back, label=decided?"推翻":"打回这处";
  const consequence=c.back_cost||"智能体撤出这处改动、重跑检查，大概多久看这处改动大小；其余改动不动";
  const act=done?`<div class="rgc-a">${c.anchor?`<button class="tlink xs" data-act="rg-card" data-key="${t.key}" data-id="${c.id}" data-anchor="${esc(c.anchor)}">⌖ 在图上看</button>`:""}${qBtn(t,anc)}</div>`
    :back&&back.state==="open"?`<div class="state">已${label}：${esc(back.consequence||consequence)} · 撤出之前不能合 · <button class="link" data-act="rg-undo" data-key="${t.key}" data-id="${esc(back.id)}">撤销</button></div>`
    :RG.back[t.key]===c.id?`<div class="rgconfirm" role="group" aria-label="${label}"><b>${label}</b><p class="sm">${esc(consequence)}。其余改动不动；撤出之前不能合；之后能撤销。</p><textarea class="ta" id="rg-back-in-${c.id}" placeholder="为什么打回（可不写）"></textarea><div class="row"><button class="btn primary sm" data-act="rg-backyes" data-key="${t.key}" data-id="${c.id}" ${RG.busy[t.key]?"disabled":""}>确认${label}</button><button class="btn sm" data-act="rg-backno" data-key="${t.key}">取消</button></div></div>`
    :`<div class="rgc-a">${c.anchor?`<button class="tlink xs" data-act="rg-card" data-key="${t.key}" data-id="${c.id}" data-anchor="${esc(c.anchor)}">⌖ 在图上看</button>`:""}${qBtn(t,anc)}<button class="btn sm" data-act="rg-back" data-key="${t.key}" data-id="${c.id}">${label}…</button></div>`;
  return `<div class="rgc ${hl?"on":""} ${c.explained?"":"gix"} ${decided?"dec":""}" id="rgc-${c.id}" data-anchor="${esc(c.anchor||"")}">
    <div class="rgc-t">${tag}</div>
    <div class="rgc-h">${c.anchor?`<span class="rgn">${nAnchor}</span>`:`<span class="rgn none">·</span>`}<b>${esc(c.what)}</b></div>
    ${advice?`<p class="sm rgadv1">${esc(advice)}</p>`:""}
    <details class="rgmore"><summary>${[changed?"改成":"",c.why||!c.explained?"为什么":"",c.worst||c.impact?"最坏":"",src?"出处":""].filter(Boolean).join(" / ")||"细节"} ›</summary><dl class="rgdl">${changed}${row("为什么",why)}${worst}</dl>${src}</details>
    ${act}</div>${qThread(t,anc)}`;
}
/* 能信吗里有问题的（检查没过 / 没验到、审核没收尾 / 免审）各成一件；回归挂在检查那一件下面 */
function rgIssueHTML(t,b,x,regs){
  const go=x.kind==="checks"?`<button class="tlink xs" data-act="rg-ck-all" data-key="${t.key}">看检查项与原始报告 ›</button>`:`<button class="tlink xs" data-act="rg-rv" data-key="${t.key}">看审核意见 ›</button>`;
  return `<div class="rgc iss" id="rgi-${x.kind}"><div class="rgc-t"><span class="tg warn">${x.kind==="checks"?"检查":"审核"}</span></div>
    <div class="rgc-h"><span class="rgn none">!</span><b>${esc(x.text)}</b></div><p class="sm muted rgwho">${esc(x.who)}</p>${regs||""}<div class="rgc-a">${go}</div></div>`;
}
function rgJudgeHTML(t,b){
  if(!b)return "";
  const rs=rgRS(t), merged=rs&&rs.k==="merged", cards=b.attention.cards;
  let k=0;const nums=new Map(cards.map(c=>[c.id,c.anchor?++k:0]));
  const dev=cards.filter(c=>c.group==="dev"||c.group==="ask"), dec=cards.filter(c=>c.group==="decided");
  const issues=((rs&&rs.trust)||{issues:[]}).issues||[];
  const pend=((rs&&rs.back)||{pending:[]}).pending||[];
  const regs=rgRegressHTML(t,b);
  const ckIss=issues.some(x=>x.kind==="checks");
  const n=dev.length+dec.length+issues.length+pend.length;
  const head=merged?`<h2>合入时留下的 · ${n} 件</h2><span class="xs faint">已合入，能追问</span>`:`<h2>要你判断的 · ${n} 件</h2><span class="xs faint">${dev.length?"和开始时定的不一样的地方都没回开始门问过你；偏离只提示、不拦合入，":""}合不合由你定</span>`;
  const body=n?[
    ...pend.map(p=>`<div class="rgc"><div class="rgc-t"><span class="tg warn">回开始门 · 待你授权</span></div><div class="rgc-h"><span class="rgn none">?</span><b>${esc(p.title)}</b></div><p class="sm muted">不挡合入；按原约定合入时自动作废</p><a class="golink" href="#/back/${esc(t.key)}/${esc(p.code)}">去授权 →</a></div>`),
    ...dev.map(c=>rgCardHTML(t,c,0,nums.get(c.id))),
    ...issues.map(x=>rgIssueHTML(t,b,x,x.kind==="checks"||(!ckIss&&x.kind==="review")?regs:"")),
    ...dec.map(c=>rgCardHTML(t,c,0,nums.get(c.id))),
  ].join(""):`<p class="sm okt">✓ ${merged?"合入时和开始时定的一致，没有留下要你判断的":"没有要你判断的：和开始时定的一致，检查和审核都没问题"}</p>`;
  // 融合 W2 G7：草图核对没出结果时说一句（结构偏离这次看不到，不影响合不合）
  const stn=b.structure&&b.structure.error?`<p class="xs faint">${esc(b.structure.text)}</p>`:"";
  // 融合 W4 补丁 C-1(a)：约定草图覆盖到、描述里还没有的新连线——只提示，不拦；合入后由「说明书过期」自建任务接上
  const pun=b.planned_undescribed&&b.planned_undescribed.n?`<p class="xs faint rgpun">${esc(b.planned_undescribed.text)}（只提示，不拦合入；合入后会自建任务更新说明书）</p>`:"";
  // 第二轮 R3：约定新建、代码已落在父模块下的模块——不算偏离，只说一句；合入后自建的说明书任务把它们列为必补项
  const pnm=b.planned_new_modules&&b.planned_new_modules.n?`<p class="xs faint rgpnm">约定新建，合入后说明书补：${b.planned_new_modules.items.map(m=>`「${esc(m.name)}」（在「${esc(m.parent_name||m.parent)}」下）`).join("、")}（不算偏离，不拦合入）</p>`:"";
  // 第三轮 S3：按小档立项、实际超出（改动超过 5 个文件或出现结构变化）——只提示，不拦
  const tov=b.tier_overrun&&!merged?`<p class="sm warnt rgtier">${esc(b.tier_overrun.text)}</p>`:"";
  return `<section class="card rgjudge" id="rg-judge"><div class="rgr-h">${head}</div>${body}${stn}${pun}${pnm}${tov}</section>`;
}
function rgDiagramHTML(t){
  // 第三轮 S2：图下面的图例（交方案时存的；12-start-gate.js 的 sgLegendHTML，立项卡 / 开始门同一个）
  const b=rgB(t), lg=b&&b.legend&&typeof sgLegendHTML==="function"?sgLegendHTML(b.legend):"";
  return `<section class="rgmain card" id="explain"><div class="rgt-h"><h3 class="rgh3">方案图解</h3><span class="xs faint">画在任务图解的同一副骨架上，每个节点写这次怎么解决的</span>${t.x&&t.x.file?`<a class="tlink xs sp" href="#/explain/${t.key}">看完整方案图解 ›</a>`:""}</div>${rgExplainHTML(t)}${lg}</section>`;
}

/* ── 第 2 层：动了哪里 / 检查项 / 审核 ── */
const rgFold=(t,k,title,sum,body,open)=>`<section class="card rgsec" id="rg-${k}"><details class="fold" data-act="fold" data-k="rg-${k}-${t.key}" ${open||UI.rvOpen[`rg-${k}-${t.key}`]?"open":""}><summary class="fsum"><b>${title}</b><span class="muted">${sum}</span></summary><div class="rgsec-b">${body}</div></details></section>`;
function rgAreasHTML(t,b){
  const as=b&&b.areas;
  if(!as)return rgFold(t,"areas","动了哪里",t.unpushed?"还没推送":t.mr?"没取到改动":"还没有合入请求","",false);
  const files=as.reduce((x,a)=>x+a.n,0), known=as.every(a=>a.added!=null), add=known?as.reduce((x,a)=>x+a.added,0):null, del=known?as.reduce((x,a)=>x+a.removed,0):null;
  // gix#10019：和「改到了方案没提的地方」那处同一种数法——按文件数、测试不算；难撤回已在「能信吗」那行说过，这里不再重复
  const outN=b.scope_files??as.reduce((x,a)=>x+(a.out_n||0),0);
  const sum=`${as.length} 块 · ${files} 个文件${known?` +${add} −${del}`:""} · ${outN?`<b class="warnt">${outN} 个文件不在方案写的范围里</b>`:"都在方案写的范围里"}`;
  const sc=a=>a.test?'<span class="faint">测试</span>':a.scope==="in"?'<span class="okt">✓ 在范围里</span>':a.scope==="out"?`<span class="chg">超出（${a.out_n??a.n} 个文件）</span>`:a.scope==="partial"?`<span class="chg">部分超出（${a.out_n??"—"} 个文件）</span>`:'<span class="faint">没有方案可比</span>';
  const rows=as.map((a,i)=>`<tr><td><div class="rgan">${a.named?esc(a.name):`<span class="mono xs">${esc(a.name)}</span> <span class="xs faint">（智能体没写人话，按影响范围归）</span>`}${a.anchor?` <button class="tlink xs" data-act="rg-focus" data-key="${t.key}" data-anchor="${esc(a.anchor)}">图上 ↗</button>`:""}</div></td>
    <td class="nw">${a.n} 个文件${a.added!=null?` <span class="okt num">+${a.added}</span> <span class="badt num">−${a.removed}</span>`:""}</td><td class="nw">${sc(a)}</td><td>${(a.hard_text||a.hard).length?(a.hard_text||a.hard).map(h=>`<span class="tg warn">${esc(h)}</span>`).join(" "):'<span class="faint">—</span>'}</td>
    <td class="r nw"><button class="tlink" data-act="rg-area" data-key="${t.key}" data-i="${i}">看改动 ›</button></td></tr>`).join("");
  return rgFold(t,"areas","动了哪里",sum,`<div class="tw"><table class="tbl rgtbl"><thead><tr><th>改了什么</th><th>规模</th><th>约定范围</th><th>难撤回</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="xs faint">规模按合入请求的实际改动算；「难撤回」按路径判（数据库迁移、对外接口、技能）加上智能体的说明</p>`,false);
}
function rgChecksHTML(t){
  const c=checkCount(t), b=rgB(t), tr=b&&b.trust;
  if(!t.checks.length&&!(t.ruleMiss||[]).length)return rgFold(t,"checks","检查项",t.noRule?"规则不要求检查":"还没有检查项",`<p class="sm muted">${t.noRule?"这类改动规则不要求检查，智能体也没加":"智能体交方案后，规则要求的会自动带上"}</p>`,false);
  const quiet=k=>k.st==="ok"&&!lvCheckMark(t.checksDiff,k.id)&&!k.changed&&k.tier!=="self";
  const ex=t.checks.filter(k=>!quiet(k)), df=t.checksDiff, dn=df?(df.added||[]).length+(df.unseen||[]).length+(df.removed||[]).length+(df.changed||[]).length:0;
  const allOk=!ex.length&&!(t.ruleMiss||[]).length&&!dn;
  const sum=allOk?`全过 ${c.ok}/${c.n}${tr&&tr.checks.on_head?`，验的是最新提交 ${esc(tr.checks.head)}`:""}${df?"，和开工时约定的一样":""}`:`${c.ok}/${c.n} 通过 · ${ex.length+(t.ruleMiss||[]).length} 项要看${dn?` · 相对约定 ${dn} 处变化`:""}`;
  const all=RG.ck[t.key];
  // gix#10019：验的是哪一版（提交号）、哪项这一版没结果、按运行看——以前在首屏「能信吗」，现在收在证据里
  const rs=rgRS(t), runs=(t._v&&t._v.run_scopes)||[], gaps=(t.checks||[]).filter(k=>k.headRun&&k.headRun.reason_text);
  const ver=rs&&rs.facts?`<p class="sm">${esc(rs.k==="merged"&&rs.merged?rs.merged.checks_text:rs.facts.checks.text)}${runs.length?` · <button class="tlink" data-act="rg-runs" data-key="${t.key}">按运行看（${runs.length} 次）›</button>`:""}</p>${gaps.map(k=>`<p class="sm warnt">${esc(k.id)}「${esc(k.kind||k.name||"")}」：${esc(k.headRun.reason_text)}</p>`).join("")}`:"";
  const body=ver+(all?checksHTML(t)+`<button class="tlink" data-act="rg-ck" data-key="${t.key}">只看例外 ▴</button>`
    :`${ex.length?`<div class="ckgrp">${ex.map(k=>ckRow(t,k)).join("")}</div>`:""}${(t.ruleMiss||[]).map(r=>`<p class="sm warnt">规则要求 · 没有：${esc(r.cat)}</p>`).join("")}${removedRows(t)}${allOk?'<p class="sm muted">都通过，和开工时约定的一样</p>':""}<button class="tlink" data-act="rg-ck" data-key="${t.key}">看全部 ${c.n} 项与原始报告 ▸</button>`);
  return rgFold(t,"checks","检查项",esc(sum),body,!allOk);
}
/* gix#10016：审法（开工约定里谁配的、怎么审）和按它拉起的每一轮（模型、推理强度）；开始门定的免审不再写「理由」，写「怎么审」 */
function rgReviewPlanHTML(t){
  // 审核 RV-4ef27485 第 4 条：没审成的那一轮也列出来（状态、原因），和首屏「要你定」对得上
  const v=t._v||{}, rs=v.review_summary||{}, all=(v.review_runs||[]).filter(r=>r.status!=="running"), runs=all.filter(r=>r.status==="done"), bad=all.filter(r=>r.status!=="done");
  const plan=rs.plan_text?`<br><span class="xs">怎么审：${esc(rs.plan_text)}</span>`:"";
  const why=!rs.plan_text&&rs.state==="waived"&&rs.waive_reason?`<br><span class="xs">理由：${esc(rs.waive_reason)}</span>`:"";
  const rr=runs.length?`<br><span class="xs faint">拉起过：${runs.map(r=>esc(r.run_text)).join("；")}</span>`:"";
  const fl=bad.length?`<br><span class="xs warnt">没审成：${bad.map(r=>`第 ${esc(r.n??"—")} 轮${r.status==="waived"?"（你决定不审）":r.error?`（${esc(cutT(String(r.error),80))}）`:`（${esc(r.status)}）`}`).join("；")}</span>`:"";
  return plan+why+rr+fl;
}
const RG_ORDER={没结论:0,不改:1,范围外:2,改了:3,已撤销:4};
function rgReviewHTML(t){
  const cm=(t.comments||[]).map((c,i)=>Object.assign({i},c)), b=rgB(t), r=b&&b.trust.review;
  // 审核 RV-bae1c855 第 9 条：没意见时按审核摘要（含 GIX 拉起审完的轮次）写，不按意见批次判「没审」
  const rsum=(t._v&&t._v.review_summary)||null;
  const rvIss=(((rgRS(t)||{}).trust||{}).issues||[]).find(x=>x.kind==="review");
  if(!cm.length)return t.mr?rgFold(t,"review","审核",esc(rvIss?rvIss.text:(rsum&&rsum.text||"没有审核意见")),`<p class="sm muted">${esc(rsum&&rsum.text||(r&&r.rounds?"审过，没有意见":"没做交叉审核"))}${rgReviewPlanHTML(t)}</p>`,false):"";
  const open=cm.filter(c=>c.c==="没结论").length;
  const regOf=c=>((b&&b.regressions)||[]).find(r=>r.fixed&&r.fixed.finding===c.id);
  const rk=c=>regOf(c)?-1:(RG_ORDER[c.c]??9);
  const sorted=cm.slice().sort((a,b)=>rk(a)-rk(b)||a.i-b.i);
  const how=c=>c.c==="改了"&&regOf(c)?(r=>`<span class="cc bad">修过（${esc(r.fixed.commit?rgS(r.fixed.commit):"提交没记")}），${esc(rgS(r.head))} 回归</span> <button class="tlink" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">失败报告</button> <button class="tlink" data-act="rg-regdiff" data-key="${t.key}" data-id="${esc(r.check)}">相关改动</button>`)(regOf(c))
    :c.c==="改了"?`<span class="cc ok">修了${c.commit?" · 提交 "+esc(c.commit):""}</span>`:c.c==="不改"?`<span class="cc warn">不改 · ${esc(cutT(c.why||"没写理由",80))}</span>`:c.c==="范围外"?`<span class="cc">记成线索${c.lead?` <a href="#/tasks/leads/${esc(c.lead)}">${esc(c.lead)}</a>`:""}</span>`:c.c==="已撤销"?`<span class="cc">你撤销了这次打回</span>`:`<span class="cc bad">还没结论</span>`;
  const sum=`${r?r.rounds:"—"} 轮 · ${cm.length} 条 · ${open?`<b class="badt">${open} 条没结论</b>`:"都已收尾"}（修了 ${cm.filter(c=>c.c==="改了").length}${cm.some(c=>c.c==="已撤销")?` · 撤销打回 ${cm.filter(c=>c.c==="已撤销").length}`:""}${cm.some(c=>c.c==="范围外")?` · 记成线索 ${cm.filter(c=>c.c==="范围外").length}`:""}${cm.some(c=>c.c==="不改")?` · 不改 ${cm.filter(c=>c.c==="不改").length}`:""}）`;
  const line=c=>{const k="rgcm-"+t.key+c.i,op=RG.cmt[k],long=String(c.t).length>140;
    return `<div class="cmt ${c.c==="没结论"?"open":""}" id="cmt-${c.i}"><span class="grow">${how(c)}<span class="rgct">${esc(op||!long?c.t:cutT(lvPlain(c.t),140))}${long?` <button class="tlink" data-act="rg-cmt" data-k="${k}">${op?"收起":"全文"}</button>`:""}</span><small class="faint">第 ${esc(c.round||"—")} 轮 · ${esc(c.who)}</small></span></div>`};
  return rgFold(t,"review","审核",sum,`<p class="xs faint">按要紧程度排：没结论 › 不改 › 记成线索 › 修了${rgReviewPlanHTML(t)}</p>${r&&r.risk?`<p class="sm">审核修过的有分量的问题：${esc(r.risk)}</p>`:""}${sorted.map(line).join("")}`,!!open);
}

/* ── ⑤ 能信吗一行：都没问题时压成一句；有问题的已在「要你判断的」，这里只说「另有 N 件见上」；加上回退要不要另做 ── */
function rgTrustHTML(t,b){
  const rs=rgRS(t); if(!rs||rs.k==="none")return "";
  const tr=rs.trust||{line:"",issues:[]}, hard=(b&&b.hard)||[];
  const said=[tr.line,(tr.issues||[]).length?`另有 ${tr.issues.length} 件见上面「要你判断的」`:""].filter(Boolean).join("；")||"—";
  const back=hard.length?`回退时要另处理：${hard.join("、")}`:"回退只是代码回退";
  return `<section class="card rgtrust" id="rg-trust"><p><b>能信吗</b>　${esc(said)}　·　${esc(back)}${rs.k==="merged"?"":` <button class="tlink" data-act="rg-revert" data-key="${t.key}">回退怎么做 ›</button>`} <button class="tlink" data-act="rg-ev" data-key="${t.key}">证据 ›</button></p></section>`;
}

/* ── 证据折叠（第二层）：检查项、审核意见、动了哪里、和约定逐条对照（含路径范围、核实的提交号）、过程与花费 ── */
function rgCompareHTML(t,b){
  const a=b.attention, cards=a.cards, wd=a.wording, open=RG.wording[t.key];
  const dev=cards.filter(c=>c.group==="dev"), auth=cards.filter(c=>c.group==="authorized"), dec=cards.filter(c=>c.group==="decided");
  const sc=rgContract(t);
  const base=sc?`对照的是：${esc(RG_CSTAT[sc.status]||"")}${a.base.intent_from!=null&&a.base.intent_to!==a.base.intent_from?`（开始档案 v${a.base.intent_from} → v${a.base.intent_to}）`:""}`:"这个任务没有开始档案，只对照方案的影响范围";
  const authHTML=auth.length?`<div class="rgauth">改过 ${auth.length} 次，你已授权：${auth.map(c=>`${esc(c.what)}${c.actual?` → ${esc(cutT(c.actual,80))}`:""}（${c.asked?`<a href="#/back/${esc(t.key)}/${esc(c.asked)}">${esc(c.asked)}</a>`:""}）`).join("；")}</div>`:"";
  const impact=c=>[c.reach?`会波及：${esc(c.reach)}`:"",c.fallback?`兜底：${esc(c.fallback)}`:""].filter(Boolean).join("<br>");
  const full=c=>`<div class="rgfull"><b>${esc(c.what)}</b> <span class="xs faint">${c.group==="decided"?"智能体自己定的":c.explained?"智能体解释了":"GIX 对照出来的，智能体没解释"}</span><dl class="rgdl">${[["约定",c.agreed],["实际",c.actual]].map(([k,v])=>v?`<dt>${k}</dt><dd>${esc(v)}</dd>`:"").join("")}${impact(c)?`<dt>影响</dt><dd>${impact(c)}</dd>`:""}${c.back_cost?`<dt>打回要多久</dt><dd>${esc(c.back_cost)}</dd>`:""}${c.verified?`<dt>验没验</dt><dd>${esc(c.verified.text)}</dd>`:""}</dl></div>`;
  const words=wd.length?`<button class="tlink rgw" data-act="rg-wording" data-key="${t.key}" aria-expanded="${!!open}">${open?"收起":"另有"} ${wd.length} 处措辞调整 ${open?"▴":"›"}</button>${open?`<ul class="rgwl">${wd.map(w=>`<li><span class="tg">${esc(w.label)}</span>${w.unexplained?'<span class="tg auto">GIX 判不了</span>':""} ${esc(w.what)}${w.agreed||w.actual?`<div class="xs faint">${w.agreed?`约定「${esc(cutT(w.agreed,90))}」`:""}${w.agreed&&w.actual?" → ":""}${w.actual?`现在「${esc(cutT(w.actual,90))}」`:""}</div>`:""}</li>`).join("")}</ul>`:""}`:"";
  const sum=`和约定不一样 ${dev.length} 处${dec.length?` · 智能体自己定的 ${dec.length} 处`:""}${auth.length?` · 你授权过 ${auth.length} 处`:""}${wd.length?` · 措辞调整 ${wd.length} 处`:""}`;
  return rgFold(t,"compare","和开始时定的逐条对照",esc(sum),`<p class="xs faint">${base}</p>${authHTML}${[...dev,...dec].map(full).join("")}${words}<button class="tlink xs rgraw" data-act="rg-raw" data-key="${t.key}">原始差异（任务模型逐条 −/+）›</button>`,false);
}
function rgEvidenceHTML(t,b){
  const rs=rgRS(t); if(!rs||rs.k==="none")return "";
  const n=b&&b.areas?b.areas.reduce((x,a)=>x+a.n,0):0;
  const open=UI.rvOpen[`rg-ev-${t.key}`];
  const watch=t.watch&&!t.merged?`<p class="watchl">${t.watch.ic} 需要留意 · ${esc(t.watch.t)}${t.watch.d?" · "+esc(t.watch.d):""}</p>`:"";
  return `<section class="card rgev" id="rg-evidence"><details class="fold" data-act="fold" data-k="rg-ev-${t.key}" ${open?"open":""}><summary class="fsum"><b>证据</b><span class="muted">检查项、审核意见、动了哪里、和约定逐条对照、过程与花费 · GIX 自己去取的原始记录</span></summary>
    <div class="rgev-b">${watch}${rgChecksHTML(t)}${rgReviewHTML(t)}${b?rgAreasHTML(t,b):""}${b?rgCompareHTML(t,b):""}
    <div class="rgevb">${b&&b.areas?`<button class="btn sm" data-act="rg-area" data-key="${t.key}" data-i="all">代码改动 · ${n} 个文件</button>`:""}
    <button class="btn sm" data-act="rg-raw" data-key="${t.key}">任务模型新旧对照与原始差异</button>
    ${rs.blocker&&rs.blocker.kind==="conflict"?`<button class="btn sm" data-act="rg-conflict" data-key="${t.key}">和主干的冲突</button>`:""}</div>
    ${processHTML(t)}</div></details></section>`;
}
/* 每次运行固化的验收集合（验收项 b）：之后的授权、撤销、增删检查项都不改写已经发生的运行 */
function rgOpenRuns(t){
  const runs=(t._v&&t._v.run_scopes)||[]; if(!runs.length)return;
  const RES={pass:"通过",fail:"未通过",incomplete:"证据不完整",env_error:"环境异常"};
  const body=runs.slice().reverse().map(r=>`<h4 class="rgdh">${esc(r.run)} · <span class="mono">${esc(rgS(r.commit))}</span> <small class="faint">${esc(lvMd(r.started_at))} 开始 · 当时要验 ${r.checks.length} 项</small></h4>
    ${r.checks.map(c=>{const x=(r.results||[]).find(y=>y.code===c.code)||{};return `<div class="rgfile"><span class="grow sm"><b>${esc(c.code)}</b> ${esc(c.name)} <span class="xs faint">· ${esc(c.how)}</span></span><span class="sm ${x.outcome==="pass"?"okt":x.outcome?"badt":"faint"}">${x.outcome?esc(RES[x.outcome]||x.outcome):"这次没跑到"}</span></div>`}).join("")}
    ${(r.later||[]).map(l=>`<div class="rgfile"><span class="grow sm faint"><b>${esc(l.code)}</b></span><span class="sm faint">${esc(l.text)}</span></div>`).join("")}`).join("");
  openDrawer(rgDrawerHead("按运行看检查","每次运行开始时固化的验收集合；之后的授权、撤销不改写已经发生的运行")+`<div class="dr-b">${body}</div>`,"rg",{cls:"wide"});
}
function releaseGateHTML(t,from){
  const b=rgB(t), rs=rgRS(t);
  // 第 17 版 R6：还没有合入请求的任务只显示当初要做的、现在进行到哪
  if(!rs||rs.k==="none")return `<div class="rvp rg" data-key="${t.key}">${rgTopHTML(t,from)}<section class="rgl1 one">${rgTaskHTML(t,b)}</section>${processHTML(t)}</div>`;
  // gix#10019：首屏五块，从上往下；其余都在「证据」折叠里
  return `<div class="rvp rg" data-key="${t.key}">${rgTopHTML(t,from)}
    <section class="rgl1">${rgTaskHTML(t,b)}${rgDiagramHTML(t)}${rgJudgeHTML(t,b)}${rgTrustHTML(t,b)}</section>
    ${rgEvidenceHTML(t,b)}${mbarHTML(t)}</div>`;
}

/* 第 18 条：直接打开任务页时，读数据期间画放行门的骨架（顶部条 → 当初要做的 → 图解 → 要你判断的 → 证据），读完直接换成任务页 */
function rgSkeletonHTML(key){
  return `<div class="page rvwrap" aria-busy="true" aria-label="正在读取任务 ${esc(key||"")}"><div class="rvp rg skl-rg">
    <header class="rghead"><div class="skl skl-t"></div></header>
    <div class="rgstrip card"><div class="skl skl-v"></div><div class="skl skl-f"></div></div>
    <section class="rgl1"><div class="rgtask card"><div class="skl skl-o"></div><div class="skl skl-o2"></div></div><div class="rgmain card"><div class="skl skl-x"></div></div>
      <div class="rgjudge card"><div class="skl skl-c"></div><div class="skl skl-c"></div></div></section>
    <section class="card rgsec"><div class="skl skl-s"></div></section>
    <p class="sr">正在读取…</p></div></div>`;
}

/* ── 抽屉 ── */
function rgDrawerHead(title,sub){return `<div class="dr-h"><div class="grow"><h3>${title}</h3>${sub?`<div class="sub">${sub}</div>`:""}</div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>`}
function rgOpenArea(t,i){
  const b=rgB(t); if(!b||!b.areas)return;
  const as=i==="all"?b.areas:[b.areas[+i]].filter(Boolean);
  // 改动页按托管端拼（GitHub 是 /pull/<n>/files）；任务对象没带 diffUrl 的（原型 / 测试夹具）退回合入请求地址 + /diffs
  const diff=t.diffUrl||(t.mrUrl?t.mrUrl+"/diffs":null);
  const body=as.map(a=>`<h4 class="rgdh">${esc(a.name)} <small class="faint">${a.n} 个文件${a.added!=null?` · +${a.added} −${a.removed}`:""}</small></h4>
    ${a.files.map(f=>`<div class="rgfile"><span class="mono xs grow">${esc(f.path)}</span>${f.hard.map(h=>`<span class="tg warn">${esc(h)}</span>`).join("")}${f.in_scope===false?'<span class="chg xs">超出</span>':""}<span class="num xs nw">${f.added==null?"—":`<span class="okt">+${f.added}</span> <span class="badt">−${f.removed}</span>`}</span><button class="tlink xs" data-act="code" data-key="${t.key}" data-ref="code:${esc(f.path)}">看代码</button></div>`).join("")}`).join("");
  openDrawer(rgDrawerHead(i==="all"?"代码改动":`动了哪里 · ${esc(as[0]?as[0].name:"")}`,`合入请求 ${esc(t.mr||"—")}${t.commit?" · 头提交 "+esc(t.commit):""}`)+`<div class="dr-b">${diff?`<p>${extA(t.forge==="local"?"看合入请求的改动":`在 ${lvForge(t.forge)} 看改动`,diff)}</p>`:""}${body}</div>`,"rg",{cls:"wide"});
}
function rgOpenRaw(t){
  const H=t.intentH||[], a=H[0], z=H[H.length-1];
  const col=(i,label)=>i?`<div class="rgcol"><h4>${label} · v${esc(i.version)} <small class="faint">${esc(lvMd(i.at))}</small></h4>${PART_ORDER.map(p=>{const ss=(i.statements||[]).filter(s=>s.part===p);return ss.length?`<div class="rgpart"><b>${PART[p]}</b>${ss.map(s=>`<p>${esc(s.text)} ${srcTag(s.source)}</p>`).join("")}</div>`:""}).join("")}</div>`:"";
  const cmp=H.length>=2?`<div class="rgcmp">${col(a,"开工时约定的")}${col(z,"现在")}</div>`:H.length===1?`<p class="sm muted">任务模型只有 1 版，没改过</p>${col(a,"开工时约定的")}`:'<p class="sm muted">这个任务没有开始档案</p>';
  const key=x=>x.part+"\u0000"+x.text, sj=x=>JSON.stringify(x||null);
  const pairs=[];for(let i=1;i<H.length;i++){const A=H[i-1],B=H[i],ka=new Map(A.statements.map(x=>[key(x),x])),kb=new Map(B.statements.map(x=>[key(x),x]));
    const rows=[...A.statements.filter(x=>!kb.has(key(x))).map(x=>["del","−",x,null]),...B.statements.filter(x=>!ka.has(key(x))).map(x=>["add","+",x,null]),...B.statements.filter(x=>ka.has(key(x))&&sj(ka.get(key(x)).source)!==sj(x.source)).map(x=>["src","~",x,ka.get(key(x)).source])];
    rows.sort((p,q)=>PART_ORDER.indexOf(p[2].part)-PART_ORDER.indexOf(q[2].part));
    pairs.push(`<h4 class="rgdh">v${esc(A.version)} → v${esc(B.version)} <small class="faint">${rows.length} 行${A.readiness!==B.readiness?` · 判断 ${A.readiness==="ready"?"信息齐备":"需要对齐"} → ${B.readiness==="ready"?"信息齐备":"需要对齐"}`:""}</small></h4>${rows.length?rows.map(([k,m,x,from])=>`<div class="rgd ${k}"><i>${m}</i><span class="tg">${PART[x.part]||x.part}</span><span class="grow">${esc(x.text)} ${k==="src"?`<span class="xs faint">出处 </span>${srcTag(from)} → `:""}${srcTag(x.source)}</span></div>`).join(""):'<p class="sm muted">陈述没变（只是重交）</p>'}`)}
  const ck=(t.dev||[]).filter(d=>/^check_/.test(d.kind)).map(d=>`<div class="rgd"><i>·</i><span class="grow">${esc(d.text)}</span></div>`).join("")+((t.checksDiff&&t.checksDiff.added)||[]).map(c=>`<div class="rgd add"><i>+</i><span class="grow">新加检查项 ${esc(c)}</span></div>`).join("")+((t.checksDiff&&t.checksDiff.unseen)||[]).map(c=>`<div class="rgd add"><i>+</i><span class="grow">检查项 ${esc(c)} 开工前你没看到</span></div>`).join("");
  openDrawer(rgDrawerHead("任务模型新旧对照与原始差异","第一层只列实质变化；这里是全文和逐条 −/+")+`<div class="dr-b">${cmp}${pairs.length?`<h3 class="rgdh" id="rg-rawdiff">任务模型逐条差异</h3>${pairs.join("")}`:""}${ck?`<h3 class="rgdh">检查项相对开工约定</h3>${ck}`:""}</div>`,"rg",{cls:"wide"});
}

function rgOpenConflict(t){
  const c=gate(t).conflict; if(!c)return;
  const list=c.files.length?c.files.map(f=>`<div class="rgfile"><span class="mono xs grow">${esc(f)}</span><span class="tg warn">冲突</span></div>`).join(""):`<p class="sm muted">托管端没给出冲突文件${t.mrUrl?`，在 ${extA("合入请求页",t.mrUrl)} 看`:""}</p>`;
  openDrawer(rgDrawerHead(`和 ${esc(c.branch)} 的冲突`,`执行端在同步 · 判门时 ${esc(c.branch)} 在 ${esc(c.at||"—")}`)+`<div class="dr-b">
    <p class="sm">合入请求 ${esc(t.mr||"—")}${t.commit?`（头提交 ${esc(t.commit)}）`:""}合不进 ${esc(c.branch)}：${c.files.length?`${c.files.length} 个文件冲突`:"有冲突"}。GIX 已经把「先同步 ${esc(c.branch)}」写进门的缺项，执行端把 ${esc(c.branch)} 合进自己的分支、解决冲突后重判；你现在不用做什么。</p>
    <p class="sm muted">右栏「要你看」的几处不受冲突影响，可以先看。同步后改动可能变，门会对新提交重判。</p>
    <h4 class="rgdh">冲突文件</h4>${list}</div>`,"rg");
}

/* 第 17 条：已合入的回退入口——整批回退的命令、难撤回的部分各要另做什么 */
function rgOpenRevert(t){
  const b=rgB(t), m=t.merged||{}, tgt=m.target||"目标分支";
  const how=t.forge==="local"
    ?`<p class="sm">在本机仓库的 ${esc(tgt)} 上撤销这次合入${m.commit?`（合入提交 <span class="mono">${esc(m.commit)}</span>）`:""}：</p><pre class="code">git revert -m 1 ${esc(m.commit||"<合入提交>")}</pre><p class="sm muted">回退提交照常走一个新任务：建合入请求、过合入门再合入。</p>`
    :`<p class="sm">在 ${esc(lvForge(t.forge))} 合入请求页点 <b>Revert</b>${m.commit?`（合入提交 <span class="mono">${esc(m.commit)}</span>）`:""}，${esc(lvForge(t.forge))} 会建一个回退的合入请求，照常过合入门再合入。${t.mrUrl?` ${extA("打开合入请求",t.mrUrl)}`:""}</p>`;
  const hard=(b&&b.areas||[]).filter(a=>a.hard.length);
  const H={"数据库表":"回退代码不会撤掉已经执行的迁移：要另写一个回退迁移，或确认旧代码能读新表结构","对外接口":"调用方可能已经按新接口改了：先确认没人在用新字段 / 新工具再回退","技能":"已经装到智能体上的技能要重装：回退后跑一次技能同步，正在跑的智能体重连"};
  const hardHTML=hard.length?`<h4 class="rgdh">难撤回的部分</h4>${hard.map(a=>`<div class="blk"><b>${esc(a.name)}</b>${a.hard.map(h=>{const own=(a.hard_text||[]).find(x=>x!==h&&x.startsWith(h+"（"));return `<p class="sm">${esc(own||h)}：${esc(H[h]||"回退前先确认影响")}</p>`}).join("")}</div>`).join("")}`:`<p class="sm muted">这次没有动数据库、对外接口或技能，整批回退只是代码回退。</p>`;
  const n=b?b.attention.cards.filter(c=>c.group==="dev").length:0;
  openDrawer(rgDrawerHead("回退怎么做",`已合入 ${esc(m.at||"")} · ${esc(t.mr||"")}`)+`<div class="dr-b">${how}${hardHTML}${n?`<p class="sm muted">合入时有 ${n} 处和开工约定不一样，回退会把它们一起撤掉。</p>`:""}</div>`,"rg");
}

/* ── 图解定位：同源直接读 iframe 文档（跨源时退回 postMessage gix-focus，头脚本 v5 处理） ── */
const RG_FRAME_CSS=`[data-anchor].gix-dev{outline:2px dashed #c27400;outline-offset:3px;border-radius:6px}
svg [data-anchor].gix-dev{outline:none;filter:drop-shadow(0 0 2px #c27400)}
[data-anchor].gix-focus{outline:3px solid #2f5bea!important;outline-offset:4px;border-radius:6px;animation:gixpulse 1.2s ease 2}
svg [data-anchor].gix-focus{outline:none!important;filter:drop-shadow(0 0 6px #2f5bea) drop-shadow(0 0 2px #2f5bea)}
@keyframes gixpulse{50%{outline-offset:8px}}
.gix-badge{position:absolute;top:-10px;left:-10px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#c27400;color:#fff;font:700 12px/20px -apple-system,sans-serif;text-align:center;z-index:5;pointer-events:none}
g.gix-badge circle{fill:#c27400} g.gix-badge text{fill:#fff;font:700 12px -apple-system,sans-serif}`;
function rgDoc(f){try{const d=f.contentDocument;return d&&d.body?d:null}catch(e){return null}}
function rgMark(f,t){
  const d=rgDoc(f), b=rgB(t); if(!d||!b)return;
  if(!d.getElementById("gix-rg-css")){const s=d.createElement("style");s.id="gix-rg-css";s.textContent=RG_FRAME_CSS;d.head.appendChild(s)}
  d.querySelectorAll(".gix-badge").forEach(x=>x.remove());d.querySelectorAll(".gix-dev").forEach(x=>x.classList.remove("gix-dev"));
  let k=0;
  b.attention.cards.forEach(c=>{if(!c.anchor)return;k++;
    const el=d.querySelector(`[data-anchor="${CSS.escape(c.anchor)}"]`); if(!el)return;
    el.classList.add("gix-dev");
    if(el instanceof d.defaultView.SVGElement){
      try{const bb=el.getBBox(),NS="http://www.w3.org/2000/svg",g=d.createElementNS(NS,"g");g.setAttribute("class","gix-badge");
        const cx=bb.x+4,cy=bb.y,ci=d.createElementNS(NS,"circle");ci.setAttribute("cx",cx);ci.setAttribute("cy",cy);ci.setAttribute("r","10");
        const tx=d.createElementNS(NS,"text");tx.setAttribute("x",cx);tx.setAttribute("y",cy+4);tx.setAttribute("text-anchor","middle");tx.textContent=String(k);
        g.appendChild(ci);g.appendChild(tx);(el.tagName.toLowerCase()==="g"?el:el.parentNode).appendChild(g)}catch(e){}
    }else{
      if(d.defaultView.getComputedStyle(el).position==="static")el.style.position="relative";
      const s=d.createElement("span");s.className="gix-badge";s.textContent=String(k);el.appendChild(s);
    }
  });
}
function rgFrames(){
  const t=CUR.page==="tasks"&&CUR.parts[1]?T(CUR.parts[1]):null; if(!t||!rgB(t))return;
  const st=$("#rgstrip"),rg=$(".rg"); if(st&&rg)rg.style.setProperty("--rgtop",(st.offsetHeight+12)+"px");
  $$(".rgmain iframe.xframe").forEach(f=>{
    const go=()=>{rgMark(f,t);if(RG.pending&&RG.pending.key===t.key){const p=RG.pending;RG.pending=null;rgFocus(t,p.anchor,p.id,true)}};
    if(!f._rg){f._rg=1;f.addEventListener("load",()=>setTimeout(go,30))}
    const d=rgDoc(f); if(d&&d.readyState==="complete")go();
  });
}
{const orig=window.mountFrames;window.mountFrames=function(){orig();rgFrames()}}
function rgFocus(t,anchor,id,quiet){
  $$(".rgc.on").forEach(x=>x.classList.remove("on"));
  if(id){RG.hl[t.key]=id;$("#rgc-"+id)?.classList.add("on")}
  const v=$("#view"), f=$(".rgmain iframe.xframe"), strip=$("#rgstrip");
  if(!f){if(!quiet)toast("这一版方案没有图解");return}
  const d=rgDoc(f);
  if(!d){try{f.contentWindow.postMessage({type:"gix-focus",anchor},"*")}catch(e){}v.scrollTo({top:v.scrollTop+f.getBoundingClientRect().top-v.getBoundingClientRect().top-(strip?strip.offsetHeight:0)-16,behavior:"smooth"});return}
  if(d.readyState!=="complete"){RG.pending={key:t.key,anchor,id};return}
  const el=anchor?d.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`):null;
  d.querySelectorAll(".gix-focus").forEach(x=>x.classList.remove("gix-focus"));
  if(!el){if(!quiet)toast(anchor?`图解里找不到位置「${anchor}」`:"这一处图上没标位置");return}
  void el.getBoundingClientRect();el.classList.add("gix-focus");
  const r=el.getBoundingClientRect(), room=v.clientHeight-(strip?strip.offsetHeight:0);
  const y=f.getBoundingClientRect().top+r.top-v.getBoundingClientRect().top+v.scrollTop-(strip?strip.offsetHeight:0)-Math.max(40,(room-r.height)/3);
  v.scrollTo({top:Math.max(0,y),behavior:"smooth"});
}

/* ── 点击 ── */
function rgAct(a,d,el,e,t){
  switch(a){
    case "rg-card":if(e&&e.target.closest("button.qbtn,a,textarea"))return false;if(t)rgFocus(t,d.anchor,d.id);return true;
    case "rg-focus":if(t)rgFocus(t,d.anchor,null);return true;
    case "rg-wording":RG.wording[d.key]=!RG.wording[d.key];render();return true;
    case "rg-ck":RG.ck[d.key]=!RG.ck[d.key];render();return true;
    /* gix#10019：检查项、审核、证据都在「证据」折叠里：先展开证据，再展开那一节并滚过去 */
    case "rg-ck-all":RG.ck[d.key]=true;UI.rvOpen[`rg-ev-${d.key}`]=true;UI.rvOpen[`rg-checks-${d.key}`]=true;render();setTimeout(()=>$("#rg-checks")?.scrollIntoView({block:"start",behavior:"smooth"}),40);return true;
    case "rg-rv":UI.rvOpen[`rg-ev-${d.key}`]=true;UI.rvOpen[`rg-review-${d.key}`]=true;render();setTimeout(()=>$("#rg-review")?.scrollIntoView({block:"start",behavior:"smooth"}),40);return true;
    case "rg-ev":UI.rvOpen[`rg-ev-${d.key}`]=true;render();setTimeout(()=>$("#rg-evidence")?.scrollIntoView({block:"start",behavior:"smooth"}),40);return true;
    case "rg-cmt":RG.cmt[d.k]=!RG.cmt[d.k];render();return true;
    case "rg-area":if(t)rgOpenArea(t,d.i);return true;
    case "rg-raw":if(t)rgOpenRaw(t);return true;
    case "rg-conflict":if(t)rgOpenConflict(t);return true;
    case "rg-revert":if(t)rgOpenRevert(t);return true;
    case "rg-regdiff":if(t)rgOpenRegDiff(t,d.id);return true;
    case "rg-contract":if(t)rgOpenContract(t);return true;
    case "rg-runs":if(t)rgOpenRuns(t);return true;
    case "rg-back":RG.back[d.key]=d.id;render();return true;
    case "rg-backno":RG.back[d.key]=null;render();return true;
    case "rg-rejall":RG.rej[d.key]=true;render();setTimeout(()=>$("#rg-rej-in-"+d.key)?.focus(),30);return true;
    case "rg-rejallno":RG.rej[d.key]=false;render();return true;
    case "rg-backyes":if(t){const txt=($("#rg-back-in-"+d.id)||{}).value||"";rgSend(t,"review_reject",{text:txt.trim()||"打回这处",reason:"other",anchor:{kind:"deviation",ref:d.id}},()=>{RG.back[d.key]=null})}return true;
    case "rg-rejallyes":if(t){const txt=(($("#rg-rej-in-"+d.key)||{}).value||"").trim(), r=($("#rg-rej-reason-"+d.key)||{}).value||"other";
      if(!txt){toast("写一句打回的意见，智能体按它改",{bad:true});return true}
      rgSend(t,"review_reject",{text:txt,reason:r},()=>{RG.rej[d.key]=false})}return true;
    case "rg-undo":if(t)rgSend(t,"review_reject_undo",{reject:d.id});return true;
    /* P4（X3）：手机底栏的结论点到「要你判断的」第一件（没有时到那一节） */
    case "rg-rail":{const r=$("#rg-judge");if(r){const c=r.querySelector(".rgc:not(.dec):not(.ask)")||r;c.scrollIntoView({block:c===r?"nearest":"center",behavior:"smooth"});c.classList.add("flash");setTimeout(()=>c.classList.remove("flash"),1200)}return true}
  }
  return false;
}
/* 打回 / 撤销：直接调服务端，回来后重读任务视图——结论、按钮、等你那一行都从服务端的放行状态重新渲染（不在客户端先改结论） */
function rgSend(t,tool,body,done){
  if(S.offline){toast("GIX 服务连不上，提交暂时禁用",{bad:true});return}
  RG.busy[t.key]=true;render();
  api(tool,{project:t.repo,task:t.code,...body}).then(j=>{if(done)done();if(j&&j.next&&j.next.text)toast(j.next.text);return reload()})
    .catch(e=>{toast(`没记上：${e.message}`,{bad:true})}).finally(()=>{RG.busy[t.key]=false;render()});
}
/* 手机底栏：结论一句（能点，跳到对照）+ 动作；同一份放行状态 */
function mbarHTML(t){
  const rs=rgRS(t); if(!rs)return "";
  const line=`<button class="mline ${rs.k==="ok"&&rs.dev?"dev":RG_TONE[rs.k]||""}" data-act="rg-rail">${esc(rs.headline||`${rs.main}${rs.sub?" · "+rs.sub:""}`)}</button>`;
  if(rs.k==="ok")return `<div class="mbar">${line}<div class="row"><button class="btn" data-act="rg-rejall" data-key="${t.key}">整单打回…</button><button class="btn human grow" data-act="gitlab" data-key="${t.key}">${mergeBtnLabel(t)}</button></div></div>`;
  if(rs.k==="rejected"&&rs.rejects.whole)return `<div class="mbar">${line}<button class="btn grow" data-act="rg-undo" data-key="${t.key}" data-id="${esc(rs.rejects.whole.id)}">撤销整单打回</button></div>`;
  if(rs.k==="blocked"||rs.k==="back")return `<div class="mbar">${line}</div>`;
  return "";
}
document.addEventListener("keydown",e=>{if((e.key==="Enter"||e.key===" ")&&e.target.classList&&e.target.classList.contains("rgc")){e.preventDefault();e.target.click()}});

/* ── 样式（不改 01-head.html，避免和立项卡分支冲突） ── */
document.head.insertAdjacentHTML("beforeend",`<style id="rg-css">
.rg{gap:12px}
.rghead .trow{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.rghead h1{font-size:18px;line-height:1.4;margin:0}
.rghead .meta{color:var(--fg-3);font-size:12px}
.rgstrip{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;padding:10px 14px;box-shadow:0 4px 12px rgba(0,0,0,.06)}
.rgs-l{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;flex:1;min-width:0}
.rgs-r{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rgv{font-weight:700;font-size:15px;padding:2px 10px;border-radius:8px;white-space:nowrap}
.rgsub{font-size:13px;color:var(--fg-2);font-weight:600}
.rgv.ok{background:var(--ok-soft);color:var(--ok)} .rgv.bad{background:var(--danger-soft);color:var(--danger)} .rgv.re{background:var(--warn-soft);color:var(--warn)} .rgv.idle,.rgv.done{background:var(--surface-2);color:var(--fg-2)}
.rgf{font-size:13px;padding:2px 8px;border-radius:999px;background:var(--surface-2);color:var(--fg-2);border:0;line-height:22px}
.rgf.ok{color:var(--ok)} .rgf.warn{color:var(--warn);background:var(--warn-soft)} .rgf.bad{color:var(--danger);background:var(--danger-soft)} .rgf.look{color:var(--warn);background:var(--warn-soft);font-weight:600;cursor:pointer}
button.rgf{cursor:pointer}
.rgrisk{margin:0;font-size:13px;padding:8px 12px;border-left:3px solid var(--warn);background:var(--surface);border-radius:6px}
.rgrisk b{margin-right:8px;color:var(--warn)}
/* gix#10019：首屏一列五块，从上往下：结论条 → 当初要做的 + 改完会怎样 → 方案图解 → 要你判断的 → 能信吗一行；其余在「证据」折叠 */
.rgl1{display:flex;flex-direction:column;gap:12px;min-width:0}
.rgjudge{padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.rgjudge .rgr-h h2{font-size:15px;margin:0} .rgjudge .rgr-h span{display:block}
.rgc.iss{cursor:default} .rgwho{margin:0} .rgadv{font-weight:600}
.rgtrust{padding:10px 16px} .rgtrust p{margin:0;font-size:13.5px;line-height:1.7;overflow-wrap:anywhere}
.rgev-b{display:flex;flex-direction:column;gap:10px;padding:4px 12px 14px} .rgev-b .card{box-shadow:none}
.rgfull{border-top:1px solid var(--line);padding:8px 0;font-size:13px}
.rgtask{padding:16px 18px;min-width:0}
.rgt-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap} .rgt-h .sp{margin-left:auto}
.rgh3{font-size:13px;color:var(--fg-3);font-weight:600;margin:10px 0 4px} .rgt-h .rgh3{margin:0}
.rggoal{font-size:17px;line-height:1.6;font-weight:600;margin:6px 0} .rgout2{margin:0;font-size:14px}
.rgdone ul{margin:4px 0 0;padding-left:18px;font-size:13px} .rgitem{margin:4px 0}
.tg.you{background:var(--ok-soft);color:var(--ok)} .tg.agent{background:var(--warn-soft);color:var(--warn)} .tg.ai{background:var(--surface-3);color:var(--fg-2)}
.rgv.okdev{background:var(--warn-soft);color:var(--warn)}
.rghuman{margin:0;font-size:13px;color:var(--fg-2);padding:6px 12px} .rghuman.need{color:var(--danger);font-weight:600}
.rgadv1{margin:4px 0 2px}.rgmore{margin:2px 0 4px;font-size:13px}.rgmore>summary{cursor:pointer;color:var(--fg-3)}
.rgconfirm{border:1px solid var(--warn);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:var(--surface)} .rgconfirm .row{display:flex;gap:8px;flex-wrap:wrap}
.rgc-t{display:flex;gap:4px;flex-wrap:wrap} .rgc-a{display:flex;gap:8px;align-items:center;flex-wrap:wrap} .rgc.dec{border-style:dotted}
.rgauth{font-size:13px;padding:8px 10px;border-radius:6px;background:var(--surface-2)}
.rgevl{padding:0 16px 8px} .rgevl p{margin:4px 0;overflow-wrap:anywhere}
.mbar{flex-wrap:wrap} .mbar .mline{flex:1 1 100%;font-size:13px;line-height:1.5;white-space:normal} .mbar .row{display:flex;gap:8px;flex:1 1 100%}
.mline{border:0;background:none;font-weight:700;text-align:left;padding:2px 0;color:var(--fg)} .mline.dev{color:var(--warn)} .mline.bad{color:var(--danger)}
.rgmain{padding:16px 18px;min-width:0}
.rgout{font-size:18px;line-height:1.6;font-weight:600;margin:0 0 4px}
.rgnote{margin:0 0 8px}
.rgx-h{display:flex;align-items:center;gap:8px;margin:12px 0 6px;border-top:1px solid var(--line);padding-top:10px}
.rgjudge.flash,.rgc.flash{box-shadow:0 0 0 2px var(--warn)}
.rgr-h h2{font-size:15px;margin:0} .rgr-h span{display:block}
.rgc{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--surface);cursor:pointer;display:flex;flex-direction:column;gap:6px}
.rgc:hover{border-color:var(--line-2)} .rgc.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)} .rgc.gix{border-style:dashed}
.rgc-h{display:flex;align-items:flex-start;gap:8px} .rgc-h b{flex:1;font-size:14px;line-height:1.45}
.rgn{flex:none;min-width:20px;height:20px;border-radius:10px;background:#c27400;color:#fff;font:700 12px/20px var(--font);text-align:center;padding:0 5px}
.rgn.none{background:var(--surface-3);color:var(--fg-3)} .rgn.q{background:var(--human,#7440e0)}
.rgdl{display:grid;grid-template-columns:64px minmax(0,1fr);gap:4px 8px;margin:0;font-size:13px} .rgdl dd{overflow-wrap:anywhere}
.rgdl dt{color:var(--fg-3)} .rgdl dd{margin:0;color:var(--fg)}
.rgc-f{display:flex;align-items:center;gap:8px;justify-content:space-between}
.rgw{align-self:flex-start} .rgraw{align-self:flex-start;color:var(--fg-3)}
.rgwl{margin:0;padding-left:18px;font-size:13px;display:flex;flex-direction:column;gap:6px}
.tg{display:inline-block;font-size:11px;line-height:18px;padding:0 6px;border-radius:999px;background:var(--surface-2);color:var(--fg-2);margin-right:4px;white-space:nowrap}
.tg.warn{background:var(--warn-soft);color:var(--warn)} .tg.auto{background:var(--surface-3);color:var(--fg-2)}
.rgfmt{margin:6px 0 4px;font-size:12.5px;line-height:1.6;color:var(--fg-2);padding:6px 10px;border-radius:6px;background:var(--surface-2)} .rgfmt b{margin-right:6px;color:var(--fg)}
.rgsec .rgsec-b{padding:4px 16px 14px}
.rgtbl td{vertical-align:top} .rgan{min-width:160px;line-height:1.5}
.rgct{margin:0 6px}
.rgev .rgevb{display:flex;gap:8px;flex-wrap:wrap;padding:0 16px 14px}
.rgdh{margin:14px 0 6px;font-size:14px}
.rgfile{display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--line)}
.rgfile .mono{word-break:break-all}
.rgcmp{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;margin-bottom:16px}
.rgcol .isrc,.rgd .isrc{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;vertical-align:bottom}
.rgcol{min-width:0}
.rgcol{border:1px solid var(--line);border-radius:8px;padding:10px 12px;font-size:13px}
.rgd{display:flex;gap:8px;align-items:baseline;padding:4px 8px;border-radius:6px;font-size:13px;margin:2px 0}
.rgd i{font-style:normal;font-weight:700;width:12px;flex:none;color:var(--fg-3)} .rgd.del{background:var(--danger-soft)} .rgd.del i{color:var(--danger)} .rgd.add{background:var(--ok-soft)} .rgd.add i{color:var(--ok)} .rgd .grow{min-width:0}
.rgcol h4{margin:0 0 6px} .rgpart{margin:6px 0} .rgpart b{font-size:12px;color:var(--fg-3)} .rgpart p{margin:2px 0}
.rgrej{padding:12px 14px}
.rgrisk.bad{border-left-color:var(--danger)} .rgrisk.bad b{color:var(--danger)} .rgreg .tlink{margin-left:8px}
.evcur{margin:0 0 10px;padding:8px 10px;border-radius:6px;background:var(--surface-2);font-size:13px} .evcur.bad{background:var(--danger-soft)}
.evruns{margin-top:12px;border-top:1px solid var(--line);padding-top:8px} .evrun{display:flex;gap:10px;align-items:baseline;font-size:12.5px;padding:3px 0} .evrun.bad b{color:var(--danger)} .evrun.ok b{color:var(--ok)}
.skl{background:linear-gradient(90deg,var(--surface-2) 25%,var(--surface-3) 50%,var(--surface-2) 75%);background-size:200% 100%;animation:sklm 1.2s linear infinite;border-radius:6px}
@keyframes sklm{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.skl{animation:none}}
.skl-t{height:22px;width:55%} .skl-v{height:26px;width:84px} .skl-f{height:22px;width:140px;border-radius:999px}
.skl-rg .rgstrip{gap:10px} .skl-o{height:22px;width:80%;margin-bottom:8px} .skl-o2{height:22px;width:55%;margin-bottom:16px} .skl-x{height:320px}
.skl-c{height:96px;margin-top:10px} .skl-s{height:22px;width:40%;margin:14px 16px}
.skl-page{display:flex;flex-direction:column;gap:12px;padding:16px} .skl-h{height:28px;width:30%} .skl-row{height:56px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@media (max-width:760px){.mbar{height:auto;padding-top:8px}.rg{padding-bottom:120px}.rgstrip{position:static}.rgsub{white-space:normal}.rggoal{font-size:15px}.rgdl{grid-template-columns:52px minmax(0,1fr)}.rghead h1{font-size:16px;overflow-wrap:anywhere}.rgs-r{width:100%}.rgs-r .btn{flex:1}.rgcmp{grid-template-columns:1fr}.rgout{font-size:16px}.rgtbl th:nth-child(4),.rgtbl td:nth-child(4){display:none}
  .rgtbl thead{display:none}.rgtbl,.rgtbl tbody,.rgtbl tr,.rgtbl td{display:block;width:auto}.rgtbl tr{padding:8px 0;border-bottom:1px solid var(--line)}.rgtbl td{border:0;padding:2px 0;white-space:normal}.rgtbl td.r{text-align:left}}
</style>`);
