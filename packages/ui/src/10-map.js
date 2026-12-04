"use strict";
/* ════════════ 10-map：服务端数据 → 原型 S 的形状（纯函数，不碰页面；ui/test 里用 vm 直接测） ════════════
   契约：docs/接口-K1.md。K2（花费 / 执行记录）、K3（图解核对 gate.explain_check）的字段还没有时一律给 null，界面显示「—」，不造数据。 */

const LV_VST={pass:"ok",fail:"fail",missing:"miss",incomplete:"part",env_error:"env",conflict:"conf"};
const LV_STLAB={ok:"通过",fail:"未通过",miss:"缺证据",part:"证据不完整",env:"环境异常",conf:"冲突"};
const LV_LEVEL={independent:"ind",sealed:"seal",runner:"runner",self_report:"self"};
const LV_SRC={conversation:"对话",meeting:"会议",document:"文档",gitlab_issue:"GitLab issue",github_issue:"GitHub issue",customer_feedback:"客户反馈",mr_review:"合入请求审核",during_work:"执行中发现"};
const LV_SRC_R=Object.fromEntries(Object.entries(LV_SRC).map(([a,b])=>[b,a]));
const LV_LEADST={pending:"wait",merged:"merged",parked:"shelf",withdrawn:"gone",rejected:"no"};
const LV_WHEN={pre_merge:"合入前",post_merge:"合入后",release:"发版时"};
const LV_CAT={unit:"单测",local_smoke:"本机冒烟",iphone:"iPhone 真机",android:"Android 真机",manual:"人工看",regression:"回归场景",architecture:"架构检查"};
const LV_CHAIN={line:"根因代码",commit:"提交",mr:"合入请求",issue:"issue",task:"任务",check:"当时的检查项",stop:"止于"};

const lvPad=n=>String(n).padStart(2,"0");
function lvMd(iso){if(!iso)return "—";const d=new Date(iso);if(isNaN(d))return "—";return `${lvPad(d.getMonth()+1)}-${lvPad(d.getDate())} ${lvPad(d.getHours())}:${lvPad(d.getMinutes())}`}
function lvMins(iso,now){if(!iso)return 0;return Math.max(0,Math.round(((now??Date.now())-Date.parse(iso))/60000))}
function lvAgo(iso,now){if(!iso)return "—";const m=lvMins(iso,now);return m<1?"刚刚":m<60?`${m} 分钟前`:m<1440?`${Math.round(m/60)} 小时前`:`${Math.round(m/1440)} 天前`}
function lvDur(ms){if(ms==null||!(ms>0))return "—";const m=Math.round(ms/60000);if(m<60)return `${m} 分`;const h=Math.floor(m/60),r=m%60;return `${h} 小时${r?` ${r} 分`:""}`}
const lvShort=(s,n=7)=>s?String(s).slice(0,n):"";
/* 去掉 markdown 记号（会话摘要、汇报原样带 **、#、` 时只留文字） */
function lvPlain(s){return String(s??"").replace(/```[\s\S]*?```/g," ").replace(/`([^`]*)`/g,"$1").replace(/\*\*|__|~~/g,"").replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.)\s+/gm,"").replace(/\[([^\]]*)\]\([^)]*\)/g,"$1").replace(/\s+/g," ").trim()}
/* 门缺项「谁来补」（P1 接口约定 2：agent / human / gix） */
const LV_WHO={agent:"智能体补",human:"要你定",gix:"GIX / 环境"};
function lvWho(a,me){if(!a)return "—";if(a==="你")return "你";const m=/^(human|agent|system):(.+)$/.exec(a);if(!m)return a===me?"你":a;if(m[1]==="human")return m[2]===me?"你":m[2];if(m[1]==="agent")return `智能体（${m[2]}）`;return `系统（${m[2]}）`}
const lvIsMe=(by,me)=>by==="你"||by===me||by==="human:"+me;
/* 任务 key（路由用）：<项目>-<iid>；迁移前没 issue 的旧任务用原编号 */
function lvKey(project,code){const n=String(code||"").replace(/^#/,"");return `${project}-${n}`}
/* 依赖引用（"#505" / "h5player#505" / 迁移前的旧编号）→ key */
function lvRefKey(ref,project){const m=/^(?:([\w.-]+)#|#)?(\S+)$/.exec(String(ref||""));if(!m)return null;return lvKey(m[1]||project,m[2])}
/* 托管端的名字和网页地址形状（GH-D1）：GitLab 和本地托管（照搬 GitLab 的地址形状）的合入请求写 !n，
   GitHub 的 PR 写 #n，PR / 比较 / 文件页的路径也不带 /-/ */
const LV_FORGE={gitlab:"GitLab",local:"本地托管",github:"GitHub"};
const lvForge=f=>LV_FORGE[f]||"GitLab";
const lvMrMark=(iid,forge)=>forge==="github"?"#"+iid:"!"+iid;
/* 项目网页根地址：从 issue 地址推（GitLab / 本地托管 .../-/issues/<iid>；GitHub .../<owner>/<repo>/issues/<n>） */
function lvBase(issueUrl){const s=issueUrl||"";let m=/^(.*?)\/-\/issues\/\d+/.exec(s);if(m)return m[1];m=/^(https?:\/\/[^/]+\/[\w.-]+\/[\w.-]+)\/issues\/\d+/.exec(s);return m?m[1]:null}
function lvMrUrl(base,forge,iid){if(!base||!iid)return null;return forge==="github"?`${base}/pull/${iid}`:`${base}/-/merge_requests/${iid}`}
function lvDiffUrl(base,forge,iid){if(!base||!iid)return null;return forge==="github"?`${base}/pull/${iid}/files`:`${base}/-/merge_requests/${iid}/diffs`}
function lvCompareUrl(base,forge,from,to){if(!base||!from||!to)return null;return forge==="github"?`${base}/compare/${from}...${to}`:`${base}/-/compare/${from}...${to}`}
function lvBlobUrl(base,forge,sha,path,line){if(!base)return null;const ref=sha||"HEAD",p=String(path||"").replace(/^\/+/,"");return forge==="github"?`${base}/blob/${ref}/${p}${line?"#L"+line:""}`:`${base}/-/blob/${ref}/${p}${line?"#L"+line:""}`}
/* 图解托管路径（K1-D14 /explain/<项目>/<iid>/v<n>）：取 /explain/ 之后的部分 */
function lvExplainPath(u){if(!u)return null;const m=/\/explain\/(.+?)(?:[?#].*)?$/.exec(u);return m?m[1]:null}
/* 花费（K2）：数字或 {cny, tokens}；没有给 null */
function lvCost(c){if(c==null)return null;if(typeof c==="number")return c;if(typeof c==="object"&&c.cny!=null&&!isNaN(+c.cny))return +c.cny;return null}
function lvTokens(c){const k=c&&typeof c==="object"?c.tokens:null;const n=k&&typeof k==="object"?Object.values(k).reduce((a,x)=>a+(+x||0),0):+k;if(!(n>0))return null;return n>=10000?`约 ${Math.round(n/10000)} 万 token`:`约 ${n} token`}
/* 图解核对（S5 后的 LintResult）：{ ok, problems[{kind:"ref"|"template"|"term", detail, word?, use?, advice?}], words, size: null, limit: null }；没交图解为 null。
   S5：不再显示字数 / 上限；ok 只由 ref、template 决定；term 带 advice:true 只是用词建议，不算没过原因，单独放 advice */
const LV_SIZE={one_screen:"一屏版",standard:"标准版",large:"大版"};
function lvProblemTxt(p){return p.kind==="term"&&p.word?`用了「${p.word}」${p.use?`，可以改说「${p.use}」`:""}`:(p.detail||p.kind)}
function lvExplainCheck(x){
  if(!x||typeof x!=="object")return null;
  const passed=x.ok??x.passed;
  if(passed==null)return null;
  const ps=Array.isArray(x.problems)?x.problems:[];
  const why=[...new Set(ps.filter(p=>!p.advice&&p.kind!=="words"&&p.kind!=="size_floor"&&p.kind!=="structure").map(lvProblemTxt))];
  const advice=[...new Set(ps.filter(p=>p.advice).map(lvProblemTxt))];
  return {passed:!!passed,why,advice,size:x.size_label||LV_SIZE[x.size]||x.size||null};
}
/* 图解自带的数据块（<script id="gix-explain">）：大小、字数、智能体写的留意 */
function lvExplainBlock(html){
  const m=/<script[^>]*id=["']gix-explain["'][^>]*>([\s\S]*?)<\/script>/i.exec(html||"");
  if(!m)return null;
  try{const d=JSON.parse(m[1]);return {size:d.size||null,words:d.words&&typeof d.words==="object"?d.words.count:(d.words??null),limit:d.words&&typeof d.words==="object"?d.words.limit:(d.limit??null),attention:Array.isArray(d.attention)?d.attention.filter(x=>typeof x==="string"):[],summary:d.summary||null,refs:Array.isArray(d.refs)?d.refs:[]}}catch(e){return null}
}

/* 证据出处一行 */
function lvEvFrom(e){
  if(!e)return "";
  const f=e.facts||{};
  if(e.source==="ci")return f.pipeline_id?`CI 流水线 #${f.pipeline_id}`:`CI ${e.job_ref||""}`.trim();
  if(e.source==="remote")return `Remote 作业 ${String(e.job_ref||"").replace(/^remote:/,"")}`;
  if(e.source==="local_smoke")return `本机冒烟封存报告 ${String(e.job_ref||"").replace(/^local_smoke:/,"")}`.trim();
  if(e.source==="manual")return "人工确认";
  if(e.source==="runner")return `本机 runner ${f.run||String(e.job_ref||"").replace(/^runner:/,"")}${e.commit_sha?` @ ${lvShort(e.commit_sha,8)}`:""}`;
  return e.job_ref||e.source||"";
}
function lvEvSrcKind(e){return !e?"":e.source==="ci"?"自动测试":e.source==="remote"?"Remote":e.source==="local_smoke"?"本机冒烟":e.source==="manual"?"人工":e.source==="runner"?"本机 runner":e.source}
function lvEvSummary(e){
  if(!e)return "";const f=e.facts||{};
  if(f.summary)return String(f.summary);
  if(Array.isArray(f.cases)&&f.cases.length){const p=f.cases.filter(c=>c.status==="passed").length;return `${p}/${f.cases.length} 条用例通过${f.reason?` · ${f.reason}`:""}`}
  return f.reason?String(f.reason):"";
}

/* 检查项：服务端 → 原型 C 行 */
function lvCheck(c,evs,merged){
  const used=(evs||[]).filter(e=>(c.evidence_ids||[]).includes(e.id));
  const mine=(evs||[]).filter(e=>e.check===c.code);
  const e0=used[0]||null;
  const post=c.when==="post_merge";
  let st=LV_VST[c.state]||"miss";
  if(post&&c.category==="manual"&&st==="miss"&&!merged)st="post";
  const tier=e0?(e0.source==="manual"?"hum":LV_LEVEL[e0.level]||null):(st==="post"?"hum":null);
  /* 检查结果绑运行记录（服务端 runs.ts）：当前提交没结果写运行中 / 尚无验证记录，旧记录带它自己的提交号和真实结果；回归单说 */
  const runs=(c.runs||[]).map(r=>({commit:lvShort(r.commit),run:r.run,res:r.outcome,at:lvMd(r.at),id:r.evidence_id})), hr=c.head_run||null, reg=c.regression||null;
  const cur=hr?lvShort(hr.commit):"", prev=runs.find(r=>r.commit&&r.commit!==cur)||null;
  const resTxt=x=>x==="pass"?"通过":x==="fail"?"未通过":x==="incomplete"?"不完整":x==="env_error"?"环境异常":"没有结果";
  let why=st==="ok"?"":(c.reason||"");
  if(!merged&&!post&&hr&&(hr.status==="none"||hr.status==="running"))why=`${hr.status==="running"?`当前提交 ${cur} 运行中`:`当前提交 ${cur} ${hr.reason_text||"尚无验证记录"}`}${prev?`；上次 ${prev.commit} ${resTxt(prev.res)}（不算当前提交）`:""}`;
  if(!merged&&reg)why=`回归：${reg.passed_commit?`${lvShort(reg.passed_commit)} 通过过`:"审核时修过"}${reg.fixed&&reg.passed_commit?`（审核时修过 ${lvShort(reg.fixed.commit)||""}）`:""}，当前 ${lvShort(reg.head)} 未通过`;
  return {id:c.code,src:c.source==="rule"?"rule":"self",st,tier,from:e0?lvEvFrom(e0):(c.reason||"还没有证据"),
    name:c.name,kind:c.category_label||LV_CAT[c.category]||c.category,cat:c.category,when:post?"合入后":(c.when==="release"?"发版时":undefined),
    runs,headRun:hr?{commit:cur,status:hr.status,run:hr.run,reason:hr.reason||null,reason_text:hr.reason_text||null}:null,reg,
    why,hint:c.hint||"",res:e0?lvEvSummary(e0):"",reuse:c.reused?"别的检查项":null,
    changed:c.test_changed?1:0,tc:c.test_changed||null,criteria:c.criteria||null,needsRed:!!c.needs_red_first,scen:c.scenario_ref||null,
    ev:used,evAll:mine,fp:c.test_fingerprint||null};
}

/* 审核意见 → 原型 comments */
const LV_CONCL={fixed:"改了",wont_fix:"不改",out_of_scope:"范围外",withdrawn:"已撤销",open:"没结论"};
function lvComments(rounds,me){
  const out=[];
  (rounds||[]).forEach(r=>(r.findings||[]).forEach(f=>{
    const human=r.by_kind==="human";
    out.push({id:f.id,t:f.text,who:human?(lvIsMe(r.by,me)?"你":lvWho(r.by,me)):`复审（换模型 · ${r.by||"—"}）`,c:LV_CONCL[f.conclusion]||"没结论",commit:lvShort(f.fix_commit),why:f.detail||"",lead:f.lead||null,round:r.n,human});
  }));
  return out;
}

/* 门：服务端放行状态 release_state（task/release-state.ts，第 17 版 R3 / X1）→ 原型 gate()（k / why / r / m）。
   结论（k、why）只读服务端那一份；这里只把门的缺项摆成可点的明细，不在客户端另算结论。
   没有 release_state 的旧数据（老服务端）一律当「还没到合入」，不再按门的字段另算。 */
function lvGate(v,checks,comments,me){
  const g=v.gate||{}, att=v.attention||[], rs=v.release_state||null;
  const mc=g.merge_check||null, mx=mc?{merge:{state:mc.state,branch:mc.target_branch,files:mc.files||[],at:lvShort(mc.target_sha)}}:{};
  if(!rs)return {k:"none"};
  const base={rs,...mx};
  if(rs.k==="merged")return att.some(a=>a.kind==="gate_bypass")?{k:"bypass",...base}:{k:"merged",...base};
  if(rs.k==="none")return {k:"none",unjudged:false,...base};
  if(rs.k==="ok")return {k:"green",dev:rs.dev,...base};
  if(rs.k==="rejected")return {k:"red",why:rs.main,r:"yours",rejected:true,m:[{k:"yours",lab:"你整单打回了",text:rs.sub}],...base};
  if(rs.k==="back")return {k:"red",why:rs.sub,r:"yours",m:[{k:"yours",lab:"你打回的那处",text:rs.sub}],...base};
  const b=rs.blocker||{kind:"",text:rs.sub,who:"agent"};
  if(b.kind==="running"||b.kind==="stale")return {k:"re",why:b.text,...base,...(g.target_moved&&!g.new_commits?{moved:{branch:g.target_moved.branch,from:lvShort(g.target_moved.from),to:lvShort(g.target_moved.to)}}:{})};
  const name=code=>{const c=checks.find(x=>x.id===code);return c?`${c.id} ${c.kind}`:code};
  const m=[];
  (g.missing||[]).forEach(x=>{
    const n0=m.length;
    lvGateItem(x,m,name,comments,v);
    /* gix#10026：归谁只读服务端挡门项清单（release_state.blockers）；清单里没有的（旧服务端）照抄门判 */
    const bk=(rs.blockers||[]).find(y=>y.kind===x.kind&&y.ref===(x.ref??null))||(x.kind==="review_run"?(rs.blockers||[]).find(y=>y.kind==="rejudge"&&y.ref===(x.ref??null)):null);
    const who=bk?bk.who:x.who;
    for(let i=n0;i<m.length;i++)if(who)m[i].who=who;
  });
  function lvGateItem(x,m,name,comments,v){
    if(x.kind==="pipeline"){m.push({k:"fail",lab:"流水线",text:x.reason||"合入请求的流水线没通过 / 状态未知",hint:x.hint});return}
    if(x.kind==="merge"){m.push({k:x.state==="conflict"?"merge":"miss",lab:x.state==="conflict"?"和目标分支冲突":"能否干净合入",text:x.reason||"",hint:x.hint});return}
    if(x.kind==="check"){const st=LV_VST[x.state]||"miss";m.push({k:st==="fail"?"fail":"miss",lab:LV_STLAB[st]||"缺证据",text:`${name(x.ref)} · ${x.reason||""}`,ev:x.ref,id:x.ref,hint:x.hint})}
    else if(x.kind==="rule")m.push({k:"rule",lab:"规则要求",text:x.reason||"规则要求的检查项没有",go:"rmiss",hint:x.hint});
    else if(x.kind==="review_finding"){const i=comments.findIndex(c=>c.id===x.ref);const c=comments[i];
      if(c&&c.human&&c.who==="你")m.push({k:"yours",lab:"你的意见",text:`「${c.t}」`,go:"cmt-"+i});
      else m.push({k:"cmt",lab:"意见没结论",text:c?`审核意见「${c.t}」还没结论`:(x.reason||"审核意见还没结论"),go:i>=0?"cmt-"+i:"comments"})}
    else if(x.kind==="dependency")m.push({k:"dep",lab:"依赖",text:`依赖 ${x.ref} 还没合入`,dep:lvRefKey(x.ref,v.project)});
    else m.push({k:"miss",lab:x.kind==="env"?"环境异常":"缺项",text:x.reason||x.ref||"",hint:x.hint});
  }
  if(b.kind==="legacy")m.unshift({k:"miss",lab:"旧规则门判",text:g.stale_note||b.text,hint:"智能体重跑 gate_check",who:"agent"});
  if(!m.length)m.push({k:"miss",lab:"还不能合",text:b.text});
  const conflict=b.kind==="conflict"&&mc?{branch:mc.target_branch,files:mc.files||[],at:lvShort(mc.target_sha)}:null;
  return {k:"red",why:b.text,r:conflict?"conflict":b.kind==="dependency"?"dep":b.who==="human"?"human":"agent",m,...base,...(conflict?{conflict}:{}),...(g.stale===true?{legacy:true}:{})};
}

/* 过程时间线 → 原型 N 节点 */
function lvTimeline(v,comments,me,latestPlan){
  const out=[];let lastDay="";
  const tt=iso=>{const s=lvMd(iso);const day=s.slice(0,5);if(day!==lastDay){lastDay=day;return s}return s.slice(6)};
  const asks=(v.process&&v.process.asks)||[];
  (v.process&&v.process.timeline||[]).forEach(x=>{
    const t=tt(x.at);
    if(x.kind==="milestone")out.push({t,k:"stage",title:x.text,note:x.note||"",by:lvWho(x.actor,me)});
    else if(x.kind==="plan"){const cur=x.version===latestPlan;out.push({t,k:"stage",title:`方案 v${x.version} + 图解`,note:cur?"当前版":"",old:cur?null:lvExplainPath(x.explain_url),ver:x.version})}
    else if(x.kind==="ask"){const a=asks.find(y=>y.code===x.card)||{};
      out.push({t,k:"ask",title:x.mode==="proceeding"?"发问 · 先按建议做":"发问 · 停着等你",note:"",q:x.text,opts:(a.options||[]).map((o,i)=>`${"ABCDEF"[i]} ${o.label}${a.suggestion&&a.suggestion.option===o.id?"（建议）":""}`).join(" / "),card:x.card,pending:a.status==="pending"})}
    else if(x.kind==="answer")out.push({t,k:"ans",title:`${lvWho(x.by,me)}答：${x.option||x.text||""}`,note:"",quote:x.text||x.option||""});
    else if(x.kind==="review_round"){const fs=x.findings||[];const idx=fs.map(f=>comments.findIndex(c=>c.id===(f.id||f))).filter(i=>i>=0);
      const cnt={};idx.forEach(i=>{const c=comments[i].c;cnt[c]=(cnt[c]||0)+1});
      out.push({t,k:x.by_kind==="human"?"you":"review",title:`${x.by_kind==="human"?(lvIsMe(x.by,me)?"你提的意见":`${x.by||"人"}的意见`):`换模型复审（${x.by||"—"}）`} · ${idx.length||fs.length} 条${Object.keys(cnt).length?" · "+Object.entries(cnt).map(([k,n])=>`${n} 条${k}`).join("、"):""}`,note:"",cm:idx})}
    else if(x.kind==="gate")out.push({t,k:"gate",title:x.text||(x.result==="pass"?"门变绿":"门红"),note:x.head_sha?`提交 ${lvShort(x.head_sha)}`:""});
    else if(x.kind==="merge")out.push({t,k:"merge",title:x.text||`合入 !${x.mr_iid}`,note:""});
    /* 开始门（S1 / S4）与追问 / 打回（S7） */
    else if(x.kind==="intent")out.push({t,k:"stage",title:x.text||`开始档案 v${x.version}`,note:x.by?lvWho(x.by,me):"",intentV:x.version});
    else if(x.kind==="human_question")out.push({t,k:"you",title:`${lvIsMe(x.by,me)?"你":lvWho(x.by,me)}追问 ${x.question||""}`.trim(),note:"",quote:x.text||""});
    else if(x.kind==="question_reply")out.push({t,k:"ans",title:`${lvWho(x.by,me)}回复 ${x.question||""}`.trim(),note:(x.refs||[]).length?`附 ${x.refs.join("、")}`:"",quote:x.text||""});
    else if(x.kind==="reject")out.push({t,k:"you",title:`${lvIsMe(x.by,me)?"你":lvWho(x.by,me)}打回 · ${LV_REJ[x.reason]||x.reason||""}`,note:x.mr_iid?`!${x.mr_iid} 上留了备注`:"",quote:String(x.text||"").replace(/^打回（[^）]*）：/,"")});
    else out.push({t,k:"stage",title:x.text||x.kind,note:x.note||""});
  });
  return out;
}

const LV_REJ={direction:"方向不对",unclear:"看不懂",evidence:"证据不足",other:"其他"};
/* 第一层「要你判断」只取这几类偏离（新加检查项、方案改版只在第二层列，决策 11-18 第 3 条） */
const LV_JUDGE_KINDS=["intent_changed","check_removed","check_changed","check_moved","ask_unanswered","self_reported","out_of_scope","human_question"];
function lvJudgeDev(dev){return (dev||[]).filter(d=>LV_JUDGE_KINDS.includes(d.kind))}
/* 任务列表「需要对齐」：开始判断为 needs_alignment，且还有没回答的发问（决策 11-18 第 8 条） */
function lvNeedsAlign(intent,openAsk){return !!(intent&&intent.readiness==="needs_alignment"&&openAsk)}
/* 检查项相对基线：这一项的标记（新加 / 判据改过 / 挪了 / 其他字段改了） */
function lvCheckMark(diff,code){
  if(!diff)return null;
  if((diff.added||[]).includes(code))return {k:"add",label:"新加",changes:[]};
  const cs=(diff.changed||[]).filter(c=>c.code===code&&c.field!=="name");
  if(!cs.length)return null;
  const mv=cs.find(c=>c.field==="when");
  if(cs.some(c=>c.field==="criteria"||c.field==="required_level"))return {k:"chg",label:"判据改过",changes:cs};
  if(mv)return {k:"mv",label:`挪到${LV_WHEN[mv.to]||mv.to}`,changes:cs};
  return {k:"chg",label:"改过",changes:cs};
}
/* 判据 / 字段值的一句话（criteria 是 {text, tests}） */
function lvValTxt(field,v){
  if(v==null)return "—";
  if(field==="when")return LV_WHEN[v]||String(v);
  if(field==="category")return LV_CAT[v]||String(v);
  if(field==="required_level")return ({independent:"独立",sealed:"工具封存",runner:"本机 runner",self_report:"自述"})[v]||String(v);
  if(typeof v==="object")return v.text||((v.tests||[]).join("、"))||JSON.stringify(v);
  return String(v);
}
const LV_WATCH={unpushed:["unpushed","⏸","做完未推送"],stuck:["stuck","⌛","卡住"],maybe_stale:["stale","⚠","可能过期"],gate_bypass:["bypass","⤳","绕过合入门"]};

/* 任务：task_get → 原型 t（o：{me, mainProject, evidence, explain, now}） */
function lvTask(v,o){
  o=o||{};const me=o.me||"me", now=o.now??Date.now();
  const key=lvKey(v.project,v.issue_iid??v.code);
  const merged=v.status==="merged"||v.status==="done";
  const evs=o.evidence||[];
  const checks=[...((v.checks&&v.checks.rule)||[]),...((v.checks&&v.checks.agent)||[])].map(c=>lvCheck(c,evs,merged));
  const comments=lvComments(v.process&&v.process.review_rounds,me);
  const g=lvGate(v,checks,comments,me);
  const plan=v.plan, ex=o.explain||null, xc=lvExplainCheck((v.gate&&v.gate.explain_check)||(plan&&plan.explain_lint));
  const sum=(v.process&&v.process.summary)||{};
  const base=lvBase(v.issue&&v.issue.url);
  const mr=v.mr||null, forge=v.forge||"gitlab";
  const ruleChecks=checks.filter(c=>c.src==="rule");
  const ruleMiss=((v.gate&&v.gate.missing)||[]).filter(x=>x.kind==="rule").map(x=>({cat:x.reason||"规则要求的检查项",after:ruleChecks.length?ruleChecks[ruleChecks.length-1].id:null}));
  const watchA=(v.attention||[]).find(a=>LV_WATCH[a.kind]);
  const cost=lvCost(sum.cost);
  const deps=((v.archive&&v.archive.dependencies)||[]).map(d=>({key:lvRefKey(d.ref||d.code,v.project),ref:d.ref||d.code,title:d.title,merged:!!d.merged}));
  const leads=(v.archive&&v.archive.leads)||[];
  const otherIssues=((v.archive&&v.archive.issues)||[]).filter(i=>i.role!=="main").map(i=>"#"+i.issue_iid);
  const segs=(v.process&&v.process.segments)||[];
  const t={
    key,repo:v.project,num:v.issue_iid??v.code,code:v.code,ref:o.mainProject&&v.project!==o.mainProject?v.ref:v.code,
    type:v.kind==="defect"?"bug":"req",title:(v.issue&&v.issue.fetched&&v.issue.title)||v.title,
    mr:mr?lvMrMark(mr.iid,forge):null,mrIid:mr?mr.iid:null,commit:lvShort((v.gate&&v.gate.head_sha)||(mr&&mr.head_sha))||null,
    now:(v.now&&v.now.text)||((v.process&&v.process.timeline||[]).slice(-1)[0]||{}).text||"—",ago:lvAgo((v.now&&v.now.at)||((v.process&&v.process.timeline||[]).slice(-1)[0]||{}).at,now),
    cost,costPartial:!!(sum.cost&&sum.cost.partial),dur:lvDur(sum.duration_ms),tok:lvTokens(sum.cost),asked:sum.asks||0,headline:sum.headline||null,
    sessions:((v.process&&v.process.sessions)||[]).map(x=>({id:x.session_id,model:x.model||x.executor||"—",dur:lvDur(x.duration_ms),cost:x.cost_cny??null,path:x.transcript_path||null,summary:lvPlain(x.summary),at:lvMd(x.started_at)})),
    slices:sum.slices||null,costSplit:sum.cost_split||null,
    /* D3 档案：关键决策（各段汇报的 decisions）、废弃方案（最新方案的 rejected）、历史版本（plan_history） */
    decisions:segs.flatMap(sg=>((sg.report&&sg.report.decisions)||[]).map(d=>({n:sg.n,text:lvPlain(d)}))),
    rejected:((plan&&plan.rejected)||[]).map(r=>({option:lvPlain(r.option),why:lvPlain(r.why)})),
    planHist:(v.plan_history||[]).map(h=>({ver:h.version,summary:lvPlain(h.summary),at:lvMd(h.created_at),file:lvExplainPath(h.explain_url),url:h.explain_url||null,current:!!plan&&h.version===plan.version})),
    qa:((v.process&&v.process.asks)||[]).map(a=>({code:a.code,q:a.question,mode:a.mode,status:a.status,at:lvMd(a.asked_at),ans:a.answer?{label:a.answer.option_label||null,quote:a.answer.quote||a.answer.text||null,by:lvWho(a.answer.by,me),at:lvMd(a.answer.at)}:null})),
    rounds:sum.review_rounds?`审核 ${sum.review_rounds} 轮`:"没有审核",
    rel:v.release?v.release.version:null,relTxt:"不进版本",
    x:plan?{size:(xc&&xc.size)||(ex&&ex.size)||null,version:"v"+plan.version,
      audit:xc?xc.passed:null,auditWhy:xc?xc.why:[],advice:xc?xc.advice:[],summary:v.conclusion||plan.summary||"",file:lvExplainPath(plan.explain_url),url:plan.explain_url,noExplain:plan.no_explain||null}:null,
    agentAttn:(ex&&ex.attention)||[],scope:(plan&&plan.impact_paths)||[],
    checks,ruleMiss,
    files:v.changes&&v.changes.fetched&&(v.changes.files||[]).length?v.changes.files.map(f=>[f.path,f.additions??null,f.deletions??null,f.new_file?"新":null,f.in_scope]):null,
    comments,tl:lvTimeline(v,comments,me,plan&&plan.version),
    src:leads.length?`线索 ${leads.map(l=>l.code||l).join("、")}`:`${forge==="local"?"本地 issue":forge==="github"?"GitHub issue":"GitLab issue"} ${v.ref}`,links:otherIssues.join("、")||"—",
    deps:deps.map(d=>d.key),depsInfo:deps,depBy:[],
    merged:merged?{at:lvMd(mr&&mr.merged_at),by:"—",commit:lvShort(mr&&mr.merge_commit_sha,8)||null,target:(v.gate&&v.gate.merge_check&&v.gate.merge_check.target_branch)||null}:null,done:v.status==="done",
    shelf:v.status==="shelved",dropped:v.status==="dropped",
    watch:watchA&&!merged?{k:LV_WATCH[watchA.kind][0],ic:LV_WATCH[watchA.kind][1],t:LV_WATCH[watchA.kind][2],d:watchA.text||(watchA.detail&&watchA.detail.text)||""}:null,
    unpushed:(v.attention||[]).some(a=>a.kind==="unpushed"),
    model:(sum.cost&&(sum.cost.models||[]).length?sum.cost.models.join("、"):null)||(segs.length?lvWho(segs[segs.length-1].actor,me):"—"),
    rules:((v.checks&&v.checks.rules_hit)||[]).flatMap(r=>r.paths||[]),noRule:!!(v.checks&&v.checks.none_required),
    gateAt:v.gate&&v.gate.at,glFail:v.gate&&v.gate.gitlab&&v.gate.gitlab.ok===false?([v.gate.gitlab.status&&v.gate.gitlab.status.error,v.gate.gitlab.note&&v.gate.gitlab.note.error].filter(Boolean).join("；")||"写入失败"):null,pageUrl:v.page_url,issueUrl:v.issue&&v.issue.url,base,
    /* 合入请求页：登记时给了地址用它的，没有就按托管端从项目根地址拼；diffUrl 是这个合入请求的改动页 */
    mrUrl:mr&&mr.web_url?mr.web_url:lvMrUrl(base,forge,mr&&mr.iid),diffUrl:mr?lvDiffUrl(base,forge,mr.iid):null,forge,
    nextCmd:v.next&&(v.next.claim_command||v.next.command)||null,
    /* 开始门（S1 / S2 / S4 / S6）与追问 / 打回（S7）：服务端算好的，前端只渲染 */
    intent:v.intent||null,intentH:v.intent_history||[],checksDiff:v.checks_diff||null,dev:v.deviations||[],
    fb:{questions:(v.feedback&&v.feedback.questions)||[],rejects:(v.feedback&&v.feedback.rejects)||[]},
    planVer:plan?plan.version:null,
    state:v.state,status:v.status,
    /* gix#10011：智能体自建（服务端 self_made；ack 为空 = 人还没看过，进「等你」） */
    selfMade:v.self_made||null,
    _g:g,_v:v};
  return t;
}

/* 发问卡 → 原型 S.asks 一条 */
function lvAsk(c,taskKey,now){
  const a=c.ask||{}, sug=a.suggestion||null, opts=a.options||[];
  const ri=sug?opts.findIndex(o=>o.id===sug.option):-1;
  return {id:c.code,task:taskKey,mode:c.mode==="proceeding"?"go":"stop",waited:c.waited_minutes??lvMins(c.created_at,now),q:a.question||c.title,
    bg:a.context||"",why:a.why_human||"",opts:opts.map((x,i)=>({t:x.label,oid:x.id,after:i===ri&&sug.reason?`建议理由：${sug.reason}`:"",rec:i===ri?1:0,effect:x.effect||"",cost:x.change_cost||""})),
    recIdx:ri>=0?ri:0,hasRec:ri>=0,ph:opts.length?"可选":"写下你的回答",explain:lvExplainPath(c.explain_url),explainUrl:c.explain_url||null,beforeMr:!!a.before_mr,rev:a.reversible||null};
}

function lvMustTxt(m){return (m||[]).map(x=>x.category==="regression"&&x.scenario?`↺${x.scenario}`:(x.label||LV_CAT[x.category]||x.category)).join(" · ")||"无"}
function lvRuleTxt(r){if(!r)return "";return `${(r.paths||[]).join(" ")} → 必须有 ${lvMustTxt(r.must_have)}${r.run_when?" · "+(LV_WHEN[r.run_when]||r.run_when):""}`}

/* 出处 ref 拆成可点的几段（立项卡证据下钻）：线索 L-n、卡 K-n、代码 path:行 / path:起-止；其余文字留在原文里。
   例：「L-28；lead/index.ts:32」→ [{k:"lead",code:"L-28"},{k:"code",path:"lead/index.ts",a:32,b:32}] */
function lvRefTokens(ref){
  const out=[], seen=new Set(), re=/\b([LK])-(\d+)\b|((?:[A-Za-z0-9_@.+-]+\/)*[A-Za-z0-9_@+-][A-Za-z0-9_@.+-]*\.[A-Za-z0-9]+):(\d+)(?:\s*[-–]\s*(\d+))?/g;
  let m; const s=String(ref||"");
  while((m=re.exec(s))){
    let t;
    if(m[1])t={k:m[1]==="L"?"lead":"card",code:`${m[1]}-${m[2]}`};
    else{const a=+m[4],b=m[5]?+m[5]:a;if(m[3].includes(".."))continue;t={k:"code",path:m[3],a,b:Math.max(a,b)}}
    const key=t.k==="code"?`${t.path}:${t.a}-${t.b}`:t.code; if(seen.has(key))continue; seen.add(key); out.push(t);
  }
  return out;
}
/* 长路径只留最后两段：packages/core/src/modules/lead/index.ts → lead/index.ts */
function lvShortPath(p){const a=String(p||"").split("/").filter(Boolean);return a.length>2?a.slice(-2).join("/"):a.join("/")}

/* 立项 / 审批 / 绕过卡 → 原型 S.pol 一条 */
function lvPolicy(c,me){
  const p=c.payload||{}, base={id:c.code,code:c.code,waited:c.waited_minutes||0,_c:c};
  if(c.type==="intake"){const d=p.draft||{};
    const ib=c.intake||null;
    return Object.assign(base,{kind:"intake",authorize:ib&&ib.authorize||null,intent:ib&&ib.intent||p.intent||null,lead:(d.lead_codes||[]).join("、")||"—",leads:p.leads||[],title:d.title||c.title,type:d.kind==="defect"?"bug":"req",one:d.summary||p.summary||c.title,draft:d,scope:d.scope||p.scope||{},priority:d.priority||p.priority||null,deps:d.depends_on||[],issueMode:(p.issue&&p.issue.mode)||"create",split:p.split_out||[],dups:p.duplicates||[],explain:lvExplainPath(c.explain_url),explainUrl:c.explain_url||null})}
  if(c.type==="bypass"){const q=(c.questions||[])[0]||null;
    return Object.assign(base,{kind:"bypass",title:c.title,waitedTxt:`已等 ${c.waited_minutes||0} 分钟`,one:c.reason_text||"门没有记录就合入了",q,mr:p.mr_iid||null,paths:p.paths||[],who:p.merged_by||"—",at:lvMd(p.merged_at),commit:lvShort(p.head_sha)})}
  const waiver=!!p.waiver_id;
  const at=p.attribution||null;
  return Object.assign(base,{kind:waiver?"waiver":"rule",title:c.title.replace(/^审批 · /,""),one:waiver?`只作用于 ${p.release||"本版"} 发版`:(p.change?lvRuleTxt(p.change):c.title),
    before:waiver?`${p.task||""} ${p.check||"整个任务"} 发版时要求的检查`:(p.before?lvRuleTxt(p.before):`${((p.change&&p.change.paths)||[]).join(" ")} 还没有规则`),
    after:waiver?`${p.release||""} 发版豁免：${p.task||""} ${p.check||""} 不补`:(p.change?lvRuleTxt(p.change):"—"),
    attr:at?at.category_label:null,why:at?at.note:(c.reason_text||p.reason||"—"),
    chain:at&&Array.isArray(at.chain)?at.chain.map(x=>[LV_CHAIN[x.kind]||x.kind,x.text||"",x.kind==="stop"?1:0,x.kind==="line"?`${x.file}:${x.line}`:null]):null,
    impact:waiver?"只作用于这次发版，不改规则、不影响合入门。":"批准后规则立即生效，之后的判定按新规则算；驳回则保持原样。",
    who:lvWho(p.proposed_by,me),release:p.release||null});
}

/* 线索 */
function lvLead(l,o){
  o=o||{};
  let st=LV_LEADST[l.status]||"wait";
  if(st==="wait"&&o.intakeCard)st="intake";
  return {id:l.code,src:LV_SRC[l.source_type]||l.source_type,type:l.kind==="defect"?"bug":"req",q:String(l.text||"").split("\n")[0],full:l.text,
    at:lvMd(l.created_at),by:lvWho(l.recorder,o.me),st,to:l.merged_into_code?lvRefKey(l.merged_into_code,o.project):null,toRef:l.merged_into_code||null,
    why:l.withdraw_reason||null,mark:l.duplicate_of_code?`重复 ${l.duplicate_of_code}`:((l.marks||[]).map(m=>m.text||m).join("、")||null),card:o.intakeCard||null,decided:!!l.decided};
}

/* 规则、回归场景 */
function lvRule(r,project){
  return {id:r.id,repo:project,path:(r.paths||[]).join(" "),paths:r.paths||[],need:lvMustTxt(r.must_have),must:r.must_have||[],when:LV_WHEN[r.run_when]||r.run_when||"—",risk:"",
    src:r.source_kind==="human"?"手写":r.source_kind==="attribution"?"审批通过 · 来自漏网归因":"审批通过 · 智能体提",hits:r.hits_30d??null,reason:r.reason||"",history:r.history||[]};
}
function lvScenario(s,rules){
  const on=(rules||[]).filter(r=>(r.must||[]).some(m=>m.scenario===s.code));
  return {id:s.code,name:`↺${s.code} ${s.name}`,bug:s.code,plat:s.remote_scenario?"真机":s.smoke_case?"本机冒烟":"—",
    crit:s.criteria||(s.smoke_case?`冒烟用例 ${(s.smoke_case.cases||[]).join("、")} 通过`:"—"),last:s.last_run?lvMd(s.last_run.at):"—",
    on:on.length?on.map(r=>r.path).join("、"):"还没挂规则 · 只在发版时跑"};
}

/* 发版：release_status(version) → 原型 S.rel 一条 */
const LV_MXCAT=["unit","local_smoke","iphone","android","manual"];
function lvRelease(r,project){
  const tasks=(r.tasks||[]).map(t=>lvRefKey(t.code,project));
  const mx={};
  (r.tasks||[]).forEach(t=>{
    const row=LV_MXCAT.map(cat=>{const cs=(t.checks||[]).filter(c=>c.category===cat);if(!cs.length)return "na";
      if(cs.some(c=>c.waived))return "waiver";
      const bad=cs.filter(c=>c.state!=="pass");if(!bad.length)return "ok";
      if(bad.every(c=>c.run_when==="post_merge")&&!t.merged)return "post";
      const f=bad.filter(c=>c.state==="fail").length;return f?`fail${f}`:`miss${bad.length}`});
    row.push("na");
    mx[lvRefKey(t.code,project)]=row;
  });
  const ST={preparing:"准备发版",ready:"已标记可发",released:"已发"};
  return {ver:r.version,st:ST[r.status]||r.status,status:r.status,tasks,rc:r.candidate?`候选包 ${r.candidate.label||r.candidate.short} · ${lvMd(r.candidate.built_at)} 出包`:"还没有候选包",
    mx,vchk:(r.version_checks||[]).map(v=>({id:v.code,name:v.name,cat:LV_CAT[v.category]||v.category,st:LV_VST[v.state]||"miss",tier:LV_LEVEL[v.level]||null,note:v.reason||"",cmd:v.command||""})),
    waivers:(r.waivers||[]).map(w=>({id:w.card||w.id,task:lvRefKey(w.task,project),text:`${w.task||""} ${w.check||"整个任务"} 不补 · ${w.reason||""}`,st:w.state==="approved"||w.status==="approved"?"approved":w.state==="rejected"||w.status==="rejected"?"rejected":"pending"})),
    blockers:r.blockers||[],summary:r.summary||"",moved:[],marked:r.marked||null,planning:false,shipped:r.status==="released"?lvMd(r.marked&&r.marked.at):null,count:tasks.length,
    taskInfo:Object.fromEntries((r.tasks||[]).map(t=>[lvRefKey(t.code,project),t]))};
}

/* ── gix#10011 智能体自建（K-20 q1 = visible：不硬拦，标出来、人能留着或不做） ── */
/** 任务行上的标签 */
function lvSelfTag(t){
  const m=t&&t.selfMade; if(!m)return "";
  return `<span class="tg selfmade" title="${esc(`智能体建的任务（${m.via_label||"智能体建"} · ${m.by}）${m.ack?"，人已看过":"，等你看：留着或不做"}`)}">智能体自建</span>`;
}
/** 「等你」里的条目：智能体自建、人还没看过、仍在进行中的任务 */
function lvSelfItems(tasks,now){
  const n=now||Date.now();
  return (tasks||[]).filter(t=>t.selfMade&&!t.selfMade.ack&&!t.merged&&!t.done&&!t.shelf&&!t.dropped).map(t=>({
    id:"sm-"+t.key,kind:"self",grp:4,t,waited:Math.max(0,Math.round((n-Date.parse(t.selfMade.at||""))/60000))||0,lab:"智能体自建",
    one:`智能体${t.selfMade.via_label?"（"+t.selfMade.via_label+"）":""}建的任务：留着让它做，还是不做（范围外的小事应录线索、攒批立项）`,
    href:"#/waiting/sm-"+t.key,f:"intake"}));
}
