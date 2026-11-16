"use strict";
/* ════════════ 11-live：接服务端（W5） ════════════
   原型的渲染与交互原样保留；这里做三件事：
   1. 数据层：调 /api/tools/<name>（同源，令牌与身份由服务端注入 window.GIX3_BOOT），把返回值换算成原型 S 的形状；
   2. 覆盖原型里绑死示例数据的函数（同名 function 声明在后面的脚本里覆盖前面的）；
   3. 写操作：拍板 → card_decide via=ui（保留原型「乐观移除 + 5 秒撤销」：5 秒内撤销就不发；到时才提交），
      线索撤回 / 标重复、记线索、改规则、标记可发直接调工具。 */
const BOOT=window.GIX3_BOOT||{};
const ME=String(BOOT.actor||"human:me").replace(/^human:/,"");
const PENDING=new Set();      // 已在界面上拍板、还没提交到服务端的卡（撤销窗口内）
let LOADING=null, FIRST=true;

/* ── 调工具 ── */
async function api(tool,body){
  let r;
  try{r=await fetch(`/api/tools/${tool}`,{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${BOOT.token||""}`,"x-gix3-actor":BOOT.actor||"human:me"},body:JSON.stringify(Object.assign(S.project?{project:S.project}:{},body||{}))})}
  catch(e){const err=new Error("服务连不上");err.code="offline";throw err}
  let j=null;try{j=await r.json()}catch(e){}
  if(!j||!j.ok){const err=new Error((j&&j.message)||`HTTP ${r.status}`);err.code=j&&j.code;err.hint=j&&j.hint;throw err}
  return j;
}

/* ── 换算表 ── */
const TIER2LV={large:"L",medium:"M",small:"S",tiny:"XS"}, LV2TIER={L:"large",M:"medium",S:"small",XS:"tiny"};
const CAT_LABEL={unit:"单测",local_smoke:"本机冒烟",iphone:"iPhone 真机",android:"Android 真机",manual:"人工看",regression:"回归场景"};
const VST={pass:"ok",fail:"fail",missing:"miss",incomplete:"part",env_error:"env",conflict:"conf"};
const LVL={independent:"ind",sealed:"seal",self_report:"self"};
const SRCK={conversation:"chat",meeting:"meet",document:"doc",gitlab_issue:"issue",customer_feedback:"cust",mr_review:"review",during_work:"found"};
const SRCK_R=Object.fromEntries(Object.entries(SRCK).map(([a,b])=>[b,a]));
const LEADST={pending:"wait",merged:"merged",parked:"shelf",withdrawn:"gone",rejected:"no"};
const STAGE_IDX={lead:0,intake:1,plan:2,verify_design:3,implement:4,review_verify:5,merge:6,accept:7,done:7,dropped:1,shelved:1};
const CARDK={intake:"lx",plan:"plan",verify:"verify",plan_verify:"pv",attribution:"attr",approval:"appr",bypass:"bypass"};
const ROUNDK={implement:"实现",fix:"修复",rework:"返工",plan:"方案",intake:"立项",release_check:"版本级检查"};
const RELST={preparing:"准备中",ready:"可发",released:"已发"};
const ENDK={report:"已汇报",release:"已释放",expired:"到期"};
const DECIDE_TXT={confirmed:"确认",revise:"要改",parked:"先放着",rejected:"不做 / 驳回",void:"已作废"};
const pad2=n=>String(n).padStart(2,"0");
function md(iso){if(!iso)return "—";const d=new Date(iso);return `${pad2(d.getMonth()+1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`}
function minsAgo(iso){return iso?Math.max(0,Math.round((Date.now()-Date.parse(iso))/60000)):0}
function ago(iso){if(!iso)return "—";const m=minsAgo(iso);return m<1?"刚刚":m<60?`${m} 分钟前`:m<1440?`${Math.round(m/60)} 小时前`:`${Math.round(m/1440)} 天前`}
function who(a){if(!a)return "—";const m=/^(human|agent|system):(.+)$/.exec(a);if(!m)return a;if(m[1]==="human")return m[2]===ME?"你":m[2];if(m[1]==="agent")return `智能体会话（${m[2]}）`;return `系统（${m[2]}）`}
const short=s=>s?String(s).slice(0,8):"";
const relPath=u=>{if(!u)return null;const m=/\/explain\/(.+)$/.exec(u);return m?m[1]:null};
function skipShort(r){if(!r)return "";for(const k of ["已决定做","线上回归","严重","已排期","极小"])if(r.includes(k))return k==="极小"?"极小档":k;return r.slice(0,10)}
function mustLabel(m){return m.category==="regression"&&m.scenario?"↺"+m.scenario:(CAT_LABEL[m.category]||m.category)}
function ruleTxt(paths){return (paths||[]).join(" ")}

/* ════════ 读取并换算成原型 S ════════ */
async function loadAll(){
  if(LOADING)return LOADING;
  LOADING=(async()=>{
    try{
      if(!S.project){const p=await api("project_list",{});S.project=(p.data.projects||p.data||[])[0]?.key||null}
      const st=["confirmed","revise","parked","rejected"];
      const [cl,hd,tl,ll,rl,rs,sts,rm]=await Promise.all([api("card_list",{}),api("card_list",{status:st}),api("task_list",{include_closed:true}),api("lead_list",{}),api("rule_list",{}),api("release_status",{}),api("stats",{}).catch(()=>null),api("reminder_list",{}).catch(()=>null)]);
      const cards=await Promise.all(cl.data.cards.map(c=>api("card_get",{card:c.code}).then(x=>x.data)));
      const handled=await Promise.all(hd.data.cards.slice(-30).map(c=>api("card_get",{card:c.code}).then(x=>x.data)));
      const tv=await Promise.all(tl.data.tasks.map(t=>api("task_get",{task:t.code}).then(x=>x.data)));
      const evs=await Promise.all(tv.map(t=>t.checks.length?api("evidence_list",{task:t.code}).then(x=>x.data.evidence).catch(()=>[]):Promise.resolve([])));
      const rels=await Promise.all((rs.data.releases||[]).map(r=>api("release_status",{version:r.version}).then(x=>x.data)));
      const keep={answers:S.answers,inboxFilter:S.inboxFilter,sheetOpen:S.sheetOpen,lastSrc:S.lastSrc,notify:S.notify,views:S.views,hlLead:S.hlLead,project:S.project,frameFail:S.frameFail};
      const N=Object.assign(seed(),keep,{loading:false,offline:false});
      N.stats=sts&&sts.data; N.reminders=rm?rm.data.reminders:[];
      for(const k in DEMO_FILES.plan)delete DEMO_FILES.plan[k];
      for(const k in DEMO_FILES.verify)delete DEMO_FILES.verify[k];
      // 规则与回归场景
      N.scen={};
      for(const s of rl.data.scenarios)N.scen[s.code]={id:s.code,name:`${s.code} ${s.name}`,bug:s.code,bugTitle:s.name,platform:s.remote_scenario?"真机":s.smoke_case?"本机冒烟":"—",env:s.remote_scenario?"Remote 真机":s.smoke_case?`本机冒烟用例 ${(s.smoke_case.cases||[]).join("、")}`:"—",crit:s.remote_scenario?JSON.stringify(s.remote_scenario).slice(0,120):s.smoke_case?`冒烟用例 ${(s.smoke_case.cases||[]).join("、")} 通过`:"—",last:"—",lastTier:null,lastNote:"",lastShort:"—",recent:[],mountedAt:s.history?.[0]?`${md(s.history[0].at)} ${who(s.history[0].by)}`:"",pending:null,_s:s};
      N.rules=rl.data.rules.map(r=>({id:r.id,repo:S.project,path:ruleTxt(r.paths),paths:r.paths,checks:r.must_have.filter(m=>m.category!=="regression").map(m=>CAT_LABEL[m.category]),scen:r.must_have.filter(m=>m.category==="regression"&&m.scenario).map(m=>m.scenario),when:r.run_when==="post_merge"?"accept":"merge",level:r.tier?TIER2LV[r.tier]:"M",src:r.source_kind==="human"?"手写":"审批通过 · 归因",hits:"—",reason:r.reason,
        hist:(r.history||[]).slice().reverse().map(h=>({when:md(h.at),text:`${who(h.by)} · ${({create:"新建",update:"修改",retire:"停用"})[h.op]||h.op}${h.reason?`：${h.reason}`:""}`}))}));
      for(const s of Object.values(N.scen))if(!N.rules.some(r=>r.scen.includes(s.id)))s.pending="还没挂上规则";
      // 线索
      const sameOf={};ll.data.leads.forEach(l=>{if(l.merged_into_code)(sameOf[l.merged_into_code]=sameOf[l.merged_into_code]||[]).push(l.code)});
      N.leads=ll.data.leads.map(l=>{const sib=l.merged_into_code?(sameOf[l.merged_into_code]||[]).filter(x=>x!==l.code):[];
        return {id:l.code,src:SRCK[l.source_type]||"chat",type:l.kind==="defect"?"bug":"feature",q:l.text.split("\n")[0],full:l.text,sub:l.decided?"已决定做":null,when:md(l.created_at),by:who(l.recorder),status:LEADST[l.status]||"wait",to:l.merged_into_code,dup:l.duplicate_of_code,same:sib.length?sib:null,reason:l.withdraw_reason,reasonBy:"",link:l.source_ref,ord:l.no,_l:l}});
      // 待确认卡
      N.cards=cards.filter(c=>!PENDING.has(c.code)).map(cardOfApi);
      N.handled=handled.reverse().map(handledOfApi);
      // 任务
      tv.forEach((v,i)=>{N.tasks[v.code]=taskOfApi(v,evs[i],N.cards)});
      // 发版
      rels.forEach(r=>{N.releases[r.version]=relOfApi(r)});
      Object.values(N.tasks).forEach(t=>{if(!t.ver){const r=rels.find(x=>x.tasks.some(y=>y.code===t.id));if(r)t.ver=r.version}});
      // 规则建议（智能体提的规则变更审批卡，只读列出）
      N.suggestions=N.cards.filter(c=>c.kind==="appr"&&c.sub==="rule"&&c._c.payload.change).map(c=>{const ch=c._c.payload.change,b=c._c.payload.before;return {id:"sg-"+c.id,from:"regress",bug:c.task||"—",card:c.id,path:ruleTxt(ch.paths||b?.paths),was:b?ruleTxt(b.paths):null,newRule:!b,checks:(ch.must_have||[]).filter(m=>m.category!=="regression").map(m=>CAT_LABEL[m.category]),scen:(ch.must_have||[]).filter(m=>m.scenario).map(m=>m.scenario),level:ch.tier?TIER2LV[ch.tier]:"M",what:c.title}});
      N.seq={R:0,B:0,L:0,issue:"新"};
      S=N;
    }catch(e){
      if(e.code==="offline"){if(!S.offline)setOffline(true)}
      else toast("读取失败："+e.message,{bad:true});
      S.loading=false;
    }finally{LOADING=null}
  })();
  return LOADING;
}
async function reload(){await loadAll();if(FIRST){FIRST=false;route()}else refresh()}

function cardOfApi(c){
  const kind=CARDK[c.type], p=c.payload||{};
  const o={id:c.code,kind,task:c.task?c.task.code:(p.task||null),wait:c.waited_minutes,block:c.blocking,title:c.title,_c:c,
    qs:(c.questions||[]).filter(q=>!(kind==="lx"&&q.id==="tier")).map(q=>({id:q.id,t:q.text,_q:q,o:q.options.map(op=>({t:op.label,_id:op.id,rec:q.suggestion&&q.suggestion.option===op.id?1:0,d:q.suggestion&&q.suggestion.option===op.id?q.suggestion.reason:""}))})),
    why:c.reason_text||"",by:who(p.proposed_by||null)};
  if(STAGE_KINDS.includes(kind)&&c.reason!=="first"){o.recheck=c.reason==="plan_changed"?"plan":"test";o.from=p.plan_locked?`v${p.plan_locked}`:"已锁定版本";o.to=p.plan_version?`v${p.plan_version}`:p.verify_version?`v${p.verify_version}`:"新版本";o.fromFp="原测试";o.toFp="改动后的测试";o.changes=[];o.unchanged=[]}
  if(kind==="appr"){
    if(p.waiver_id){o.sub="waiver";o.before={v:"要求",d:`${p.task} ${p.check||"整个任务"}（发版关口）`};o.after={v:"豁免",d:`${p.release} 不补`};o.gate="发版关口";o.release=p.release;o.impact=`只作用于 ${p.release} 发版关口；任务的合入前关口不受影响。批准前，发版页把它算作阻塞。`}
    else{o.sub="rule";const ch=p.change||p.scenario_change||{},b=p.before;
      o.before=b?{v:ruleTxt(b.paths)||b.code||"现规则",d:b.must_have?b.must_have.map(mustLabel).join(" + ")+(b.tier?` · ${LVS[TIER2LV[b.tier]][0]}档`:""):JSON.stringify(b).slice(0,120)}:{v:"没有规则",d:`${ruleTxt(ch.paths)||ch.code||""} 还没有${p.scenario_change?"回归场景":"规则"}`};
      o.after={v:p.scenario_change?`↺${ch.code} ${ch.name||""}`:(ruleTxt(ch.paths)||(b&&ruleTxt(b.paths))||"新规则"),d:p.scenario_change?(ch.op==="retire"?"停用":"新建 / 改回归场景"):`${(ch.must_have||b?.must_have||[]).map(mustLabel).join(" + ")||"无"}${ch.tier?` · ${LVS[TIER2LV[ch.tier]][0]}档`:""}${ch.run_when==="post_merge"?" · 合入后验收":""}`};
      o.impact="批准后规则立即生效，之后的方案 / 验证设计与合入门都按新规则对照；驳回则保持原样。"}
    o.why=c.reason_text||p.reason||"";
  }
  if(kind==="lx"){const tq=(c.questions||[]).find(q=>q.id==="tier");o.ruleLv=TIER2LV[p.tier?.rule||tq?.preselected||"medium"]}
  return o;
}
function handledOfApi(c){
  const d=c.decided||{}, a=d.answers||{};
  const det=[["结果",DECIDE_TXT[c.status]||c.status],["谁 · 何时",`${who(d.by)} · ${md(d.at)}`],["入口",({ui:"客户端",chat:"对话内确认",cli:"命令行"})[d.via]||"—"]];
  (c.questions||[]).forEach(q=>{if(a[q.id]!=null)det.push(["拍板",`${q.text} → ${(q.options.find(o=>o.id===a[q.id])||{}).label||a[q.id]}`])});
  if(a._reason)det.push(["理由",a._reason]);
  if(d.quote)det.push(["人的原话",d.quote]);
  if(c.lock_preview)det.push(["锁定",c.lock_preview]);
  return {id:c.code,kind:CARDK[c.type],task:c.task?.code||c.payload?.task||null,label:c.type_label,title:c.title,when:md(d.at),who:who(d.by),verdict:DECIDE_TXT[c.status]||c.status,detail:det};
}
function taskOfApi(v,evs,cards){
  const mr=v.mrs.slice().sort((a,b)=>(b.state==="merged")-(a.state==="merged")||b.mr_iid-a.mr_iid)[0];
  const merged=v.mrs.some(m=>m.state==="merged");
  const iss={};v.issues.forEach(i=>{if(i.role==="main")iss.main="#"+i.issue_iid;else if(i.role==="parent")iss.parent="#"+i.issue_iid;else(iss.rel=iss.rel||[]).push("#"+i.issue_iid)});
  if(!iss.main&&v.issue_pending)iss.newOnConfirm=true;
  const sc=cards.find(c=>c.task===v.code&&STAGE_KINDS.includes(c.kind));
  if(sc&&sc.kind==="lx"&&sc._c.payload.issue?.mode==="create")iss.newOnConfirm=true;
  const plan=v.explain.plan, ver=v.explain.verify;
  const lockOf=x=>x&&/^已确认/.test(x.status||"")?{v:`v${x.version}`,d:(x.status.split(" · ")[1]||"")}:null;
  const fpc=v.checks.find(c=>c.test_fingerprint);
  const t={id:v.code,type:v.kind==="defect"?"bug":"feature",title:v.title,cur:!["dropped","shelved"].includes(v.stage),repo:S.project||"",branch:mr?.source_branch||"",mr:mr?"!"+mr.mr_iid:null,merged:merged||v.stage==="done",done:v.stage==="done",ver:v.gates.release?.version||null,
    level:TIER2LV[v.tier]||"M",levelFrom:v.tier_source==="raised"&&v.rule_tier&&v.rule_tier!==v.tier?TIER2LV[v.rule_tier]:null,rules:v.rules.flatMap(r=>r.paths),
    lxSkip:v.intake_skipped_reason?{k:skipShort(v.intake_skipped_reason),why:v.intake_skipped_reason}:null,lxDone:STAGE_IDX[v.stage]>1,issue:iss,
    stage:STAGE_IDX[v.stage]??4,sub:null,observing:v.sub_status==="observing",round:null,claim:null,roundEnded:0,cost:null,upd:ago(v.updated_at||v.rounds[0]?.claimed_at),updMin:0,
    plan:plan.version?{ver:`v${plan.version}`}:null,design:ver.version?{ver:`v${ver.version}`}:null,
    lock:{plan:lockOf(plan),design:lockOf(ver),test:fpc?{fp:fpc.test_fingerprint.slice(0,6),d:md(fpc.fingerprint_locked_at).slice(0,5)}:null},
    wording:[],decisions:[],feedback:[],reviews:[],abandoned:[],archiveNotes:[],skipLog:[],rounds:[],checks:null,acceptItems:[],watch:null,cardsPassed:v.gates.cards.passed,hist:{},
    shelved:v.stage==="shelved",rejected:v.stage==="dropped",deps:v.dependencies.map(d=>d.code),depsInfo:v.dependencies,leads:v.leads.map(l=>l.code),_v:v};
  if(t.levelFrom)t.skipLog.push({when:"",text:`档位 ${LVS[t.levelFrom][0]} → ${LVS[t.level][0]}：${v.tier_reason||""}`});
  // 图解地址：等确认的卡看卡上的版本，否则看最新版本
  const pu=relPath(sc?.kind!=="lx"&&sc?._c.explain_urls?.plan)||relPath(plan.url), vu=relPath(sc?.kind!=="lx"&&sc?._c.explain_urls?.verify)||relPath(ver.url);
  if(pu)DEMO_FILES.plan[t.id]=pu; if(vu)DEMO_FILES.verify[t.id]=vu;
  if(sc&&sc._c.payload.plan_version)t.plan={ver:`v${sc._c.payload.plan_version}`};
  if(sc&&sc._c.payload.verify_version)t.design={ver:`v${sc._c.payload.verify_version}`};
  t.designReady=!!ver.version;
  // 缺陷子步骤
  if(v.kind==="defect"){
    const has=k=>v.defect_steps.some(s=>s.step===k), cur=v.sub_status;
    t.sub={repro:has("reproduce")?(cur==="reproduce"?"cur":"done"):"todo",cause:has("root_cause")?"done":cur==="root_cause"?"cur":"todo",trace:has("trace_source")?"done":"todo"};
    if(t.sub.repro==="cur"&&has("root_cause"))t.sub.repro="done";
    const rp=v.defect_steps.filter(s=>s.step==="reproduce").pop();
    if(rp){const n=(String(rp.body.result).match(/\d+/g)||[]).map(Number);const tot=n[0]||0,hit=rp.body.reproduced===false?0:(n[1]??tot);
      t.repro={crit:rp.body.criteria,hits:Array.from({length:Math.min(hit,tot)},(_,i)=>i+1),n:tot,env:rp.body.scenario,rec:rp.body.evidence_ref||"—",round:"",groups:rp.body.result,obs:(v.defect_steps.filter(s=>s.step==="observing").pop()||{}).body?.observation};}
    else if(t.observing)t.repro={crit:"—",hits:[],n:0,env:"—",rec:"—",groups:""};
  }
  // 轮次
  const act=v.rounds.find(r=>!r.ended_at);
  if(act)t.round={n:act.n,label:ROUNDK[act.kind]||act.kind,model:act.actor.replace(/^agent:/,""),rep:ago(act.renewed_at||act.claimed_at)};
  t.roundEnded=Math.max(0,...v.rounds.filter(r=>r.ended_at).map(r=>r.n));
  if(!act&&v.next&&v.next.waiting_on==="agent"&&v.next.claim_command){const m=/第 (\d+) 轮（([^）]+)）/.exec(v.next.text);if(m)t.claim={n:+m[1],label:m[2]}}
  t.rounds=v.rounds.map(r=>({n:r.n,label:ROUNDK[r.kind]||r.kind,model:who(r.actor),when:`${md(r.claimed_at)} – ${r.ended_at?md(r.ended_at):"进行中"}`,cost:"—",sum:r.report?.done||(r.ended_at?ENDK[r.end_kind]||"":"进行中"),
    commits:r.report?.head_sha?short(r.report.head_sha)+(r.report.mr_iid?` · !${r.report.mr_iid}`:""):"—",claim:`${md(r.claimed_at)} ${who(r.actor)} 领取`,cur:!r.ended_at,rep:r.ended_at?"":`${ago(r.renewed_at||r.claimed_at)}领取 / 续期`,
    carry:r.report?.remaining?`还剩：${r.report.remaining}`:null}));
  // 拍板记录
  t.decisions=v.explain.decisions.map(d=>({q:d.question||d.type_label,a:d.question?d.answer:(DECIDE_TXT[d.status]||d.status),who:who(d.by),when:md(d.at)}));
  // 审核意见
  t.reviews=(v.review_findings||[]).map(f=>({t:f.text,who:f.by_kind==="model"?`换模型审核（${f.by}）`:who(f.by.includes(":")?f.by:"human:"+f.by),res:f.conclusion==="open"?"open":f.conclusion==="out_of_scope"?"lead":f.conclusion==="fixed"?"done":"wont",
    note:f.conclusion==="open"?"还没结论":f.conclusion==="fixed"?`已改 · ${short(f.fix_commit)}`:f.conclusion==="wont_fix"?`不改 · ${f.conclusion_detail||""}`:`范围外 → 记为线索 ${f.lead||""}`,lead:f.lead}));
  // 需要留意
  const at=v.attention[0];
  if(at){const k={unpushed:"unpushed",stuck:"stuck",maybe_stale:"stale",gate_bypass:"stale"}[at.kind];const tx=({unpushed:"做完未推送",stuck:"卡住",maybe_stale:"可能过期",gate_bypass:"绕过合入门"})[at.kind];
    t.watch={k,text:at.kind==="stuck"&&act?`卡住 · ${ago(act.renewed_at||act.claimed_at).replace("前","")}没汇报`:tx,detail:at.detail?.text||"",on:"plan"}}
  // 检查项与验证清单
  const verdicts={};[...v.gates.pre_merge.checks,...v.gates.accept.checks].forEach(x=>{verdicts[x.code]=x});
  const evBy={};(evs||[]).forEach(e=>{(evBy[e.check]=evBy[e.check]||[]).push(e)});
  const cardChecks=sc&&sc._c.checks&&sc.kind!=="lx"?sc._c.checks:null;
  const defs=cardChecks||v.checks;
  t.vlist=defs.map(c=>vItem(t,c));
  t.missList=(sc&&sc.kind!=="lx"?sc._c.missing_by_rule:v.missing_by_rule)||[];
  if(v.checks.length||cardChecks){
    const pre=t.stage<=3;
    const rows=defs.map(c=>{const vi=vItem(t,c), vd=verdicts[c.code], es=evBy[c.code]||[];
      const row={id:c.code,name:c.name,cat:vi.cats[0],cats:vi.cats,sid:c.scenario_ref||null,req:vi.req,st:pre||!vd?"idle":VST[vd.state],note:pre?"等确认后实现":vd?shortReason(vd):"",tier:null,accept:(c.when||c.run_when)==="post_merge",raw:vi.raw,reuse:vd&&vd.reused?"别的检查项":null};
      if(row.accept&&row.st==="idle"&&!pre)row.note="合入后验收";
      const used=vd?es.filter(e=>vd.evidence_ids.includes(e.id)):[];
      if(used[0])row.tier=LVL[used[0].level];
      row.ev=es.length?evOf(c,es,vd,vi):{empty:vd?`${vd.reason}${vd.hint&&vd.hint!==vd.reason?`。${vd.hint}`:""}`:pre?"验证设计确认后、实现轮里才有证据。":"还没有证据。"};
      if(row.ev&&!es.length&&vi.raw.evidence)row.ev={empty:row.ev.empty};
      return row});
    const head=v.gates.pre_merge.subject?.head_sha;
    const key=pre?"验证设计 "+(t.design?.ver||""):head?short(head):"无提交";
    t.checks={commits:[key],rows:{[key]:rows}};
    t.acceptItems=rows.filter(r=>r.accept).map(r=>({name:`${r.cat} · ${r.name}`,rule:"",st:r.st,note:r.note}));
  }
  return t;
}
function shortReason(vd){const r=vd.reason||"";return r.length>28?r.slice(0,28)+"…":r}
function vItem(t,c){
  const lab=CAT_LABEL[c.category]||c.category, when=c.when||c.run_when;
  let req=c.required_level==="sealed"?"工具封存":"独立";
  if(c.needs_red_first)req+=" · 要改前红";
  const sid=c.scenario_ref?String(c.scenario_ref).replace(/^↺/,""):null;
  const draft=c.test_draft?{state:c.test_fingerprint?"锁定":"草稿",file:`${c.code} ${lab === "单测" ? "测试草稿" : "场景脚本草稿"}`,start:1,lines:String(c.test_draft).split("\n"),highlight:[]}:null;
  return {id:c.code,name:c.name,cats:[lab],sid,req,sub:`${lab}${sid?` · ↺${sid}`:""} · ${req}${when==="post_merge"?" · 合入后验收":""}`,from_rule:!!c.from_rule,raw:{kind:lab,evidence:draft?{source:draft}:null}};
}
function evOf(c,es,vd,vi){
  const e=es[0], f=e.facts||{};
  const srcTxt=x=>({ci:"CI",remote:"Remote 真机",local_smoke:"本机冒烟封存报告",manual:"人工勾选",review:"审核",self_report:"智能体转述"})[x.source]||x.source;
  const verdictTxt=x=>x.outcome==="pass"?"● 绿":x.outcome==="fail"?"✕ 红":x.outcome==="env_error"?"⚠ 环境异常":"◐ 不完整";
  return {source:`${srcTxt(e)} · ${e.job_ref||"—"}`,got:md(e.fetched_at),store:"active",assert:(c.criteria&&c.criteria.text)||c.name,fp:short(e.subject_fingerprint||e.commit_sha)||"—",
    snippet:vi.raw.evidence?{path:vi.raw.evidence.source.file,range:`${vi.raw.evidence.source.lines.length} 行`,note:c.test_fingerprint?`测试 ${short(c.test_fingerprint)} · 已锁定`:"草稿 · 还没写进代码",start:1,lines:vi.raw.evidence.source.lines}:null,
    runs:es.slice(0,4).map(x=>{const fx=x.facts||{};const lines=[fx.reason||"",...(fx.cases||[]).map(k=>`${k.status==="passed"?"✓":"✕"} ${k.ref}`),x.raw_ref?`原始记录 ${x.raw_ref}`:""].filter(Boolean);
      return {title:`${srcTxt(x)} · ${x.job_ref||"—"} · 提交 ${short(x.commit_sha)||"—"}`,tier:LVL[x.level],verdict:verdictTxt(x),lines:lines.length?lines:["（没有摘要）"]}}),
    reuseWhy:vd&&vd.reused?"依据来自别的检查项（同提交 / 包指纹、同判据）":""};
}
function relOfApi(r){
  return {ver:r.version,status:RELST[r.status]||r.status,upd:r.marked?md(r.marked.at):"",tasks:r.tasks.map(t=>t.code),moved:{},
    waivers:r.waivers.map(w=>({id:w.id,task:w.task,what:w.check?`不补 ${w.check}`:"整个任务豁免",gate:"发版关口",why:w.reason,state:w.status,card:w.card})),
    marked:r.marked?{who:who(r.marked.by),when:md(r.marked.at)}:null,vpkg:{fp:r.candidate.short||"—",name:`${r.version} 候选包 ${r.candidate.label||""}`.trim(),when:md(r.candidate.built_at)},
    vchecks:r.version_checks.map(x=>({id:x.code,name:x.name.replace(/^↺\S+\s*/,""),sid:x.scenario||null,cat:CAT_LABEL[x.category]||x.category,plat:x.scenario?"回归场景":"发版冒烟",st:VST[x.state],tier:LVL[x.level]||null,note:x.state==="pass"?`${x.source||""} · ${md(x.fetched_at)}`:x.reason,cmd:x.command})),
    blockers:r.blockers,summary:r.summary,ready:r.ready,_r:r};
}

/* ════════ 覆盖：派生计算 ════════ */
function verifyList(t){return t.vlist||[]}
function checkData(t){return t.checks}
function coverage(t,items){
  const v=t._v; if(!v)return {need:[],miss:[],tagged:new Set(),rules:[]};
  const need=[...new Set(v.rules.flatMap(r=>r.must_have.map(mustLabel)))];
  const miss=(t.missList||[]).map(m=>m.category?mustLabel(m):(m.text||String(m)));
  const tagged=new Set((t.vlist||[]).filter(x=>x.from_rule).map(x=>x.id));
  return {need,miss,tagged,rules:v.rules.map(r=>ruleTxt(r.paths))};
}
function ruleMissRows(t){
  return (t.missList||[]).map(m=>({id:"规则要求",name:m.category?mustLabel(m):(m.text||""),cat:m.category?(CAT_LABEL[m.category]||m.category):"规则要求",req:"规则要求",st:"miss",note:"清单里没有",tier:null,ruleMiss:true,ev:{empty:m.text||"命中规则要求这一项，但验证清单里没有对应检查项；合入前关口计为缺证据。"}}));
}
function depsOpen(t){return (t.depsInfo||[]).filter(d=>!d.merged).map(d=>d.code)}
function depTxt(t){return (t.depsInfo||[]).map(d=>`${d.code}（${d.merged?"已合入":"未合入"}）`).join("、")}
function gateOf(t,noRel){
  const v=t._v, g={}; const sc=stageCardOf(t.id);
  if(!v)return {confirm:{passed:0,total:0,skip:[]},merge:{items:[],state:"none",label:"—"},accept:{items:[],state:"na",label:"还没到"},release:{label:"—"},cur:"confirm"};
  g.confirm={passed:v.gates.cards.passed,total:v.gates.cards.total,skip:v.gates.cards.skipped||[],pending:!!sc,recheck:sc&&sc.recheck};
  const pm=v.gates.pre_merge;
  const m={mr:t.mr,items:[],missing:0,commit:short(pm.subject?.head_sha)};
  if(t.merged){m.state="merged";m.label="已合入"}
  else{
    m.items=verifyRows(t).map(r=>({r})).concat(ruleMissRows(t).map(r=>({r})));
    m.missing=m.items.filter(x=>x.r.st!=="ok").length; m.pendN=0;
    if(!t.mr){m.state="none";m.label="还没有合入请求"}
    else if(sc&&sc.recheck){m.state="block";m.label="受阻 · 等重新确认"}
    else if(m.missing){m.state="block";m.label=`受阻 · ${m.missing} 项`}
    else{m.state="ok";m.label=pm.result==="pass"?"通过 · 可合入（合入门已通过）":"通过 · 可合入"}
  }
  g.merge=m;
  const a={items:t.acceptItems||[]};
  if(t.done){a.state="ok";a.label="通过"}
  else if(t.merged){const n=a.items.filter(x=>x.st!=="ok").length;a.state=n?"wait":"ok";a.label=n?`${n} 项待跑`:"通过"}
  else{a.state="na";a.label="还没到"}
  g.accept=a;
  const rel=t.ver&&S.releases[t.ver];
  g.release={ver:t.ver,rel,label:!t.ver?"版本未定":!rel?"不进版本":rel.status==="已发"?"已发":rel.status==="可发"?"可发":`${rel.status}${!noRel?` · ${rel.blockers.length} 项阻塞`:""}`};
  g.cur=sc||t.stage<=3?"confirm":!t.merged?"merge":"accept";
  return g;
}
function relBlocks(rel){
  if(!rel||rel.status!=="准备中")return [];
  return (rel.blockers||[]).map(b=>({id:b.task||b.ref,kind:b.kind==="task_unmerged"?"task":b.kind==="dependency"?"dep":b.kind==="waiver_pending"?"waiver":b.kind==="version_check"?"vcheck":"check",
    text:b.kind==="task_unmerged"?`${b.task} 未合入`:b.kind==="waiver_pending"?`${b.task||""} 豁免 · 待批`:b.ref,why:b.kind==="task_unmerged"?b.reason.replace(/^\S+ 未合入/,"").replace(/^（(.*)）/,"$1"):b.reason,card:b.kind==="waiver_pending"?b.ref:null,href:b.kind==="version_check"?`#/releases/${rel.ver}#vchk`:null}));
}
function vchkCmd(rel){const b=(rel.vchecks||[]).filter(x=>x.st!=="ok");return b.map(x=>x.cmd).filter(Boolean)[0]||`领取 GIX 任务 ${rel.ver}`}
/* 下一步提示条：紫 > 红 > 橙 > 绿 > 灰蓝 */
function nextOf(t){
  const v=t._v; if(!v)return null;
  const sc=stageCardOf(t.id);
  if(sc){const qn=questionsOf(sc).length;
    const txt=sc.recheck?`${sc.why||"有改动"}，要你重新确认`:sc.kind==="lx"?`立项：做不做 · 范围 · 档位（立项卡 · 已等 ${waitTxt(sc.wait)}）`:`确认${cardKindLabel(sc)}（${qn?qn+" 个问题":"没有要你回答的问题"}）`;
    return {k:"hum",tag:"等你",text:txt,href:"#/inbox/"+sc.id,go:"去卡片",who:"你 → 智能体（领取下一轮）"}}
  const ap=S.cards.find(c=>c.task===t.id&&!STAGE_KINDS.includes(c.kind));
  if(ap)return {k:"hum",tag:"等你",text:`${cardKindLabel(ap)}：${ap.title}`,href:"#/inbox/"+ap.id,go:"去卡片",who:"你（拍板）"};
  const g=gateOf(t);
  const fail=verifyRows(t).find(r=>r.st==="fail"||r.st==="conf");
  if(fail&&!t.merged)return {k:"bad",tag:fail.st==="conf"?"冲突":"未通过",text:`${fail.id} ${fail.name} · ${fail.note||""}`,href:`#/tasks/${t.id}/checks?row=${fail.id}`,go:"看检查项",who:`智能体（第 ${t.round?.n||t.roundEnded+1} 轮）`};
  const ag=agentState(t);
  if(ag==="unpushed")return {k:"agent",tag:"做完未推送",text:`等智能体推送并建合入请求 · ${t.watch.detail}`,copy:t.id,who:"你（在智能体里说一句）→ 智能体（推送、建合入请求）"};
  if(g.merge.state==="block")return {k:"warn",tag:"受阻",text:`合入前受阻：${g.merge.mr} ${g.merge.label.replace("受阻 · ","")}，缺项已带入下一轮接手资料`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"智能体 → 证据（CI、Remote）"};
  if(g.merge.state==="ok")return {k:"ok",tag:"可合入",text:`合入前通过，可以合入 ${g.merge.mr}（经 gix-merge 技能）`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"智能体（gix-merge 合入）"};
  if(t.done)return {k:"ok",tag:"已验收",text:"合入后的任务验收全部通过",who:"—（已结束）"};
  if(g.accept.state==="wait")return {k:"warn",tag:"缺证据",text:`任务验收：${g.accept.label}（合入后跑）`,href:`#/tasks/${t.id}/overview#gate`,go:"看关口",who:"证据 / 你（人工看）"};
  if(t.observing)return {k:"agent",tag:"观测中",text:`已加观测，等下次出现（复现 ${t.repro?.hits.length||0}/${t.repro?.n||0}）`,who:"证据（线上观测）→ 智能体"};
  if(ag==="stuck")return {k:"agent",tag:"卡住",text:`第 ${t.round.n} 轮 ${t.round.label} · ${t.watch.detail||"超过 6 小时没汇报"}`,copy:t.id,who:"你（去智能体里看看，或重新领取）"};
  if(t.round)return {k:"agent",tag:"智能体在做",text:`第 ${t.round.n} 轮 ${t.round.label} · ${t.round.rep}领取 / 续期`,who:`智能体（第 ${t.round.n} 轮）`};
  if(t.claim)return {k:"agent",tag:"等领取",text:`在智能体里领取 ${t.id} 第 ${t.claim.n} 轮（${t.claim.label}）`,copy:t.id,who:`你（去智能体里说一句）→ 智能体（第 ${t.claim.n} 轮）`};
  return {k:"idle",tag:"下一步",text:v.next?.text||stageName(t),who:({human:"你",agent:"智能体",evidence:"证据",none:"—"})[v.next?.waiting_on]||"—"};
}
function cardTitleShort(c){if(!c)return "已处理";if(c.kind==="appr"||c.kind==="bypass"||c.kind==="attr")return c.title;return `${c.task} ${KIND_SHORT[c.kind]}${c.recheck?" · 重新确认":""}`}
function chgTag(k){return `<span class="chg">△ ${k==="plan"?"方案有改动":"验证有改动"}</span>`}

/* ════════ 覆盖：待确认 ════════ */
function questionsOf(c){return (c&&c.qs)||[]}
function lxRuleLv(t){const c=S.cards.find(x=>x.kind==="lx"&&x.task===t.id);return c?.ruleLv||t.level}
function qTitle(c){if(STAGE_KINDS.includes(c.kind)&&c.task&&T(c.task))return `${c.task} ${T(c.task).title}`;return c.title}
function qMeta(c){
  if(c.kind==="lx")return `做不做${questionsOf(c).length?` + ${questionsOf(c).length} 题`:""} + 档位`;
  if(c.recheck)return c.why||"有改动";
  if(STAGE_KINDS.includes(c.kind)){const n=questionsOf(c).length;return n?`${n} 个问题`:"没有问题"}
  if(c.kind==="attr"){const q=c.qs[0];const s=q&&q.o.find(o=>o.rec);return s?`建议：${s.t}`:"归哪一类"}
  if(c.kind==="bypass")return "没走 GIX 直接合入";
  if(c.sub==="waiver")return `影响 ${c.release}`;
  return c.by&&c.by!=="—"?`来自 ${c.by}`:"规则变更";
}
function cardHead(c){
  const t=c.task&&T(c.task);
  const tail=t?`<a class="sp" href="#/tasks/${c.task}/overview">打开任务 ↗</a>`:"";
  let meta="",lv="";
  if(STAGE_KINDS.includes(c.kind)&&t){
    lv=t.levelFrom&&c.kind!=="lx"?lvUp(t.levelFrom,t.level,t._v.tier_reason||""):lvTag(c.kind==="lx"?(c.ruleLv||t.level):t.level,t.rules.length?`命中规则 ${t.rules.join(" + ")}`:"没有规则命中，默认中档");
    const iss=t.issue?.main?` · ${t.issue.main}`:t.issue?.parent?` · 父 issue ${t.issue.parent}`:"";
    const skip=t.lxSkip?` · <span class="dl" title="${esc(t.lxSkip.why)}">立项 免 · ${esc(t.lxSkip.k)}</span>`:"";
    const r=t._v.rounds.find(x=>!x.ended_at)||t._v.rounds[0];
    meta=c.kind==="lx"?`${esc(t.repo)}${r?` · 第 ${r.n} 轮 ${ROUNDK[r.kind]||""} · ${esc(who(r.actor))}`:""} · ${md(c._c.created_at)} 交`:`${esc(t.repo)}${iss}${skip}`;
  }
  if(c.kind==="attr")meta=`${esc(S.project||"")} · 漏网溯源 · ${md(c._c.created_at)}`;
  if(c.kind==="appr")meta=`${esc(c.by||"")} · ${md(c._c.created_at)}`;
  const ty=c.kind==="bypass"?'<span class="ty gen">合入请求</span>':c.kind==="appr"&&c.sub==="rule"?'<span class="ty gen">规则</span>':c.kind==="appr"&&c.sub==="waiver"?'<span class="ty gen">发版</span>':t?tyTag(t.type):tyTag("bug");
  return `<div class="dpad"><a class="backlink btn sm ghost" href="#/inbox">← 待确认</a><div class="chead">${ktTag(cardKindLabel(c,true))}${ty}<h2>${esc(qTitle(c))}</h2>${lv}${c.recheck?chgTag(c.recheck):""}${c.kind==="bypass"?'<span class="st byp">⤳ 绕过 · 没有 GIX 状态</span>':""}${meta?`<span class="meta">${meta}</span>`:""}<span class="mono faint xs">${esc(c.id)}</span>${tail}</div></div>`;
}
const SCOPE_PRI={high:"高",medium:"中",low:"低"};
function lxMain(c){
  const t=T(c.task), p=c._c.payload||{}, ls=p.leads||[];
  const leadQ2=l=>{const s=SRC[SRCK[l.source_type]]||SRC.chat;const dupMark=l.duplicate_of?` · <span class="faint">可能重复</span>`:ls.length>1?` · <span class="faint">同一件事 ${ls.length} 处来源</span>`:"";
    return `<div class="leadq"><div class="src"><span class="srct"><i>${s[0]}</i>${s[1]}</span><a class="lid" href="#/tasks/leads/${l.code}">${l.code}</a></div><blockquote>${esc(l.text)}</blockquote>${l.source_ref?`<span class="lk">${esc(l.source_ref)}</span>`:"<span></span>"}<div class="when">${md(l.created_at)} · ${esc(who(l.recorder))}${dupMark}</div></div>`};
  const dups=(p.duplicates||[]).map(d=>`${d.lead} 是 ${d.of} 的重复`);
  const concl=[["合并",`${(p.merged||[]).join("、")||"—"} → 1 个任务`],["拆出",(p.split_out||[]).length?`记为线索 ${p.split_out.map(x=>`<a href="#/tasks/leads/${x}">${x}</a>`).join("、")}（待立项）`:"无"],["判为重复",dups.length?esc(dups.join("；")):"无"]];
  const tier=p.tier||{}, rl=TIER2LV[tier.rule||"medium"], sug=TIER2LV[tier.suggested||tier.rule||"medium"];
  const hits=(tier.hits||[]).map(h=>ruleTxt(h.paths));
  const iss=p.issue?.mode==="create"?"确认后新建 issue，线索写进描述。":`关联已有 <b>#${p.issue?.main}</b> 为主 issue${(p.issue?.related||[]).length?`；另 ${p.issue.related.map(x=>"#"+x).join("、")} 标关联`:""}${p.issue?.parent?`；父 issue #${p.issue.parent}`:""}；<b>不新建</b>。`;
  const deps=(p.depends_on||[]).map(d=>`<p><a href="#/tasks/${d.code}/overview"><b>${esc(d.code)}</b> ${esc(d.title)}</a> · ${d.merged?'<span style="color:var(--ok)">已合入</span>':'<span style="color:var(--warn)">未合入</span>'}</p>`).join("");
  return `<div class="card pad"><div class="sec-h"><h3>来自 ${ls.length} 条线索</h3>${ls.length>1?`<small>同一件事 ${ls.length} 处来源</small>`:""}<span class="sp faint xs">点编号看线索原文</span></div>${ls.map(leadQ2).join("")||'<p class="sm faint">没有线索</p>'}</div>
  <div class="card pad"><div class="sec-h"><h3>整合结论</h3><small>智能体把线索整合成什么</small></div><p style="margin-bottom:12px">${esc(p.summary||"")}</p><div class="trio">${concl.map(([k,v])=>`<div><small>${k}</small>${v}</div>`).join("")}</div></div>
  <div class="lxgrid"><div class="card pad"><div class="sec-h"><h3>范围</h3></div><p><b>做：</b>${esc((p.scope?.do||[]).join("；"))}</p><p style="margin-top:4px"><b>不做：</b>${esc((p.scope?.not||[]).join("；")||"—")}</p></div>
    <div class="card pad"><div class="sec-h"><h3>轻重缓急</h3></div><p><b>${SCOPE_PRI[p.priority?.level]||"—"}</b>${p.severity?` · 严重度 ${esc(p.severity)}`:""}</p><p class="muted sm" style="margin-top:4px">${esc(p.priority?.reason||"")}</p></div>
    <div class="card pad"><div class="sec-h"><h3>档位建议</h3><small>人要看几张卡</small></div><p class="row wrap">${hits.length?`规则 <span class="mono">${esc(hits.join(" + "))}</span> 默认`:"没有规则命中 · 默认"} ${lvTag(rl)} → 建议 ${lvTag(sug)} <span class="muted sm">${sug===rl?"维持":"上调"}</span></p><p class="muted sm" style="margin-top:8px">${esc(tier.reason||tier.rule_reason||"")}</p></div>
    <div class="card pad"><div class="sec-h"><h3>issue 怎么处理</h3></div><p>${iss}</p></div>
    <div class="card pad full lxdep"><div class="sec-h"><h3>依赖</h3><small>要等哪个任务先合入（可以没有）</small></div>${deps||'<p class="muted">无</p>'}</div></div>`;
}
function railLx(c){
  const t=T(c.task), a=A(c.id), qs=questionsOf(c), rl=lxRuleLv(t), lv=a.lv||rl, ruleTxt2=t.rules.length?"规则":"默认";
  const doOpts=[["go","立项",t.issue?.main?`主 issue ${t.issue.main}；进入${lv==="S"?"验证设计":"方案"}段`:"进入方案段；新建 issue"],["shelf","先放着",`任务收起，${(t.leads||[]).length} 条线索标「先放着」；理由可选`],["no","不做","选中后就地展开必填理由"]];
  let inner=`<div class="q ${!a.do?"cur":""}"><div class="qt">做不做？</div><div class="opts">${doOpts.map(([k,l,d],i)=>optBtn(c.id,"do",i,{t:l,d},a.do===k,"lxdo")).join("")}</div>
    ${a.do==="no"?`<div class="inplace"><label for="no-${c.id}">不做的理由（必填，写进线索）</label><textarea id="no-${c.id}" class="ta ${a.errReason?"err":""}" data-act="reason" data-cid="${c.id}" rows="2">${esc(a.reason||"")}</textarea></div>`:""}
    ${a.do==="shelf"?`<div class="inplace"><label for="sh-${c.id}">先放着的理由（可选）</label><textarea id="sh-${c.id}" class="ta" data-act="reason" data-cid="${c.id}" rows="2">${esc(a.reason||"")}</textarea></div>`:""}</div>`;
  if(a.do!=="no"&&a.do!=="shelf")inner+=qs.map((q,i)=>qBlock(c,q,i,a.do&&a[q.id]==null)).join("");
  const sugLv=TIER2LV[c._c.payload?.tier?.suggested||""]||t.level;
  const opts=LV_ORDER.slice().reverse().map(k=>{const low=LV_ORDER.indexOf(k)<LV_ORDER.indexOf(rl);return `<button class="lvo ${lv===k?"on":""} ${low?"low":""}" data-act="lxlv" data-cid="${c.id}" data-v="${k}" ${low?'aria-disabled="true" title="要降档去改规则"':""} data-submit aria-pressed="${lv===k}"><span class="lvt"><span class="rd"></span>${LVS[k][0]}</span><small>${low?"低于规则":`${LV_N[k]} 张卡`}</small><span class="tags">${k===rl?`<span class="tg rule">${ruleTxt2}</span>`:""}${k===sugLv?'<span class="tg rec">建议</span>':""}</span></button>`}).join("");
  if(a.do!=="no"&&a.do!=="shelf")inner+=`<div class="q"><div class="qt">人要看几张卡？（档位）</div><div class="lvpick">${opts}</div>
    ${LV_ORDER.indexOf(lv)>LV_ORDER.indexOf(rl)&&lv!==sugLv?`<div class="inplace"><label for="up-${c.id}">为什么上调（必填）</label><textarea id="up-${c.id}" class="ta ${a.errUp?"err":""}" data-act="lvwhy" data-cid="${c.id}" rows="2">${esc(a.lvWhy||"")}</textarea></div>`:`<span class="tip">${LVS[lv][0]}档：${LV_CARDS[lv]}。比${ruleTxt2}档低的选项要去改规则。</span>`}</div>`;
  const lab=lv==="L"?"方案":lv==="S"?"验证设计":"方案与验证设计";
  const will=!a.do?["选「立项 / 先放着 / 不做」后，这里写清会发生什么。"]
    :a.do==="go"?[t.issue?.newOnConfirm?`新建 issue，${t.id} 进入${lv==="S"?"验证设计":"方案"}段`:`关联 ${t.issue?.main||"已有 issue"} 为主 issue，${t.id} 进入${lv==="S"?"验证设计":"方案"}段`,`${(t.leads||[]).join("、")} 保持「已并入 ${t.id}」`,`档位 ${LVS[lv][0]}：${LV_CARDS[lv]}`].concat(depsOpen(t).length?[`依赖 ${depsOpen(t).join("、")}（未合入）：领取时提示，发版时没合入也算阻塞`]:[],[`下一步：在智能体里领取 ${t.id} 下一轮（${lab}）`])
    :a.do==="shelf"?[`${t.id} 收起，不进任务列表`,`${(t.leads||[]).join("、")} 改为「先放着」`]:[`${t.id} 不做`,`${(t.leads||[]).join("、")} 改为「不做」，理由写进线索`];
  return decideBox("做不做 · 范围 · 档位",`已答 ${progressOf(c).done} / ${progressOf(c).total}`,inner)+`<div class="rc"><div class="rc-h">确认后会发生</div><ol class="sm muted" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">${will.map(x=>`<li>${esc(x)}</li>`).join("")}</ol></div>`;
}
function railStage(c,o){
  const t=T(c.task), a=A(c.id), qs=questionsOf(c), ro=o.ro, k=c.kind;
  const lvTxt=`<div class="row wrap">${t.levelFrom?`${lvTag(t.levelFrom)}<span class="faint">→</span>`:""}${lvTag(t.level)}<span class="sm muted">${t.rules.length?`规则 <span class="mono">${esc(t.rules.join(" + "))}</span>`:"没有规则命中，默认中档"}：${({L:"方案、验证分开确认",M:"方案与验证合成一张卡",S:"只看验证图解",XS:"规则免确认"})[t.level]}</span></div>${t.levelFrom?`<p class="xs faint" style="margin-top:8px">${esc(t._v.tier_reason||"")}</p>`:""}`;
  let out=`<div class="rc"><div class="rc-h">档位</div>${lvTxt}</div>`;
  if(c.recheck)out+=`<div class="rc"><div class="rc-h">为什么回来 ${chgTag(c.recheck)}</div><p>${esc(c.why)}</p></div>`;
  if(ro){
    const ds=t.decisions||[];
    out+=decideBox("当时的回答",t.lock.plan?`${esc(t.lock.plan.d)} 锁定`:"",ds.length?ds.map(d=>`<div class="q"><div class="qt">${esc(d.q)}</div><div class="sm"><b>${esc(d.a)}</b> <span class="faint">· ${esc(d.who)} · ${esc(d.when)}</span></div></div>`).join(""):`<p class="sm muted">${stageCardOf(t.id)?`还没确认：<a href="#/inbox/${stageCardOf(t.id).id}">去卡片回答</a>`:"还没有拍板记录。"}</p>`,true);
  } else {
    const first=qs.findIndex(x=>a[x.id]==null);
    let inner=qs.length?qs.map((q,i)=>qBlock(c,q,i,first===i)).join(""):`<p class="sm">${c.recheck?"没有新问题。重看改动的部分就能重新确认。":"这次没有要你回答的问题。看完图解觉得够了就确认。"}</p>`;
    inner+=reqChangeBox(c);
    out+=decideBox(qs.length?`${qs.length} 个问题`:"这次没有要你回答的问题",qs.length?`<kbd>1</kbd>–<kbd>${Math.min(3,Math.max(...qs.map(q=>q.o.length)))}</kbd> 选 · 建议不预选`:"",inner);
  }
  const vl=verifyList(t);
  if((k==="verify"||k==="pv")&&vl.length){
    const cv=coverage(t,vl), fb=(t.feedback||[]).map(f=>f.c);
    out+=`<div class="rc"><div class="rc-h">验证清单 · ${vl.length} 条 <small>点名称 → 左侧定位</small></div><div class="clist" data-task="${t.id}">${vl.map(r=>`<div class="ci" data-cid="${r.id}"><span class="id">${r.id}</span><span><button class="nm" data-act="focus-check" data-task="${t.id}" data-c="${r.id}">${esc(r.name)}</button></span>${ro?"<span></span>":`<button class="btn sm ${fb.includes(r.id)?"done":"ghost"}" data-act="dunno" data-task="${t.id}" data-c="${r.id}" data-n="${esc(r.name)}" ${fb.includes(r.id)?"disabled":""}>${fb.includes(r.id)?"已反馈":"看不懂"}</button>`}<span class="sub">${esc(r.sub)} ${cv.tagged.has(r.id)?RTAG:""}</span>${draftFold(t,r)}</div>`).join("")}</div>${covLine(t,vl)}</div>`;
  }
  const LK=(k2,v,pend)=>`<div class="l ${pend?"pend":""}"><span class="k">${k2}</span><span>${v}</span></div>`;
  const p=c._c?.payload||{};
  let lk="";
  if(ro)lk=lockLines(t);
  else if(c.recheck)lk=LK("方案",p.plan_version?`确认后锁定 <b>v${p.plan_version}</b>`:`<b>${esc(t.lock.plan?.v||"—")}</b> 不变`,!p.plan_version)+LK("验证设计",p.verify_version?`确认后锁定 <b>v${p.verify_version}</b>`:`<b>${esc(t.lock.design?.v||"—")}</b> 不变`,!p.verify_version)+LK("测试",esc(c._c.lock_preview||"—"),1);
  else if(k==="pv")lk=LK("方案",`确认后锁定 <b>${esc(t.plan?.ver||"")}</b>`)+LK("验证设计",`确认后锁定 <b>${esc(t.design?.ver||"")}</b>`)+LK("测试","等实现轮第一次红在判断条件上时锁定",1);
  else if(k==="plan")lk=LK("方案",`确认后锁定 <b>${esc(t.plan?.ver||"")}</b>`)+LK("验证设计","确认方案后智能体出，再给你一张验证卡",1)+LK("测试","等实现轮第一次红在判断条件上时锁定",1);
  else lk=(t.level==="L"&&t.lock.plan?LK("方案",`<b>${esc(t.lock.plan.v)}</b> · ${esc(t.lock.plan.d)} 已锁定`):"")+LK("验证设计",`确认后锁定 <b>${esc(t.design?.ver||"")}</b>`)+LK("测试","在实现轮第一次红在判断条件上时锁定；之后改测试会回到这里",1);
  out+=`<div class="rc"><div class="rc-h">${ro?"锁定":"确认后锁定"}</div><div class="locks">${lk}</div></div>`;
  return out;
}
function mainLabel(c){
  const a=A(c.id);
  if(c.kind==="lx")return a.do==="shelf"?"先放着":a.do==="no"?"不做":"立项";
  if(a.reqChange)return "提交要改";
  if(c.recheck)return "重新确认";
  return c.kind==="plan"?"确认方案":c.kind==="verify"?"确认验证设计":c.kind==="pv"?"确认方案与验证":c.kind==="attr"?"确认归因":c.kind==="appr"?(a.appr==="reject"?"驳回":"批准"):(a.byp==="reject"?"驳回":"确认处理");
}
function actionBar(c,o={}){
  const a=A(c.id), dis=o.preview?"disabled":"";
  let left="",sec="",hint=a.hint?`<div class="hintline" role="alert">${esc(a.hint)}</div>`:"";
  const p=progressOf(c);
  if(p.total)left=`<span class="prog">已答 ${p.done} / ${p.total}<span class="pb"><i style="width:${p.done*100/p.total}%"></i></span></span>`;
  else if(c.kind==="appr"&&!a.appr)left=`<span class="prog">批准 / 驳回 · 未选</span>`;
  if(["plan","verify","pv","attr"].includes(c.kind))sec=`<button class="btn" data-act="req-change" data-cid="${c.id}" ${dis}>${a.reqChange?"取消要改":c.recheck?"驳回改动":"要改"}</button>`;
  const main=`<button class="btn human" data-act="${c.kind==="lx"?"confirm-lx":a.reqChange?"submit-change":"confirm-"+(STAGE_KINDS.includes(c.kind)?"stage":c.kind)}" data-cid="${c.id}" data-submit ${dis}>${esc(mainLabel(c))} <kbd>⌘↵</kbd></button>`;
  return `<div class="abar"><div class="btns">${left}<span class="sp"></span>${sec}${main}</div>${hint}<div class="offhint hintline">服务连不上，暂时不能提交</div></div>`;
}
const CHAIN_K={line:"根因代码",commit:"提交",mr:"合入请求",issue:"issue",task:"任务",check:"当时的检查项",checks:"当时的检查项",stop:"到这里断了"};
function chainOfApi(ch){return (ch||[]).map((n,i)=>({k:CHAIN_K[n.kind]||n.kind,v:n.kind==="commit"?short(n.sha):n.kind==="mr"?`!${n.mr_iid}`:n.kind==="task"?(n.code||n.text):n.kind==="stop"?"—":(n.text||"").split(" ")[0],s:n.kind==="stop"?n.text:(n.title||n.text||""),root:i===0,gap:n.kind==="stop"||n.kind==="check"||n.kind==="checks"}))}
function attrMain(c){
  const p=c._c.payload||{};
  return `<div class="card pad"><div class="sec-h"><h3>根因与建议</h3><small>智能体查到的</small></div><p>${esc(p.note||c.why||"—")}</p>${p.file?`<p class="sm muted" style="margin-top:8px">根因位置 <span class="mono">${esc(p.file)}:${esc(p.line)}</span></p>`:""}</div>
  <div class="card pad"><div class="sec-h"><h3>溯源链</h3><small>根因代码 → 提交 → 合入请求 → 任务 → 当时的检查项；虚线 = 缺口所在</small></div>${chainHTML(chainOfApi(p.chain))}</div>
  <div class="card pad"><div class="sec-h"><h3>四类各会怎样</h3><small>只有前两类会改标准</small></div><div class="kv"><dt>有检查项仍漏</dt><dd>生成审批卡 · 规则变更（默认挂回归场景）</dd><dt>漏写检查项</dt><dd>生成审批卡 · 规则变更${p.proposal?.rule?`：${esc(ruleTxt(p.proposal.rule.paths))} → ${esc((p.proposal.rule.must_have||[]).map(mustLabel).join(" + "))}`:""}（默认挂回归场景）</dd><dt>原本就有</dt><dd>只入档，自动补回归场景</dd><dt>外部变化</dt><dd>只入档</dd></div></div>`;
}
function railAttr(c){
  const a=A(c.id), q=c.qs[0];
  const pick=q&&a[q.id]!=null?q.o[a[q.id]]:null;
  const will=!pick?'<p class="sm faint">选一类后，这里写清会发生什么。</p>':`<ol class="sm muted" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px"><li>${esc(["missed_with_check","missing_check"].includes(pick._id)?"待确认多一张审批卡 · 规则变更（批准后一起生效），复现场景挂成回归场景":"只入档，不改标准")}</li><li>${esc(`${c.task||""} 档案记归因；统计归因维度「${pick.t}」+1`)}</li></ol>`;
  return decideBox("归哪一类？","建议不预选",q?qBlock(c,q,0,a[q.id]==null):"")+reqChangeBox(c)+`<div class="rc"><div class="rc-h">确认后会发生</div>${will}</div>`;
}
function apprMain(c){
  const what=c.sub==="waiver"?`<div class="kv" style="margin-top:12px"><dt>豁免哪条</dt><dd>${esc(c.before.d)}</dd><dt>哪道关口</dt><dd>${esc(c.gate)}（只作用于这道关口）</dd><dt>哪个版本</dt><dd>${esc(c.release)}</dd></div>`:"";
  const big=c.sub==="rule"?"font-size:15px":"font-size:20px";
  return `<div class="card pad16 sm muted">提出：${esc(c.by||"—")}${c.sub==="waiver"?` · 影响版本 <b style="color:var(--fg)">${esc(c.release)}</b>`:""}</div>
  <div class="card pad"><div class="sec-h"><h3>改什么</h3><small>${c.sub==="waiver"?"豁免":"改前 / 改后"}</small></div>
    <div class="cmpbox" style="padding:0;border:0;background:none"><div class="side-b"><small>改前</small><b style="${big}">${esc(c.before.v)}</b><div class="muted sm">${esc(c.before.d)}</div></div><div class="side-b after" style="border-color:var(--fg);background:var(--surface);border-width:1.5px"><small>改后</small><b style="${big}">${esc(c.after.v)}</b><div class="muted sm">${esc(c.after.d)}</div></div></div>${what}</div>
  <div class="apgrid"><div class="card pad"><div class="sec-h"><h3>理由</h3></div><p>${esc(c.why||"—")}</p></div><div class="card pad"><div class="sec-h"><h3>影响</h3></div><p>${esc(c.impact||"")}</p></div></div>`;
}
function bypassMain(c){
  const q=c._c.questions?.[0];
  return `<div class="card pad"><div class="sec-h"><h3>发生了什么</h3><small>GIX 核对已合入的合入请求时发现：合入时的头提交没有「GIX 通过」记录</small></div><p>${esc(q?.text||c.title)}</p><dl class="kv" style="margin-top:12px"><dt>原因</dt><dd>${esc(c.why||"—")}</dd><dt>对象</dt><dd class="mono">${esc(c._c.payload?.subject||"")}${esc(c.title)}</dd></dl></div>
  <div class="card pad"><div class="sec-h"><h3>处理会做什么</h3></div><p>三种处理都不改变绕过记录：统计「绕过次数」照算；处理后这张卡留只读页。</p></div>`;
}
function railBypass(c){const a=A(c.id), q=c.qs[0];return decideBox("怎么处理？","",q?qBlock(c,q,0,a[q.id]==null):"")+`<div class="rc"><div class="rc-h">绕过记录</div><p>处理后留只读页，统计「绕过次数」照算。</p></div>`}
for(const k in DEMO_CARDS)delete DEMO_CARDS[k];

/* ════════ 写操作：拍板（乐观移除 + 5 秒撤销，到时才提交） ════════ */
function ansOf(c){const a=A(c.id), out={};questionsOf(c).forEach(q=>{if(a[q.id]!=null)out[q.id]=q.o[a[q.id]]._id});return out}
function decideLater(c,text,body,o={}){
  if(S.offline)return;
  PENDING.add(c.id);
  const snap=S.cards.slice(), sorted=filteredCards(), idx=sorted.findIndex(x=>x.id===c.id), from=CUR.page;
  $(`.qi[data-cid="${c.id}"]`)?.classList.add("out");
  S.cards=S.cards.filter(x=>x.id!==c.id); S.sheetOpen=false;
  renderShell(CUR.r||parseHash());
  setTimeout(()=>{if(from==="inbox"||from==="explain"){const rest=filteredCards().length?filteredCards():sortedCards();const nx=rest[Math.min(Math.max(idx,0),rest.length-1)];go(nx&&!isMobile()?"/inbox/"+nx.id:"/inbox",true)}else refresh()},160);
  toast(text,{next:o.next,
    undo:()=>{PENDING.delete(c.id);S.cards=snap;if(from==="inbox"||from==="explain")go("/inbox/"+c.id,true);else refresh();toast("已撤销，没有提交")},
    onExpire:async()=>{
      try{await api("card_decide",Object.assign({card:c.id,via:"ui"},body))}
      catch(e){toast(`${c.id} 没提交成功：${e.message}${e.hint?"（"+e.hint+"）":""}`,{bad:true,ms:8000})}
      finally{PENDING.delete(c.id);await reload()}
    }});
}
function hint2(cid,txt,field){hintRail(cid,txt,field)}
function nextTxt(t,lab){return {text:`下一步：在智能体里领取 ${t.id} 下一轮（${lab}）${depsOpen(t).length?` · 依赖 ${depsOpen(t).join("、")} 还没合入`:""}`,task:t.id}}
function doConfirmLx(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid); a.hint=null;
  const t=T(c.task), rl=lxRuleLv(t), lv=a.lv||rl, qs=questionsOf(c);
  if(!a.do)return hint2(cid,"先选做不做");
  if(a.do==="no"&&!(a.reason||"").trim())return hint2(cid,"写一句理由","errReason");
  if(a.do==="go"){
    const n=qs.filter(q=>a[q.id]==null).length;
    if(n)return hint2(cid,`还有 ${n} 题没答`);
    const sugLv=TIER2LV[c._c.payload?.tier?.suggested||""];
    if(LV_ORDER.indexOf(lv)>LV_ORDER.indexOf(rl)&&lv!==sugLv&&!(a.lvWhy||"").trim())return hint2(cid,"写一句为什么上调","errUp");
    const lab=lv==="L"?"方案":lv==="S"?"验证设计":"方案与验证设计";
    return decideLater(c,`已立项 ${t.id} · ${LVS[lv][0]}档`,{decision:"confirm",answers:Object.assign(ansOf(c),{tier:LV2TIER[lv]}),reason:(a.lvWhy||"").trim()||undefined},{next:nextTxt(t,lab)});
  }
  const shelf=a.do==="shelf", why=(a.reason||"").trim();
  decideLater(c,shelf?`已先放着 ${t.id}`:`已定为不做 ${t.id} · 理由写进线索`,{decision:shelf?"shelve":"reject",reason:why||undefined});
}
function doConfirmStage(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid); a.hint=null;
  const n=unanswered(c); if(n)return hint2(cid,`还有 ${n} 题没答`);
  const t=T(c.task);
  const lab=c.kind==="plan"?"验证设计":"实现";
  const text=c.recheck?`已重新确认 ${t.id}`:c.kind==="pv"?`已确认 ${t.id} · 锁定方案 ${t.plan?.ver||""} · 验证设计 ${t.design?.ver||""}`:c.kind==="plan"?`已确认 ${t.id} · 锁定方案 ${t.plan?.ver||""}`:`已确认 ${t.id} · 验证设计 ${t.design?.ver||""}`;
  decideLater(c,text,{decision:"confirm",answers:ansOf(c)},{next:nextTxt(t,lab)});
}
function doSubmitChange(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!(a.changeText||"").trim())return hint2(cid,"写一句理由","errChange");
  const t=c.task&&T(c.task);
  const body=c.recheck?{decision:"reject",reason:a.changeText.trim()}:{decision:"revise",reason:a.changeText.trim()};
  decideLater(c,c.recheck?`已驳回 ${c.task} 的改动，保持原锁定版本`:`已退回 ${c.task||c.id}，意见已回传智能体`,body,t&&!c.recheck?{next:nextTxt(t,c.kind==="verify"?"改验证设计":c.kind==="plan"?"改方案":c.kind==="attr"?"重提归因":"改方案与验证设计")}:{});
}
function doConfirmAttr(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(unanswered(c))return hint2(cid,"先选一类");
  const pick=c.qs[0].o[a[c.qs[0].id]];
  decideLater(c,["missed_with_check","missing_check"].includes(pick._id)?`已归为${pick.t} · 会生成规则变更审批卡`:`已归为${pick.t} · 只入档`,{decision:"confirm",answers:ansOf(c)});
}
function doConfirmAppr(cid){
  const c=cardOf(cid); if(!c||S.offline)return; const a=A(cid);
  if(!a.appr)return hint2(cid,"先选批准或驳回");
  if(a.appr==="reject"&&!(a.reason||"").trim())return hint2(cid,"写一句理由","errReason");
  const ok=a.appr==="approve";
  decideLater(c,ok?`已批准：${c.title.replace(/^审批 · /,"")}`:"已驳回，理由已回传提出方",ok?{decision:"confirm"}:{decision:"reject",reason:a.reason.trim()});
}
function doConfirmByp(cid){
  const c=cardOf(cid); if(!c||S.offline)return;
  if(unanswered(c))return hint2(cid,"先选怎么处理");
  const pick=c.qs[0].o[A(cid)[c.qs[0].id]];
  decideLater(c,`已处理 ${c.title.split(" ")[0]}：${pick.t.split("：")[0]}`,{decision:"confirm",answers:ansOf(c)});
}

/* ════════ 覆盖：任务详情（缺陷步骤、档案） ════════ */
function tRepro(t){
  const v=t._v, steps=v.defect_steps;
  const last=k=>steps.filter(s=>s.step===k).pop();
  const rp=last("reproduce"), rc=last("root_cause"), tr=last("trace_source"), ob=last("observing");
  const card=(n,h,sub,inner,todo,full)=>`<div class="card pad sstep ${todo?"todo":""}" ${full?'style="grid-column:1/-1"':""}><div class="sec-h"><h3><span class="n">${n}</span>${h}</h3><small>${sub||""}</small></div>${inner}</div>`;
  const R=t.repro;
  const repro=rp?`<p class="sm">判据：${esc(rp.body.criteria)}</p>${R&&R.n?`<div class="row" style="margin:12px 0 8px;gap:12px;flex-wrap:wrap"><div class="repro" style="${R.n>10?"grid-template-columns:repeat(10,1fr);max-width:360px":""}">${Array.from({length:Math.min(R.n,40)},(_,i)=>`<button class="${R.hits.includes(i+1)?"hit":""}" data-act="noop" title="第 ${i+1} 次">${i+1}</button>`).join("")}</div><b>${esc(rp.body.result)}</b></div>`:`<p class="sm"><b>${esc(rp.body.result)}</b></p>`}<p class="sm muted">${esc(rp.body.scenario)}${rp.body.evidence_ref?` · 记录 <span class="mono">${esc(rp.body.evidence_ref)}</span>`:""} · ${esc(who(rp.created_by))} · ${md(rp.created_at)}</p>`:'<p class="sm faint">还没开始复现。</p>';
  const cause=rc?`<p>${esc(rc.body.summary)}</p>${rc.body.location?`<p class="sm muted" style="margin-top:8px">位置 <span class="mono">${esc(rc.body.location)}</span></p>`:""}${rc.body.detail?`<p class="sm" style="margin-top:8px">${esc(rc.body.detail)}</p>`:""}`:'<p class="sm faint">还没到。</p>';
  const attr=S.cards.find(c=>c.kind==="attr"&&c.task===t.id);
  const trace=tr?`<p>${esc(tr.body.summary)}</p>${(tr.body.chain||[]).length?`<div class="bul" style="margin-top:8px">${tr.body.chain.map(x=>`<div class="b">${esc(x)}</div>`).join("")}</div>`:""}`:attr?chainHTML(chainOfApi(attr._c.payload.chain))+`<p class="sm" style="margin-top:12px">智能体建议：<b>${esc(qMeta(attr).replace("建议：",""))}</b> · <span class="st hum">待你在归因卡上定</span> <a href="#/inbox/${attr.id}">去卡片 →</a></p>`:'<p class="sm faint">还没到。</p>';
  return `${t.observing?`<div class="obsbox" style="margin-bottom:16px"><b>观测中 · 已加观测 · 等下次出现</b> · ${esc(ob?.body.observation||"")}。观测中不算受阻、不进待确认。</div>`:""}
  <div class="ev-grid">${card("1","复现",rp?(t.observing?"复现不了 · 观测中":"已完成"):"",repro,!rp)}${card("2","根因",rc?"已完成":"还没到",cause,!rc)}</div>
  <div class="r34">${card("3","同根因合并","并入的缺陷",'<p class="sm faint">无</p>',t.observing)}${card("4","查来源","代码 → 合入请求 → issue → 任务 → 当时的检查项；虚线 = 缺口",trace,!tr&&!attr)}</div>
  <div class="ev-grid">${card("5","回归场景去向","",S.scen[t.id]?scnTag(t.id):'<p class="sm faint">修好后由归因或规则变更挂上。</p>',false,true)}</div>`;
}
function tArchive(t){
  const handled=S.handled.filter(h=>h.task===t.id);
  const ap=cardsOfTask(t.id).filter(c=>c.kind==="appr");
  const w=Object.values(S.releases).flatMap(r=>r.waivers.filter(x=>x.task===t.id).map(x=>Object.assign({ver:r.ver},x)));
  const box=(h,inner,sub)=>`<div class="card pad"><div class="sec-h"><h3>${h}</h3>${sub?`<small>${sub}</small>`:""}</div>${inner}</div>`;
  const list=a=>a.length?`<div class="bul">${a.join("")}</div>`:'<p class="sm faint">无</p>';
  const skips=[];if(t.lxSkip)skips.push(`<div class="b">立项 免 · ${esc(t.lxSkip.k)}：${esc(t.lxSkip.why)}</div>`);if(t.level==="S")skips.push(`<div class="b">方案 不出（小档）</div>`);if(t.level==="XS")skips.push(`<div class="b">立项 / 方案 / 验证设计 都免（极小档 · 规则免确认）</div>`);
  (t.skipLog||[]).forEach(x=>skips.push(`<div class="b">${esc(x.text)}<span class="who">${esc(x.when)}</span></div>`));
  return `<div class="ev-grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
  ${box("决策",list((t.decisions||[]).map(d=>`<div class="b">${esc(d.q)} → ${esc(d.a)}<span class="who">${esc(d.who)} · ${esc(d.when)}</span></div>`)))}
  ${box("范围",`<p><b>做：</b>${esc((t._v.scope?.do||[]).join("；")||"—")}</p><p style="margin-top:4px"><b>不做：</b>${esc((t._v.scope?.not||[]).join("；")||"—")}</p>`)}
  ${box("豁免与审批",list(w.map(x=>`<div class="b">${esc(x.ver)} 豁免：${esc(x.what)}（${esc(x.gate)}）· ${x.state==="pending"?`待批 <a href="#/inbox/${x.card}">去审批卡</a>`:x.state==="approved"?"已批":"已驳回"}</div>`).concat(ap.map(c=>`<div class="b">审批中：${esc(c.title)} <a href="#/inbox/${c.id}">去审批卡</a></div>`))))}
  ${box("跳过的关与回退",list(skips),"档位免掉的关、档位上调、回退记录")}
  ${box("处理过的卡片",list(handled.map(h=>`<div class="b"><a href="#/inbox/${h.id}">${esc(h.label)} · ${esc(h.verdict)}</a><span class="who">${esc(h.who)} · ${esc(h.when)}</span></div>`)),"点开是只读页；审核意见在检查项页签")}
  ${box("来自线索",list((t._v.leads||[]).map(l=>`<div class="b"><a href="#/tasks/leads/${l.code}">${esc(l.code)}</a> ${esc(l.text)}<span class="who">${esc(who(l.recorder))} · ${md(l.created_at)}</span></div>`)))}
  </div>`;
}

/* ════════ 覆盖：发版（列表 / 就绪一览 / 标记可发） ════════ */
PAGES.releases=r=>{
  if(r.parts[1])return relDetail(r.parts[1],r);
  const vs=Object.values(S.releases).sort((a,b)=>b.ver.localeCompare(a.ver,undefined,{numeric:true}));
  const prep=vs.filter(v=>v.status==="准备中");
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>发版</h1><p class="concl-line">${prep.length?prep.map(v=>`${esc(v.ver)} 准备中 · 还有 <b>${relBlocks(v).length}</b> 项阻塞`).join(" · "):vs.length?"没有准备中的版本":"还没有圈定版本（智能体用 release_create 圈定）"}</p></div></div>
  <div class="card"><div class="tw"><table class="tbl"><thead><tr><th>版本</th><th>状态</th><th class="r">任务数</th><th class="r">阻塞</th><th>版本级检查</th><th>待你批</th><th>更新</th></tr></thead><tbody>
  ${vs.map(v=>{const b=relBlocks(v);const wp=v.waivers.filter(w=>w.state==="pending");const ok=v.vchecks.filter(x=>x.st==="ok").length;return `<tr class="click" data-href="#/releases/${v.ver}"><td><b class="mono">${v.ver}</b></td><td>${v.status==="已发"||v.status==="可发"?stTag("ok",null,v.status):`<span class="st idle">${esc(v.status)}</span>`}</td><td class="r num">${v.tasks.length}</td><td class="r num">${v.status!=="准备中"?'<span class="faint">—</span>':b.length}</td><td class="sm">${v.vchecks.length?(ok===v.vchecks.length?stTag("ok",null,`${ok} / ${v.vchecks.length} 通过`):`<span class="st miss">${ok} / ${v.vchecks.length} 通过</span>`):'<span class="faint">—</span>'}</td><td>${wp.length?`<a class="st hum" href="#/inbox/${wp[0].card}" style="text-decoration:none">${wp.length} 个豁免</a>`:'<span class="faint">—</span>'}</td><td class="sm faint">${esc(v.upd||"")}</td></tr>`}).join("")||'<tr><td colspan="7" class="faint" style="text-align:center;padding:32px">没有版本</td></tr>'}</tbody></table></div></div>
  <p class="xs faint" style="margin-top:12px">已发版本只读。移出本版、补跑版本级检查由智能体做（release_update / 领取「版本级检查」）；这里只批豁免（在待确认里）和标记可发。</p></div>`;
};
function relDetail(ver,r){
  const rel=S.releases[ver]; if(!rel){go("/releases",true);return}
  const ids=relTasks(rel), bl=relBlocks(rel), wp=rel.waivers.filter(w=>w.state==="pending");
  const unm=bl.filter(x=>x.kind==="task").length;
  const markBtn=rel.status!=="准备中"?"":`<button class="btn ${bl.length?"":"primary"}" data-act="mark-ok" data-ver="${ver}" ${bl.length?"disabled":"data-submit"}>${bl.length?`标记可发（还有 ${bl.length} 项阻塞）`:"标记可发"}</button>`;
  let concl;
  if(rel.status==="已发"||rel.status==="可发")concl=`<div class="concl ok"><div class="grow"><b>${ver} ${rel.status==="已发"?"已发":"已标记可发"}</b><div class="sub">${rel.marked?`${esc(rel.marked.who)} · ${esc(rel.marked.when)} 标记可发`:""}</div></div></div>`;
  else if(!bl.length)concl=`<div class="concl ok"><div class="grow"><b>没有阻塞，可以标记可发</b><div class="sub">${ids.length} 个任务 · 版本级检查 ${rel.vchecks.length} 项通过</div></div>${markBtn}</div>`;
  else concl=`<div class="concl ${wp.length?"hum":"warn"}"><div class="grow"><b>${esc(rel.summary)}</b><div class="sub">口径：未合入的任务一律算阻塞（依赖未合入的也算）；待批的豁免也算，直到批准；版本级检查未通过 / 缺证据也算。不打算发的任务让智能体移出本版。</div></div>${wp.length?`<a class="btn human" href="#/inbox/${wp[0].card}">去批豁免 →</a>`:""}</div>`;
  const ro=rel.status!=="准备中";
  void unm;
  const mx=`<div class="card pad"><div class="sec-h"><h3>就绪矩阵</h3><small>行 = 任务，列 = 检查类别（格内为该类检查项汇总）· 点格子看明细</small></div><div class="tw"><table class="tbl mx" data-sth><thead><tr><th>任务</th><th>阶段</th><th>关口</th>${MX_COLS.map(c=>`<th>${c}</th>`).join("")}</tr></thead><tbody>
  ${ids.map(id=>{const t=T(id);return `<tr><td><a href="#/tasks/${id}/overview" style="color:inherit;white-space:nowrap">${tyTag(t.type)} <span class="tid">${id}</span></a><div class="xs faint ellip" style="max-width:160px">${esc(t.title)}</div>${depsOpen(t).length?`<div class="xs" style="color:var(--warn)">依赖 ${esc(depsOpen(t).join("、"))} 未合入</div>`:""}</td><td class="sm" style="white-space:nowrap">${esc(stageName(t))}${stageCardOf(id)?' <span style="color:var(--human)">（等你）</span>':""}</td><td><a href="#/tasks/${id}/overview#gate" style="text-decoration:none;white-space:nowrap">${gateTag(t)}</a></td>${MX_COLS.map(c=>`<td>${mxCell(rel,id,c)}</td>`).join("")}</tr>`}).join("")}</tbody></table></div>
  <div class="legend"><span><span class="cell ok" style="min-width:28px;height:20px">●</span>全部通过</span><span><span class="cell miss" style="min-width:28px;height:20px">○</span>缺证据（数字 = 条数）</span><span><span class="cell part" style="min-width:28px;height:20px">◐</span>证据不完整</span><span><span class="cell fail" style="min-width:28px;height:20px">✕</span>未通过</span><span>— 不要求</span><span>· 还没到</span></div></div>`;
  const side=`<div class="stack">
  ${ro?"":`<div class="card pad16"><div class="rc-h">阻塞项 · ${bl.length}</div>${bl.length?`<div class="blk">${bl.map((b,i)=>`<a href="${b.card?"#/inbox/"+b.card:b.href||`#/tasks/${b.id}/overview#gate`}"><span class="n">${i+1}.</span><span><b>${esc(b.text)}</b> <span class="muted">— ${esc(b.why)}</span></span></a>`).join("")}</div>`:'<p class="sm faint">没有阻塞。</p>'}</div>`}
  <div class="${wp.length?"decide":"card pad16"}">${wp.length?`<div class="dh"><span class="tag">要你拍板</span><b>豁免清单</b></div><div class="db">`:'<div class="rc-h">豁免清单</div>'}
    ${rel.waivers.map(w=>`<div class="sm"><b>${esc(w.task)} ${esc(w.what)}</b> · ${esc(w.gate)} · 理由：${esc(w.why)}<div style="margin-top:4px">${w.state==="pending"?`<a href="#/inbox/${w.card}">待批 → 去待确认批</a>`:w.state==="approved"?stTag("ok",null,"已批"):stTag("fail",null,"已驳回")}</div></div>`).join("")||'<p class="sm faint">无</p>'}
    ${wp.length?"</div>":""}</div>
  ${markBtn&&bl.length?`<div class="card pad16">${markBtn.replace('class="btn ','class="btn lg ').replace("<button","<button style=\"width:100%\"")}</div>`:""}
  </div>`;
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>${ver} 就绪一览</h1><p class="concl-line">${ids.length} 个任务 · <a href="#/releases">全部版本</a></p></div></div>${concl}<div class="rgrid" style="margin-top:24px"><div class="rmain">${mx}${vchkCard(rel)}</div>${side}</div></div>`;
}
function vchkCard(rel){
  if(!rel.vchecks||!rel.vchecks.length)return `<div class="card pad" id="vchk"><div class="sec-h"><h3>版本级检查</h3></div><p class="sm faint">还没有版本级检查。</p></div>`;
  const ok=rel.vchecks.filter(x=>x.st==="ok").length, bad=rel.vchecks.filter(x=>x.st!=="ok"), ro=rel.status!=="准备中";
  return `<div class="card pad" id="vchk"><div class="sec-h"><h3>版本级检查</h3><small>每个任务的证据只证明它自己；多个改动合在一起的影响，在发版候选包上再验一次</small><span class="sp sm">${ok===rel.vchecks.length?stTag("ok",null,`${ok} / ${rel.vchecks.length} 通过`):`<span class="st ${bad.some(x=>x.st==="fail")?"fail":"miss"}">${ok} / ${rel.vchecks.length} 通过</span>`}</span></div>
  <p class="sm muted" style="margin-bottom:8px">发版包指纹 <span class="mono fpv">${esc(rel.vpkg.fp)}</span> · ${esc(rel.vpkg.name)} · ${esc(rel.vpkg.when)} 出包 · 下面的证据都绑定这个包指纹</p>
  <div class="tw"><table class="tbl nw vck"><thead><tr><th style="width:44px"></th><th>检查</th><th>类别</th><th>状态</th><th>证据</th><th>说明</th></tr></thead><tbody>
  ${rel.vchecks.map(v=>`<tr><td class="mono sm">${v.id}</td><td>${v.sid&&S.scen[v.sid]?scnTag(v.sid):`<b>${esc(v.name)}</b>`}</td><td class="sm" style="white-space:nowrap">${esc(v.cat)} · ${esc(v.plat)}</td><td>${stTag(v.st)}</td><td>${tierTag(v.tier)}</td><td class="sm muted">${esc(v.note)}</td></tr>`).join("")}</tbody></table></div>
  ${bad.length&&!ro?`<div class="carrybox" style="margin-top:12px"><span>缺的 ${bad.length} 项算阻塞。GIX 不跑检查：复制补跑指令，去智能体里说一句 · <code class="mono xs">${esc(vchkCmd(rel))}</code></span><button class="btn sm ghost sp" data-act="copy-vcheck" data-ver="${rel.ver}">${ICON.copy}复制补跑指令</button></div>`:""}</div>`;
}
function relTasks(rel){return rel.tasks.filter(id=>T(id))}
function moveOut(){toast("移出本版由智能体做：在对话里让它 release_update 移出")}
function markOk(ver){
  const rel=S.releases[ver]; if(relBlocks(rel).length||S.offline)return;
  openModal({title:`标记 ${ver} 可发？`,okClass:"primary",ok:"标记可发",
    body:`<div class="md-blk"><small>版本内容</small>${rel.tasks.length} 个任务（${esc(rel.tasks.join("、"))}）· 0 项阻塞</div><div class="md-blk"><small>版本级检查</small>${rel.vchecks.length} 项全部通过 · 发版包指纹 <span class="mono">${esc(rel.vpkg.fp)}</span></div><p class="sm" style="color:var(--danger)">标记后不能撤销。</p>`,
    onOk:()=>{api("release_mark_ready",{version:ver,via:"ui"}).then(()=>{toast(`${ver} 已标记可发`);reload()}).catch(e=>toast(`没标记成功：${e.message}`,{bad:true}))}});
}

/* ════════ 覆盖：统计（六个数，服务端算） ════════ */
PAGES.stats=r=>{
  const s=S.stats;
  if(!s){$("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>统计</h1><p class="concl-line">没读到统计</p></div></div></div>`;return}
  const pct2=x=>x==null?"—":`${x}%`;
  const tile=(t,b,sub,href)=>`<a class="card pad16 kpi" ${href?`href="${href}"`:""} style="text-decoration:none;color:inherit;display:block"><div class="rc-h">${t}</div><div style="font-size:28px;font-weight:600;margin:4px 0">${b}</div><div class="xs muted">${sub}</div></a>`;
  const g=s.gates, row=(k,n)=>{const x=g[k]||{};return `<tr><td>${n}</td><td class="r num">${x.decided??"—"}</td><td class="r num">${x.caught_real??"—"}</td><td class="r num">${pct2(x.veto_rate)}</td><td class="r num">${x.avg_wait_hours==null?"—":x.avg_wait_hours+" 小时"}</td></tr>`};
  const e=s.escapes, ATTRK={missed_with_check:"有检查项仍漏",missing_check:"漏写检查项",preexisting:"原本就有",external:"外部变化",pending:"待确认",unattributed:"没归因"};
  $("#view").innerHTML=`<div class="page"><div class="page-h"><div><h1>统计</h1><p class="concl-line">${esc(s.project)} · ${md(s.window.since).slice(0,5)} – ${md(s.window.until).slice(0,5)}（近 90 天）· 全部从事件流水、轮次、卡、证据、判定、门判算，不靠人填</p></div></div>
  <div class="metrics" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
   ${tile("首轮通过率",pct2(s.first_round_pass.rate),`${s.first_round_pass.passed} / ${s.first_round_pass.total} 个任务${s.first_round_pass.failed_tasks?.length?` · 未过：${s.first_round_pass.failed_tasks.join("、")}`:""}`)}
   ${tile("每道关 · 拦下真问题",String(g.caught_real??0),`否决 ${g.vetoed??0} 次 · 明细见下表`)}
   ${tile("验证花费",`${s.verify_cost.device_runs} 次真机`,`重跑 ${s.verify_cost.reruns} · 复用省下 ${s.verify_cost.reuse_saved}`)}
   ${tile("有证据的合入",pct2(s.merged_with_final_evidence.rate),`${s.merged_with_final_evidence.with_evidence} / ${s.merged_with_final_evidence.merged} 个合入${s.merged_with_final_evidence.without?.length?` · 没带：${s.merged_with_final_evidence.without.map(x=>"!"+x).join("、")}`:""}`)}
   ${tile("漏网缺陷",String(e.total),Object.entries(e.by_category).filter(([,n])=>n).map(([k,n])=>`${ATTRK[k]||k} ${n}`).join(" · ")||"没有")}
   ${tile("绕过次数",String(s.bypass.count),`占合入 ${pct2(s.bypass.rate)}${s.bypass.mrs?.length?` · ${s.bypass.mrs.map(x=>"!"+x).join("、")}`:""}`)}
  </div>
  <div class="card pad" style="margin-top:16px"><div class="sec-h"><h3>每道关</h3><small>${esc(g.note||"")}</small></div><div class="tw"><table class="tbl"><thead><tr><th>关</th><th class="r">经过</th><th class="r">拦下真问题</th><th class="r">否决率</th><th class="r">平均等人</th></tr></thead><tbody>${row("intake","立项")}${row("plan_verify","方案与验证")}${row("pre_merge","合入前")}</tbody></table></div></div>
  <div class="card pad" style="margin-top:16px"><div class="sec-h"><h3>漏网缺陷</h3><small>按缺陷取最后一次溯源</small></div>${e.items.length?`<div class="bul">${e.items.map(x=>`<div class="b"><a href="#/tasks/${x.task}/repro">${esc(x.task)}</a> · ${esc(ATTRK[x.category]||"没归因")}${x.origin_task?` · 引入于 ${esc(x.origin_task)}`:""}</div>`).join("")}</div>`:'<p class="sm faint">没有</p>'}</div>
  <details class="fold" style="margin-top:16px"><summary>指标说明</summary><div class="sm muted" style="margin-top:8px">${esc(s.first_round_pass.note||"")}<br>${esc(s.verify_cost.note||"")}<br>${esc(s.merged_with_final_evidence.note||"")}</div></details></div>`;
};

/* ════════ 覆盖：设置（演示页改成「数据」）、新建线索、规则保存 ════════ */
SETS[SETS.length-1]=["demo","数据"];
PAGES.settings=(orig=>r=>{
  if(r.parts[1]!=="demo")return orig(r);
  orig({parts:["settings","appearance"],qs:r.qs});
  const body=$("#view .setg > div:last-child");
  if(body)body.innerHTML=`<div class="card pad"><div class="sec-h"><h3>服务端</h3></div><dl class="kv"><dt>项目</dt><dd>${esc(S.project||"—")}</dd><dt>界面身份</dt><dd class="mono">${esc(BOOT.actor||"")}</dd><dt>地址</dt><dd class="mono">${esc(location.origin)}</dd></dl><div class="row wrap" style="margin-top:12px"><button class="btn" data-act="reset">重新读取</button></div><p class="tip">拍板在 5 秒撤销窗口过后才提交到服务端；其他数据每分钟自动刷新。</p></div>`;
  $$(".setnav a").forEach(a=>a.classList.toggle("on",a.getAttribute("href")==="#/settings/demo"));
})(PAGES.settings);
function createNew(){
  if(S.offline)return;
  const k=NF.type,f=NF.f;
  if(!(f.one||"").trim()){NF.err={one:1};drawNew();setTimeout(()=>$("#nf-one")?.focus(),30);return}
  const one=f.one.trim()+(k==="bug"&&((f.env||[]).length||f.freq)?`（${(f.env||[]).join(" · ")}${f.freq?` · ${f.freq==="always"?"必现":"偶发"}`:""}）`:"");
  store.del("gix-draft"); DR.onClose=null; closeDrawer(true);
  api("lead_record",{kind:k==="bug"?"defect":"requirement",text:one,source_type:SRCK_R[f.src]||"conversation",source_ref:f.link||undefined,decided:!!f.decided}).then(r=>{
    const id=r.data.code;S.hlLead=id;
    toast(`已记线索 ${id}${f.decided?"（已决定做）":""}`,{action:{label:"复制立项指令",fn:()=>{copyText(`在 GIX 上给线索 ${id} 立项`);toast("已复制立项指令，去智能体里说一句")}}});
    reload().then(()=>go("/tasks/leads"));
  }).catch(e=>toast(`没记上：${e.message}`,{bad:true}));
}
const CAT_KEY=Object.fromEntries(Object.entries(CAT_LABEL).map(([a,b])=>[b,a]));
function saveRule(){
  if(S.offline)return;
  const r=RF; if(!r.path.trim()){r.err=true;drawRule();return}
  if(!(r.reason||"").trim()){toast("写一句理由（规则改动留历史）",{bad:true});return}
  const body={paths:r.path.trim().split(/\s+/),must_have:r.checks.map(c=>({category:CAT_KEY[c]})).concat(r.scen.map(s=>({category:"regression",scenario:s}))),run_when:r.when==="accept"?"post_merge":"pre_merge",tier:LV2TIER[r.level],reason:r.reason.trim()};
  if(r.id)body.id=r.id;
  const repo=r.repo; DR.onClose=null; closeDrawer(true); RF=null;
  api("rule_upsert",body).then(()=>{toast(r.id?"规则已更新":`已新建规则 ${body.paths.join(" ")}`);return reload()}).catch(e=>toast(`没保存：${e.message}`,{bad:true}));
  go(`/rules?repo=${repo}`);
}

/* ════════ 全局动作里绑死示例数据的分支 ════════ */
function liveAct(a,d,el,e){
  switch(a){
    case "noop":toast("在 GitLab 上打开（本机演示环境没有真实链接）");return true;
    case "reset":toast("重新读取…");reload();return true;
    case "sync":reload();return true;
    case "req-reconfirm":toast("要求重新确认：在对话里让智能体重新提交方案（plan_submit），GIX 会出「方案有改动」卡");return true;
    case "retrieve":toast("原始记录归档取回：一期没做");return true;
    case "repro-run":return true;
    case "sim-offline":case "sim-frame":case "sim-empty":case "sim-recheck":case "sim-vcheck":toast("真实界面里没有演示开关");return true;
    case "conn-retry":if(d.k==="server"){reload();return true}return false;
    case "reconnect":reload();return true;
    case "lf-ok":{
      if(S.offline)return true;const f=LFORM;
      if(f.k==="withdraw"){if(!(f.text||"").trim()){f.err=true;refresh();setTimeout(()=>$("input[data-act=lf-text]")?.focus(),30);return true}
        LFORM=null;api("lead_withdraw",{lead:f.id,reason:f.text.trim()}).then(()=>{toast(`已撤回 ${f.id}`);LSEL.delete(f.id);return reload()}).catch(x=>toast(`没撤回：${x.message}`,{bad:true}))}
      else{if(!f.to){f.err=true;refresh();return true}
        LFORM=null;api("lead_mark_duplicate",{lead:f.id,of:f.to}).then(()=>{toast(`已把 ${f.id} 标为 ${f.to} 的重复`);LSEL.delete(f.id);return reload()}).catch(x=>toast(`没标上：${x.message}`,{bad:true}))}
      return true}
  }
  return false;
}

/* ════════ 启动 ════════ */
(async()=>{
  if(!BOOT.token){$("#view").innerHTML=`<div class="page"><div class="empty"><h2>没有拿到令牌</h2><p>请从 GIX 服务的 /ui/ 打开（服务端会注入本机令牌）。</p></div></div>`;return}
  $("#view").innerHTML=skel();
  await reload();
  setInterval(()=>{if(document.visibilityState==="visible"&&!PENDING.size&&!MD&&!DR.mode&&!LOADING)reload()},60000);
})();
