"use strict";
/* ════════════ 10-x-release：放行门四层（docs/决策.md RG-D*） ════════════
   人决定合不合只要回答四个问题：改完会怎样、和开工时约定的一样吗、能信吗、有没有要我拍板的。
   第 0 层 顶部常驻条：结论 + 三个可信度事实 + 合入 / 打回（行为不变，只换位置）
   第 1 层 一屏：左边结果一句话 + 图解（图上标偏离角标），右边常驻「要你看」小卡，点卡片图解滚到锚点并高亮
   第 2 层 可展开：动了哪里（区域表）、检查项（只露例外）、审核（按要紧程度）
   第 3 层 证据：代码改动、任务模型新旧对照与原始差异、过程时间线（版本号、改过几次在这里）
   数据只用服务端 task_get full 的 brief（task/release.ts）；样式在本文件里注入，不改 01-head.html。
   本文件排在 11-live.js 之前：11-live 的 reviewHTML 调这里的 releaseGateHTML，liveAct 先交给 rgAct。 */

const RG={wording:{},ck:{},cmt:{},hl:{}};
const rgB=t=>(t&&t._v&&t._v.brief)||null;
const rgNum=n=>n==null?"—":String(n);

/* ── 第 0 层：顶部常驻条 ── */
function rgVerdict(g){
  // L-40：和目标分支冲突——执行端去同步，人不用做什么（原型 R6）；目标分支在门判后前进——旧门判过期，要重判
  if(g.k==="red"&&g.conflict)return `<span class="rgv bad">不能合</span><span class="rgsub">和 ${esc(g.conflict.branch)} 有冲突 · 已通知执行端同步，你现在不用做什么</span>`;
  if(g.k==="re"&&g.moved)return `<span class="rgv re">要重新判定</span><span class="rgsub">${esc(g.moved.branch)} 在门判后前进了（${esc(g.moved.from)} → ${esc(g.moved.to)}），执行端同步后重判</span>`;
  const m={green:["ok","可以合"],red:["bad","还不能合"],re:["re","有新提交，正在重新判定"],none:["idle","还没到合入"],merged:["done","已合入"],bypass:["done","已合入 · 绕过门"]}[g.k]||["idle","还没到合入"];
  return `<span class="rgv ${m[0]}">${m[1]}</span>`;
}
/* 检查结果绑运行记录：当前头提交上有检查项还没结果 → 「检查：当前 X 运行中 / 尚无验证记录（上一版 Y n/m）」，旧结果带它自己的提交号 */
function rgHeadGap(t){
  const ks=(t.checks||[]).filter(k=>k.when!=="合入后"&&k.headRun);
  const gap=ks.filter(k=>k.headRun.status==="none"||k.headRun.status==="running"); if(!gap.length)return "";
  const head=gap[0].headRun.commit, run=gap.some(k=>k.headRun.status==="running");
  const prev=gap.map(k=>(k.runs||[]).find(r=>r.commit&&r.commit!==head)).filter(Boolean), pc=prev.length?prev[0].commit:null;
  const on=pc?ks.map(k=>(k.runs||[]).find(r=>r.commit===pc)).filter(Boolean):[];
  return `<button class="rgf warn" data-act="rg-ck-all" data-key="${t.key}">◐ 检查：当前 <span class="mono">${esc(head)}</span> ${run?"运行中":"尚无验证记录"}${pc?`（上一版 <span class="mono">${esc(pc)}</span> ${on.filter(r=>r.res==="pass").length}/${ks.length} 通过，不算当前提交）`:""}</button>`;
}
/* L-40：能不能干净合进目标分支（冲突文件在证据抽屉里） */
function rgMergeFact(t,g){
  const c=g&&g.conflict, mg=g&&g.merge;
  if(c)return `<button class="rgf bad" data-act="rg-conflict" data-key="${t.key}">和 ${esc(c.branch)} 冲突${c.files.length?` ${c.files.length} 个文件`:""} ›</button>`;
  if(g&&g.moved)return `<span class="rgf warn">${esc(g.moved.branch)} 前进了，门判过期</span>`;
  if(mg&&mg.state==="clean"&&(g.k==="green"||g.k==="red"))return `<span class="rgf ok">✓ 与 ${esc(mg.branch)} 无冲突</span>`;
  return "";
}
function rgFacts(t,b,g){
  const out=[], tr=b&&b.trust;
  if(!tr)return out;
  const c=tr.checks;
  if(c.total){
    const all=c.passed===c.total;
    // 第 17 条：已合入 → 「合入前检查 n/n，验的是 <提交>」，不再拿合入后的头提交比
    if(c.merged)out.push(`<span class="rgf ${all?"ok":"warn"}" title="合入前最后一次门绿">${all?"✓":"◐"} 合入前检查 ${c.passed}/${c.total}${c.verified?`，验的是 <span class="mono">${esc(c.verified)}</span>`:""}</span>`);
    else if(!c.on_head&&rgHeadGap(t))out.push(rgHeadGap(t));
        else out.push(`<span class="rgf ${all&&c.on_head?"ok":"warn"}" title="合入前检查项">${all?"✓":"◐"} 检查 ${c.passed}/${c.total}${c.on_head?` · 验的最新提交 <span class="mono">${esc(c.head)}</span>`:c.head?` · <b>不是对最新提交 ${esc(c.head)} 判的</b>`:""}${tr.self_reported.length?` · ${tr.self_reported.length} 项只是自述`:""}${tr.test_changed.length?` · ${esc(tr.test_changed.join("、"))} 的测试失败后改过`:""}</span>`);
  }else out.push(`<span class="rgf idle">没有合入前检查项</span>`);
  const rg=(b.regressions||[]);
  if(rg.length&&!c.merged)out.push(`<button class="rgf bad" data-act="ev" data-key="${t.key}" data-id="${esc(rg[0].check)}">✕ 回归 ${rg.length} 条 ›</button>`);
  const r=tr.review;
  if(r.rounds)out.push(`<span class="rgf ${r.open?"bad":"ok"}">${r.open?"◐":"✓"} 审核 ${r.rounds} 轮 · ${r.open?`<b>${r.open} 条意见没结论</b>`:"意见都已收尾"}</span>`);
  else out.push(`<span class="rgf idle">没做交叉审核</span>`);
  const n=b.attention.cards.length;
  const mf=rgMergeFact(t,g||{}); if(mf)out.push(mf);
  const mg=c.merged;
  out.push(`<button class="rgf ${n&&!mg?"look":"ok"}" data-act="rg-rail">${mg?(n?`合入时认可的 ${n} 处`:"✓ 合入时和开工约定一致"):n?`要你看 ${n} 处`:"✓ 和开工时约定的一致"}${b.hard.length?` · 含难撤回：${esc(b.hard.join("、"))}`:""}</button>`);
  return out;
}
function rgActions(t,g){
  if(g.k==="green"||g.k==="re")return `<button class="btn" data-act="chg-open" data-key="${t.key}">打回</button><button class="btn human" data-act="gitlab" data-key="${t.key}" ${g.k==="re"?`disabled title="${g.moved?"目标分支前进了，等执行端同步后重判":"等判定完"}"`:""}>${mergeBtnLabel(t)}</button>`;
  if(g.k==="merged"||g.k==="bypass")return `<button class="btn" data-act="rg-revert" data-key="${t.key}">回退怎么做 ›</button>`;
  if(g.k==="red"&&g.conflict)return "";
  if(g.k==="red")return `<button class="btn" data-act="nudge" data-key="${t.key}">复制催办指令</button>`;
  if(g.k==="none"&&askOpen(t))return `<a class="btn human" href="#/waiting/ask-${askOpen(t).id}">它在等你回答 →</a>`;
  return "";
}
function rgTopHTML(t,from){
  const g=gate(t), b=rgB(t), tr=b&&b.trust;
  const mr=t.mr?`合入请求 ${extA(t.mr,t.mrUrl)}`:"还没有合入请求";
  const nxt=from?nextAfter("rv-"+t.key):null;
  const risk=tr&&tr.review.risk?`<p class="rgrisk"><b>审核修过的风险</b>${esc(tr.review.risk)}</p>`:tr&&tr.review.fixed?`<p class="rgrisk faint">审核修了 ${tr.review.fixed} 条${tr.review.out_of_scope?`，${tr.review.out_of_scope} 条记成线索`:""}${tr.review.wont_fix?`，${tr.review.wont_fix} 条不改`:""}（智能体没写修过的风险一句话）</p>`:"";
  const yb=g.k==="re"&&!g.moved?`<div class="ybar" role="status">↻ 你打开后又有新提交 <b>${esc(t.commit||"")}</b>，正在重新判定</div>`:"";
  const watch=(t.watch&&!t.merged?`<p class="watchl">${t.watch.ic} 需要留意 · ${esc(t.watch.t)}${t.watch.d?" · "+esc(t.watch.d):""}</p>`:"")+(t.glFail?`<p class="watchl">⚠ 门的结果没写到 GitLab：${esc(t.glFail)}（下次判定再写）</p>`:"");
  return `<header class="rghead" id="concl"><div class="trow">${tyTag(t.type)}<h1><span class="ref">${esc(t.ref)}</span> ${esc(t.title)}</h1><span class="meta">${esc(t.repo)} · ${mr} · issue ${t.issueUrl?`<a class="ext" href="${esc(t.issueUrl)}" target="_blank" rel="noopener">↗</a>`:"—"}${nxt?` · <a class="nextone" href="${nxt.href}">下一件 →</a>`:""}</span></div></header>
    <div class="rgstrip card" id="rgstrip"><div class="rgs-l">${rgVerdict(g)}${rgFacts(t,b,g).join("")}</div><div class="rgs-r">${qBtn(t,"task:all","看不懂？追问")}${rgActions(t,g)}</div></div>
    ${UI.chg[t.key]?`<div class="card pad rgrej">${rejBox(t)}</div>`:""}${qThread(t,"task:all")}
    ${yb}${rgRegressHTML(t,b)}${risk}${watch}${missHTML(t,g)}`;
}

/* 回归贯穿各层（原型定稿验收项）：首屏单列一行，人话说是哪条验收，失败报告与相关改动直达 */
const rgS=x=>x?String(x).slice(0,7):"";
function rgRegressHTML(t,b){
  const rs=(b&&b.regressions)||[]; if(!rs.length||t.merged)return "";
  return rs.map(r=>`<p class="rgrisk bad rgreg"><b>回归：${esc(r.name)}</b>${r.passed_commit?`<span class="mono">${esc(rgS(r.passed_commit))}</span> 上通过过`:"审核时修过"}${r.fixed&&r.fixed.commit&&r.passed_commit?`（审核时修于 <span class="mono">${esc(rgS(r.fixed.commit))}</span>）`:""}，当前提交 <span class="mono">${esc(rgS(r.head))}</span> 未通过
    <button class="tlink" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">失败报告 ›</button><button class="tlink" data-act="rg-regdiff" data-key="${t.key}" data-id="${esc(r.check)}">相关改动 ›</button></p>`).join("");
}
function rgOpenRegDiff(t,id){
  const r=((rgB(t)||{}).regressions||[]).find(x=>x.check===id); if(!r)return;
  const from=r.passed_commit||(r.fixed&&r.fixed.commit)||null, to=r.head;
  const how=!from?`<p class="sm muted">没有通过过的提交可比，看这个合入请求的全部改动。</p>`:t.forge==="local"
    ?`<p class="sm">在本机仓库看两次提交之间改了什么：</p><pre class="code">git diff ${esc(rgS(from))}..${esc(rgS(to))}</pre>`
    :t.base?`<p>${extA(`在 GitLab 比较 ${rgS(from)}…${rgS(to)}`,`${t.base}/-/compare/${from}...${to}`)}</p>`:`<pre class="code">git diff ${esc(rgS(from))}..${esc(rgS(to))}</pre>`;
  openDrawer(rgDrawerHead(`回归相关改动 · ${esc(r.name)}`,`${from?`${esc(rgS(from))} 通过 → `:""}${esc(rgS(to))} 未通过`)+`<div class="dr-b">${how}
    ${r.fixed?`<p class="sm">审核时修过：「${esc(cutT(r.fixed.text,120))}」${r.fixed.commit?`（提交 <span class="mono">${esc(rgS(r.fixed.commit))}</span>）`:""}</p>`:""}
    <p><button class="btn sm" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">看失败报告（${esc(r.check)}）</button>${(rgB(t)||{}).areas?` <button class="btn sm" data-act="rg-area" data-key="${t.key}" data-i="all">这次合入请求的全部改动</button>`:""}</p></div>`,"rg");
}

/* ── 第 1 层：结果一句话 + 图解 + 要你看 ── */
function rgOutcomeHTML(t,b){
  const o=b&&b.outcome;
  if(!t.x)return `<p class="rgout"><span class="faint">智能体还没交方案</span></p>`;
  // 第 16 条：方案没按新规范写的提示整页只出现一次（rgFormatHTML），这里不再单独说
  return `${o?`<p class="rgout">${esc(o.text)}</p>`:`<p class="rgout"><span class="faint">—</span></p>`}${rgFormatHTML(b)}`;
}
/* 第 16 条：智能体没按新规范写方案（没有结果一句话、偏离缺四要素 / 锚点）——整页只提示这一次，卡片上不再逐张重复 */
function rgFormatHTML(b){
  const f=b&&b.format; if(!f||f.ok)return "";
  const o=b.outcome, src=o&&o.source==="summary"?`上面这句取自旧的一句话结论${o.trimmed?"（去掉了审核、版本这类过程信息）":""}。`:"";
  return `<p class="rgfmt" role="note"><b>这一版方案没按新格式写</b>${esc(f.missing.join("、"))}。${src}${f.auto?`「要你看」里标「GIX 自动判断」的 ${f.auto} 处，是 GIX 对照开工约定和实际改动自动看出来的，想知道为什么可以追问。`:""}</p>`;
}
function rgExplainHTML(t){
  const x=t.x;
  if(!x)return `<div class="xempty">交了方案，这里显示图解</div>`;
  const head=`<div class="rgx-h"><span class="xs faint">图解</span>${x.audit===false?'<span class="xs badt">核对没过</span>':""}<span class="sp"></span>${x.file?`<a class="tlink xs" href="#/explain/${t.key}">全屏 ↗</a>`:""}</div>`;
  if(x.audit===false&&!UI.showFailed[t.key])return head+`<div class="xfail">图解没通过核对：${esc((x.auditWhy||[]).join(" · ")||"—")} · 已退回智能体</div><div class="xfold"><button class="btn sm" data-act="show-failed" data-key="${t.key}">仍然看这一版</button></div>`;
  return head+(x.file?xslot(x.file,"full","",true):`<div class="xnative"><p class="faint xs">这一版方案没有附图解文件</p></div>`);
}
function rgCardHTML(t,c,i,nAnchor){
  const hl=RG.hl[t.key]===c.id;
  const row=(k,v,cls)=>v?`<dt>${k}</dt><dd class="${cls||""}">${esc(v)}</dd>`:"";
  if(c.type==="ask")return `<div class="rgc ask" id="rgc-${c.id}"><div class="rgc-h"><span class="rgn q">?</span><b>${esc(c.what)}</b></div><p class="sm">「${esc(c.actual)}」</p><a class="golink" href="#/waiting/ask-${esc(c.ref)}">去回答 →</a></div>`;
  const anc=`deviation:${c.id}`;
  return `<div class="rgc ${hl?"on":""} ${c.explained?"":"gix"}" id="rgc-${c.id}" data-act="rg-card" data-key="${t.key}" data-id="${c.id}" data-anchor="${esc(c.anchor||"")}" role="button" tabindex="0" aria-label="在图解上定位：${esc(c.what)}">
    <div class="rgc-h">${c.anchor?`<span class="rgn">${nAnchor}</span>`:`<span class="rgn none">·</span>`}<b>${esc(c.what)}</b>${c.explained?"":'<span class="tg auto">GIX 自动判断</span>'}</div>
    <dl class="rgdl">${row("约定",c.agreed||(c.explained?"":"（没有这条）"),"")}${row("实际",c.actual||(c.explained?"":"（去掉了）"),"")}${row("为什么",c.why,"")}${row("影响",c.impact,"")}</dl>
    <div class="rgc-f"><span class="xs faint">${c.anchor?"点这张卡，图上对应的地方会高亮":""}${c.gix.length&&c.explained?` · 覆盖 GIX 看到的 ${c.gix.length} 处差异`:""}</span>${qBtn(t,anc)}</div></div>${qThread(t,anc)}`;
}
function rgRailHTML(t,b){
  if(!b)return "";
  const a=b.attention, cards=a.cards, wd=a.wording, open=RG.wording[t.key];
  let k=0;const nums=cards.map(c=>c.anchor?++k:0);
  const base=a.base.intent_from!=null?`开工时约定的 = 开始档案 v${a.base.intent_from}${a.base.intent_to!==a.base.intent_from?`，现在 v${a.base.intent_to}`:""}`:"这个任务没有开始档案，只对照方案的影响范围";
  const words=wd.length?`<button class="tlink rgw" data-act="rg-wording" data-key="${t.key}" aria-expanded="${!!open}">${open?"收起":"另有"} ${wd.length} 处措辞调整 ${open?"▴":"›"}</button>${open?`<ul class="rgwl">${wd.map(w=>`<li><span class="tg">${esc(w.label)}</span>${w.unexplained?'<span class="tg auto">GIX 判不了</span>':""} ${esc(w.what)}${w.agreed||w.actual?`<div class="xs faint">${w.agreed?`约定「${esc(cutT(w.agreed,90))}」`:""}${w.agreed&&w.actual?" → ":""}${w.actual?`现在「${esc(cutT(w.actual,90))}」`:""}</div>`:""}</li>`).join("")}</ul>`:""}`:"";
  return `<aside class="rgrail card" id="rgrail"><div class="rgr-h"><h2>${b.trust&&b.trust.checks.merged?(cards.length?`合入时认可的 ${cards.length} 处`:"合入时和开工约定一致"):cards.length?`要你看 ${cards.length} 处`:"和开工时约定的一致"}</h2><span class="xs faint">${esc(base)}</span></div>
    ${cards.length?cards.map((c,i)=>rgCardHTML(t,c,i,nums[i])).join(""):`<p class="sm muted">没有实质变化：范围、怎么算做到、对外接口和数据库都和约定的一样</p>`}
    ${words}<button class="tlink xs rgraw" data-act="rg-raw" data-key="${t.key}">原始差异（任务模型逐条 −/+）›</button></aside>`;
}

/* ── 第 2 层：动了哪里 / 检查项 / 审核 ── */
const rgFold=(t,k,title,sum,body,open)=>`<section class="card rgsec" id="rg-${k}"><details class="fold" data-act="fold" data-k="rg-${k}-${t.key}" ${open||UI.rvOpen[`rg-${k}-${t.key}`]?"open":""}><summary class="fsum"><b>${title}</b><span class="muted">${sum}</span></summary><div class="rgsec-b">${body}</div></details></section>`;
function rgAreasHTML(t,b){
  const as=b&&b.areas;
  if(!as)return rgFold(t,"areas","动了哪里",t.unpushed?"还没推送":t.mr?"没取到改动":"还没有合入请求","",false);
  const files=as.reduce((x,a)=>x+a.n,0), known=as.every(a=>a.added!=null), add=known?as.reduce((x,a)=>x+a.added,0):null, del=known?as.reduce((x,a)=>x+a.removed,0):null;
  const out=as.filter(a=>a.scope==="out"||a.scope==="partial");
  const sum=`${as.length} 块 · ${files} 个文件${known?` +${add} −${del}`:""} · ${out.length?`<b class="warnt">${out.length} 块超出约定范围</b>`:"都在约定范围里"}${b.hard.length?` · <b class="warnt">难撤回：${esc(b.hard.join("、"))}</b>`:""}`;
  const sc=a=>a.test?'<span class="faint">测试</span>':a.scope==="in"?'<span class="okt">✓ 在范围里</span>':a.scope==="out"?'<span class="chg">超出</span>':a.scope==="partial"?'<span class="chg">部分超出</span>':'<span class="faint">没有方案可比</span>';
  const rows=as.map((a,i)=>`<tr><td><div class="rgan">${a.named?esc(a.name):`<span class="mono xs">${esc(a.name)}</span> <span class="xs faint">（智能体没写人话，按影响范围归）</span>`}${a.anchor?` <button class="tlink xs" data-act="rg-focus" data-key="${t.key}" data-anchor="${esc(a.anchor)}">图上 ↗</button>`:""}</div></td>
    <td class="nw">${a.n} 个文件${a.added!=null?` <span class="okt num">+${a.added}</span> <span class="badt num">−${a.removed}</span>`:""}</td><td class="nw">${sc(a)}</td><td>${a.hard.length?a.hard.map(h=>`<span class="tg warn">${esc(h)}</span>`).join(" "):'<span class="faint">—</span>'}</td>
    <td class="r nw"><button class="tlink" data-act="rg-area" data-key="${t.key}" data-i="${i}">看改动 ›</button></td></tr>`).join("");
  return rgFold(t,"areas","动了哪里",sum,`<div class="tw"><table class="tbl rgtbl"><thead><tr><th>改了什么</th><th>规模</th><th>约定范围</th><th>难撤回</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="xs faint">规模按合入请求的实际改动算；「难撤回」按路径判（数据库迁移、对外接口、技能）加上智能体的说明</p>`,false);
}
function rgChecksHTML(t){
  const c=checkCount(t), b=rgB(t), tr=b&&b.trust;
  if(!t.checks.length&&!(t.ruleMiss||[]).length)return rgFold(t,"checks","检查项",t.noRule?"规则不要求检查":"还没有检查项",`<p class="sm muted">${t.noRule?"这类改动规则不要求检查，智能体也没加":"智能体交方案后，规则要求的会自动带上"}</p>`,false);
  const quiet=k=>k.st==="ok"&&!lvCheckMark(t.checksDiff,k.id)&&!k.changed&&k.tier!=="self";
  const ex=t.checks.filter(k=>!quiet(k)), df=t.checksDiff, dn=df?(df.added||[]).length+(df.removed||[]).length+(df.changed||[]).length:0;
  const allOk=!ex.length&&!(t.ruleMiss||[]).length&&!dn;
  const sum=allOk?`全过 ${c.ok}/${c.n}${tr&&tr.checks.on_head?`，验的是最新提交 ${esc(tr.checks.head)}`:""}${df?"，和开工时约定的一样":""}`:`${c.ok}/${c.n} 通过 · ${ex.length+(t.ruleMiss||[]).length} 项要看${dn?` · 相对约定 ${dn} 处变化`:""}`;
  const all=RG.ck[t.key];
  const body=all?checksHTML(t)+`<button class="tlink" data-act="rg-ck" data-key="${t.key}">只看例外 ▴</button>`
    :`${ex.length?`<div class="ckgrp">${ex.map(k=>ckRow(t,k)).join("")}</div>`:""}${(t.ruleMiss||[]).map(r=>`<p class="sm warnt">规则要求 · 没有：${esc(r.cat)}</p>`).join("")}${removedRows(t)}${allOk?'<p class="sm muted">都通过，和开工时约定的一样</p>':""}<button class="tlink" data-act="rg-ck" data-key="${t.key}">看全部 ${c.n} 项与原始报告 ▸</button>`;
  return rgFold(t,"checks","检查项",esc(sum),body,!allOk);
}
const RG_ORDER={没结论:0,不改:1,范围外:2,改了:3};
function rgReviewHTML(t){
  const cm=(t.comments||[]).map((c,i)=>Object.assign({i},c)), b=rgB(t), r=b&&b.trust.review;
  if(!cm.length)return t.mr?rgFold(t,"review","审核","没有审核意见",`<p class="sm muted">${r&&r.rounds?"审过，没有意见":"没做交叉审核"}</p>`,false):"";
  const open=cm.filter(c=>c.c==="没结论").length;
  const regOf=c=>((b&&b.regressions)||[]).find(r=>r.fixed&&r.fixed.finding===c.id);
  const rk=c=>regOf(c)?-1:(RG_ORDER[c.c]??9);
  const sorted=cm.slice().sort((a,b)=>rk(a)-rk(b)||a.i-b.i);
  const how=c=>c.c==="改了"&&regOf(c)?(r=>`<span class="cc bad">修过（${esc(r.fixed.commit?rgS(r.fixed.commit):"提交没记")}），${esc(rgS(r.head))} 回归</span> <button class="tlink" data-act="ev" data-key="${t.key}" data-id="${esc(r.check)}">失败报告</button> <button class="tlink" data-act="rg-regdiff" data-key="${t.key}" data-id="${esc(r.check)}">相关改动</button>`)(regOf(c))
    :c.c==="改了"?`<span class="cc ok">修了${c.commit?" · 提交 "+esc(c.commit):""}</span>`:c.c==="不改"?`<span class="cc warn">不改 · ${esc(cutT(c.why||"没写理由",80))}</span>`:c.c==="范围外"?`<span class="cc">记成线索${c.lead?` <a href="#/tasks/leads/${esc(c.lead)}">${esc(c.lead)}</a>`:""}</span>`:`<span class="cc bad">还没结论</span>`;
  const sum=`${r?r.rounds:"—"} 轮 · ${cm.length} 条 · ${open?`<b class="badt">${open} 条没结论</b>`:"都已收尾"}（修了 ${cm.filter(c=>c.c==="改了").length}${cm.some(c=>c.c==="范围外")?` · 记成线索 ${cm.filter(c=>c.c==="范围外").length}`:""}${cm.some(c=>c.c==="不改")?` · 不改 ${cm.filter(c=>c.c==="不改").length}`:""}）`;
  const line=c=>{const k="rgcm-"+t.key+c.i,op=RG.cmt[k],long=String(c.t).length>140;
    return `<div class="cmt ${c.c==="没结论"?"open":""}" id="cmt-${c.i}"><span class="grow">${how(c)}<span class="rgct">${esc(op||!long?c.t:cutT(lvPlain(c.t),140))}${long?` <button class="tlink" data-act="rg-cmt" data-k="${k}">${op?"收起":"全文"}</button>`:""}</span><small class="faint">第 ${esc(c.round||"—")} 轮 · ${esc(c.who)}</small></span></div>`};
  return rgFold(t,"review","审核",sum,`<p class="xs faint">按要紧程度排：没结论 › 不改 › 记成线索 › 修了</p>${sorted.map(line).join("")}`,!!open);
}

/* ── 第 3 层：证据 ── */
function rgEvidenceHTML(t,b){
  const n=b&&b.areas?b.areas.reduce((x,a)=>x+a.n,0):0;
  return `<section class="card rgev" id="rg-evidence"><div class="sec-h"><h2>证据</h2><small>原始记录：点开在右侧抽屉里看</small></div>
    <div class="rgevb">${b&&b.areas?`<button class="btn sm" data-act="rg-area" data-key="${t.key}" data-i="all">代码改动 · ${n} 个文件</button>`:""}
    <button class="btn sm" data-act="rg-raw" data-key="${t.key}">任务模型新旧对照与原始差异</button>
    ${t.checks.length?`<button class="btn sm" data-act="rg-ck-all" data-key="${t.key}">检查项原始报告</button>`:""}
    ${gate(t).conflict?`<button class="btn sm" data-act="rg-conflict" data-key="${t.key}">和 ${esc(gate(t).conflict.branch)} 的冲突 · ${gate(t).conflict.files.length} 个文件</button>`:""}</div></section>`;
}
function releaseGateHTML(t,from){
  const b=rgB(t);
  return `<div class="rvp rg" data-key="${t.key}">${rgTopHTML(t,from)}
    <section class="rgl1"><div class="rgmain card" id="explain">${rgOutcomeHTML(t,b)}${rgExplainHTML(t)}</div>${rgRailHTML(t,b)}</section>
    ${rgAreasHTML(t,b)}${rgChecksHTML(t)}${rgReviewHTML(t)}
    ${rgEvidenceHTML(t,b)}${processHTML(t)}${mbarHTML(t)}</div>`;
}

/* 第 18 条：直接打开任务页时，读数据期间画放行门的骨架（顶部条 → 结果句 + 图解 | 要你看 → 折叠区），读完直接换成任务页 */
function rgSkeletonHTML(key){
  return `<div class="page rvwrap" aria-busy="true" aria-label="正在读取任务 ${esc(key||"")}"><div class="rvp rg skl-rg">
    <header class="rghead"><div class="skl skl-t"></div></header>
    <div class="rgstrip card"><div class="skl skl-v"></div><div class="skl skl-f"></div><div class="skl skl-f"></div><div class="skl skl-f"></div></div>
    <section class="rgl1"><div class="rgmain card"><div class="skl skl-o"></div><div class="skl skl-o2"></div><div class="skl skl-x"></div></div>
      <aside class="rgrail card"><div class="skl skl-f"></div><div class="skl skl-c"></div><div class="skl skl-c"></div></aside></section>
    ${'<section class="card rgsec"><div class="skl skl-s"></div></section>'.repeat(3)}
    <p class="sr">正在读取…</p></div></div>`;
}

/* ── 抽屉 ── */
function rgDrawerHead(title,sub){return `<div class="dr-h"><div class="grow"><h3>${title}</h3>${sub?`<div class="sub">${sub}</div>`:""}</div><button class="iconbtn dr-x" data-act="close-drawer" aria-label="关闭">${ICON.x}</button></div>`}
function rgOpenArea(t,i){
  const b=rgB(t); if(!b||!b.areas)return;
  const as=i==="all"?b.areas:[b.areas[+i]].filter(Boolean);
  const diff=t.mrUrl?t.mrUrl+"/diffs":null;
  const body=as.map(a=>`<h4 class="rgdh">${esc(a.name)} <small class="faint">${a.n} 个文件${a.added!=null?` · +${a.added} −${a.removed}`:""}</small></h4>
    ${a.files.map(f=>`<div class="rgfile"><span class="mono xs grow">${esc(f.path)}</span>${f.hard.map(h=>`<span class="tg warn">${esc(h)}</span>`).join("")}${f.in_scope===false?'<span class="chg xs">超出</span>':""}<span class="num xs nw">${f.added==null?"—":`<span class="okt">+${f.added}</span> <span class="badt">−${f.removed}</span>`}</span><button class="tlink xs" data-act="code" data-key="${t.key}" data-ref="code:${esc(f.path)}">看代码</button></div>`).join("")}`).join("");
  openDrawer(rgDrawerHead(i==="all"?"代码改动":`动了哪里 · ${esc(as[0]?as[0].name:"")}`,`合入请求 ${esc(t.mr||"—")}${t.commit?" · 头提交 "+esc(t.commit):""}`)+`<div class="dr-b">${diff?`<p>${extA(t.forge==="local"?"看合入请求的改动":"在 GitLab 看改动",diff)}</p>`:""}${body}</div>`,"rg",{cls:"wide"});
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
  const ck=(t.dev||[]).filter(d=>/^check_/.test(d.kind)).map(d=>`<div class="rgd"><i>·</i><span class="grow">${esc(d.text)}</span></div>`).join("")+((t.checksDiff&&t.checksDiff.added)||[]).map(c=>`<div class="rgd add"><i>+</i><span class="grow">新加检查项 ${esc(c)}</span></div>`).join("");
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
    :`<p class="sm">在 GitLab 合入请求页点 <b>Revert</b>${m.commit?`（合入提交 <span class="mono">${esc(m.commit)}</span>）`:""}，GitLab 会建一个回退的合入请求，照常过合入门再合入。${t.mrUrl?` ${extA("打开合入请求",t.mrUrl)}`:""}</p>`;
  const hard=(b&&b.areas||[]).filter(a=>a.hard.length);
  const H={"数据库表":"回退代码不会撤掉已经执行的迁移：要另写一个回退迁移，或确认旧代码能读新表结构","对外接口":"调用方可能已经按新接口改了：先确认没人在用新字段 / 新工具再回退","技能":"已经装到智能体上的技能要重装：回退后跑一次技能同步，正在跑的智能体重连"};
  const hardHTML=hard.length?`<h4 class="rgdh">难撤回的部分</h4>${hard.map(a=>`<div class="blk"><b>${esc(a.name)}</b>${a.hard.map(h=>`<p class="sm">${esc(h)}：${esc(H[h]||"回退前先确认影响")}</p>`).join("")}</div>`).join("")}`:`<p class="sm muted">这次没有动数据库、对外接口或技能，整批回退只是代码回退。</p>`;
  const n=b?b.attention.cards.length:0;
  openDrawer(rgDrawerHead("回退怎么做",`已合入 ${esc(m.at||"")} · ${esc(t.mr||"")}`)+`<div class="dr-b">${how}${hardHTML}${n?`<p class="sm muted">合入时你认可了 ${n} 处和开工约定不一样的地方，回退会把它们一起撤掉。</p>`:""}</div>`,"rg");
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
    case "rg-ck-all":RG.ck[d.key]=true;UI.rvOpen[`rg-checks-${d.key}`]=true;render();setTimeout(()=>$("#rg-checks")?.scrollIntoView({block:"start",behavior:"smooth"}),40);return true;
    case "rg-cmt":RG.cmt[d.k]=!RG.cmt[d.k];render();return true;
    case "rg-area":if(t)rgOpenArea(t,d.i);return true;
    case "rg-raw":if(t)rgOpenRaw(t);return true;
    case "rg-conflict":if(t)rgOpenConflict(t);return true;
    case "rg-revert":if(t)rgOpenRevert(t);return true;
    case "rg-regdiff":if(t)rgOpenRegDiff(t,d.id);return true;
    case "rg-rail":{const r=$("#rgrail");if(r){r.scrollIntoView({block:"nearest",behavior:"smooth"});r.classList.add("flash");setTimeout(()=>r.classList.remove("flash"),1200)}return true}
  }
  return false;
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
.rgl1{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px;align-items:start}
.rgmain{padding:16px 18px;min-width:0}
.rgout{font-size:18px;line-height:1.6;font-weight:600;margin:0 0 4px}
.rgnote{margin:0 0 8px}
.rgx-h{display:flex;align-items:center;gap:8px;margin:12px 0 6px;border-top:1px solid var(--line);padding-top:10px}
.rgrail{position:sticky;top:var(--rgtop,64px);padding:14px;max-height:calc(100vh - 140px);overflow:auto;display:flex;flex-direction:column;gap:10px}
.rgrail.flash{box-shadow:0 0 0 2px var(--warn)}
.rgr-h h2{font-size:15px;margin:0}
.rgc{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--surface);cursor:pointer;display:flex;flex-direction:column;gap:6px}
.rgc:hover{border-color:var(--line-2)} .rgc.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)} .rgc.gix{border-style:dashed}
.rgc-h{display:flex;align-items:flex-start;gap:8px} .rgc-h b{flex:1;font-size:14px;line-height:1.45}
.rgn{flex:none;min-width:20px;height:20px;border-radius:10px;background:#c27400;color:#fff;font:700 12px/20px var(--font);text-align:center;padding:0 5px}
.rgn.none{background:var(--surface-3);color:var(--fg-3)} .rgn.q{background:var(--human,#7440e0)}
.rgdl{display:grid;grid-template-columns:44px minmax(0,1fr);gap:2px 8px;margin:0;font-size:13px}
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
@media (max-width:1100px){.rgl1{grid-template-columns:1fr}.rgrail{order:-1;position:static;max-height:none}}
@media (max-width:760px){.rgstrip{position:static}.rgs-r{width:100%}.rgs-r .btn{flex:1}.rgcmp{grid-template-columns:1fr}.rgout{font-size:16px}.rgtbl th:nth-child(4),.rgtbl td:nth-child(4){display:none}}
</style>`);
