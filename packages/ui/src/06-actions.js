"use strict";
/* ════════════ 待确认卡动作（可撤销 5 秒，不弹二次确认） ════════════ */
function softUndo(text,apply){
  if(S.offline)return;
  const snap=clone(S); apply(); afterSoft();
  toast(text,{undo:()=>{S=snap;afterSoft();toast("已撤销")}});
}
function afterSoft(){if(CUR.page==="inbox"||CUR.page==="explain")updRail();else refresh()}
/* 乐观移除：卡片滑出 → 选中同位置的下一张；撤销回到原位、答案保留 */
function leaveCard(c,text,apply,o={}){
  if(S.offline)return;
  const snap=clone(S); const sorted=filteredCards(); const idx=sorted.findIndex(x=>x.id===c.id);
  $(`.qi[data-cid="${c.id}"]`)?.classList.add("out");
  apply(); S.cards=S.cards.filter(x=>x.id!==c.id);
  const from=CUR.page;
  const nav=()=>{if(from==="inbox"||from==="explain"){const rest=filteredCards().length?filteredCards():sortedCards();const nx=rest[Math.min(Math.max(idx,0),rest.length-1)];go(nx&&!isMobile()?"/inbox/"+nx.id:"/inbox",true)}else refresh()};
  renderShell(CUR.r||parseHash());
  setTimeout(nav,160);
  S.sheetOpen=false;
  toast(text,{undo:()=>{S=snap;if(from==="inbox"||from==="explain")go((from==="explain"?`/explain/${c.task}/${xpState(c.task).tab||"verify"}`:"/inbox/"+c.id),true);else refresh();toast("已撤销")},action:o.action,next:o.next});
}
function pushHandled(c,verdict,detail){
  S.handled.unshift({id:c.id,kind:c.kind,task:c.task,label:cardKindLabel(c,true),title:qTitle(c),when:now(),who:"你",verdict,detail});
}
function note(tid,text){const t=T(tid);if(t){t.archiveNotes=t.archiveNotes||[];t.archiveNotes.unshift({when:now(),text})}}
function nextRoundN(t){return (t.round?.n||t.roundEnded||0)+1}
function hintRail(cid,txt,field){const a=A(cid);a.hint=txt;if(field)a[field]=true;updRail();if(field){const m={errReason:"reason",errChange:"chgtext",errUp:"lvwhy"}[field];setTimeout(()=>$(`#rail textarea[data-act=${m}]`)?.focus(),20)}if(isMobile()&&!S.sheetOpen){S.sheetOpen=true;$("#rail")?.classList.add("open");const sm=$("#rail .sheet-h small");if(sm)sm.textContent="点这里收起"}}

/* ── 立项卡 ── */
function doConfirmLx(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid); a.hint=null;
  const t=T(c.task), rl=lxRuleLv(t), lv=a.lv||rl, qs=questionsOf(c);
  if(!a.do)return hintRail(cid,"先选做不做");
  if(a.do==="no"&&!(a.reason||"").trim())return hintRail(cid,"写一句理由","errReason");
  const leads=(t.leads||[]).map(L).filter(Boolean);
  if(a.do==="go"){
    const n=qs.filter(q=>a[q.id]==null).length;
    if(n)return hintRail(cid,`还有 ${n} 题没答`);
    if(LV_ORDER.indexOf(lv)>LV_ORDER.indexOf(rl)&&!(a.lvWhy||"").trim())return hintRail(cid,"写一句为什么上调","errUp");
    const newIss=t.issue?.newOnConfirm?"#"+S.seq.issue:null;
    const lab=lv==="L"?"方案":lv==="S"?"验证设计":"方案与验证设计";
    leaveCard(c,`已立项 ${t.id} · ${newIss?`新建 issue ${newIss}`:`主 issue ${t.issue.main}`}`,()=>{
      if(newIss){t.issue={main:newIss};S.seq.issue++}
      if(lv!==t.level){note(t.id,`立项时档位 ${LVS[t.level][0]} → ${LVS[lv][0]}：${a.lvWhy||""}`);t.level=lv}
      t.stage=lv==="S"?3:2;t.cardsPassed++;t.lxDone=true;t.roundEnded=1;t.round=null;t.claim={n:2,label:lab};t.upd="刚刚";t.updMin=0;
      if(t.rounds[0]){t.rounds[0].cur=false;t.rounds[0].when=t.rounds[0].when.replace("进行中","")}
      const ans=qs.map(q=>({q:q.t,a:q.o[a[q.id]].t,who:"你",when:now()}));
      t.decisions=[{q:"做不做？",a:"立项",who:"你",when:now()},{q:"档位",a:LVS[lv][0],who:"你",when:now()}].concat(ans);
      note(t.id,`立项：${LVS[lv][0]}档 · ${newIss?`新建 issue ${newIss}`:`关联 ${t.issue.main}`}`);
      pushHandled(c,"立项",[["做不做","立项"],["档位",`${LVS[lv][0]}（${t.rules.length?"规则 "+t.rules.join(" + "):"默认"}）`]].concat(ans.map(x=>["范围",`${x.q} → ${x.a}`]),[["issue",newIss?`新建 ${newIss}`:`关联 ${t.issue.main} 为主`]]));
    },{next:{text:`下一步：在智能体里领取 ${t.id} 第 2 轮（${lab}）${depsOpen(t).length?` · 依赖 ${depsOpen(t).join("、")} 还没合入`:""}`,task:t.id}});
    return;
  }
  const shelf=a.do==="shelf", why=(a.reason||"").trim();
  leaveCard(c,shelf?`已先放着 ${t.id} · ${leads.length} 条线索标「先放着」`:`已定为不做 ${t.id} · 理由写进 ${leads.length} 条线索`,()=>{
    if(shelf)t.shelved=true;else t.rejected=true;
    leads.forEach(l=>{l.status=shelf?"shelf":"no";l.to=null;if(why){l.reason=why;l.reasonBy="你 · "+now()}});
    note(t.id,`${shelf?"先放着":"不做"}${why?"："+why:""}`);
    pushHandled(c,shelf?"先放着":"不做",[["做不做",shelf?"先放着":"不做"],["理由",why||"—"],["线索",leads.map(l=>l.id).join("、")+(shelf?" → 先放着":" → 不做")]]);
  });
}
/* ── 方案卡 / 验证卡 / 方案与验证卡（含改动后再确认） ── */
function doConfirmStage(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid); a.hint=null;
  const n=unanswered(c);
  if(n)return hintRail(cid,`还有 ${n} 题没答`);
  const t=T(c.task), qs=questionsOf(c), nr=nextRoundN(t);
  const ans=qs.filter(q=>!q.attr).map(q=>({q:q.t,a:q.o[a[q.id]].t,who:"你",when:now()}));
  const attr=attrQ(c)?a.attr:null;
  const today=now().replace("今天 ","11-15 ").split(" ")[0];
  let text,next=null,action=null,after=null;
  if(c.recheck==="plan"){
    text=`已重新确认 ${t.id} · 锁定方案 ${c.to}`;
    next={text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（按方案 ${c.to} 实现）`,task:t.id};
  } else if(c.recheck==="test"){
    text=`已重新确认 ${t.id} · 测试 ${c.toFp}`;
    next={text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（实现）`,task:t.id};
  } else if(c.kind==="pv"){
    text=`已确认 ${t.id} · 锁定方案 ${t.plan.ver} · 验证设计 ${t.design.ver}`;
    next={text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（实现）`,task:t.id};
  } else if(c.kind==="plan"){
    text=`已确认 ${t.id} · 锁定方案 ${t.plan.ver}${attr==="missed"?" · 已生成规则变更审批卡":""}`;
    next={text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（验证设计）`,task:t.id};
    if(attr==="missed")action={label:"去批",fn:()=>go("/inbox/card-b17-rule")};
  } else {
    text=`已确认 ${t.id} · 验证设计 ${t.design.ver}`;
    next={text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（实现）`,task:t.id};
  }
  const reg=c.kind==="plan"&&t.regress&&t.regress.case?(a.regress??t.regress.on):null;
  let token=null;
  leaveCard(c,text,()=>{
    if(t.rounds[0]&&t.rounds[0].cur){t.rounds[0].cur=false}
    t.roundEnded=t.round?.n||t.roundEnded;t.round=null;t.upd="刚刚";t.updMin=0;
    if(c.recheck==="plan"){t.plan.ver=c.to;t.lock.plan={v:c.to,d:today};t.decisions=t.decisions.concat(ans);t.claim={n:nr,label:`按方案 ${c.to} 实现`};note(t.id,`重新确认：方案 ${c.from} → ${c.to}`);t.wording=[];}
    else if(c.recheck==="test"){t.lock.test={fp:c.toFp,d:today};t.design.ver="v3";t.lock.design={v:"v3",d:today};t.claim={n:nr,label:"实现"};note(t.id,`重新确认：测试 ${c.fromFp} → ${c.toFp}`)}
    else if(c.kind==="pv"){t.lock.plan={v:t.plan.ver,d:today};t.lock.design={v:t.design.ver,d:today};t.decisions=ans;t.stage=4;t.cardsPassed++;t.claim={n:nr,label:"实现"}}
    else if(c.kind==="plan"){
      t.lock.plan={v:t.plan.ver,d:today};t.decisions=ans;t.stage=3;t.cardsPassed++;t.claim={n:nr,label:"验证设计"};t.sub&&(t.sub.trace="done");
      if(attr)applyAttr(t.id,attr,{from:"方案卡",crit:a.crit??t.criteria,regress:true});
      if(reg===false)note(t.id,`${t.regress.case} 不挂回归场景（你取消勾选）`);else if(reg)note(t.id,`${t.regress.case} 修好后挂为回归场景（${t.regress.path}）`);
      /* 原型演示捷径：3 秒后模拟智能体交回验证设计 → 验证卡进队列 */
      token="gen-"+Date.now(); S.gen.push(token);
    }
    else{t.lock.design={v:t.design.ver,d:today};t.decisions=t.decisions.concat(ans);t.stage=4;t.cardsPassed++;t.claim={n:nr,label:"实现"}}
    const det=[["档位",`${LVS[t.level][0]}${t.rules.length?`（规则 ${t.rules.join(" + ")}）`:""}`]].concat(ans.map(x=>["拍板",`${x.q} → ${x.a}`]));
    if(attr)det.push(["归类",ATTR[attr]]);
    det.push(["锁定",[t.lock.plan&&(c.kind!=="verify")?`方案 ${t.lock.plan.v}`:"",t.lock.design&&c.kind!=="plan"?`验证设计 ${t.lock.design.v}`:""].filter(Boolean).join(" · ")+"；测试等实现轮第一次红在判断条件上时锁定"]);
    if(reg!==null)det.push(["回归场景",reg?`${t.regress.case} → ${t.regress.path}`:"不挂"]);
    pushHandled(c,c.recheck?"重新确认":mainLabel(c),det);
  },{next,action});
  if(token)setTimeout(()=>genB17Verify(token),3000);
}
function genB17Verify(token){
  if(!S.gen.includes(token)||cardOf("card-b17-verify"))return;
  S.gen=S.gen.filter(x=>x!==token);
  const t=T("B-17");
  t.designReady=true;t.claim=null;t.round={n:4,label:"验证设计",model:"Opus",rep:"刚刚"};
  t.rounds.unshift({n:4,label:"验证设计",model:"Opus",when:now()+" – 刚交",cost:"¥0.0",sum:"按方案 v3 写验证设计 v1（4 个检查项 + 覆盖图），出验证卡。",claim:`${now()} 你在智能体里说「领取 GIX 任务 B-17」（原型演示：自动模拟）`,commits:"无（图解存 GIX）",cur:true,rep:"刚刚汇报"});
  S.cards.push({id:"card-b17-verify",kind:"verify",task:"B-17",wait:0,block:true,fresh:true});
  refresh();
  toast("B-17 验证卡到了",{action:{label:"去看",fn:()=>go("/inbox/card-b17-verify")}});
}
function doSubmitChange(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!(a.changeText||"").trim())return hintRail(cid,"写一句理由","errChange");
  const t=T(c.task), nr=nextRoundN(t);
  const lab=c.kind==="verify"?"改验证设计":c.kind==="plan"?"改方案":"改方案与验证设计";
  leaveCard(c,`已退回 ${t.id}，意见已回传智能体`,()=>{
    t.roundEnded=t.round?.n||t.roundEnded;t.round=null;t.claim={n:nr,label:lab};t.upd="刚刚";t.updMin=0;
    if(t.rounds[0])t.rounds[0].cur=false;
    note(t.id,`${cardKindLabel(c)}「要改」：${a.changeText.trim()}`);
    pushHandled(c,"要改",[["你的意见",a.changeText.trim()]]);
  },{next:{text:`下一步：在智能体里领取 ${t.id} 第 ${nr} 轮（${lab}）`,task:t.id}});
}
/* 归因后果（归因卡、方案卡里的归类题共用） */
function applyAttr(id,cat,o){
  const e=S.escapes.find(x=>x.bug===id), t=T(id);
  if(e){e.attr=cat;e.who="你 · "+now()}
  note(id,`归因：${ATTR[cat]}（${o.from}）`);
  if(cat==="kept"){
    S.cards.push({id:`card-${cidOf(id)}-std`,kind:"appr",sub:"standard",task:id,check:"",wait:0,fresh:true,title:`${id} 改标准：按新判据验`,by:`你在${o.from}里提出 · ${now()}`,
      before:{v:"当时判据",d:id==="B-17"?"桌面本机冒烟 + 单测，没要求 iPhone 真机":"C1 单测「切回直播」，没查统计数字"},after:{v:"新判据",d:o.crit||"—"},
      why:"归因为「有检查项仍漏」：当时有检查项，但判据没抓住这次漏网。",impact:`改的是 ${id} 相关检查项的判据；批准后同路径改动都按新判据验。`,calc:null,fromAttr:true});
    if(e)e.change="新判据审批中";
  }
  if(cat==="missed"&&t.suggest){
    const sg=t.suggest, cid=`card-${cidOf(id)}-rule`;
    const withScen=o.regress!==false;
    const scenTxt=withScen?` 并挂 ↺${sg.scen.join("、↺")}`:"";
    const ruleNow=S.rules.find(r=>r.path===(sg.was||sg.path));
    S.cards.push({id:cid,kind:"appr",sub:"rule",task:id,from:sg.from,wait:0,fresh:true,sugg:"sg-"+cidOf(id),
      title:sg.was?`${id}：${sg.was} 扩为 ${sg.path}${scenTxt}`:`${id}：新建规则 ${sg.path}${scenTxt}`,by:`来自 ${sg.from}（你在${o.from}里归为漏写检查项）· ${now()}`,
      before:sg.was?{v:sg.was,d:`${ruleNow?ruleNow.checks.join(" + "):""}${ruleNow&&ruleNow.scen.length?" + ↺"+ruleNow.scen.join("、↺"):""} · ${LVS[ruleNow?.level||"L"][0]}档`}:{v:"没有规则",d:`${sg.path} 还没有规则`},
      after:{v:sg.path,d:`${sg.checks.join(" + ")}${ruleNow&&ruleNow.scen.length?" + ↺"+ruleNow.scen.join("、↺"):""}${withScen?" + ↺"+sg.scen.join("、↺"):""} · ${LVS[sg.level][0]}档`},
      why:`归因为「漏写检查项」：${id} 出问题的路径当时没有规则要求它该有的检查。`,impact:sg.impact+"。批准前规则不变；批准后立即生效，规则页建议区这一条消失。",apply:{path:sg.path,was:sg.was||null,checks:sg.checks,scen:withScen?sg.scen:[],level:sg.level}});
    S.suggestions.unshift({id:"sg-"+cidOf(id),from:"attr",bug:id,card:cid,path:sg.path,was:sg.was,newRule:!sg.was,checks:sg.checks.slice(),scen:withScen?sg.scen.slice():[],level:sg.level,what:sg.what});
    if(withScen)sg.scen.forEach(s=>{if(!S.scen[s])S.scen[s]=Object.assign(clone(SCEN_DEF[s]),{pending:`随 ${id} 规则变更审批卡批准后挂上`})});
    if(e)e.change=`规则变更审批中（${sg.path}）`;
  }
  if((cat==="orig"||cat==="ext")&&e)e.change="已入档";
}
function doConfirmAttr(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!a.attr)return hintRail(cid,"先选一类");
  const t=T(c.task), reg=t.regress?(a.regress??t.regress.on):false;
  const text=a.attr==="missed"?`已归为漏写检查项 · 已生成规则变更审批卡`:a.attr==="kept"?`已归为有检查项仍漏 · 新判据进审批`:`已归为${ATTR[a.attr]} · 只入档`;
  leaveCard(c,text,()=>{
    applyAttr(t.id,a.attr,{from:"归因卡",crit:a.crit??t.criteria,regress:reg});
    pushHandled(c,"确认归因 · "+ATTR[a.attr],[["归类",ATTR[a.attr]],["后果",ATTR_DO[a.attr]],["回归场景",t.regress?(reg?`随规则变更挂到 ${t.regress.path}`:"不挂"):"无可挂场景"]]);
  },{action:a.attr==="missed"?{label:"去批",fn:()=>go(`/inbox/card-${cidOf(t.id)}-rule`)}:a.attr==="kept"?{label:"去审批卡",fn:()=>go(`/inbox/card-${cidOf(t.id)}-std`)}:null});
}
function setRow(tid,cid,fn){const t=T(tid);if(!t.checks)return;Object.values(t.checks.rows).forEach(rows=>rows.forEach(r=>{if(r.id===cid)fn(r)}))}
function applyRule(c){
  const ap=c.apply||(c.sugg==="sg-b11"?{path:"src/render/**",was:null,checks:["Android 真机"],scen:["B-11"],level:"M"}:null);
  if(!ap)return;
  let r=ap.was&&S.rules.find(x=>x.path===ap.was);
  if(r){r.path=ap.path;ap.checks.forEach(x=>{if(!r.checks.includes(x))r.checks.push(x)})}
  else{r={id:"rule-"+ap.path.replace(/[^a-z0-9]+/gi,"-").replace(/^-|-$/g,""),repo:"h5player",path:ap.path,checks:ap.checks.slice(),scen:[],when:"merge",level:ap.level,src:"",hits:0,hist:[]};S.rules.splice(Math.max(0,S.rules.findIndex(x=>x.id==="rule-docs")),0,r)}
  ap.scen.forEach(s=>{if(!r.scen.includes(s))r.scen.push(s);if(!S.scen[s])S.scen[s]=clone(SCEN_DEF[s]);S.scen[s].pending=null;S.scen[s].mountedAt=`${now()} 审批通过 · 挂到 ${ap.path}`});
  r.src=`审批通过 · ${c.from||c.task+" 修复"}`;
  r.hist.unshift({when:now(),text:`审批通过 · 来自 ${c.from||c.task+" 修复"}：${ap.was?`${ap.was} 扩为 ${ap.path}`:"新建"}${ap.scen.length?` · 挂 ↺${ap.scen.join("、↺")}`:""}`});
  if(ap.was)Object.values(S.tasks).forEach(t=>{t.rules=t.rules.map(p=>p===ap.was?ap.path:p)});
  S.suggestions=S.suggestions.filter(x=>x.card!==c.id);
  const e=S.escapes.find(x=>x.bug===c.task);if(e&&e.attr==="missed")e.change=`规则 ${ap.path}${ap.scen.length?` 挂 ↺${ap.scen.join("、↺")}`:""}（已批）`;
  if(c.task==="B-11"){const e2=S.escapes.find(x=>x.bug==="B-11");if(e2)e2.change=e2.change.replace("回归场景待批","回归场景已挂")}
}
function doConfirmAppr(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!a.appr)return hintRail(cid,"先选批准或驳回");
  if(a.appr==="reject"&&!(a.reason||"").trim())return hintRail(cid,"写一句理由","errReason");
  const ok=a.appr==="approve";
  let text=ok?(c.sub==="waiver"?`已批准：${c.title.replace(/^5\.2\.8 豁免：/,"")}（5.2.8 发版关口）`:c.sub==="rule"?`已批准规则变更 · ${c.apply?.path||"src/render/**"} 立即生效`:`已批准：${c.check} 判据改为 ${c.after.v.replace(/ /g,"")}`):`已驳回，理由已回传提出方`;
  if(ok&&c.sub==="standard"&&c.task==="R-38")text+=" · R-38 合入前仍缺 C2、C3";
  leaveCard(c,text,()=>{
    if(c.sub==="standard"&&c.task==="R-38"){setRow("R-38","C1",r=>{if(r.pend){r.pend=null;if(ok){r.st="ok";r.note="4/5 · 按新判据";r.req="工具封存 · 4/5"}else r.note="4/5 · 判据未改（你驳回）"}})}
    if(c.sub==="waiver"){const w=S.releases["5.2.8"].waivers.find(x=>x.id===c.waiver);if(w)w.state=ok?"approved":"rejected";setRow(c.task,"C4",r=>{r.note=ok?"已豁免（5.2.8 发版关口）":"豁免被驳回 · 发版前要补";if(!ok)r.st="miss"})}
    if(c.sub==="rule"){if(ok)applyRule(c);else{S.suggestions=S.suggestions.filter(x=>x.card!==c.id);const e=S.escapes.find(x=>x.bug===c.task);if(e&&e.attr==="missed")e.change="规则变更被驳回";if(S.scen[c.task]&&S.scen[c.task].pending)S.scen[c.task].pending="规则变更被驳回 · 未挂"}}
    if(c.fromAttr){const e=S.escapes.find(x=>x.bug===c.task);if(e)e.change=ok?`判据改为「${c.after.d}」（已批）`:"新判据被驳回"}
    note(c.task,`${ok?"批准":"驳回"}：${c.title}${ok?"":"；理由："+a.reason.trim()}`);
    pushHandled(c,ok?"批准":"驳回",[["提出",c.by],["改前",`${c.before.v} · ${c.before.d}`],["改后",`${c.after.v} · ${c.after.d}`]].concat(ok?[]:[["你的理由",a.reason.trim()]]));
  });
}
function doConfirmByp(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!a.byp)return hintRail(cid,"先选怎么处理");
  const b=S.bypasses.find(x=>x.mr===c.mr);
  if(a.byp==="known"){
    if(!(a.reason||"").trim())return hintRail(cid,"写一句理由","errReason");
    leaveCard(c,`已标记 ${c.mr} 为已知，绕过记录保留`,()=>{b.state="known";b.reason=a.reason.trim();pushHandled(c,"标记已知",[["谁合的",`${b.who} · ${b.when}`],["你的理由",b.reason]])});
    return;
  }
  const link=a.link||"exist";
  if(link==="exist"&&!a.task){a.errTask=true;return hintRail(cid,"选一个要关联的任务")}
  let newId=null;
  leaveCard(c,"已补登记，补跑单测 + 人工看",()=>{
    let tid=a.task;
    if(link!=="exist"){const P=link==="bug"?"B":"R";tid=`${P}-${S.seq[P]++}`;newId=tid;
      S.tasks[tid]=Object.assign(clone(S.tasks["R-44"]),{id:tid,type:link,title:"!299 调整播放器默认音量",branch:"main",mr:null,merged:true,stage:5,level:"S",rules:["src/ui/**"],lxSkip:{k:"已决定做",why:"绕过补登记"},issue:null,watch:null,round:{n:1,label:"补证据",model:"GLM",rep:"刚刚"},cost:0,upd:"刚刚",updMin:0,
        rounds:[{n:1,label:"补证据",model:"GLM",when:now()+" – 进行中",cost:"¥0.0",sum:"补登记：对最终提交 5e0a 补跑必需检查。",commits:"5e0a（绕过合入）",cur:true,rep:"刚刚汇报"}],acceptItems:[{name:"人工看 · 默认音量与滑块显示",rule:"src/ui/**",st:"idle",note:"补跑中"}],hist:{},archiveNotes:[],
        checks:{commits:["5e0a"],rows:{"5e0a":[{id:"C1",name:"默认音量单测",cat:"单测",req:"独立",st:"idle",note:"补跑中",tier:null,ev:{empty:"补跑中：对 5e0a 跑单测。"}}]}}});}
    b.state="registered";b.task=tid;b.note=(a.note||"").trim();
    note(tid,`补登记：${c.mr} 绕过合入（${b.who} · ${b.when}）${b.note?"；"+b.note:""}`);
    pushHandled(c,`补登记 · 关联 ${tid}`,[["谁合的",`${b.who} · ${b.when}`],["关联到",`${tid} ${T(tid).title}`],["说明",b.note||"—"],["补跑","单测 + 人工看（对 5e0a）"]]);
  },{action:{label:"看关口",fn:()=>go(`/tasks/${a.task||newId}/overview#gate`)}});
}
function doDunno(tid,cid,name){
  const t=T(tid); if((t.feedback||[]).some(f=>f.c===cid)||S.offline)return;
  softUndo(`已记到 ${tid} 档案，用于改进图解模板`,()=>{t.feedback=t.feedback||[];t.feedback.push({c:cid,name,when:now()})});
}
function submitCurrent(){
  if(MD){modalOk();return true}
  if(DR.mode){const b=$("#drawer [data-primary]");if(b){b.click();return true}}
  const rail=$("#rail"); if(!rail)return false;
  const b=$(".abar .btn.human",rail); if(b){b.click();return true}
  return false;
}

/* ════════════ P7 图解全屏 ════════════ */
PAGES.explain=r=>{
  const id=r.parts[1], kind=r.parts[2]==="plan"?"plan":"verify", t=T(id);
  if(!t){$("#view").innerHTML=`<div class="page"><h1>没有这个任务</h1><p><a href="#/inbox">回到待确认</a></p></div>`;return}
  const sc=stageCardOf(id), c=sc&&sc.kind!=="lx"?sc:null, ro=r.qs.get("ro")==="1"||!c;
  const st=xpState(id); st.tab=kind; if(r.qs.get("at"))st.planHash=r.qs.get("at");
  const X=xpTabs(t,ro?null:c);
  if(!X.tabs.some(x=>x[0]===kind)){go(`/explain/${id}/${X.tabs[0][0]}${ro?"?ro=1":""}`,true);return}
  const back=S.lastSrc&&!S.lastSrc.includes("/explain/")?S.lastSrc:(c?"#/inbox/"+c.id:`#/tasks/${id}/overview`);
  const backTxt=back.startsWith("#/inbox")?`返回 ${id} 卡片`:"返回任务";
  const stub={id:"ro-"+id,kind:t.level==="S"?"verify":"pv",task:id};
  $("#view").innerHTML=`<div class="fswrap"><div class="fshead"><a class="btn sm" href="${esc(back)}" data-act="fs-back">← ${backTxt}</a>${tyTag(t.type)}<b class="ellip" style="font-size:14px">${esc(id)} ${esc(t.title)}</b>${lvTag(t.level)}${c&&c.recheck?chgTag(c.recheck):""}${ro?'<span class="kt">只读 · 拍板记录</span>':""}<span class="sp faint xs hide-m"><kbd>Esc</kbd> 退出全屏</span></div>
  <div class="fsgrid"><div class="cmain frame">${xpBox(t,{card:ro?null:c,ro,noFs:true})}</div>${ro?`<aside class="rail-r ${S.sheetOpen?"open":""}" id="rail" data-cid="${stub.id}" data-ro="1">${railInner(stub,{ro:true})}</aside>`:railWrap(c,{})}</div></div>`;
  st.planHash=null;
  markClist(id);
};
