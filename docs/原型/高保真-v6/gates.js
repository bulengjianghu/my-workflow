/* GIX 高保真原型 v6 · 开始门与放行门（按《GIX 定位与方向》第 17 版）
   一份脚本：立项卡 / 已有 issue 的开始门 / 开工约定 / 回开始门 / 放行门（gix#10011 演示状态 + 其他任务按 GIXDATA）/ 等你 / 绕过核对。
   放行门所有层都从 REL + gate() 推出来；偏离只提示、不拦合入，没有「认可」。 */
(function(){
'use strict';
var $ = function(s,r){return (r||document).querySelector(s)}, $$ = function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var GD = window.GIXDATA || {T:{}, D:{}, K:{}, I:{}, RA:{}, LIST:[]};
function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;'); }
function qa(s){ return esc(s).replace(/"/g,'&quot;'); }
var Q1 = null;      // K-20 第 1 题：null / 'A' / 'B'
var QI = null;      // h5player#312 方向题
/* 回开始门的回答：gix#10011 默认已在开工核对时答过 A（放行门对照里一句话带过）；h5player#517 默认没答 */
var RAS = {'gix-10011':{v:'A', at:'11-18 10:40', hist:true}, 'h5player-517':null, 'L36-10011':null};
var A0PEND = false;   /* 记线索时发起了「并入 gix#10011」，等回开始门授权 */
var ORG = {you:'<span class="org you">你确认过的</span>', agent:'<span class="org agent">开工时智能体的理解，你没确认过</span>', ai:'<span class="org ai">智能体自己定的</span>'};

/* ---------- 立项卡 K-20 的任务图解；放行门 gix#10011 的方案图解画在同一副骨架上 ---------- */
var HOW = {
  n1:'记之前按字面 + 同义词表（智能体定的 i）找相似的线索和在做的任务，列给你选：重合 3 处或改同一块代码就列（你选的 A）',
  lk:'两人同时确认同一批线索时按批次加锁，后到的一方拿到已建的任务，只建一个（验收 C7）',
  n2:'结论单列一栏，改写时旧结论进历史，原话不动',
  n3:'并入时线索变「已并入」，接到下面「给已有任务追加范围」，任务页看得到',
  n4:'立项卡列出同主题的待立项线索，勾上一起立；一批超 6 条提醒',
  x1:'立项卡选「指向已有任务」时，线索直接并进那个任务（约定里没有这一条）',
  n5:'建任务时记下是谁建的；智能体建的标「智能体自建」进等你',
  mg:'<b>会改谁的任务：</b>被并进去的那个在做任务，范围多出这批线索<br><b>对方什么时候知道：</b>领着它的智能体下次同步时才看到（没有即时通知，通知在 L-36 里还没做）<br><b>怎么移出：</b>线索页「移出任务」，范围随之退回'};
function diagram(mode){
  var A = mode==='a', DEV = (mode==='c'), C = !A;
  function n(cls, txt, opt){ opt=opt||{};
    var h='<div class="nd '+cls+'"'+(opt.node?' data-node="'+opt.node+'"':'')+(opt.attr?' '+opt.attr:'')+'>';
    if(opt.badge) h+='<span class="badge'+(opt.badge==='i'?' i':opt.badge==='✓'?' okb':'')+'">'+opt.badge+'</span>';
    h+=txt; if(opt.lid) h+='<span class="lid">'+opt.lid+'</span>';
    if(C && opt.node && HOW[opt.node]) h+='<span class="how">'+HOW[opt.node]+(opt.node==='n1' && RAS['gix-10011'] && RAS['gix-10011'].v==='B' ? '；另外按你回开始门授权的 B：旧 46 条也补扫，出疑似重复卡（C8）' : '')+'</span>';
    return h+'</div>'; }
  var fx = A ? 'fix' : 'done', ck = A ? '' : '✓ ';
  var ar = '<span class="ar">→</span>';
  var one;
  if(A && !Q1) one = n('ask', '<span class="no">①</span>记前查重 · 提示多松 → 第 1 题', {node:'n1', lid:'L-32', badge:'?', attr:'data-jumpq="1" role="button" tabindex="0"'});
  else one = n(fx, ck+'<span class="no">①</span>记前查重'+(A ? '<span class="cond">'+(Q1==='A' ? '宁可多提示' : '宁可少打扰')+'</span>' : ''), {node:'n1', lid:'L-32', badge: C && devOf('info') ? 'i' : ''});
  var h = '<div class="flow">';
  h += '<div class="lane"><div class="ln">记线索</div><div class="row">'+ n('', '冒出想法')+ar+ one +ar+
    '<div class="stack">'+ n(fx, '<span class="cond">同一件事 →</span>'+ck+'<span class="no">②</span>改写结论', {node:'n2', lid:'L-32'}) + n(fx, '<span class="cond">已有任务在做 →</span>'+ck+'<span class="no">③</span>并入在做的任务', {node:'n3', lid:'L-28'}) +'</div></div></div>';
  var c7 = C ? resOf('C7') : '', lock = C ? ar + n(c7==='fail' ? 'bad' : c7==='pass' ? 'done' : '', (c7==='pass' ? '✓ ' : c7==='fail' ? '✗ ' : '')+'同一批同时立项 → 按批次加锁<span class="cond">验收 C7：'+(c7==='pass' ? REL.head+' 通过' : c7==='fail' ? REL.head+' 没过' : c7==='run' ? '这一版运行中' : '这一版没有结果')+'</span>', {node:'lk'}) : '';
  var branch = C ? ar + '<div class="stack">'+ n('done', '<span class="cond">选「新建任务」→</span>✓ 建新任务（约定内）') +
      (DEV ? n('extra', '<span class="cond">选「指向已有任务」→</span>接到下面「给已有任务追加范围」<span class="cond">和约定不一样：约定是不改立项流程</span>', {node:'x1', badge:xBadge()}) : n('', '<span class="cond">没有「指向已有任务」这条支路</span>立项卡只能新建')) +'</div>' : '<span style="flex:1.3"></span>';
  h += '<div class="lane"><div class="ln">立项</div><div class="row">'+ n(fx, ck+'<span class="no">④</span>攒批立项', {node:'n4', lid:'L-33'})+lock+ar+ n('', '你确认立项')+branch+'</div></div>';
  if(C) h += '<div class="lane"><div class="ln">追加范围</div><div class="row">'+ n('', '<span class="cond">从这里进来：</span>③ 记线索时并入（约定内）'+(DEV ? '<br>立项卡指向已有任务（和约定不一样）' : '')) + ar +
      n(DEV ? 'extra' : 'done', (DEV ? '' : '✓ ')+'给已有任务追加范围', {node:'mg'}) + '</div></div>';
  h += '<div class="lane"><div class="ln">建任务</div><div class="row">'+ n('', '智能体自建任务')+ar+ n(fx, ck+'<span class="no">⑤</span>先开工、进等你', {node:'n5', lid:'L-33'})+ar+n('', '你留着或叫停')+'</div></div>';
  return h+'</div>';
}

/* ---------- 抽屉内容 ---------- */
function LEAD(id, cur, curDate, raw, rawDate, extra, hist){
  return '<div class="blk cur"><div class="bl">当前结论 · '+curDate+'</div>'+cur+'</div>'+
    '<div class="blk"><div class="bl">原话 · '+rawDate+'（保留，不改）</div>'+raw+'</div>'+
    (extra?'<div class="blk"><div class="bl">补充原话</div>'+extra+'</div>':'')+
    (hist?'<div class="blk"><div class="bl">历史结论</div>'+hist+'</div>':'')+
    '<div class="muted small">去 <span class="link">线索页 '+id+' ›</span></div>';
}
function CODE(file, commit, lines, note){
  var h = '<div class="muted small">主干 '+commit+' · '+file+'</div><pre class="code">';
  lines.forEach(function(l){ h += '<span class="'+(l[0]?'h':'')+'">'+esc(l[1])+'</span>'; });
  return h + '</pre>' + (note?'<div class="small">'+note+'</div>':'') + '<div class="muted small" style="margin-top:6px">示意代码（原型）</div>';
}
function DIFF(file, commit, lines, note){
  var h = '<div class="muted small">'+file+' · 提交 '+commit+'</div><pre class="code">';
  lines.forEach(function(l){ h += '<span class="'+l[0]+'">'+esc(l[1])+'</span>'; });
  return h + '</pre>' + (note?'<div class="small">'+note+'</div>':'') + '<div class="muted small">示意代码（原型）</div>';
}
function REPORT(name, lines, nover){ return '<div class="muted small">'+name+(nover ? '' : ' · 验的是 @@VER@@')+'</div><pre class="code">'+lines.map(function(l){return '<span>'+esc(l)+'</span>'}).join('')+'</pre>'; }
var SRC = {
  'L-32': {t:'线索 L-32', s:'原话 + 当前结论', h: LEAD('L-32','线索可以随手记，不分讨论过没有；记之前先看有没有重复、有没有任务在跟进','11-18 讨论','讨论过的才记成线索，没讨论的先放着','11-16','有新结论就改写那条的结论，原话别动，不然两条打架','<s>11-16 只记讨论过的</s> → 11-18 随手记')},
  'L-33': {t:'线索 L-33', s:'原话 + 当前结论', h: LEAD('L-33','小事攒成一批再立项；智能体自建的任务不拦，建完就开工、进「等你」，人随时可以叫停','11-18','智能体做着做着自己建任务马上领走，任务越来越碎，每个都有固定开销','11-15')},
  'L-28': {t:'线索 L-28', s:'原话 + 当前结论', h: LEAD('L-28','并入要真并：线索变已并入，任务页看得到追加的范围','11-16 讨论','想把线索并进在做的任务，GIX 说成功了，但什么都没变，只能手工改库','11-14')},
  'L-36': {t:'线索 L-36', s:'待立项 · 原话 + 当前结论', h: LEAD('L-36','并入后要通知领了这个任务的智能体','11-17','并进去以后智能体还在按老范围做','11-17',null,'<s>11-17 并入后在任务页标红</s> → 11-17 通知智能体')},
  'L-24': {t:'线索 L-24', s:'原话 + 当前结论', h: LEAD('L-24','中文路径要原样取，审阅页不能误报范围外','11-17','改了 docs/决策.md，审阅页说我改到了方案没提的地方','11-17')},
  'L-35': {t:'线索 L-35', s:'原话 + 当前结论', h: LEAD('L-35','埋点和看板统一从「点击播放」算首帧','11-15','看板的首帧比埋点报的慢 0.3 秒，老板问了三次到底哪个对','11-14')},
  'code-ff': {t:'代码 · stats/firstframe.ts', s:'命中第 21 行', h: CODE('src/stats/firstframe.ts','8a17e40',[[0,'20  onFirstPacket(t) {'],[1,'21    this.start = t; // 首帧从拿到第一个数据包算'],[0,'22  }']], '看板那边从点击播放算，两边差约 0.3 秒。')},
  'L-27': {t:'线索 L-27', s:'原话 + 当前结论', h: LEAD('L-27','断线时 ping 要如实报不通','11-17','网断了 ping 还说连通成功，结论正好反了','11-17')},
  'you': {t:'你说的', s:'K-20 讨论 · 11-18 09:40', h:'<div class="blk cur"><div class="bl">原话</div>线索随手记就行，别分讨论没讨论；记之前查一下有没有重复的、有没有已经在做的。</div><div class="muted small">会话 sess-demo · 智能体 codex 记录</div>'},
  'k20q1': {t:'立项卡 K-20 · 第 1 题', s:'你的回答 · 11-18 09:55', h:'<div class="blk cur"><div class="bl">你选了</div>A 宁可多提示：字面重合 3 处以上，或改同一块代码，就列出来</div><div class="blk"><div class="bl">题目</div>记线索时查重提示要多松：宁可多提示，还是宁可少打扰？</div><div class="muted small">来历：你确认过的（立项时）</div>'},
  'ra10011': {t:'回开始门 · 范围要变', s:'gix#10011 · 旧线索要不要也查一遍重', fn:function(){ var s = RAS['gix-10011'], R = GD.RA['gix-10011']; return '<div class="blk cur"><div class="bl">'+(s ? '你选了 '+s.v+' · '+s.at : '还没答')+'</div>'+(s ? R.opts[s.v].name+'：'+R.opts[s.v].after : '没答之前按原约定做')+'</div><div class="blk"><div class="bl">改前</div>'+R.before+'</div><div class="muted small">来历：回开始门 · '+R.caseText+'</div><div style="margin-top:8px"><a class="link" href="#r@gix-10011">看这道题 ›</a></div>'; }},
  'code-lead': {t:'代码 · lead/index.ts', s:'命中第 88 行', h: CODE('packages/core/src/modules/lead/index.ts','7f7c588',[[0,'86  export async function leadRecord(input) {'],[0,'87    const lead = normalize(input);'],[1,'88    return db.insert(leads, lead); // 直接写，不查重'],[0,'89  }']], '记线索直接写库，前面没有任何查重。')},
  'code-git': {t:'代码 · git-local-cli.ts', s:'命中第 72 行', h: CODE('packages/server/src/adapters/git-local-cli.ts','7f7c588',[[0,'70  async changedFiles(base, head) {'],[0,'71    const out = await run("git", ['],[1,'72      "diff", "--name-only", `${base}...${head}`]);'],[0,'73    return out.split("\\n").filter(Boolean);']], '没关掉路径转义，中文路径会变成带引号的八进制编码。')},
  'vague': {t:'待补到行', s:'不算进立项认可', h:'<div class="blk cur"><div class="bl">待补到行</div>立项卡写的是「core/src/modules/…」，只到目录，点开也找不到是哪几行。</div><div class="small">智能体开工时补到文件和行号，例如 <code>core/src/modules/system/index.ts:14</code>，在开工约定里列出。这条讲的是现状，不在你立项认可的范围里。</div>'},
  'code-merge': {t:'代码 · lead/merge.ts', s:'命中第 41 行', h: CODE('packages/core/src/modules/lead/merge.ts','7f7c588',[[0,'40  await db.update(leads).set({'],[1,'41    status: "merged", taskId });'],[0,'42  // 没有往任务范围里追加']], '线索状态其实改了，只是任务范围没变。')},
  'code-intake': {t:'代码 · intake/service.ts', s:'命中第 120 行', h: CODE('packages/core/src/modules/intake/service.ts','7f7c588',[[0,'118  async confirm(card) {'],[1,'120    const task = await openTask(card); // 没加锁'],[0,'121  }']])},
  'code-task': {t:'代码 · task/open.ts', s:'命中第 33 行', h: CODE('packages/core/src/modules/task/open.ts','7f7c588',[[1,'33    createdBy: ctx.actor,']])},
  'i-issue': {t:'issue 原文 · h5player#312', s:'GitLab · 产品 11-17', h:'<div class="blk cur"><div class="bl">原文</div>直播时 iPhone 切到别的 App，大概 20 秒再切回来，画面停在切走那一刻不动，声音也没有，要手动刷新。Android 没这个问题。</div><div class="muted small">没写怎么算修好、回来以后应该播哪里。</div>'},
  'i-code': {t:'代码 · fhls/foreground.ts', s:'命中第 31 行', h: CODE('src/fhls/foreground.ts','b7c0e12',[[0,'29  onVisible() {'],[0,'30    if (this.isLive) {'],[1,'31      if (this.state === "playing") return; // 只看状态，不看画面动没动'],[0,'32      this.resume();']], '直播回前台时状态还是「在播」，所以什么都不做；其实画面已经停了。')},
  'anchor-out2': {t:'开工约定新旧', s:'不做 · 第 2 条', fn: function(){ return cmpHTML(); }, row:'out2'},
  'anchor-ai': {t:'开工约定新旧', s:'智能体定的 · 查重做法', fn: function(){ return cmpHTML(); }, row:'ai'},
  'diff-intakelock': {t:'改动 · 立项按批次加锁', s:'提交 3c1d9e4 · 审核「同时立项建出两个任务」', h: DIFF('packages/core/src/modules/intake/service.ts','3c1d9e4',[['ctx','async confirm(card) {'],['add','  return withLock("intake:" + batchKey(card.leads), async () => {'],['add','    const hit = await findTaskByBatch(card.leads); if (hit) return hit;'],['ctx','    return openTask(card);'],['add','  });']], '配套测试：test/intake-concurrency.test.ts')},
  'irrev': {t:'整批回退要做什么', s:'影响谁', h:'<div class="blk cur"><div class="bl">这次并入（单条）</div>线索页点「移出任务」即可，随时，不影响别的。</div><div class="blk cur"><div class="bl">数据库：线索表、任务表各加 1 列</div>回退合入请求撤不掉表结构，要写迁移删列；合入后新写的结论会丢。</div><div class="blk cur"><div class="bl">技能：三份说明推给所有智能体</div>回退要重新分发技能，所有在跑的智能体要重连才生效。</div>'},
  'conflict': {t:'和主干的冲突', s:'codex 在处理', h:'<div class="blk cur"><div class="bl">冲突 1 处</div>packages/core/src/modules/lead/index.ts 第 80–96 行，主干上 gix#10012 也改了这里。</div><div class="small">codex 11-18 15:31 收到通知，正在同步主干；同步后重跑检查。你现在不用做什么。</div>'},
  'diff-lead': {t:'改动 · lead/index.ts', s:'+332 −27', h: DIFF('packages/core/src/modules/lead/index.ts','52e535c',[['ctx','export async function leadRecord(input) {'],['del','  return db.insert(leads, lead);'],['add','  const similar = await findSimilar(lead, { overlap: 3, sameCode: true });'],['add','  if (similar.length) return { similar, lead };'],['add','  return db.insert(leads, lead);'],['ctx','}']])},
  'diff-syn': {t:'改动 · 同义词表改成项目可配', s:'智能体自己定的 · +31 −6', h: DIFF('packages/core/src/modules/lead/similar.ts','58dbb08',[['del','const SYNONYMS = [["并入","合并"],["立项","建任务"], /* 共 12 组 */];'],['add','const SYNONYMS = project.config.synonyms ?? DEFAULT_SYNONYMS; // 默认 12 组'],['ctx','export function findSimilar(lead, opt) {'],['ctx','  const words = expand(tokens(lead.raw), SYNONYMS);']])},
  'diff-lock': {t:'改动 · 并入加锁', s:'提交 ba6d830 · 审核「同一条线索并两次」', h: DIFF('packages/core/src/modules/lead/merge.ts','ba6d830',[['ctx','export async function mergeLead(id, taskId) {'],['add','  return withLock("lead:"+id, async () => {'],['ctx','    await db.update(leads).set({ status: "merged", taskId });'],['add','  });']], '配套测试：test/lead-merge-concurrency.test.ts（同提交）')},
  'diff-lockorder': {t:'改动 · 加锁先后', s:'提交 9fa312a · 审核「可能卡死」', h: DIFF('packages/core/src/modules/lock/order.ts','9fa312a',[['add','// 统一先后：立项卡 → 线索 → 任务'],['add','export const LOCK_ORDER = ["card", "lead", "task"];'],['del','await lock(task); await lock(lead);'],['add','await lockAll(LOCK_ORDER, { card, lead, task });']])},
  'diff-intake1': {t:'改动 · intake/candidates.ts', s:'+97 −15', h: DIFF('packages/core/src/modules/intake/candidates.ts','52e535c',[['add','export function sameTopic(draft, leads) {'],['add','  return leads.filter(l => overlap(l, draft) && l.status === "pending");'],['add','}']])},
  'diff-intake': {t:'改动 · 指向已有任务时也并入', s:'和约定不一样 · +70 −12', h: DIFF('packages/core/src/modules/intake/service.ts','58dbb08',[['ctx','async confirm(card) {'],['add','  if (card.issue.mode === "existing")'],['add','    return mergeLeadsInto(card.issue.iid, card.leads);'],['ctx','  const task = await openTask(card);']])},
  'diff-task': {t:'改动 · task/', s:'+123 −23', h: DIFF('packages/core/src/modules/task/open.ts','52e535c',[['add','  createdBy: ctx.actor, selfMade: ctx.actor.kind === "agent",']])},
  'diff-ui': {t:'改动 · 界面', s:'+51 −5', h: DIFF('packages/web/src/inbox/self-made.js','58dbb08',[['add','if (task.selfMade) badge("智能体自建");']])},
  'diff-skill': {t:'改动 · 技能说明', s:'难撤回 · +44 −14', h: DIFF('skills/gix-claim/SKILL.md','58dbb08',[['del','范围外的问题只记线索，不要自建任务。'],['add','范围外的小问题可以建任务，建完就开工；会标「智能体自建」进人的「等你」，人可叫停。']])},
  'diff-db': {t:'改动 · 迁移 1010', s:'难撤回 · 加 2 列', h: DIFF('migrations/1010_lead_conclusion.sql','52e535c',[['add','ALTER TABLE leads ADD COLUMN conclusion text;'],['add','ALTER TABLE tasks ADD COLUMN created_by text;']])},
  'diff-doc': {t:'改动 · 文档', s:'+18 −1', h: DIFF('docs/决策.md','58dbb08',[['add','## 查重提示宁可多提示（K-20 第 1 题 A）'],['add','## 自建任务先开工，人在「等你」里可叫停（L-33）']])},
  'diff-test': {t:'改动 · 测试', s:'11 文件 +736 −2', h: DIFF('packages/core/test/intake-concurrency.test.ts','52e535c',[['add','it("两边同时确认同一批线索只建一个任务", async () => { … });']])},
  'diff-minor1': {t:'改动 · 结论为空', s:'提交 52e535c', h: DIFF('packages/web/src/lead/view.js','52e535c',[['del','title = lead.conclusion.trim();'],['add','title = (lead.conclusion || lead.raw).trim();']])},
  'diff-minor2': {t:'改动 · 并入提示文案', s:'提交 58dbb08', h: DIFF('packages/web/src/lead/merge.js','58dbb08',[['del','toast("lead_merge ok")'],['add','toast("已并入 " + task.ref)']])},
  'report-review': {t:'原始审核报告', s:'换模型审核 · 5 轮 · 22 条', h: REPORT('换模型审核记录（执行端 codex，审核 Claude Code 只读）',['第 1 轮 · 7 条 · 修于 ba6d830、3c1d9e4','第 2 轮 · 6 条 · 修于 9fa312a','第 3 轮 · 5 条 · 修于 52e535c','第 4、5 轮 · 4 条 · 修于 58dbb08；自建 gix#10014；记 L-42','22 条都有结论'], true)},
  'diff-touch': {t:'差异 · 这处在最新一版又改过', s:'上一版 52ef697 → 这一版 7a1c2e0', h: DIFF('packages/core/src/modules/intake/service.ts','52ef697 → 7a1c2e0',[['ctx','if (card.issue.mode === "existing") {'],['add','  if (!card.leads.length) return { merged: 0 };'],['ctx','  return mergeLeadsInto(card.issue.iid, card.leads);'],['ctx','}']], '对你可见的影响不变：选已有任务时照样并入；只是线索列表为空时不再空跑一次。只是提示，不用你做什么。')},
  'diff-c7reg': {t:'改动 · 引起并发立项回归', s:'提交 7a1c2e0 · intake/service.ts', h: DIFF('packages/core/src/modules/intake/service.ts','52ef697 → 7a1c2e0',[['ctx','async confirm(card) {'],['add','  if (card.issue.mode === "existing") {'],['add','    if (!card.leads.length) return { merged: 0 };'],['add','    return mergeLeadsInto(card.issue.iid, card.leads);'],['add','  }'],['add','  const hit = await findTaskByBatch(card.leads); if (hit) return hit;'],['ctx','  return withLock("intake:" + batchKey(card.leads), async () => {'],['del','    const hit = await findTaskByBatch(card.leads); if (hit) return hit;'],['ctx','    return openTask(card);'],['ctx','  });']], '第 118 行：「先查同一批有没有建过任务」挪到了加锁之前，两边同时确认时都查不到，各建一个。')},
  'diff-c7fix': {t:'改动 · 改回加锁顺序', s:'提交 9c4e1b2 · intake/service.ts', h: DIFF('packages/core/src/modules/intake/service.ts','7a1c2e0 → 9c4e1b2',[['del','  const hit = await findTaskByBatch(card.leads); if (hit) return hit;'],['ctx','  return withLock("intake:" + batchKey(card.leads), async () => {'],['add','    const hit = await findTaskByBatch(card.leads); if (hit) return hit;'],['ctx','    return openTask(card);']], '只动加锁顺序。检查跑完前不能合。')}
};

/* ---------- 立项卡（K-20、K-17、K-15、h5player#312 开始门、M 和 375 宽共用一份状态） ---------- */
var ROWS = [
  {id:'r1', no:'①', name:'记前查重', now:'记线索不查重，同一件事记了好几条', done:null, src:[['code-lead','lead/index.ts:88'],['you','你说的']]},
  {id:'r2', no:'②', name:'改写结论', now:'新说法只能另记一条，两条结论打架', done:'改结论，留原话', src:[['L-32','L-32']]},
  {id:'r3', no:'③', name:'并入任务', now:'并入报成功其实没并，只能手工改库', done:'任务页见新范围', src:[['L-28','L-28']]},
  {id:'r4', no:'④', name:'攒批立项', now:'同主题的小事拆成很多任务，每个都有固定开销', done:'同主题攒一批', src:[['L-33','L-33']]},
  {id:'r5', no:'⑤', name:'自建任务', now:'智能体建了任务就领走，你看不到', done:'先开工、进「等你」，你随时叫停', src:[['L-33','L-33']]}];
var REDO_NEW = {r3:'任务页见新范围；在做的智能体下次同步时收到通知'};   /* 重写回来的新卡相对旧卡的改动 */
var CARD = {
  a:{scope:[{id:'a1',sec:'不做',t:'不自动合并相似线索'},{id:'a2',sec:'不做',t:'不改立项流程'},{id:'a3',sec:'怎么算做到',t:'记一句和 L-28 同义的话，先列出它'},{id:'a4',sec:'怎么算做到',t:'两人同时立项，只建一个任务'}], rev:{}, dec:null, why:'', sheet:null, done:null, q:true, rows:ROWS, redo:''},
  a3:{rows:[{id:'q1', no:'埋点', name:'', now:'从拿到第一个数据包算首帧', done:'从点击播放算', src:[['code-ff','firstframe.ts:21'],['L-35','L-35']]},
             {id:'q2', no:'看板', name:'', now:'直接画埋点原值，两边差约 0.3 秒，被问过 3 次', done:'11-20 处加口径切换标注', src:[['L-35','L-35']]}],
      scope:[{id:'k1',sec:'不做',t:'不回补 11-20 之前的历史数据'},{id:'k2',sec:'怎么算做到',t:'同一次播放，埋点和看板的首帧相差不超过 50 毫秒'},{id:'k3',sec:'怎么算做到',t:'看板 11-20 处有口径切换标注'}], rev:{}, dec:null, why:'', sheet:null, done:null, q:false},
  a2:{rows:[{id:'p1', no:'中文路径', name:'', now:'变乱码，被当成范围外', done:'原样取，判断正确', src:[['code-git','git-local-cli.ts:72'],['L-24','L-24']]},
             {id:'p2', no:'断线', name:'', now:'进队列，ping 反而报连通成功', done:'四个调用都直接报不通', src:[['L-27','L-27（现象）']], note:'代码判断：判门、取证、本机跑检查哪几行进了队列，<button class="src vague" data-src="vague">待补到行</button>，不算出处'}],
      scope:[{id:'b1',sec:'不做',t:'离线队列怎么排、怎么补发不改'},{id:'b2',sec:'怎么算做到',t:'改了 docs/决策.md 不报范围外；服务停掉时四个调用都报不通'}], rev:{}, dec:null, why:'', sheet:null, done:null, q:false},
  i:{scope:[{id:'s1',sec:'有出处',t:'现在：直播切走约 20 秒再回来，画面停在切走那一刻，声音也没有，要手动刷新',src:[['i-issue','issue 原文']]},
             {id:'s2',sec:'有出处',t:'现在：回前台时只看播放状态（还是「在播」，所以什么都不做）',src:[['i-code','foreground.ts:31']]},
             {id:'s3',sec:'做完（推断）',t:'做完：回来后画面和声音自己恢复，不用手动刷新（从原话「要手动刷新」归纳，原话没直接这样写）'},
             {id:'s4',sec:'有出处',t:'范围：声音在范围里（原话说「声音也没有」）',src:[['i-issue','issue 原文']]},
             {id:'s5',sec:'有出处',t:'不做：Android 不改（原话说 Android 没这个问题）',src:[['i-issue','issue 原文']]},
             {id:'i1',sec:'怎么算做到（推断）',t:'iPhone 真机切后台 20 秒再回来，从回到前台起 2 秒内画面继续动、声音恢复 ×5'},
             {id:'i2',sec:'怎么算做到（推断）',t:'只切走 5 秒以内、回来播放正常的，不黑、不重新拉流、声音不断；短切回来也卡住的，同样按上一条恢复 ×5'}], rev:{}, dec:null, why:'', sheet:null, done:null, q:true, issue:true}
};
function qOf(k){ return k==='a' ? Q1 : k==='i' ? QI : true; }
function r1done(){ return !Q1 ? '先列相似的 · <span class="pill d">松紧等你定</span> 看第 1 题' : Q1==='A' ? '先列相似的，宁可多提示（重合 3 处或改同一块代码就列）' : '先列相似的，宁可少打扰（重合 6 处以上才列）'; }
function rowDone(r){ if(r.id==='r1') return r1done(); if(CARD.a.redo==='new' && REDO_NEW[r.id]) return REDO_NEW[r.id]; return r.done; }
function rowsOf(k){ return CARD[k].rows || []; }
function rowText(r){ return r.no+(r.name ? ' '+r.name : '')+'：'+r.now+' → '+rowDone(r).replace(/<[^>]+>/g,''); }
var DIRV = {A:'选 A 时验：恢复后的画面和直播最新进度相差不超过 3 秒 ×5', B:'选 B 时验：恢复后接着播的位置离停住的那一秒不超过 2 秒 ×5'};
function scopeOf(k){ var c = CARD[k]; if(k==='a' && c.redo==='new') return c.scope.filter(function(it){ return it.id!=='a2'; });
  if(k==='i' && QI) return c.scope.concat([{id:'d'+QI, sec:'所选方向的验收（推断）', t:DIRV[QI]}]);
  return c.scope; }
/* 将生效的条文：改过的用你写的，删掉的返回 null */
function effText(k, id){ var it = scopeOf(k).filter(function(x){ return x.id===id; })[0]; if(!it) return null; var rv = CARD[k].rev[id];
  if(!rv || !revOK(rv)) return it.t; if(rv.mode==='del') return null; return esc(rv.text.trim()); }
function leadA(){ var base = '现在线索记重、两条结论打架、并入报成功其实没并、小事拆得太碎、智能体自建的任务你看不到，天天撞上。做完：记线索先查重，结论能改、原话留着，并入真生效，同主题攒一批立项，自建任务先开工、进「等你」。';
  if(!Q1) return base + '<b>查重提示多松等你定。</b>';
  return base + '<b>查重按你选的 '+(Q1==='A'?'A 宁可多提示':'B 宁可少打扰')+'（随立项生效）。</b>'; }
function srcBtns(r){ return r.src.map(function(x){ return '<button class="src'+(x[0]==='you'?' you':'')+'" data-src="'+x[0]+'">'+x[1]+'</button>'; }).join(''); }
function revpHTML(k, it, ctx){
  var c = CARD[k], rv = c.rev[it.id], key = k+'|'+it.id, nm = 'rv-'+ctx+'-'+k+'-'+it.id;
  var ph = rv.mode==='todo' ? '怎么算做到：要做到什么' : rv.mode==='now' ? '现在：实际是怎样' : it.row ? '做完：改成什么' : '改成什么';
  return '<div class="revp"><div class="small muted">原文：'+(it.row ? rowText(it.row) : it.t)+'</div><div class="revm">'+
    '<label><input type="radio" name="'+nm+'" data-rvm="'+key+'|del"'+(rv.mode==='del'?' checked':'')+'> 删掉</label>'+
    (it.row ? '<label><input type="radio" name="'+nm+'" data-rvm="'+key+'|now"'+(rv.mode==='now'?' checked':'')+'> 「现在」说得不对</label>' : '')+
    '<label><input type="radio" name="'+nm+'" data-rvm="'+key+'|rep"'+(rv.mode==='rep'?' checked':'')+'> '+(it.row ? '「做完」改成' : '改成')+'</label>'+
    (it.sec==='不做' ? '<label><input type="radio" name="'+nm+'" data-rvm="'+key+'|todo"'+(rv.mode==='todo'?' checked':'')+'> 转为要做</label>' : '')+'</div>'+
    '<input class="infx" id="rvt-'+ctx+'-'+k+'-'+it.id+'" data-rvt="'+key+'" value="'+qa(rv.text)+'" placeholder="'+ph+'"'+(rv.mode==='rep'||rv.mode==='todo'||rv.mode==='now'?'':' hidden')+'>'+
    '<div class="revs small" data-revs="'+key+'">'+revStatus(rv)+'</div></div>';
}
function infBtns(k, id){ var rv = CARD[k].rev[id]; return '<span class="inf'+(rv?' no':'')+'"><button data-sc="'+k+'|'+id+'|ok" aria-label="对">✓</button><button data-sc="'+k+'|'+id+'|no" aria-label="不对">✕</button></span>'; }
function rowItem(r){ return {id:r.id, sec:'现在 → 做完', row:r}; }
function rowsHTML(k){ k = k || 'a'; var c = CARD[k], v = k==='a' && c.redo==='new';
  return '<tr><th style="width:'+(k==='a' ? 26 : 64)+'px">'+(k==='a' ? '' : '哪里')+'</th><th>现在</th><th>做完</th><th style="width:150px">出处</th><th style="width:64px"></th></tr>' + rowsOf(k).map(function(r){ var rv = c.rev[r.id], mark = v && REDO_NEW[r.id] ? ' <span class="pill k">改</span>' : '';
    return '<tr'+(rv?' class="rowrev"':'')+'><td class="no">'+r.no+'</td><td>'+(rv && rv.mode==='now' ? '<s>'+r.now+'</s>' : r.now)+(r.note ? '<div class="small muted">'+r.note+'</div>' : '')+'</td><td>'+(rv && rv.mode!=='now' ?'<s>'+rowDone(r)+'</s>':rowDone(r))+mark+'</td><td><span class="srcs">'+srcBtns(r)+'</span></td><td>'+(c.done==='go' ? '' : infBtns(k, r.id))+'</td></tr>'+
      (rv ? '<tr class="rowrev"><td></td><td colspan="4">'+revpHTML(k, rowItem(r), 'd')+'</td></tr>' : ''); }).join(''); }
function cardsHTML(ctx){ var c = CARD.a; ctx = ctx || 'n';
  return ROWS.map(function(r){ var rv = c.rev[r.id]; return '<div class="mcard"><b>'+r.no+' '+r.name+'</b> '+infBtns('a', r.id)+'<div><span class="muted">'+r.now+'</span> → '+(rv?'<s>'+rowDone(r)+'</s>':rowDone(r))+'</div><span class="srcs">'+srcBtns(r)+'</span>'+(rv ? revpHTML('a', rowItem(r), ctx) : '')+'</div>'; }).join(''); }
function revOK(rv){ return rv.mode==='del' || ((rv.mode==='rep' || rv.mode==='todo' || rv.mode==='now') && !!rv.text.trim()); }
function revStatus(rv){ if(rv.mode==='del') return '→ <b>删除</b>'; if(rv.mode==='now' && rv.text.trim()) return '→ <b>「现在」按你写的改</b>'; if(rv.mode==='rep' && rv.text.trim()) return '→ <b>按你写的改</b>'; if(rv.mode==='todo' && rv.text.trim()) return '→ <b>转为要做</b>'; return '<b>没写清，只能退回</b>'; }
function revCounts(k){ var c=CARD[k], n=0, bad=0; Object.keys(c.rev).forEach(function(id){ n++; if(!revOK(c.rev[id])) bad++; }); return {n:n, bad:bad}; }
function scopeHTML(k, ctx, only){
  var c = CARD[k], h = '', secs = [], sc = scopeOf(k).filter(function(it){ return !only || it.sec===only || it.sec.indexOf(only)>=0; });
  var ro = (c.sheet==='go' && !c.done) || c.done==='go';   /* 确认清单打开时、确认之后：这里只读，显示将生效 / 已生效的文本 */
  sc.forEach(function(it){ if(secs.indexOf(it.sec)<0) secs.push(it.sec); });
  if(ro) h += '<div class="small muted">'+(c.done==='go' ? '已确认：下面是你确认的条文；要改得撤销确认。' : '确认清单开着：下面是将生效的文本，要改在清单里改。')+'</div>';
  secs.forEach(function(sec){
    h += '<div class="kvrow scope"><div class="k">'+sec+'</div><div class="v"><ul>';
    sc.filter(function(it){ return it.sec===sec; }).forEach(function(it){
      var rv = c.rev[it.id];
      if(ro){ var et = effText(k, it.id); h += '<li><span class="tx">'+(et===null ? '<s>'+it.t+'</s> <span class="pill k">你删掉了</span>' : rv && revOK(rv) ? '<b>'+et+'</b> <span class="pill k">你改过</span>' : it.t)+'</span></li>'; return; }
      h += '<li data-scope="'+it.id+'"><span class="tx">'+(rv?'<s>'+it.t+'</s>':it.t)+(it.src ? ' <span class="srcs">'+srcBtns(it)+'</span>' : '')+'</span>'+infBtns(k, it.id);
      if(rv) h += revpHTML(k, it, ctx);
      h += '</li>';
    });
    h += '</ul></div></div>';
  });
  return h;
}
/* 确认清单：「现在 → 做完」和推断项一起列出，改过的加粗，删掉的单列 */
function finalList(k, ro){ var c=CARD[k], groups={}, order=[], dels=[], n=0;
  function add(sec, x){ if(!groups[sec]){ groups[sec]=[]; order.push(sec); } groups[sec].push(x); n++; }
  var items = rowsOf(k).map(rowItem).concat(scopeOf(k));
  items.forEach(function(it){ var rv=c.rev[it.id], t = it.row ? rowText(it.row) : it.t;
    var srcs = it.row ? it.row.src : it.src;
    var tg = srcs ? '<span class="tg">出处 '+srcs.map(function(x){ return x[1]; }).join('、')+'</span>' : '<span class="tg">推断</span>';
    var fx = ro ? '' : infBtns(k, it.id) + (rv ? revpHTML(k, it, 's') : '');
    var sec = it.row ? '现在 → 做完（有出处）' : it.sec;
    if(!rv || !revOK(rv)) add(sec, (rv ? '<s>'+t+'</s>' : t)+tg+fx);
    else if(rv.mode==='del'){ dels.push('<s>'+t+'</s>'); add(sec, '<s>'+t+'</s><span class="pill k">你删掉了</span>'+fx); n--; }
    else if(rv.mode==='now') add(sec, '<b>'+it.row.no+(it.row.name ? ' '+it.row.name : '')+'：'+esc(rv.text.trim())+'</b> → '+rowDone(it.row).replace(/<[^>]+>/g,'')+'<span class="pill k">你改了「现在」</span>'+fx);
    else if(rv.mode==='rep') add(sec, '<b>'+(it.row ? it.row.no+(it.row.name ? ' '+it.row.name : '')+'：'+it.row.now+' → ' : '')+esc(rv.text.trim())+'</b><span class="pill k">你改过</span>'+fx);
    else if(rv.mode==='todo') add('怎么算做到', '<b>'+esc(rv.text.trim())+'</b><span class="pill k">你改过 · 原在不做</span>'+fx);
  });
  var pref = ['现在 → 做完（有出处）','有出处','做完（推断）','不做','怎么算做到','怎么算做到（推断）','所选方向的验收（推断）']; order.sort(function(a,b){ return pref.indexOf(a)-pref.indexOf(b); });
  return {n:n, html: order.map(function(sec){ return '<div class="small muted" style="margin-top:4px">'+sec+'</div><ul class="fl">'+groups[sec].map(function(x){ return '<li>'+x+'</li>'; }).join('')+'</ul>'; }).join('')};
}
function btnState(k){
  var c = CARD[k], rc = revCounts(k), d = c.dec;
  if(!d) return {label:'先选决定', ok:false};
  if(d==='go'){ var nm = c.issue ? (rc.n?'按修订确认':'确认') : (rc.n?'按修订立项':'立项');
    if(c.q && !qOf(k)) return {label:nm+'（'+(k==='i'?'方向题':'第 1 题')+'还没答）', ok:false};
    if(rc.bad) return {label:nm+'（'+rc.bad+' 条没写清）', ok:false};
    return {label:nm+'…', ok:true}; }
  if(d==='back') return {label:'退回重写…', ok:true};
  if(d==='hold') return {label:'先放着', ok:true};
  return c.why.trim() ? {label:'不做', ok:true} : {label:'不做（先写理由）', ok:false};
}
function decideOpts(k, ctx){
  var c = CARD[k], rc = revCounts(k);
  var opts = c.issue ? [['go', rc.n?'按修订确认':'确认'],['back','退回重写']] : [['go', rc.n?'按修订立项':'立项'],['back','退回重写'],['hold','先放着'],['drop','不做']];
  if(ctx==='m') opts = opts.slice(1);
  var h = '<div class="opts">'+opts.map(function(o){ return '<label><input type="radio" name="dec-'+ctx+'-'+k+'" data-dec="'+k+'|'+o[0]+'"'+(c.dec===o[0]?' checked':'')+'> '+o[1]+'</label>'; }).join('')+'</div>';
  if(c.dec==='drop') h += '<input class="infx" id="why-'+ctx+'-'+k+'" data-why="'+k+'" value="'+qa(c.why)+'" placeholder="不做的理由（必填）">';
  var b = btnState(k);
  h += '<button class="btn p" style="width:100%;margin-top:6px" data-ad="'+k+'|go"'+(b.ok?'':' disabled')+'>'+b.label+'</button>';
  return h;
}
function qLabel(k){ if(k==='a') return Q1 ? (Q1==='A'?'A 宁可多提示':'B 宁可少打扰') : '未答'; if(k==='i') return QI ? (QI==='A'?'A 跳到最新画面':'B 接着从停住处播') : '未答'; return ''; }
function sheetHTML(k){
  var c = CARD[k], h = '<div class="sheet">';
  if(c.sheet==='go'){
    var fl = finalList(k);
    h += '<b>'+(c.issue ? '你确认的' : '你批准的')+' · 生效 '+fl.n+' 条</b>'+fl.html;
    if(k==='a') h += '<div class="small muted">另 2 条交智能体定（做法、查重怎么算），不在你认可的条文里，放行门标「智能体自己定的」，可推翻。</div>';
    if(c.q) h += '<div class="small">'+(k==='i'?'方向':'第 1 题')+'：'+qLabel(k)+'（随'+(c.issue?'确认':'立项')+'生效）</div>';
    if(k==='a'){ var ex=[]; if($('#kc35').checked) ex.push('L-35 按结论搜不到'); if($('#kc36').checked) ex.push('L-36 并入没通知'); if(ex.length) h += '<div class="small">顺带：'+ex.join('；')+'</div>'; }
    h += '<div class="small muted">确认后成为开工约定，来历标「你确认过的」。</div><div class="acts"><button class="btn p" data-ad="'+k+'|confirm"'+(revCounts(k).bad ? ' disabled' : '')+'>'+(revCounts(k).bad ? '先把标错的那条写清' : (c.issue?'确认，开工':'确认立项'))+'</button><button class="btn g" data-ad="'+k+'|cancel">返回</button></div>';
  } else if(c.sheet==='back'){
    var items = rowsOf(k).map(rowItem).concat(scopeOf(k)), rcn = revCounts(k).n;
    var lines = items.filter(function(it){ return c.rev[it.id]; }).map(function(it){ var rv=c.rev[it.id]; return '<li>'+(it.row ? rowText(it.row) : it.t)+' → '+(rv.mode==='del'?'删掉':(rv.text.trim()?(rv.mode==='todo'?'转为要做：':'')+'「'+esc(rv.text.trim())+'」':'没写清'))+'</li>'; }).join('');
    h += '<b>退回重写</b>'+(lines?'<ol class="small" style="margin:2px 0;padding-left:18px">'+lines+'</ol>':'<div class="small">没有标错的条目，可以补一句</div>')+
      '<input class="infx" data-backnote="'+k+'" placeholder="'+(rcn ? '补一句（可不写）' : '退回的理由（没有标错的条目时必填）')+'"><div class="small muted">退回后这张卡作废；智能体重写回来的新卡只露出相对这张改了什么。</div><div class="acts"><button class="btn p" data-ad="'+k+'|confirm" data-backyes="'+k+'"'+(rcn ? '' : ' disabled')+'>'+(rcn ? '确认退回' : '确认退回（先标错一条或写一句）')+'</button><button class="btn g" data-ad="'+k+'|cancel">返回</button></div>';
  } else if(c.sheet==='other'){
    h += '<b>其他决定</b>'+decideOpts(k,'m')+'<div class="acts"><button class="btn g" data-ad="'+k+'|cancel">返回</button></div>';
  }
  return h + '</div>';
}
function doneHTML(k){ var c=CARD[k];
  var t = c.issue ? {go:'已确认：成为 h5player#312 的开工约定（你确认过的），Claude Code 开工', back:'已退回：智能体按你的意见重写任务理解'}[c.done]
    : k==='a' ? {go:'（重放）已立项。这只是重放：gix#10011 不会变，它仍按 11-18 09:55 的 9 条 + 第 1 题 A', back:'（重放）已退回：这张卡作废，智能体按你的意见重写；gix#10011 不受影响', hold:'（重放）已先放着；gix#10011 不受影响', drop:'（重放）已不做；gix#10011 不受影响'}[c.done]
    : {go:'已立项：建 issue，智能体领取后先做开工核对', back:'已退回：这张卡作废，智能体按你的意见重写，新卡回到等你', hold:'已先放着，卡留在等你', drop:'已不做：线索标「不做」，能改回'}[c.done];
  return '<div class="state">'+t+'（原型演示）· <button class="link" data-ad="'+k+'|undo">撤销</button>'+(c.done==='go' && c.snap ? ' · <details class="snapd"><summary class="link">回看你确认的约定 ›</summary><div class="sheet">'+c.snap+'</div></details>' : '')+(k==='a' && c.done==='back' ? ' · <button class="link" data-redo="new">（演示）看重写回来的新卡</button>' : '')+'</div>'; }
function itemN(k){ return rowsOf(k).length + scopeOf(k).length; }
function railDecide(k){
  var c = CARD[k], rc = revCounts(k);
  if(c.done) return doneHTML(k);
  if(c.sheet==='go' || c.sheet==='back') return sheetHTML(k);
  var fl = finalList(k);
  return '<div class="row2"><span class="k">决定</span>'+decideOpts(k,'d')+'</div><div class="muted" style="font-size:11.5px;margin-top:4px">'+(c.issue?'确认':'立项')+' = 认可这 '+fl.n+' 条'+(c.q ? ' + '+(k==='i'?'方向':'第 1 题') : '')+(rc.n ? '（共 '+itemN(k)+' 条，你改了 '+rc.n+' 条）' : '')+'</div>';
}
function mbarHTML(k){
  var c = CARD[k], rc = revCounts(k);
  if(c.done) return '<span class="st">'+{go:c.issue?'已确认':'已立项',back:'已退回',hold:'已先放着',drop:'已不做'}[c.done]+'（原型）</span><button class="btn g" data-ad="'+k+'|undo">撤销</button>';
  if(c.sheet==='go' || c.sheet==='back') return '<span class="st">核对上面的清单</span>';
  var main;
  if(c.q && !qOf(k)) main = '<button class="btn p" data-jumpq="'+k+'">'+(k==='i'?'去答方向题 ↓':'去答第 1 题 ↓')+'</button>';
  else if(rc.bad) main = '<button class="btn p" disabled>修订没写清</button>';
  else main = '<button class="btn p" data-ad="'+k+'|mgo">'+(c.issue ? (rc.n?'按修订确认…':'确认…') : (rc.n?'按修订立项…':'立项…'))+'</button>';
  return '<button class="btn g" data-ad="'+k+'|mother">其他…</button>'+main;
}
var REPLAY = '<div class="redo void"><b>这是 gix#10011 立项时的卡 · 11-18 09:55 已立项</b>（你认可了 9 条，第 1 题选 A）。现在可以重新操作体验一遍；<b>重放不会改变 gix#10011</b>，它的放行门、开工约定、时间线都按当时的 9 条 + 第 1 题 A 写。 <a class="link" href="#c">回 gix#10011 放行门 ›</a> · <a class="link" href="#b">开工约定 ›</a></div>';
function redoHTML(){ var c = CARD.a;
  return REPLAY + redoHTML0(); }
function redoHTML0(){ var c = CARD.a;
  if(c.redo==='old') return '<div class="redo void"><b>这张卡已作废，看新卡。</b> 你 11-18 11:10 退回重写：第 ③ 行「做完」要写明在做的智能体会收到通知；不做第 2 条「不改立项流程」删掉。codex 11-18 11:40 重写回来了。 <button class="btn p" data-redo="new" style="margin-left:6px">看新卡 ›</button></div>';
  if(c.redo==='new') return '<div class="redo"><b>K-20 第 2 版 · 重写回来的新卡</b> <span class="muted small">（演示用的固定样例，不是你刚才写的意见）只露出相对旧卡改了什么；没变的 7 条照旧</span>'+
    '<div class="tscroll" style="margin-top:6px"><table class="tbl"><tr><th style="width:110px">哪条</th><th>旧卡（已作废）</th><th>新卡</th><th style="width:140px">依据</th></tr>'+
    '<tr><td>③ 并入任务 · 做完</td><td class="muted"><s>任务页见新范围</s></td><td><b>'+REDO_NEW.r3+'</b></td><td><span class="src you">你 11-18 11:10 的意见</span></td></tr>'+
    '<tr><td>不做 · 第 2 条</td><td class="muted"><s>不改立项流程</s></td><td><b>（删去）</b></td><td><span class="src you">你 11-18 11:10 的意见</span></td></tr></table></div>'+
    '<div class="small" style="margin-top:6px"><button class="link" data-redo="old">看旧卡（已作废）</button></div></div>';
  return ''; }
function syncLight(k){
  var c = CARD[k], rc = revCounts(k);
  $$('[data-decide="'+k+'"]').forEach(function(el){ el.innerHTML = railDecide(k); });
  if(k==='i'){ $('#i-decide').innerHTML = railDecide('i'); }
  var ss = $('#'+k+'-scopestate'); if(ss){ var n = itemN(k); ss.innerHTML = '<span class="k">'+(c.rows ? '现在→做完 + 推断' : k==='i' ? '推断' : '范围')+' '+n+' 条</span>' + (rc.n ? '<b>改了 '+rc.n+' 条</b>'+(rc.bad?' · '+rc.bad+' 条没写清':'') : '不对的点 ✕'); }
  if(k==='a'){
    $('#a-qstate').innerHTML = '<span class="k">第 1 题</span>' + (Q1 && c.done==='go' ? '<b>'+qLabel('a')+'</b> · 已立项（要改先撤销）' : Q1 ? '<b>'+qLabel('a')+'</b> · 随立项生效 · <button class="link" data-jump="#qa1">改</button>' : '<b>未答</b> · <button class="link" data-jump="#qa1">去答 ↓</button>');
    var bar = mbarHTML('a'); $$('[data-mbar=a]').forEach(function(el){ el.innerHTML = bar; }); $('#m-a-bar').innerHTML = bar;
    var show = !c.done && !!c.sheet;
    $$('[data-msheet=a]').forEach(function(el){ el.hidden = !show; el.innerHTML = show ? sheetHTML('a') : ''; });
  }
  if(k==='i'){ $('#i-qstate').innerHTML = '<span class="k">方向题</span>' + (QI && CARD.i.done==='go' ? '<b>'+qLabel('i')+'</b> · 已确认（要改先撤销确认）' : QI ? '<b>'+qLabel('i')+'</b> · <button class="link" data-jump="#qi">改</button>' : '<b>未答</b> · <button class="link" data-jump="#qi">去答 ↓</button>'); }
  if(typeof renderW==='function' && W_READY) renderW();
}
function goConfirm(k){ var c = CARD[k]; if(c.done) return; c.dec = 'go'; c.sheet = 'go'; syncCard(k); setTimeout(function(){ var sh = $('#'+k+'-decide .sheet') || $('[data-decide="'+k+'"] .sheet'); if(sh){ sh.scrollIntoView({block:'start'}); pulse(sh); } }, 30); }
function syncCard(k){
  $$('[data-scopelist="'+k+'"]').forEach(function(el){ el.innerHTML = scopeHTML(k, el.dataset.ctx, el.dataset.sec); });
  if(k==='a'){
    var c = CARD.a;
    $('#a-lead').innerHTML = leadA(); $('#m-a-lead').innerHTML = leadA();
    $('#a-rows').innerHTML = rowsHTML(); $('#a-cards').innerHTML = cardsHTML('n');
    $$('[data-cards=a]').forEach(function(el){ el.innerHTML = cardsHTML('m'); });
    $$('[data-diagram=a]').forEach(function(el){ el.innerHTML = diagram('a'); });
    $$('input[name=q1], input[name=q1m]').forEach(function(r){ r.checked = (r.value===Q1); });
    $$('#a-var button').forEach(function(b){ b.classList.toggle('on', b.dataset.q1var===(Q1||'')); });
    $('#a-redo').innerHTML = redoHTML(); $('#a-cols').classList.toggle('voided', c.redo==='old');
    $('#a-ver').hidden = c.redo!=='new'; $('#a-ver').textContent = '第 2 版';
    $$('#a-redovar button').forEach(function(b){ b.classList.toggle('on', b.dataset.redo===c.redo); });
  }
  if(k==='a2' || k==='a3'){ $('#'+k+'-rows').innerHTML = rowsHTML(k); }
  if(k==='i'){
    $('#i-lead').innerHTML = leadI(); $('#i-diagram').innerHTML = diagramI(); syncQiText();
    $$('input[name=qi]').forEach(function(r){ r.checked = (r.value===QI); });
  }
  syncLight(k);
}
/* 在确认清单里打字时，不重画清单（会丢焦点），只把上方的一句话、图、任务清单换成将生效的文本 */
function syncUpper(k){ $$('[data-scopelist="'+k+'"]').forEach(function(el){ el.innerHTML = scopeHTML(k, el.dataset.ctx, el.dataset.sec); });
  if(k==='i'){ $('#i-lead').innerHTML = leadI(); $('#i-diagram').innerHTML = diagramI(); syncQiText(); }
  if(k==='a'){ $('#a-rows').innerHTML = rowsHTML(); }
  if(k==='a2' || k==='a3'){ $('#'+k+'-rows').innerHTML = rowsHTML(k); } }
/* 方向题里出现的恢复时限和两条方向验收，都从确认区的同一份条文取 */
function dirText(v){ return QI===v ? (effText('i','d'+v) || '（你删了这条）') : DIRV[v]; }
function syncQiText(){ var e1 = effText('i','i1');
  $$('[data-qi=shared]').forEach(function(x){ x.innerHTML = e1===null ? '（你删了共用的恢复验收）' : e1; });
  $$('[data-qi=A]').forEach(function(x){ x.innerHTML = dirText('A'); }); $$('[data-qi=B]').forEach(function(x){ x.innerHTML = dirText('B'); });
  var lock = CARD.i.done==='go'; $$('input[name=qi]').forEach(function(r){ r.disabled = lock; });
  var gb = $('#qi-go'); if(gb) gb.hidden = lock || !QI || !!CARD.i.done;
  var lk = $('#qi-lock'); if(lk) lk.hidden = !lock; var dh = $('#i-dirhint'); if(dh) dh.hidden = !!QI; }
function syncA(){ syncCard('a'); }
function cardAct(k, act){
  var c = CARD[k];
  if(act==='go'){ if(c.dec==='go') c.sheet='go'; else if(c.dec==='back') c.sheet='back'; else if(c.dec==='hold' || c.dec==='drop'){ c.done=c.dec; c.sheet=null; } }
  else if(act==='mgo'){ c.dec='go'; c.sheet='go'; }
  else if(act==='mother'){ c.sheet='other'; }
  else if(act==='confirm'){ c.done = (c.sheet==='go') ? 'go' : 'back'; if(c.done==='go'){ c.snap = finalList(k, true).html + (c.q ? '<div class="small">'+(k==='i' ? '方向' : '第 1 题')+'：'+qLabel(k)+'</div>' : ''); } c.sheet=null; }
  else if(act==='cancel'){ c.sheet=null; }
  else if(act==='undo'){ c.done=null; c.sheet=null; }
  syncCard(k);
}
/* h5player#312：已有 issue 的开始门 */
function leadI(){ var snd = effText('i','s4')!==null;
  return 'iPhone 上看直播，切到后台约 20 秒再回来，画面停住、声音也没了；改成回来后'+(snd ? '画面和声音都恢复' : '画面恢复（你把「声音在范围里」删了）')+'，'+(QI ? '恢复后<b>'+(QI==='A' ? '跳到最新画面' : '从停住的地方接着播')+'</b>' : '<b>恢复后播哪里等你定</b>')+'。只切走一下的照旧。Android 不动。'+(revCounts('i').n ? '<div class="small" style="margin-top:4px">你改了 '+revCounts('i').n+' 条，上面的图和清单都按将生效的文本显示。</div>' : ''); }
function diagramI(){
  var ar = '<span class="ar">→</span>', e1 = effText('i','i1'), e2 = effText('i','i2'), ed = QI ? effText('i','d'+QI) : null;
  var q = !QI ? '<div class="nd ask" data-jumpq="i" role="button" tabindex="0"><span class="badge">?</span>恢复后播哪里 → 方向题<span class="cond">A 跳到最新 · B 从停住处接着播</span></div>' : '<div class="nd fix">恢复后'+(QI==='A' ? '跳到最新画面' : '从停住那一秒接着播，1.1 倍速追')+'<span class="cond">你'+(CARD.i.done==='go' ? '确认' : '选')+'的 '+QI+(ed ? '：'+ed : '')+'</span></div>';
  return '<div class="flow">'+
    '<div class="lane"><div class="ln">现在（复现）</div><div class="row"><div class="nd">切到别的 App 约 20 秒</div>'+ar+'<div class="nd">切回来，只看播放状态<span class="lid">foreground.ts:31</span></div>'+ar+'<div class="nd fix">画面停住、没声音<span class="cond">要手动刷新</span></div></div></div>'+
    '<div class="lane"><div class="ln">要改：回到前台时</div><div class="row"><div class="nd">回到前台，看播放是否正常<span class="cond">怎么判断「卡住」是智能体定的：画面或声音超过 1 秒没动（可推翻）</span></div>'+ar+
      '<div class="stack">'+
        '<div class="nd"><span class="cond">回来时播放正常 →</span>什么都不做：不黑、不重新拉流<span class="cond">验收场景：只切走 5 秒以内、回来正常（'+(e2===null ? '你删了这条' : '确认区第 2 条')+'）</span></div>'+
        '<div class="nd fix"><span class="cond">回来时卡住 →</span>重新拉流，恢复画面和声音<span class="cond">验收场景：切后台 20 秒回来卡住；短切回来也卡住同样走这条（'+(e1===null ? '你删了这条' : '确认区第 1 条：'+e1)+'）</span></div>'+
      '</div>'+ar+q+'</div></div>'+
    '</div>';
}
/* ---------- A0 ---------- */
var a0v = 'add';
function syncA0(){
  if(a0v==='add'){
    $('#a0-raw').textContent = '把线索并进在做的任务以后，正在做的智能体根本不知道范围多了一条。';
    $('#a0-sug1').innerHTML = '<b>补进 L-36 当原话</b><div class="muted small">同一件事，结论不用改</div>';
    $('#a0-acts').innerHTML = '<button class="btn p" data-a0act="sug">补进 L-36（建议）</button><button class="btn" data-a0act="merge">并入 gix#10011</button><button class="btn g" data-a0act="new">都不是，新记一条</button><span class="small muted" style="flex-basis:100%">并入 gix#10011 会扩大它的范围：要先回开始门请你授权，授权前它照原约定做。</span>';
  } else {
    $('#a0-raw').textContent = '其实不用另发通知，智能体每次同步都会重读任务范围。';
    $('#a0-sug1').innerHTML = '<b>改写 L-36 的结论</b><div class="muted small">新证据推翻了「要通知」；旧结论进历史，原话都留着</div>';
    $('#a0-acts').innerHTML = '<button class="btn p" data-a0act="sug">改写 L-36 的结论（建议）</button><button class="btn" data-a0act="raw">只补成原话</button><button class="btn g" data-a0act="new">都不是，新记一条</button>';
  }
  $('#a0-out').innerHTML = '';
}
function a0Out(){ var s = RAS['L36-10011'], o = $('#a0-out'); if(!o) return;
  o.innerHTML = !A0PEND ? '' : s ? '<div class="state">'+(s.v==='B' ? '已并入 gix#10011：范围追加「并入后通知在做的智能体」（你 '+s.at+' 在回开始门授权）' : '没并入：你 '+s.at+' 选了不并入，原话补进 L-36')+'</div>'
    : '<div class="state">已发起，等你在回开始门授权：并进 gix#10011 会扩大它的范围；授权前 gix#10011 照原约定做，这条原话也还没并进去。「等你」里多了一行。 <a class="link" href="#r@L36-10011">去授权 ›</a></div>'; }
var A0OUT = {sug:{add:'已补进 L-36 的原话，结论不变。', 'new':'已改写 L-36 的结论，旧结论进历史，两句原话都留着。'}, raw:'已补成 L-36 的原话，结论不变。', merge:'已并入 gix#10011：任务范围要追加「并入后通知在做的智能体」，codex 会回开始门请你重新授权。', 'new':'已新记 L-43，标「和 L-36 相似」；立项时提醒你合并。'};

/* ---------- 回开始门（R 屏和开工约定共用一个组件） ---------- */
var FIVE = ['① 验收删了，或改松了','② 方向变了','③ 范围或内容变了','④ 前提被推翻：复现不了、代价远超预期','⑤ 要做开始时没提到的难撤回动作'];
var RAPICK = {}, RAVOID = {}, DEMO = 15*60+36;
function demoNow(){ var c = Math.max(DEMO, ((RELS && RELS['gix-10011']) || (TK==='gix-10011' ? REL : null) || {}).clock || 0) + 1; DEMO = c; var h = Math.floor(c/60), m = c%60; return '11-18 '+(h<10?'0':'')+h+':'+(m<10?'0':'')+m; }
function raHTML(id, compact){
  var R = GD.RA[id], s = RAS[id]; if(!R) return '<div class="small">没有这道题。</div>';
  var nm = 'ra-'+id+(compact?'-b':'');
  var h = '';
  if(!compact) h += '<div class="meta" style="margin-bottom:6px"><a class="link" href="#w">← 等你</a> · <a class="link" href="'+(R.taskHref || '#c@'+id)+'">'+refOf(R.task || id)+'</a></div>'+
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill k">回开始门 · 重新授权</span><h2 class="t">'+refOf(R.task || id)+' '+R.title+'</h2></div><div class="meta" style="margin-top:4px">'+(RAVOID[id] ? '已作废 · '+refOf(id)+' '+RAVOID[id].slice(6)+' 合入了，这道题没答' : s ? '已答 · 你 '+s.at.slice(6)+' 选了 '+s.v+' '+R.opts[s.v].name : R.who+' · 等了 '+mins(R.waited))+'</div>'+
    '<div class="small" style="margin-top:6px"><b>这个任务：</b>'+R.taskLine+' <a class="link" href="'+R.taskHref+'">'+(id==='gix-10011' ? '看开工约定 ›' : '看任务和开工约定 ›')+'</a></div>';
  h += '<div class="box q"'+(compact?'':' style="margin-top:12px"')+' data-d1>';
  h += '<div class="lbl">'+(compact ? '回开始门 · 重新授权 <span class="r">不预选</span>' : '哪一种情况')+'</div>';
  if(compact) h += '<div style="font-weight:650">'+R.title+'</div>';
  h += '<div><span class="ra-case">'+R.caseText+'</span></div>';
  if(!compact) h += '<div class="ra-five">五种情况：'+FIVE.map(function(f){ return R.cases.indexOf(f.slice(0,1))>=0 ? '<b>'+f+'</b>' : f; }).join(' · ')+'</div>';
  var pick = s ? s.v : RAPICK[id];
  h += '<div class="ra-ba"><div class="bef"><div class="h3">改前（开工约定里现在写的）</div>'+R.before+'</div><div class="aft"><div class="h3">改后 · 选 A</div>'+R.opts.A.after+'<div class="h3" style="margin-top:6px">改后 · 选 B</div>'+R.opts.B.after+'</div></div>';
  h += '<div class="small" style="margin-top:10px"><b>情境：</b>'+R.situ+'</div>';
  h += '<div class="ruler" style="margin-top:8px"><div class="h"></div><div class="opth">A '+R.opts.A.name+'</div><div class="opth">B '+R.opts.B.name+'</div>'+R.ruler.map(function(r, i){ var l = i===R.ruler.length-1 ? ' last' : ''; return '<div class="h'+l+'">'+r[0]+'</div><div class="'+l.trim()+'">'+r[1]+'</div><div class="'+l.trim()+'">'+r[2]+'</div>'; }).join('')+'</div>';
  if(R.note) h += '<div class="authline" style="margin-top:8px"><b>不在这次答复里：</b>'+R.note+'</div>';
  h += '<div class="small" style="margin-top:8px"><b>选错的代价和能否撤回：</b>'+R.wrong+'</div>';
  h += '<div class="small" style="margin-top:4px;background:var(--fill);padding:6px 8px;border-radius:3px"><b>'+R.rec.split('：')[0]+'：</b>'+R.rec.split('：').slice(1).join('：')+'</div>';
  if(RAVOID[id]) h += '<div class="state">这道题已作废：'+refOf(R.task || id)+' 在 '+RAVOID[id]+' 合入了，你没答之前按原约定做的，范围没变；时间线记了一笔，「等你」里这一行也去掉了。</div>';
  else if(s && id==='gix-10011' && s.v==='B') h += '<div class="state"><b>你授权的（'+s.at+'）：</b>补扫 46 条旧线索，出疑似重复卡 → 验收 C8：'+gixRes('C8')+' <button class="src" data-src="report-c8">报告</button><br><span class="muted">不在这次授权里：那 12 条假并入要不要补范围，由 gix#10006、gix#10008、gix#10009 各自回开始门问，不影响 gix#10011 合入。</span><br>来历「回开始门 · 你 '+s.at+' 授权」，放行门对照里一句话带过。 · <button class="link" data-raundo="'+id+'">撤销</button></div>';
  else if(s) h += '<div class="state">你选了 '+s.v+' '+R.opts[s.v].name+'（'+s.at+'）。已写进开工约定：「'+R.done[s.v]+'」，来历「回开始门 · 你 '+s.at+' 授权」。放行门对照时一句话带过。 · <button class="link" data-raundo="'+id+'">撤销</button></div>';
  else h += '<div class="answer"><b class="small">你选</b><label><input type="radio" name="'+nm+'" data-rapick="'+id+'" value="A"'+(pick==='A'?' checked':'')+'> A '+R.opts.A.name+'</label><label><input type="radio" name="'+nm+'" data-rapick="'+id+'" value="B"'+(pick==='B'?' checked':'')+'> B '+R.opts.B.name+'</label><button class="btn p" data-rasubmit="'+id+'">提交</button></div>';
  return h + '</div>';
}
function gixRes(id){ var save = {TK:TK, TD:TD, REL:REL, CHECKS:CHECKS, CHK:CHK}; var out;
  TK = 'gix-10011'; TD = null; REL = save.TK==='gix-10011' ? save.REL : (RELS['gix-10011'] || null); if(!REL){ scenario('dev'); RELS['gix-10011'] = REL; } CHECKS = gixChecks(); setChk();
  var x = resOf(id); out = x==='pass' ? REL.head+' ✓（'+(RAS['gix-10011'] && RAS['gix-10011'].hist ? '样例报告，验的是 '+REL.head+'，运行范围见报告' : '这一版')+'）' : x==='run' ? '这一版运行中' : x==='fail' ? '✗ 没过' : '<b class="no2">还没结果：'+(id==='C8' ? 'codex 在做补扫（约半天）' : '要等 3 个任务各自授权后才补，codex 在发起')+'</b>';
  TK = save.TK; TD = save.TD; REL = save.REL; CHECKS = save.CHECKS; CHK = save.CHK; return out; }
function renderRA(id){ var b = $('#r-body'); if(b) b.innerHTML = raHTML(id || 'h5player-517', false); }
/* hist：开工约定页的演示变体（开工核对时就答了，11-18 10:40）；其余（回开始门页提交、演示钩子）用演示时钟的「现在」 */
function raAnswer(id, v, hist){ var at = hist ? '11-18 10:40' : demoNow(); RAS[id] = v ? {v:v, at:at, hist:!!hist} : null; RAPICK[id] = null; delete RAVOID[id];
  /* 现在答 / 撤销：不重建放行记录，之前的追问、打回、撤销和历史运行都留着，只追加一条授权事件；当前有效的检查项跟着变。
     开工约定页的历史变体（hist）代表另一段已经发生的历史，按那段历史重建演示状态。 */
  var R0 = id===TK ? REL : RELS[id];
  if(hist && id==='gix-10011'){ if(TK==='gix-10011' && REL){ scenario(REL.name); RELS['gix-10011'] = REL; } else RELS['gix-10011'] = null; }
  else if(R0 && R0.events){ if(id==='gix-10011' && TK==='gix-10011'){ CHECKS = gixChecks(); setChk(); }
    R0.events.push({type: v ? 'auth' : 'authundo', at:at, v:v, ra:id}); R0.clock = Math.max(R0.clock, tmin(at)); }
  if(id==='L36-10011'){ var Rg = TK==='gix-10011' ? REL : RELS['gix-10011']; if(Rg && Rg.events) Rg.events.push({type: v ? 'auth36' : 'authundo36', at:at, v:v}); }
  a0Out(); refreshAll(); }

/* ---------- 开工约定 ---------- */
var bAsk = 'A';   /* '0' 没有冒出取舍 / '1' 回开始门待答 / 'A' / 'B' */
function syncB(){
  var s = RAS['gix-10011'], R = GD.RA['gix-10011'];
  var vd = RAVOID['gix-10011'], open = bAsk==='1' && !s && !vd;
  $('#b-ra').innerHTML = open ? raHTML('gix-10011', true) : '';
  var rows = '<tr><td class="no" style="width:30px">①</td><td>查重提示宁可多提示：字面重合 3 处以上，或改同一块代码，就列出来</td><td style="width:200px"><button class="src you" data-src="k20q1">K-20 第 1 题：A</button> '+ORG.you+'</td></tr>';
  if(s) rows += '<tr><td class="no">补扫</td><td>'+R.done[s.v]+'</td><td><button class="src you" data-src="ra10011">回开始门 · 你 '+s.at+'</button> '+ORG.you+'</td></tr>';
  $('#b-anst').innerHTML = rows;
  $('#b-anslbl').textContent = '落实你的答案 '+(s?2:1)+' 条';
  $('#b-bar').innerHTML = vd ? '<span class="verdict">已合入</span><span class="fact w">回开始门那道题作废：'+vd.slice(6)+' 没答就合入了，范围按原约定没变</span>' : open
    ? '<span class="verdict">基础范围已开工 <span class="sub">· 旧线索要不要补扫：回开始门等你重新授权</span></span><span class="fact w">没答之前按原约定做，不扩大范围</span>'
    : s ? '<span class="verdict">已开工</span><span class="fact">回开始门 1 次：'+(s.v==='A' ? '你选 A，范围没变' : '你选 B，范围加上旧线索（新增验收 C8）')+'</span><button class="fact" data-jump="#b-ans">落实你的答案 2 条</button>'
    : '<span class="verdict">已开工</span><button class="fact" data-jump="#b-fact">事实更正 1 条，范围不变</button><button class="fact" data-jump="#b-ans">落实你的答案 1 条</button><span class="muted small" style="margin-left:auto">没有要回开始门的</span>';
  $$('#b-var button').forEach(function(b){ var v=b.dataset.bvar; b.classList.toggle('on', v==='0' ? bAsk==='0' : v==='1' ? open : (s && s.v===v)); });
}

/* ---------- 放行门：一份数据模型 REL ----------
   REL.head      这一版（当前提交）
   REL.runs      检查运行：{commit, pipeline, at, at2, done, res:{C1:'pass'|'fail'}, log}；缺 key = 这次运行没有这项结果
                 必过检查只看这一版那次运行：都要有 pass；fail 或缺失一律不能合；上一版的通过记录不算数
   REL.verifs    偏离那处的端到端验证记录：{id, commit, at, log}；这一版没有记录时如实写「这一版还没验证」
   REL.touch     新提交又改到某处偏离：{from, to, file, ready}；只提示，不要求操作
   REL.devs      偏离：kind 'dev' 和约定不一样 / 'info' 智能体自己定的（知会，可推翻）
   REL.events    事件：ask 追问 / back 打回这处 / backundo / rejall 整单打回 / rejundo / merge / conflict
   没有「认可」：偏离只提示、不拦合入。 */
var REL, REL0 = null, TK = 'gix-10011', TD = null, RELS = {}, W_READY = false;
var BASECHECKS = [
  ['C1','记一句和 L-28 同义的话，先列出它','report-c1','同义线索没被先列出','查重先列同义线索尚无验证结果'],
  ['C2','改写结论后原话和历史都在','report-c2','改写结论后原话或历史丢了','改写结论尚无验证结果'],
  ['C3','并入后任务页看得到追加范围','report-c3','并入后任务页看不到追加范围','并入任务尚无验证结果'],
  ['C4','同主题超 6 条提醒','report-c4','同主题超 6 条不提醒','攒批提醒尚无验证结果'],
  ['C5','自建任务标「智能体自建」进等你','report-c5','自建任务没进「等你」','自建任务进「等你」尚无验证结果'],
  ['C6','叫停要写理由，能改回','report-c6','叫停不写理由也能关','叫停写理由尚无验证结果'],
  ['C7','两人同时立项同一批线索，只建出一个任务','report-c7','并发立项会建出重复任务','并发立项尚无验证结果']];
var C8 = ['C8','扫完 46 条旧线索，出疑似重复卡','report-c8','旧线索补扫没出卡','新增验收 C8（旧线索补扫）还没结果'];
var CHECKS = BASECHECKS.slice(), CHK = {};
function gixChecks(){ var s = RAS['gix-10011']; return BASECHECKS.concat(s && s.v==='B' ? [C8] : []); }
/* 每次运行记下当时的检查集合：历史运行保留当时的范围和结果，不随后来的授权补成通过，也不因撤销被删掉。
   B 的历史变体（开工核对时就答了）配样例报告；现在才答的 B，已有的运行都没有 C8，要等新运行。 */
function applyAuthRuns(R){ var s = RAS['gix-10011'];
  R.runs.forEach(function(r){ r.checks = BASECHECKS.map(function(c){ return c[0]; });
    if(s && s.v==='B' && s.hist){ r.checks.push('C8'); if(r.done){ r.res.C8 = 'pass'; r.log.C8 = PASSLOG.C8(0).concat(['样例报告 · 验的是 '+r.commit+' · 流水线 '+r.pipeline]); } }
    else { delete r.res.C8; delete r.log.C8; } }); }
function defOf(id){ if(CHK[id]) return CHK[id]; if(TD){ var c = TD.checks.filter(function(x){ return x.id===id; })[0]; return c ? [c.id, c.name, 'rep:'+c.id, c.fail || c.name+'没过', c.none || c.name+' 尚无验证结果'] : null; } return id==='C8' ? C8 : null; }
function runChecks(r){ return r.checks ? r.checks.map(defOf).filter(Boolean) : CHECKS; }
function setChk(){ CHK = {}; CHECKS.forEach(function(c){ CHK[c[0]] = c; }); }
var PASSLOG = {
  C1:function(k){ return ['输入：并进任务后显示成功，其实没并','候选 1：L-28 并入在做的任务返回成功，但什么都没变（字面重合 7 处）','候选 2：gix#10011 线索到任务的入口（在做）','✓ L-28 排第 1 ('+(19+k)+'ms)',' Tests  1 passed (1)']; },
  C2:function(k){ return ['✓ 改写后原话和历史都在 ('+(15+k)+'ms)',' Tests  1 passed (1)']; },
  C3:function(k){ return ['✓ 并入后任务页看得到追加范围 ('+(31+k)+'ms)',' Tests  1 passed (1)']; },
  C4:function(k){ return ['✓ 同主题超 6 条提醒 ('+(11+k)+'ms)',' Tests  1 passed (1)']; },
  C5:function(k){ return ['✓ 自建任务标「智能体自建」进等你 ('+(23+k)+'ms)',' Tests  1 passed (1)']; },
  C6:function(k){ return ['✓ 叫停要写理由，能改回 ('+(17+k)+'ms)',' Tests  1 passed (1)']; },
  C7:function(k){ return ['✓ 两边同时确认同一批线索只建一个任务 ('+(408+k*3)+'ms)','✓ 后到的一方拿到已建任务的 iid ('+(36+k)+'ms)',' Tests  2 passed (2)']; },
  C8:function(k){ return ['运行范围：46 条待立项线索（11-18 10:40 那一刻的快照）','✓ 46 条两两比过','✓ 出疑似重复卡 8 组 ('+(1200+k*10)+'ms)',' Tests  2 passed (2)']; }};
var FAILLOG = {C7:['✗ 两边同时确认同一批线索只建一个任务 (397ms)','    期望建出 1 个任务，实际建出 2 个（gix#10019、gix#10020）','    at intake/service.ts:118  confirm()','✓ 后到的一方拿到已建任务的 iid (41ms)',' Tests  1 failed | 1 passed (2)']};
function mkRun(commit, pipeline, at, at2, res, k){
  var r = {commit:commit, pipeline:pipeline, at:at, at2:at2||null, done:!!res, res:res||{}, log:{}};
  if(res) fillLog(r, k);
  return r;
}
function fillLog(r, k){ r.log = {}; CHECKS.forEach(function(c){ var x = r.res[c[0]]; if(x==='pass') r.log[c[0]] = PASSLOG[c[0]](k); else if(x==='fail') r.log[c[0]] = FAILLOG[c[0]] || ['✗ 未通过']; }); }
function finishRun(r, res, k){ r.done = true; r.res = res; fillLog(r, k); }
var E2ELOG = function(k){ return ['本机冒烟封存报告 · 端到端 · 只验到：并入 + 任务范围更新（不验通知：通知在线索 L-36 里，还没做）','✓ 立项卡选「指向已有任务」gix#10011，线索 L-36','✓ L-36 状态 → 已并入（taskId = 10011）','✓ gix#10011 的任务范围多了 1 条（内容是 L-36 的原话）',' Tests  3 passed (3) · '+(2.1+k/10).toFixed(1)+'s']; };
function allPass(){ var r = {}; CHECKS.forEach(function(c){ r[c[0]] = 'pass'; }); return r; }
function tmin(x){ var p = x.slice(6).split(':'); return (+p[0])*60 + (+p[1]); }
function lastT(){ var m = 0; REL.runs.forEach(function(r){ m = Math.max(m, tmin(r.at), r.at2 ? tmin(r.at2) : 0); }); REL.events.forEach(function(e){ m = Math.max(m, tmin(e.at)); }); REL.verifs.forEach(function(v){ m = Math.max(m, tmin(v.at)); }); return m; }
function scenario(v){
  CHECKS = gixChecks(); setChk();
  REL = {name:v, head:'52ef697', conflict:false, rejAsk:false, backAsk:false, askOpen:false, clock:0, regress:false, prevRegress:null, x1Change:true,
    runs:[mkRun('52ef697','#8812','11-18 15:26','11-18 15:29',allPass(),0)],
    verifs:[{id:'V-207', commit:'52ef697', at:'11-18 15:30', log:E2ELOG(0)}],
    touch:null, devs:[{id:'x1', kind:'dev'}, {id:'n1', kind:'info'}], events:[]};
  var touched = function(){ REL.head = '7a1c2e0'; REL.runs.push(mkRun('7a1c2e0','#8840','11-18 16:02')); REL.touch = {from:'52ef697', to:'7a1c2e0', file:'intake/service.ts', ready:true}; };
  var newRun = function(res){ touched(); var r = REL.runs[1]; r.at2 = '11-18 16:18'; finishRun(r, res, 3); };
  if(v==='nodev'){ REL.devs = [{id:'n1', kind:'info'}]; REL.x1Change = false; REL.verifs = []; }
  if(v==='conflict'){ REL.conflict = true; REL.events.push({type:'conflict', at:'11-18 15:31'}); }
  if(v==='stale') touched();
  if(v==='passed') newRun(allPass());                                   /* 检查都过了，但偏离那处的端到端还没在 7a1c2e0 上验 */
  if(v==='failed'){ var f = allPass(); f.C7 = 'fail'; newRun(f); REL.regress = true; }
  if(v==='missing'){ var g = allPass(); delete g.C5; newRun(g); }
  if(v==='refail'){ var f2 = allPass(); f2.C7 = 'fail'; newRun(f2); REL.prevRegress = '7a1c2e0'; REL.head = '9c4e1b2'; REL.runs.push(mkRun('9c4e1b2','#8851','11-18 16:30')); }
  if(v==='back'){ REL.events.push({type:'ask', dev:'x1', at:'11-18 15:36', q:'选已有任务时并进去，原来立项卡上勾的范围还算数吗？', a:'不算数：并进去的线索只追加范围，立项卡上其余内容不生效。'}, {type:'back', dev:'x1', at:'11-18 15:40'}); }
  if(v==='rejected'){ REL.events.push({type:'rejall', at:'11-18 15:40', note:'立项卡指向已有任务这块先别做，单独立项再说'}); }
  if(v==='merged'){ REL.events.push({type:'merge', at:'11-18 15:42'}); }
  applyAuthRuns(REL); var sB = RAS['gix-10011'];
  delete RAVOID['gix-10011'];
  REL.clock = Math.max(lastT(), 15*60+34, sB ? tmin(sB.at) : 0);
}
function clockTxt(){ var h = Math.floor(REL.clock/60), m = REL.clock%60; return (h<10?'0':'')+h+':'+(m<10?'0':'')+m; }
function now(){ REL.clock += 2; var h = Math.floor(REL.clock/60), m = REL.clock%60; return (REL.day||'11-18')+' '+(h<10?'0':'')+h+':'+(m<10?'0':'')+m; }
function lastDone(){ var d = REL.runs.filter(function(r){ return r.done; }); return d[d.length-1] || null; }
function headRun(){ var r = REL.runs.filter(function(x){ return x.commit===REL.head; }); return r[r.length-1] || null; }
function prevRun(){ var d = REL.runs.filter(function(r){ return r.done && r.commit!==REL.head; }); return d[d.length-1] || null; }
function isStale(){ var r = headRun(); return !r || !r.done; }
function resOf(id){ var r = headRun(); return (!r || !r.done) ? 'run' : (r.res[id] || 'none'); }
function runBad(r){ return CHECKS.filter(function(c){ return r.res[c[0]]!=='pass'; }); }
function badChecks(){ var r = headRun(); if(!r || !r.done) return []; return runBad(r); }
function passN(){ return CHECKS.length - badChecks().length; }
function badTxt(c){ return resOf(c[0])==='fail' ? (c[3]) : c[4]; }
function runTxt(r){ var cs = runChecks(r), b = cs.filter(function(c){ return r.res[c[0]]!=='pass'; }); return b.length ? (cs.length-b.length)+'/'+cs.length+'，'+b.map(function(c){ return r.res[c[0]]==='fail' ? c[3] : c[4]; }).join('、') : cs.length+'/'+cs.length+' 通过'; }
function chkSum(){ if(isStale()){ var p = prevRun(); return '这一版 '+REL.head+' 运行中'+(p ? '；上一版 '+p.commit+' '+runTxt(p)+'（不算这一版）' : ''); }
  var b = badChecks(); return '这一版 '+REL.head+' '+passN()+'/'+CHECKS.length+(b.length ? ' · '+b.map(badTxt).join('、') : ' 通过'); }
function verifFor(c){ var v = REL.verifs.filter(function(x){ return x.commit===c; }); return v[v.length-1] || null; }
function lastVerif(){ return REL.verifs[REL.verifs.length-1] || null; }
function devOf(kind){ return REL.devs.filter(function(d){ return d.kind===kind; })[0] || null; }
function devsOf(kind){ return REL.devs.filter(function(d){ return d.kind===kind; }); }
function closed(){ var s = false; REL.events.forEach(function(e){ if(e.type==='rejall') s = true; if(e.type==='rejundo') s = false; }); return s; }
function mergedEv(){ return REL.events.filter(function(e){ return e.type==='merge'; })[0] || null; }
function isBack(id){ var b = false; REL.events.forEach(function(e){ if(e.dev!==id) return; if(e.type==='back') b = true; if(e.type==='backundo') b = false; }); return b; }
function asksOf(id){ return REL.events.filter(function(e){ return e.type==='ask' && (e.dev||null)===(id||null); }); }
function devState(d){ if(mergedEv()) return 'merged'; if(closed()) return 'closed'; if(isBack(d.id)) return 'back'; return 'open'; }
function lastRej(){ var r = null; REL.events.forEach(function(e){ if(e.type==='rejall') r = e; }); return r; }
function agentShort(){ return TD ? (TD.agent||'智能体').split(' · ')[0].replace('（待领）','智能体') : 'codex'; }

/* 偏离那处这一版有没有验证记录（gix#10011：x1 看端到端验证，n1 看 C1） */
function devVerified(d){
  if(TD){ var dd = devById(d.id) || d; if(!dd.verify) return null; var r = resOf(dd.verify); return r==='pass' ? true : false; }
  if(d.id==='x1') return !!verifFor(REL.head);
  if(d.id==='n1') return resOf('C1')==='pass';
  return null; }
function unverifiedN(){ return devsOf('dev').filter(function(d){ return devState(d)!=='back' && devVerified(d)===false; }).length; }
function devLine(){ var n = devsOf('dev').length; if(!n) return ''; var u = unverifiedN(); return '有 '+n+' 处和约定不一样（没回开始门问你）'+(u ? '，其中 '+u+' 处这一版还没验证' : ''); }

/* ---------- 结论：唯一的优先级 ----------
   已合入 → 已整单打回 → 打回的那处还没撤出 → 和主干冲突 / 这一版检查还在跑 / 必过的检查没过或没结果 → 可以合（有偏离也能合） */
function blockerText(){
  if(TD) return gBlocker();
  var b = badChecks();
  if(!REL.conflict && !isStale() && b.length===1 && b[0][0]==='C8' && resOf('C8')==='none') return '新增验收 C8（旧线索补扫）还没结果，codex 在做（约半天）';
  return REL.conflict ? '和主干冲突 1 处，codex 在同步' : isStale() ? '这一版 '+REL.head+' 的检查还在跑' : b.length ? b.map(badTxt).join('、')+(b.some(function(c){ return resOf(c[0])==='fail'; }) ? '，codex 在修' : '，codex 在补跑') : ''; }
function gate(){
  if(TD) return gGate();
  var mg = mergedEv(); if(mg) return {k:'merged', can:false, main:'已合入', sub:mg.at+(mg.commit ? ' · 合入的是 '+mg.commit : '')};
  if(closed()){ var rj = lastRej(); return {k:'rejected', can:false, main:'已整单打回', sub:'本轮结束，任务回到执行中'+(rj.note ? '；你的意见：「'+esc(rj.note)+'」' : '')}; }
  var bk = REL.devs.filter(function(d){ return isBack(d.id); })[0];
  if(bk) return {k:'back', can:false, main:'不能合', sub:'等 codex 撤出你打回的那处（约 30 分钟），撤完重跑检查'};
  var b = blockerText(), dl = devLine();
  if(b) return {k:'blocked', can:false, main:'不能合', sub:b+'，你现在不用做什么'+(dl ? '；另外'+dl : '')};
  return {k:'ok', can:true, main:'可以合', sub: dl || '和约定一致', dev: !!dl};
}
function verdictHTML(){ var g = gate(), fine = g.can || g.k==='merged' || g.k==='rejected' || g.k==='none' || g.k==='start';
  return '<span class="verdict v-'+g.k+(g.dev ? ' v-okdev' : '')+(fine ? '' : ' no')+'">'+g.main+(g.sub ? ' <span class="sub">· '+g.sub+'</span>' : '')+'</span>'; }
function verLabel(){ return isStale() ? REL.head+'（这一版，运行中）' : REL.head+'（这一版）'; }
function verShort(){ var hr = headRun(); return isStale() ? REL.head+' 运行中' : REL.head+' · 流水线 '+hr.pipeline; }

/* 顶部条三件事实：检查（验的是哪一版）· 换模型审核 · 和主干冲突没有 */
function reviewFact(){
  if(TD){ var rv = TD.review||{};
    if(rv.skip) return '<button class="fact w" data-jump="#ev-review">审核：智能体判断任务很简单，免了 · 看理由 ›</button>';
    if(rv.open) return '<button class="fact w" data-src="tl">换模型审核 '+rv.n+' 条，'+rv.open+' 条没结论</button>';
    return '<span class="fact">换模型审过 · '+(rv.n===1 ? '1 条意见，有结论' : rv.n+' 条都有结论')+'</span>'; }
  return REL.regress ? '<button class="fact x" data-src="report-c7">换模型审核：1 条回归</button>' : REL.prevRegress ? '<button class="fact w" data-src="report-c7">换模型审核：1 条回归待复验</button>' : '<button class="fact" data-src="report-review">换模型审过 · 22 条都有结论</button>'; }
function checksFact(){
  var bad = badChecks(), p = prevRun(), n = CHECKS.length, g = TD ? 'gate' : 'report-checks';
  if(mergedEv()){ var d = lastDone(); return '<button class="fact'+(runBad(d).length ? ' x' : '')+'" data-src="'+g+'">合入前检查 '+(n-runBad(d).length)+'/'+n+'，验的是 '+d.commit+'</button>'; }
  if(isStale()) return '<button class="fact x" data-src="'+g+'">检查：这一版 '+REL.head+' 运行中'+(p ? '（上一版 '+p.commit+' '+(n-runBad(p).length)+'/'+n+'，不算这一版）' : '')+'</button>';
  if(bad.length) return '<button class="fact x" data-src="'+bad[0][2]+'" data-fail>检查 '+passN()+'/'+n+' · 这一版 '+REL.head+' ›</button>';
  return '<button class="fact" data-src="'+g+'">检查 '+n+'/'+n+' · 验的是这一版 '+REL.head+'</button>'; }
function mergeFact(){ return REL.conflict ? '<button class="fact x" data-src="'+(TD ? 'tconflict' : 'conflict')+'">和主干冲突 1 处 ›</button>' : (mergedEv() || isStale()) ? '' : '<span class="fact">与主干无冲突</span>'; }
function factsHTML(){ if(TD && TD.nomr) return ''; return checksFact() + reviewFact() + mergeFact(); }
function rejConfirmHTML(){ var mr = TD ? TD.mr : '!10007'; return '<div class="inline-confirm" style="width:100%">整单打回：这次合入停止，本轮结束，任务回到执行中（预计半天起，看你的意见要改多少；打回这处只要约 30 分钟），'+agentShort()+' 按你写的意见改；现有改动留在 '+mr+' 的分支上，不删。<input class="infx" placeholder="打回的意见（可不写）"><div class="acts"><button class="btn p" data-act="rejallyes">确认整单打回</button><button class="btn g" data-act="rejallno">取消</button></div></div>'; }
function askBtn(dev){ return '<button class="btn" data-act="ask"'+(dev ? ' data-dev="'+dev+'"' : '')+'>'+(dev ? '追问' : '看不懂？追问')+'</button>'; }
function qboxHTML(dev){ var open = REL.askOpen===(dev||'top');
  var th = asksOf(dev).map(function(e){ return '<div class="qthread"><div class="q">你 '+e.at.slice(6)+' 追问：「'+esc(e.q)+'」</div><div>'+(e.a ? agentShort()+' 答：'+esc(e.a) : '<span class="muted">已发给 '+agentShort()+'，回答会出现在这里，也记进时间线（原型演示）</span>')+'</div></div>'; }).join('');
  return th + (open ? '<div class="qbox"><b>追问'+(dev ? '这一处' : '这个任务')+'</b><input class="infx" data-askin placeholder="哪里看不懂，直接问；回答记进时间线"><div class="acts"><button class="btn p" data-act="asksend"'+(dev ? ' data-dev="'+dev+'"' : '')+'>发给 '+agentShort()+'</button><button class="btn g" data-act="askno">取消</button></div></div>' : ''); }
function barHTML(){
  var g = gate(), v = verdictHTML(), f = factsHTML();
  if(TD) return gBar(g, v, f);
  if(g.k==='merged'){ var nd = devsOf('dev').length; return v + f + (nd ? '<span class="fact w">合入时有 '+nd+' 处和约定不一样</span>' : '<span class="fact">合入时和约定一致</span>') + '<span class="acts"><button class="btn" data-src="irrev">回退怎么做 ›</button></span>'; }
  if(g.k==='rejected') return v + '<span class="acts"><button class="btn" data-act="rejundo">撤销整单打回</button></span>';
  var devJump = g.dev ? '<button class="fact w" data-godev="x1">和约定不一样 1 处 · 去看 ›</button>' : '';
  f = devJump + f;
  var acts = askBtn() + '<button class="btn" data-act="rejall">整单打回…</button>' + '<button class="btn'+(g.can?' p':'')+'"'+(g.can?' data-act="mergeask"':' disabled')+'>去 GitLab 合入</button>';
  return v + f + '<span class="acts">'+acts+'</span>' + (REL.rejAsk ? rejConfirmHTML() : '') + (REL.mergeAsk ? mergeConfirmHTML() : '');
}
var UNDO = '<b>撤回</b><span>单条：线索页「移出任务」，随时</span><span>整批：回退合入请求后还要写迁移删 2 列、重新分发技能（合入后新写的结论会丢，在跑的智能体要重连）<button class="link" data-src="irrev">›</button></span>';
function xBadge(){ var m = devOf('dev'); if(!m) return '✓'; return devState(m)==='back' ? '↩' : '!'; }
function vRow(d){
  if(d.id==='x1'){ var v = verifFor(REL.head), o = lastVerif();
    return '选已有任务 → 线索并入 → 任务范围更新：'+(v ? (mergedEv() ? '合入的那一版 ' : '这一版 ')+REL.head+' ✓ <button class="src" data-src="report-x1">本机冒烟报告 '+v.id+'</button>' : '<b class="no2">这一版 '+REL.head+' 还没验证</b>'+(o ? '（上一版 '+o.commit+' ✓，不算这一版）<button class="src" data-src="report-x1">旧报告 '+o.id+'</button>' : '')); }
  var r = resOf('C1'); return '约定的验收「记一句和 L-28 同义的话，先列出它」：'+(r==='pass' ? '这一版 '+REL.head+' ✓' : r==='run' ? '<b class="no2">这一版 '+REL.head+' 运行中</b>' : '<b class="no2">这一版没有通过记录</b>')+' <button class="src" data-src="report-c1">报告</button>'; }
function devActs(d, info){
  var s = devState(d), id = d.id;
  if(s==='merged') return '<div class="state">合入时这处和约定不一样，你看过后合入了。出问题：线索页点「移出任务」；整批回退见「回退怎么做」。</div>';
  if(s==='closed'){ var rj = lastRej(); return '<div class="state">本轮已结束（你整单打回'+(rj && rj.note ? '，意见：「'+esc(rj.note)+'」' : '')+'）。撤销整单打回后恢复。</div>'; }
  if(s==='back') return '<div class="state">'+(info ? '已推翻：codex 改回约定的做法（同义词表写在代码里），约 10 分钟，改完重跑检查' : '已打回这处：codex 撤出这块改动（约 30 分钟）并重跑检查；撤出的改动拆成新任务进你的「等你」')+' · <button class="link" data-act="undo" data-dev="'+id+'">撤销</button></div>';
  if(REL.backAsk===id) return '<div class="inline-confirm">'+(info ? '推翻：codex 改回约定的做法（同义词表写在代码里，不让项目配置），约 10 分钟，改完重跑检查。其余改动不动。' : '打回这处：codex 撤出「指向已有任务时也并入」这块改动（约 30 分钟），重跑检查；撤出的改动拆成新任务进你的「等你」。其余改动不动。打回期间不能合。')+'<div class="acts"><button class="btn p" data-act="backyes" data-dev="'+id+'">确认'+(info?'推翻':'打回这处')+'</button><button class="btn g" data-act="backno" data-dev="'+id+'">取消</button></div></div>';
  return '<div class="acts" style="margin-top:8px">'+askBtn(id)+'<button class="btn" data-act="back" data-dev="'+id+'">'+(info ? '推翻…' : '打回这处…')+'</button></div>';
}
function touchHTML(d){ var t = REL.touch; if(!t || d.id!=='x1' || mergedEv()) return '';
  return '<div class="touch">'+(t.to===REL.head ? '这处在最新一版又改过' : '这处在 '+t.to+' 又改过（最新的 '+REL.head+' 没再碰这处）')+' · <button class="src" data-src="diff-touch">看差异 '+t.from+' → '+t.to+'</button> <span class="muted small">只是提示，不用你做什么</span></div>'; }
function mustCard(ctx){
  var d = devOf('dev'), xb = xBadge();
  return '<div class="card must" data-focus="x1"><div class="cat noback">③ 范围变了 · 没回开始门问你</div><button class="hd"><span class="bd">'+xb+'</span>立项卡指向已有任务时也会并入'+(ctx==='m'?'':'<span class="loc">⌖ 在图上看</span>')+'</button>'+
    '<dl class="kv"><dt>约定</dt><dd>不改立项流程 <button class="src" data-src="anchor-out2">开工约定 · 不做第 2 条</button> '+ORG.you+'</dd>'+
    '<dt>实际</dt><dd>立项卡选「指向已有任务」时，线索并进那个任务 <button class="src" data-src="diff-x1">看改动</button></dd>'+
    '<dt>为什么</dt><dd>不改，立项仍报假成功（L-28 的另一半）</dd>'+
    '<dt>影响</dt><dd><b>会波及：</b>被选中的那个在做的任务，它的范围会多出这批线索；领着它的智能体下次同步时才看到<br><b>最坏：</b>立项时选错了任务，线索并进不相干的在做任务，那个任务没经人同意就变大<br><b>兜底：</b>没有自动兜底，被并入的任务不会自动回开始门；只能在线索页「移出任务」。「并入后通知在做的智能体」还在线索 L-36 里没做</dd>'+
    '<dt>打回代价</dt><dd>打回这处约 30 分钟，其余改动不受影响，重跑检查；撤出的改动拆成新任务「立项卡指向已有任务时也并入」进你的「等你」。不打回就上线这条没有兜底的新路径</dd>'+
    '<dt>核实</dt><dd class="vrow">'+vRow(d)+'</dd></dl>'+touchHTML(d)+qboxHTML('x1')+devActs(d, false)+'</div>';
}
function infoCard(ctx){
  var d = devOf('info');
  return '<div class="card info" data-focus="n1"><button class="hd"><span class="bd i">i</span>同义词表改成项目可配'+(ctx==='m'?'<span class="loc">展开 ›</span>':'<span class="loc">⌖ 在图上看</span>')+'</button>'+
    '<div class="infobody" hidden><dl class="kv"><dt>约定</dt><dd>查重先按字面，同义说法用一张小同义词表补（表写在代码里） <button class="src" data-src="anchor-ai">开工约定 · 智能体定的</button> '+ORG.ai+'</dd>'+
    '<dt>实际</dt><dd>同义词表挪进项目配置，项目管理员能自己加词（默认 12 组，如「并入 / 合并」） <button class="src" data-src="diff-syn">看改动</button></dd>'+
    '<dt>为什么</dt><dd>换模型审核：不同项目说法不一样，写死在代码里每加一个词都要改代码</dd>'+
    '<dt>影响</dt><dd><b>会波及：</b>只有改了配置的项目<br><b>最坏：</b>加了太宽的词，候选变多（你选的「宁可多提示」本来就偏多）<br><b>兜底：</b>删掉配置就回到默认 12 组</dd>'+
    '<dt>推翻代价</dt><dd>约 10 分钟，改回写在代码里的表；其余不受影响，不拆新任务</dd>'+
    '<dt>核实</dt><dd class="vrow">'+vRow(d)+'</dd></dl>'+qboxHTML('n1')+devActs(d, true)+'</div></div>';
}
function authLines(){
  if(TD) return gAuth();
  var s = RAS['gix-10011'];
  var s36 = RAS['L36-10011'], l36 = A0PEND ? '<div class="authline">'+(s36 ? '记线索发起的并入：你 '+s36.at+' 选了'+(s36.v==='B' ? '并入，范围追加「并入后通知在做的智能体」' : '不并入') : '记线索发起的并入还没答（授权前不并入，不影响合入） <a class="link" href="#r@L36-10011">去看 ›</a>')+'</div>' : '';
  return l36 + authLine10011(s); }
function authLine10011(s){
  if(RAVOID['gix-10011']) return '<div class="authline">回开始门 1 次，没答就合入了：这道题 '+RAVOID['gix-10011'].slice(6)+' 作废，范围没变</div>';
  if(s===undefined || s===null){ return bAsk==='1' ? '<div class="authline">回开始门 1 次，还没答：旧线索要不要补扫（没答前按原约定做，不影响合入） <a class="link" href="#r@gix-10011">去看 ›</a></div>' : ''; }
  var rl = function(id){ var x = resOf(id); return x==='pass' ? REL.head+' ✓' : x==='run' ? '这一版运行中' : x==='fail' ? '✗ 没过' : '<b class="no2">还没结果</b>'; };
  return '<div class="authline">'+(s.v==='A' ? '回开始门 1 次：旧线索只管新记的，范围没变 · <span class="ok2">你 '+s.at+' 定的</span>' : '范围改过 1 次：补扫 46 条旧线索 · <span class="ok2">你已授权（'+s.at+'）</span> → C8：'+rl('C8')+' <button class="src" data-src="report-c8">报告</button><div class="small muted">那 12 条假并入要不要给 3 个在做任务补范围，由它们各自回开始门问，不在这次授权里。</div>')+' <button class="src you" data-src="ra10011">来历</button></div>';
}
function rightHTML(){
  if(TD) return gRight();
  var m = devOf('dev'), i = devOf('info');
  var h = '<div class="lbl">和开始时定的对照 <span class="r">偏离只提示，不拦合入；合不合由你定</span></div>';
  h += authLines();
  if(m) h += '<div class="cgrp"><b>和约定不一样 · 1 处</b><span class="sub2">没回开始门就改了，写清改前改后</span></div>'+mustCard('d');
  else h += '<div class="cgrp"><b>和约定不一样 · 0 处</b></div>';
  if(i) h += '<div class="cgrp"><b>智能体自己定的 · 1 处</b><span class="sub2">知会，可推翻</span></div>'+infoCard('d');
  var s0 = RAS['gix-10011'], ch = s0 && s0.v==='B' ? 1 : 0, okn = 11 - (m ? 1 : 0) - (i ? 1 : 0) - ch;
  h += '<div class="okline">开工约定 11 条（立项认可的 9 条 + 第 1 题答案 + 智能体定的 1 条）：一致 '+okn+' · 和约定不一样 '+(m ? 1 : 0)+' · 智能体定的改了 '+(i ? 1 : 0)+(ch ? ' · 回开始门授权改了 1' : '')+' · <button class="link" data-src="cmp10011">看开工约定新旧 ›</button></div>';
  return h;
}
SRC['cmp10011'] = {t:'开工约定新旧', s:'gix#10011', fn:function(){ return cmpHTML(); }};
/* 开工时的完整任务理解：只读重放开始门那一刻——来历、当初要做的、原来怎样、开工约定（开工时的版本）、开工那一笔；放行门首层只放一句话，详的在这里 */
SRC['start'] = {t:'开工时的完整任务理解', tfn:function(){ return '开工时的完整任务理解'; }, s:'只读 · 开始门那一刻定下的，之后的变化看「开工约定新旧」', fn:function(){ return startHTML(); }};
function startHTML(){
  var sec = function(h, b){ return '<div class="blk" style="margin-bottom:10px"><div class="bl">'+h+'</div>'+b+'</div>'; };
  if(!TD) return sec('怎么定下来的', ORG.you+' K-20 立项时你认可的 9 条 + 第 1 题（11-18 09:55 立项，10:02 开工约定定稿）· <a class="link" href="#a">重放立项卡 K-20 ›</a>')+
    sec('当初要做的', wasHTML())+
    sec('开工约定（开工时的版本）', '<div class="small">11 条：立项认可的 9 条 + 第 1 题答案 + 智能体定的 1 条。逐条原文和来历在「开工约定新旧」左栏。</div><button class="link" data-src="cmp10011">看开工约定逐条 ›</button>');
  var c = TD.contract||[], f = TD.flow||[], t0 = (TD.tl||[])[0];
  return sec('怎么定下来的', ORG[TD.origin||'you']+(TD.startNote ? '<div class="small" style="margin-top:4px">'+TD.startNote+'</div>' : ''))+
    sec('当初要做的', '<b>'+esc(TD.goal||'')+'</b>')+
    (f.length ? sec('原来怎样（和方案图解的每一行对齐）', '<ul class="small" style="margin:0;padding-left:18px">'+f.map(function(l){ return '<li><b>'+l[0]+'：</b>'+(l[1][0] ? l[1][0][0] : '')+'</li>'; }).join('')+'</ul>') : '')+
    sec('开工约定（开工时的版本，逐条带来历）', c.length ? '<dl class="kv">'+c.map(function(r){ return '<dt>'+r[0]+'</dt><dd>'+r[1]+' '+ORG[r[4]||'you']+'</dd>'; }).join('')+'</dl>' : '<span class="muted small">还没有开工约定。</span>')+
    (t0 ? sec('开工那一笔', '<span class="muted small">'+t0[0]+'</span> '+t0[1]) : '')+
    '<div class="small"><button class="link" data-src="cmp">后来改了哪些 → 开工约定新旧 ›</button> · <span class="muted">issue 原文在 GitLab '+TD.ref+'</span></div>';
}
/* 证据：谁取的、验的是哪一版；换模型审核；撤回 */
var HOWSRC = {'单测':'GitLab 自动测试报告','真机':'真机平台原始报告','真机录音':'真机平台原始报告','冒烟':'本机冒烟封存报告','人工听':'人勾选','人工看':'人勾选','流水线':'GitLab 流水线'};
function resCell(id, why){ var x = resOf(id), p = prevRun();
  if(x==='run') return '<span class="wait2">运行中</span>'+(p ? '<div class="who">上一版 '+p.commit+' '+(p.res[id]==='pass' ? '✓' : p.res[id]==='fail' ? '✗' : '没有结果')+'，不算</div>' : '');
  if(x==='pass') return REL.head+' ✓';
  if(x==='fail') return '<span class="bad2">'+REL.head+' ✗ 没过</span>';
  return '<span class="bad2">没有结果</span>'+(why ? '<div class="who">'+why+'</div>' : ''); }
function evidHTML(){
  if(TD) return gEvid();
  var okc = CHECKS.filter(function(c){ return resOf(c[0])==='pass'; }), exc = CHECKS.filter(function(c){ return resOf(c[0])!=='pass'; });
  if(isStale()){ var pv = prevRun(); okc = []; exc = []; }
  var stl = isStale() ? '<tr><td>'+CHECKS.length+' 项必过检查<div class="who">证据：GitLab 自动测试报告（GIX 自己取）</div></td><td class="r"><span class="wait2">这一版 '+REL.head+' 运行中</span>'+(pv ? '<div class="who">上一版 '+pv.commit+' '+runTxt(pv)+'，不算这一版</div>' : '')+'</td><td class="r"><button class="link" data-src="report-checks">合入门报告</button></td></tr>' : '';
  var rows = stl + (okc.length ?'<tr><td>'+(exc.length ? '其余 ' : '')+okc.length+' 项必过检查都通过<div class="who">证据：GitLab 自动测试报告（GIX 自己取）</div><details class="more"><summary class="small">逐项看 ›</summary><div class="small">'+okc.map(function(c){ return c[0]+' '+c[1]+' <button class="link" data-src="'+c[2]+'">原始报告</button>'; }).join('<br>')+'</div></details></td><td class="r">'+(mergedEv() ? '验的是 ' : '这一版 ')+REL.head+' ✓</td><td class="r"><button class="link" data-src="report-checks">合入门报告</button></td></tr>' : '')+
    exc.map(function(c){ return '<tr><td>'+c[1]+'<div class="who">'+c[0]+' · 必过 · 证据：GitLab 自动测试报告（GIX 自己取）</div></td><td class="r">'+resCell(c[0])+'</td><td class="r"><button class="link" data-src="'+c[2]+'">原始报告</button></td></tr>'; }).join('');
  if(REL.x1Change){ var v = verifFor(REL.head), o = lastVerif(); rows += '<tr><td>偏离那处：选已有任务 → 线索并入<div class="who">V-207 验并入和范围更新，没有验通知 · 不是必过项 · 证据：本机冒烟封存报告（工具跑完封存，记着验的是哪一版）</div></td><td class="r">'+(v ? REL.head+' ✓' : '<span class="wait2">这一版还没验证</span>'+(o ? '<div class="who">上一版 '+o.commit+' ✓，不算</div>' : ''))+'</td><td class="r"><button class="link" data-src="report-x1">'+(v ? '报告 '+v.id : o ? '旧报告 '+o.id : '—')+'</button></td></tr>'; }
  return '<div class="lbl">能信吗 · 证据是 GIX 自己去取的 <span class="r"><a class="link" href="#c2">展开检查项和审核 ↓</a></span></div><table class="evtbl">'+rows+
    '<tr><td>换模型审核<div class="who">执行端 codex 写完，GIX 拉起 Claude Code 只读审</div></td><td class="r" colspan="2">'+(REL.regress ? '<span class="bad2">5 轮 22 条：1 条回归</span>' : REL.prevRegress ? '<span class="wait2">1 条回归待复验</span>' : '5 轮 · 22 条都有结论')+' <button class="link" data-src="report-review">审核记录</button></td></tr></table>'+
    '<div class="undo" style="margin-top:10px">'+UNDO+'</div>';
}
/* 还没有合入请求（还在复现、还没交方案）的任务：首层只讲当初要做的、现在进行到哪、停在对话里等人；不套「改完会怎样 / 方案图解 / 对照 / 证据」 */
function noPlan(){ return !!(TD && TD.nomr); }
function wasHTML(){ return '把线索到任务这条路上的 5 处断点补上。原来是这样（编号和下面方案图解的节点对齐）：<ol class="was">'+ROWS.map(function(r){ return '<li><span class="no">'+r.no+'</span><b>'+r.name+'：</b>'+r.now+'</li>'; }).join('')+'</ol>'; }
function progressHTML(){ var t = TD;
  return '<div class="lead" style="font-size:15px">'+esc(t.nomr)+'</div>'+
    (t.wait ? '<div style="margin-top:6px"><span class="waitpill">停在对话里等你回答 · 等了 '+mins(t.wait.min)+'</span> <span class="muted small">去哪里答：'+(t.wait.where||t.wait.who)+'；GIX 不出题，只记一笔</span></div>' : '')+
    '<div class="small muted" style="margin-top:8px">issue / 线索里说的：'+esc(t.lead)+'</div>'+
    '<div class="authline" style="margin-top:8px"><b>还没有方案。</b>智能体交了方案、建了合入请求后，这里才会出现「改完会怎样」、方案图解、和开始时定的对照、证据。</div>'; }
function taskHTML(){
  var mg = mergedEv(), np = noPlan();
  ['#c-plan','#c-right','#c-evid'].forEach(function(id){ $(id).hidden = np; });
  if(np){ $('#c-goal').innerHTML = esc(TD.goal||''); $('#c-origin').innerHTML = ORG[TD.origin||'you']; $('#c-startnote').innerHTML = ''; $('#c-leadlbl').textContent = '现在进行到哪'; $('#c-lead').innerHTML = progressHTML(); return; }
  $('#c-goal').innerHTML = TD ? esc(TD.goal||'') : wasHTML();
  $('#c-origin').innerHTML = (TD ? ORG[TD.origin||'you'] : ORG.you+' <span class="muted small" style="font-weight:400">K-20 立项时你认可的 9 条 + 第 1 题</span>')+' <button class="link small" data-src="start" style="font-weight:400">看开工时的完整任务理解 ›</button>';
  $('#c-startnote').innerHTML = TD && TD.startNote ? '<div class="startnote">'+TD.startNote+'</div>' : '';
  $('#c-leadlbl').textContent = mg ? '改完会怎样（'+mg.at+' 已合入）' : '改完会怎样';
  $('#c-lead').innerHTML = TD ? esc(TD.lead) : '记线索前先查重（宁可多提示），能改写结论、原话不动；并入后任务页看得到追加的范围；立项卡能把同主题的线索攒成一批，两人同时立项只建一个任务；智能体自建的任务先开工、进「等你」。'+(RAS['gix-10011'] && RAS['gix-10011'].v==='B' ? '另外按你回开始门授权的 B：旧 46 条线索也补扫，出疑似重复卡（C8）。' : '')+(devOf('dev') ? '<div class="small" style="font-weight:500;margin-top:6px">另外，立项卡指向已有任务时也会并入：<b>这处和约定不一样</b>，见下面对照。</div>' : '');
  var ex = TD ? TD.explain : '10011';
  var exq = TD ? '' : '?head='+REL.head+'&dev='+(devOf('dev') ? 1 : 0)+'&c7='+resOf('C7')+'&v207='+(verifFor(REL.head) ? 1 : 0)+'&b='+(RAS['gix-10011'] && RAS['gix-10011'].v==='B' ? 1 : 0)+'&c8='+(CHK.C8 ? resOf('C8') : 'none')+
    '&r='+CHECKS.map(function(c){ return c[0]+':'+resOf(c[0]); }).join(',')+'&rv='+(REL.regress ? 'regress' : REL.prevRegress ? 'recheck' : 'ok')+'&at='+encodeURIComponent(clockTxt())+'&g='+encodeURIComponent(gate().main+(gate().sub ? ' · '+gate().sub : ''));
  $('#c-explain').innerHTML = ex ? '<a class="link" href="explain/'+ex+'.html'+exq+'" target="_blank" rel="noopener">看完整方案图解 ›</a>' : '<span class="muted">这个任务没有单独的完整图解，上面的图就是全部</span>';
}
function mbarC(){
  var g = gate();
  if(TD) return gMbar(g);
  if(g.k==='merged') return '<span class="st">已合入</span><button class="btn" data-src="irrev">回退怎么做</button>';
  if(g.k==='rejected') return '<span class="st">已整单打回</span><button class="btn g" data-act="rejundo">撤销整单打回</button>';
  if(g.k==='back') return '<span class="st">等 codex 撤出打回的那处</span><button class="btn" disabled>去 GitLab 合入</button>';
  if(g.k==='blocked'){ var bd = badChecks(); return bd.length && !REL.conflict ? '<span class="st">不能合 · 检查没过，codex 在处理</span><button class="btn" data-src="'+bd[0][2]+'">'+(resOf(bd[0][0])==='fail' ? '看失败证据' : '看缺失证据')+'</button>' : '<span class="st">不能合 · 你现在不用做什么</span><button class="btn" disabled>去 GitLab 合入</button>'; }
  return okMbar(g, devOf('dev') ? 'x1' : null);
}
function okMbar(g, devId){ return devId ? '<button class="st stlink" data-godev="'+devId+'">'+g.main+' · '+g.sub+' ↑</button><button class="btn p" data-act="mergeask">去 GitLab 合入</button>' : '<span class="st">'+g.main+' · '+g.sub+'</span><button class="btn" data-act="rejall">整单打回…</button><button class="btn p" data-act="mergeask">去 GitLab 合入</button>'; }
function mergeConfirmHTML(){ return '<div class="inline-confirm" style="width:100%"><b>演示：模拟在 GitLab 点合入</b>。真实界面里你去 GitLab 点合入，GIX 回读合入事实，这里再变成「已合入」。<div class="acts"><button class="btn p" data-act="mergeyes">确认（演示）</button><button class="btn g" data-act="mergeno">取消</button></div></div>'; }
function phoneC(){
  var g = gate(), open = g.k==='ok' || g.k==='blocked' || g.k==='back';
  var t = TD;
  if(noPlan()) return '<div class="bar0" style="padding:6px 8px">'+verdictHTML()+'</div>'+
    '<div class="small muted">当初要做的 '+ORG[t.origin||'you']+'</div><div style="font-weight:600">'+esc(t.goal||'')+'</div>'+
    '<div class="small muted">现在进行到哪</div>'+progressHTML();
  var goal = t ? esc(t.goal||'') : '记线索时不重复、能改结论、并入真生效、能攒批立项，智能体自建的任务你看得到。';
  return '<div class="bar0" style="padding:6px 8px">'+verdictHTML()+factsHTML()+(open ? '<span class="acts">'+askBtn()+'<button class="btn g" data-act="rejall">整单打回…</button></span>' : '')+'</div>'+
    (REL.rejAsk ? rejConfirmHTML() : '')+ (REL.mergeAsk ? mergeConfirmHTML() : '') + qboxHTML(null) + riskHTML() +
    '<div class="small muted">当初要做的 '+(t ? ORG[t.origin||'you'] : ORG.you)+'</div><div style="font-weight:600">'+goal+'</div>'+(t && t.startNote ? '<div class="startnote">'+t.startNote+'</div>' : '')+
    '<div class="small muted">改完会怎样</div><div class="small">'+esc(t ? t.lead : '记线索先查重（宁可多提示）、能改结论、并入真生效、能攒批立项；自建任务先开工、进「等你」。')+'</div>'+
    '<div class="box" style="padding:6px"><span class="muted small">方案图解（同一副骨架，泳道竖排）</span><div class="dscroll" style="padding-top:12px">'+(t ? gDiagram() : diagram(devOf('dev') ? 'c' : 'nodev'))+'</div></div>'+
    '<div class="box" style="padding:8px">'+rightHTML()+'</div>'+
    '<div class="box" style="padding:8px">'+evidHTML()+'</div>';
}
/* C7 回归贯穿首层、审核和证据 */
function riskHTML(){
  if(TD) return gRisk();
  if(mergedEv()) return '';
  if(REL.regress) return '<div class="risk bad" data-riskline><b>并发立项回归：</b>同一批建出两个任务 <button class="src" data-src="diff-c7reg">回归改动 '+REL.head+'</button><span class="muted small"> 曾修于 <button class="src" data-src="diff-intakelock">3c1d9e4</button></span></div>';
  if(REL.prevRegress) return '<div class="risk bad" data-riskline><b>并发立项回归：</b>'+REL.prevRegress+' 建出两个任务，'+REL.head+' 在修 <button class="src" data-src="report-c7">失败报告</button><button class="src" data-src="diff-c7fix">修复改动</button></div>';
  return '<div class="risk" data-riskline><b>审核修过</b>同时立项会重复建任务，已加锁 <button class="src" data-src="diff-intakelock">3c1d9e4</button><button class="src" data-src="report-c7">'+(isStale() ? '报告（'+REL.head+' 运行中）' : REL.head+' 报告')+'</button></div>';
}
/* C2：区域表、偏离行、检查行、审核行全部从 REL 来 */
function renderC2(){
  if(TD) return gC2();
  var m = devOf('dev');
  var sum = $('#c2-sum'); if(sum) sum.textContent = (REL.x1Change ? '9 块 · 35 个文件' : '8 块 · 34 个文件') + ' · '+(m ? '1 块和约定不一样 · ' : '和约定一致 · ')+'2 块难撤回';
  var row = $('#c2-x1'); if(row){
    row.hidden = !REL.x1Change;
    var s = m ? devState(m) : '';
    row.innerHTML = m ? '<td><b>立项：指向已有任务时也并入</b> <a class="link" href="#c" data-gofocus="x1">看首层那张卡 ›</a>'+(s==='back' ? ' <span class="muted small">你已打回，codex 撤出中</span>' : '')+'</td><td class="num">1 文件 +70 −12</td><td><span class="pill k">和约定不一样 '+xBadge()+'</span></td><td class="muted">单条可从任务移出</td><td><button class="link" data-src="diff-x1">看改动</button></td>' : '';
  }
  var bad = badChecks(), p = prevRun();
  var cc = $('#c2-chk'); if(cc) cc.textContent = chkSum();
  var r7 = $('#c2-c7res'); if(r7){ var x = resOf('C7'); r7.innerHTML = resCell('C7'); }
  var others = CHECKS.filter(function(c){ return c[0]!=='C7'; });
  var ob = bad.filter(function(c){ return c[0]!=='C7'; });
  var rest = $('#c2-rest'); if(rest){ rest.textContent = isStale() ? '其余 '+others.length+' 项：这一版运行中 ›' : ob.length ? '其余 '+others.length+' 项：'+ob.map(badTxt).join('、')+'，其他通过 ›' : '其余 '+others.length+' 项，'+REL.head+' 上都通过 ›'; rest.parentNode.open = !!ob.length; }
  var rb = $('#c2-restbody'); if(rb) rb.innerHTML = others.map(function(c){ return '<tr><td>'+c[1]+(c[0]==='C8' ? '<div class="muted small">回开始门你授权后新增</div>' : '')+'</td><td style="width:120px">'+resCell(c[0])+'</td><td style="width:70px"><button class="link" data-src="'+c[2]+'">原始报告</button></td></tr>'; }).join('');
  var rv = $('#c2-rev7'); if(rv) rv.innerHTML = REL.regress ? '修过（<button class="src" data-src="diff-intakelock">3c1d9e4</button> 按批次加锁），<b style="color:var(--danger)">'+REL.head+' 回归</b>：同一批建出两个任务 <button class="src" data-src="report-c7">失败报告</button><button class="src" data-src="diff-c7reg">引起回归的改动</button>'
    : REL.prevRegress ? '修过（3c1d9e4），'+REL.prevRegress+' 回归，'+REL.head+' 在修、检查中 <button class="src" data-src="report-c7">'+REL.prevRegress+' 失败报告</button><button class="src" data-src="diff-c7fix">'+REL.head+' 的改动</button>'
    : '修了：按批次加锁 <button class="src" data-src="diff-intakelock">3c1d9e4</button><button class="src" data-src="report-c7">并发报告</button>';
  var rs = $('#c2-revsum'); if(rs) rs.textContent = REL.regress ? '换模型审核 22 条：1 条回归（并发立项），其余都有结论' : REL.prevRegress ? '换模型审核 22 条：并发立项回归待复验' : '换模型审核 22 条都有结论：修 20 · 转任务或线索 2';
}
/* 证据：都从 REL 的运行记录生成 */
function x1DiffHTML(){ var h = SRC['diff-intake'].h.replace('和约定不一样 · ', '');
  var t = REL.touch;
  if(t) h += '<div class="muted small" style="margin:10px 0 4px">这处在最新一版又改过：'+t.from+' → '+t.to+'</div>' + SRC['diff-touch'].h;
  return h; }
SRC['diff-x1'] = {t:'改动 · 指向已有任务时也并入', s:'58dbb08 引入，之后的改动也在这里', fn: function(){ return x1DiffHTML(); }};
function runHd(r, tag, id){ var x = id ? (r.res[id] || (r.done ? 'none' : 'run')) : null;
  return '<div class="runhd"><span>'+tag+'</span><b>'+r.commit+'</b><span>流水线 '+r.pipeline+' · '+(r.at2||r.at)+'</span>'+(x ? '<span class="pill">'+(x==='pass' ? '通过' : x==='fail' ? '未通过' : x==='run' ? '运行中' : '没有结果')+'</span>' : '')+'</div>'; }
function logPre(lines){ return '<pre class="code">'+lines.map(function(l){ return '<span'+(/^\s*✗/.test(l) ? ' class="fail"' : '')+'>'+esc(l)+'</span>'; }).join('')+'</pre>'; }
function checkReport(id){
  var c = CHK[id], hr = headRun(), p = prevRun(), h = '<div class="muted small">'+id+' · '+c[1]+'</div>';
  var old = function(){ if(!p) return ''; return '<div class="muted small" style="margin-top:12px">旧报告：验的是 '+p.commit+'，不算这一版</div>'+runHd(p, '旧', id)+(p.log[id] ? logPre(p.log[id]) : '<div class="small">这次运行也没有这一项的结果</div>'); };
  if(!hr || !hr.done) return h + '<div class="blk cur">这一版 '+REL.head+'：流水线 '+(hr ? hr.pipeline : '—')+' 运行中，这一项还没有结果。</div>' + old() +
    (id==='C7' && REL.prevRegress ? '<div class="small" style="margin-top:8px">'+REL.head+' 改回了加锁顺序 <button class="src" data-src="diff-c7fix">看 '+REL.head+' 的改动</button></div>' : '');
  var r = hr.res[id];
  if(!r) return h + '<div class="blk cur bad">这一版 '+REL.head+'（流水线 '+hr.pipeline+'）跑完了，但没有这一项的结果（没跑到）。缺结果和失败一样，不能合。</div>' + old();
  h += runHd(hr, '这一版', id) + logPre(hr.log[id]);
  if(r==='fail'){ h += '<div class="blk cur bad">这一项在这一版上没过 → 不能合；'+agentShort()+' 修好后重跑。</div>';
    if(id==='C7' && REL.regress) h += '<div class="small">归因：'+REL.head+' 把「先查同一批有没有建过任务」挪到了加锁之前，两边同时确认时都查不到、各建一个。 <button class="src" data-src="diff-c7reg">看引起回归的改动 '+REL.head+'</button></div><div class="small muted" style="margin-top:6px">历史：第 3 轮审核修过 <button class="src" data-src="diff-intakelock">3c1d9e4 按批次加锁</button></div>'; }
  return h;
}
function e2eReport(){
  var v = verifFor(REL.head), o = lastVerif(), hd = function(x, tag){ return '<div class="runhd"><span>'+tag+'</span><b>'+x.commit+'</b><span>验证 '+x.id+' · '+x.at+'</span></div>'; };
  if(v) return '<div class="muted small">端到端 · 立项卡指向已有任务</div>'+hd(v, '这一版')+logPre(v.log);
  return '<div class="muted small">端到端 · 立项卡指向已有任务</div><div class="blk cur bad">这一版 '+REL.head+' 还没有验证记录。</div>'+(o ? '<div class="muted small" style="margin-top:12px">旧记录：验的是 '+o.commit+'，不算这一版</div>'+hd(o, '旧')+logPre(o.log) : '');
}
function gateLine(){ var g = gate(); return '<div class="blk cur'+(g.can ? '' : ' bad')+'">门结论：'+g.main+(g.sub ? ' · '+g.sub : '')+'</div>'; }
function gateReport(){
  var hr = headRun(), p = prevRun();
  if(mergedEv() && hr && hr.done) return runHd(hr, '合入前最后一次') + logPre(CHECKS.map(function(c){ var x = hr.res[c[0]]; return (x==='pass' ? '✓ ' : x==='fail' ? '✗ ' : '? ')+c[0]+' '+c[1]; })) + gateLine();
  if(!hr || !hr.done){ return '<div class="muted small">这一版 '+REL.head+'（流水线 '+(hr ? hr.pipeline : '—')+'）运行中，0/'+CHECKS.length+' 有结果</div>'+
      (p ? '<div class="muted small" style="margin-top:10px">上一次有结果的运行（验的是 '+p.commit+'，不算这一版）</div>'+runHd(p, '旧')+logPre(CHECKS.map(function(c){ var x = p.res[c[0]]; return (x==='pass' ? '✓ ' : x==='fail' ? '✗ ' : '? ')+c[0]+' '+c[1]+(x==='fail' ? '：未通过' : x ? '' : '：没有结果'); })) : '')+
      '<div class="blk cur bad" style="margin-top:10px">必过检查：这一版还没有结果（上一版的记录不算数）</div>'+gateLine(); }
  var b = badChecks();
  return runHd(hr, '这一版') + logPre(CHECKS.map(function(c){ var r = resOf(c[0]); return (r==='pass' ? '✓ ' : r==='fail' ? '✗ ' : '? ')+c[0]+' '+c[1]+(r==='fail' ? '：未通过' : r==='none' ? '：这一版没有结果' : ''); })) +
    '<div class="blk cur'+(b.length ? ' bad' : '')+'">'+(b.length ? '必过检查：'+b.map(badTxt).join('、')+'（每个必过项都要有这一版的通过记录）' : '必过检查：'+CHECKS.length+' 项都有这一版的通过记录')+'</div>'+gateLine();
}
SRC['report-checks'] = {t:'检查', tfn: function(){ return isStale() ? '检查 · 这一版 '+REL.head+' 运行中' : '检查 '+passN()+'/'+CHECKS.length+' · 这一版 '+REL.head; }, s:'合入门', fn: function(){ return gateReport(); }};
SRC['report-x1'] = {t:'验证 · 立项卡指向已有任务', s:'本机冒烟 · 端到端', fn: function(){ return e2eReport(); }};
['1','2','3','4','5','6','7','8'].forEach(function(n){ SRC['report-c'+n] = {t:'原始报告 · C'+n, tfn:function(){ return '原始报告 · C'+n+' '+(CHK['C'+n] ? CHK['C'+n][1] : ''); }, s:'GitLab 自动测试报告 · @@V@@', fn:function(){ return CHK['C'+n] ? checkReport('C'+n) : '<div class="small">这一项不在开工约定里。</div>'; }}; });
function cmpHTML(){
  if(TD) return gCmp();
  var m = devOf('dev'), i = devOf('info'), s = RAS['gix-10011'];
  var h = '<div class="muted small" style="margin-bottom:6px">左：开工约定（10:02 定稿，唯一基准）· 右：现在 · 加框 = 有实质变化 · 每条标来历</div>'+
    '<div class="cmp"><div class="hd">开工约定</div><div class="hd">现在</div>'+
    '<div><b class="small">① 记前查重</b> '+ORG.you+'<br>只管新记的线索；宁可多提示：重合 3 处或改同一块代码就列（第 1 题 A）</div>'+(s && s.v==='B' ? '<div class="chg"><b class="small">① 记前查重</b><br>新记的 + 已有的 46 条都查，出疑似重复卡（C8）；松紧同左 <span class="muted small">回开始门 · 你 '+s.at+' 授权</span></div>' : '<div><b class="small">① 记前查重</b><br>同左'+(s ? ' <span class="muted small">回开始门问过：你 '+s.at+' 选维持原范围</span>' : '')+'</div>')+
    '<div data-row="ai"><b class="small">智能体定的 · 查重做法</b> '+ORG.ai+'<br>先按字面，同义说法用一张小同义词表补（表写在代码里）</div>'+(i ? '<div class="chg" data-row="ai"><b class="small">智能体定的 · 查重做法</b><br>同义词表挪进项目配置，项目能自己加词 <span class="muted small">知会 i · 验收「和 L-28 同义」：'+(resOf('C1')==='pass' ? REL.head+' ✓' : '这一版没有通过记录')+'</span></div>' : '<div data-row="ai"><b class="small">智能体定的 · 查重做法</b><br>同左</div>')+
    '<div><b class="small">⑤ 自建任务</b> '+ORG.you+'<br>先开工、进「等你」，你随时叫停（L-33）</div><div><b class="small">⑤ 自建任务</b><br>同左</div>'+
    '<div data-row="out2"><b class="small">不做 · 第 2 条</b> '+ORG.you+'<br>不改立项流程（立项卡、建任务照旧）</div>'+(m ? '<div class="chg" data-row="out2"><b class="small">不做 · 第 2 条</b><br>（删去）立项卡指向已有任务时，线索并进该任务 <span class="muted small">和约定不一样 · 没回开始门问你</span></div>' : '<div data-row="out2"><b class="small">不做 · 第 2 条</b><br>同左</div>')+
    '</div>';
  if(m || i) h += '<div class="muted small" style="margin:10px 0 4px">原始 −/+</div><pre class="code">'+(i?'<span class="del">智能体定的：同义词表写在代码里</span><span class="add">智能体定的：同义词表挪进项目配置</span>':'')+(m?'<span class="del">不做 · 第 2 条：不改立项流程</span>':'')+'<span class="ctx">不做 · 第 1 条：不自动合并相似线索</span></pre>';
  return h;
}
var EVTXT = {auth36:function(e){ return '回开始门（记线索发起的并入）：你选 '+e.v+'，'+GD.RA['L36-10011'].done[e.v]; }, authundo36:function(){ return '你撤销了「并入 gix#10011」那道题的回答'; },
  auth:function(e){ return '回开始门（③ 范围要变）：你选 '+e.v+'，'+(e.v==='A' ? '只管新记的，范围没变' : '补扫旧线索（C8）')+'；写进开工约定（追加一条记录，之前的追问、打回和历史运行都在）'; }, authundo:function(){ return '你撤销了回开始门的回答（追加一条记录）'; },
  back:function(e){ return e.dev==='n1' ? '你推翻「同义词表改成项目可配」：codex 改回写在代码里' : '你打回「指向已有任务时也并入」：codex 撤出这块'; }, backundo:function(){ return '你撤销了打回'; },
  ask:function(e){ return '你追问'+(e.dev ? '（'+(e.dev==='x1' ? '指向已有任务时也并入' : e.dev==='n1' ? '同义词表改成项目可配' : e.dev)+'）' : '')+'：「'+esc(e.q)+'」'+(e.a ? '；'+agentShort()+' 答：'+esc(e.a) : '；等回答'); },
  rejall:function(e){ return '你整单打回：本轮结束'+(e.note ? '，意见：「'+esc(e.note)+'」（'+agentShort()+' 按这条改）' : '（没写意见）'); }, rejundo:function(){ return '你撤销整单打回'; }, merge:function(){ return '你在 GitLab 合入主干（合入时有 '+REL.devs.filter(function(d){ return d.kind==='dev'; }).length+' 处和约定不一样）'; }, conflict:function(){ return '和主干冲突（lead/index.ts），codex 同步中'; }};
function timelineHTML(){
  if(TD) return gTimeline();
  var s = RAS['gix-10011'];
  var L = [
  ['k','11-18 09:55','你立项 K-20：认可 9 条（现在 → 做完 5 条 + 推断 4 条），第 1 题选 A 宁可多提示'],
  ['k','11-18 10:02','codex 领取，开工约定定稿：<b>唯一基准</b>（事实更正 1 条、落实你的答案 1 条）']];
  if(s && s.hist) L.push(['k', s.at, '回开始门（③ 范围要变）：旧线索要不要补扫 → 你选 '+s.v+'，'+(s.v==='A' ? '只管新记的，范围没变' : '补扫旧线索（C8）')+'；写进开工约定']);
  if(bAsk==='1') L.push(['k', '11-18 10:40', '回开始门（③ 范围要变）：codex 开工核对时发起「旧线索要不要补扫」，等你答（没答之前按原约定做）']);
  if(RAVOID['gix-10011']) L.push(['k', RAVOID['gix-10011'], '回开始门那道题作废：没答就合入了，范围按原约定没变']);
  L.push(['','11-18 11:40','换模型审核第 1 轮 · 7 条 · 修于 ba6d830、3c1d9e4（并发立项加锁）'],
  ['','11-18 12:55','换模型审核第 2 轮 · 6 条 · 修于 9fa312a'],
  ['','11-18 13:30','换模型审核第 3 轮 · 5 条 · 修于 52e535c（补上并发立项的测试）']);
  if(REL.x1Change) L.push(['k','11-18 14:10','实施中改了 1 处约定，<b>没回开始门问你</b>：立项卡指向已有任务也并入（范围变了）；另有 1 处智能体自己定的：同义词表改成项目可配（知会）']);
  else L.push(['','11-18 14:10','实施中只改了 1 处智能体自己定的：同义词表改成项目可配（知会）']);
  L.push(['','11-18 14:40','换模型审核第 4、5 轮 · 4 条 · 修于 58dbb08；自建 gix#10014；记 L-42 · 22 条都有结论']);
  REL.runs.forEach(function(r){
    var cur = r===headRun() && r.done, bad = r.done && runChecks(r).some(function(c){ return r.res[c[0]]!=='pass'; });
    L.push(['k', r.at, (r===REL.runs[0] ? '' : '新提交 '+r.commit+' · ')+'检查（流水线 '+r.pipeline+'）'+(!r.done ? '：运行中 0/'+runChecks(r).length : '开始')]);
    if(r.done) L.push([bad ? 'bad' : 'k', r.at2||r.at, r.commit+' 检查 '+runTxt(r)+(cur ? '（这一版）' : '')]);
    var sB0 = RAS['gix-10011'];
    if(cur && sB0 && sB0.v==='B' && !sB0.hist && r.checks && r.checks.indexOf('C8')<0) L.push(['bad', sB0.at, '新增验收 C8 后：这一版 '+r.commit+' 还没有 C8 的结果（那次运行时还没有这一项），codex 在做补扫（约半天），做完重跑']);
  });
  REL.verifs.forEach(function(v){ L.push(['', v.at, '端到端验证 '+v.id+' · '+v.commit+' 通过（立项卡指向已有任务）']); });
  if(REL.touch) L.push(['', REL.touch.to===REL.runs[1].commit ? REL.runs[1].at : '11-18 16:02', REL.touch.to+' 又改到「指向已有任务时也并入」这处（只提示）']);
  REL.events.forEach(function(e){ var tx = EVTXT[e.type] ? EVTXT[e.type](e) : null; if(tx) L.push(['k', e.at, tx]); });
  L.forEach(function(x, i){ x.push(i); });
  L.sort(function(a, b){ return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[3]-b[3]; });
  var c7g = '';
  if(REL.regress || REL.prevRegress){ var fix = REL.prevRegress ? REL.head : null;
    c7g = '<div class="c7grp"><b>C7 并发立项 · 放在一起看</b><ol>'+
      '<li>11-18 11:40 原修复：按批次加锁 <button class="src" data-src="diff-intakelock">3c1d9e4</button></li>'+
      '<li>11-18 16:18 回归：7a1c2e0 把「先查同一批」挪到锁外，同一批建出两个任务 <button class="src" data-src="diff-c7reg">7a1c2e0 改动</button><button class="src" data-src="report-c7">失败报告</button></li>'+
      (fix ? '<li>11-18 16:30 复验：'+fix+' 改回加锁顺序 <button class="src" data-src="diff-c7fix">'+fix+' 改动</button> · C7 '+(resOf('C7')==='pass' ? fix+' ✓' : '运行中')+'</li>' : '<li>复验：还没有，codex 在修</li>')+'</ol></div>'; }
  return c7g + '<ul class="tline">'+L.map(function(x){ return '<li'+(x[0]?' class="'+x[0]+'"':'')+'><span class="tm">'+x[1]+'</span>'+x[2]+'</li>'; }).join('')+'</ul>';
}
function fillV(x){ return x ? x.replace('@@V@@', verShort()) : x; }
function drawerTitle(it){ return it.tfn ? it.tfn() : it.t; }
function drawerHTML(key){ var it = SRC[key]; if(!it) return ''; var h = it.fn ? it.fn() : it.h; return h.replace(/@@VER@@/g, verLabel()); }
function c3Tab(k){
  if(k==='model') return cmpHTML();
  if(k==='time') return timelineHTML();
  if(TD) return gC3(k);
  if(k==='report') return (REL.x1Change ? '<div class="lbl">端到端</div>'+e2eReport()+'<div style="height:14px"></div>' : '') + '<div class="lbl">C7 并发立项</div>'+checkReport('C7');
  return (REL.x1Change ? x1DiffHTML() + '<div style="height:10px"></div>' : '') + SRC['diff-syn'].h + '<div style="height:10px"></div>' + (REL.regress ? SRC['diff-c7reg'].h + '<div style="height:10px"></div>' : REL.prevRegress ? SRC['diff-c7fix'].h + '<div style="height:10px"></div>' : '') + SRC['diff-intakelock'].h;
}

/* ---------- 其他任务：都按 GIXDATA 渲染（同一套组件、同一个 gate()） ---------- */
function mins(n){ return n >= 1440 ? Math.round(n/1440)+' 天' : n >= 60 ? Math.round(n/60)+' 小时' : n+' 分钟'; }
function refOf(key){ var t = GD.T[key]; if(t) return t.ref; var l = GD.LIST.filter(function(x){ return x.key===key; })[0]; return l ? l.ref : key; }
function hashOf(key){ return key==='gix-10011' ? '#c' : '#c@'+key; }
function devById(id){ return TD ? TD.devs.filter(function(d){ return d.id===id; })[0] : null; }
/* 回开始门的回答会改写检查项（517：C4 改成电平曲线或去掉） */
function raOf(key){ return GD.RA[key] ? RAS[key] : undefined; }
function effChecks(t){ var s = raOf(t.key||''); return t.checks.filter(function(c){ return !(c.ra && s && s.v==='B'); }).map(function(c){ if(c.ra && s && s.v==='A') return Object.assign({}, c, {name:'Android 弱网起播电平曲线 ×5（代理指标：不证明外放听感）', how:'真机'}); return c; }); }
function noneWhy(id){ var w = TD && TD.noneWhy && TD.noneWhy[id]; if(!w) return null; var c = TD.checks.filter(function(x){ return x.id===id; })[0], s = raOf(TD.key);
  if(c && c.ra && s && s.v==='A') return {t:'按新验收在真机平台排队，'+agentShort()+' 在跑'};
  return w; }
function chkRows(t){ return effChecks(t).map(function(c){ var sh = c.name.replace(/ ×\d.*$/,'').replace(/（.*?）$/,''); return [c.id, c.name, 'rep:'+c.id, c.fail || sh+'没过', c.none || sh+' 尚无验证结果', c.how]; }); }
function buildREL(t){
  var all = {}; t.checks.forEach(function(c){ all[c.id] = 'pass'; });
  var runs = t.runs.map(function(r){ var res = r.res==='all' ? all : r.res, o = {checks:t.checks.map(function(c){ return c.id; }), commit:r.commit, pipeline:r.pipeline, at:r.at, at2:r.at2, done:true, res:res, log:{}};
    t.checks.forEach(function(c){ var x = res[c.id]; if(x==='pass') o.log[c.id] = c.log || ['✓ '+c.name]; else if(x==='fail') o.log[c.id] = c.failLog || ['✗ '+c.name]; }); return o; });
  var R = {name:'task', head:t.head, conflict:!!t.conflict, rejAsk:false, backAsk:false, askOpen:false, x1Change:false, clock:0, regress:false, prevRegress:null,
    runs:runs, verifs:[], touch:null, devs:t.devs.map(function(d){ return {id:d.id, kind:d.kind}; }), events:[], day:'11-'+((t.runs[0]||{at:'11-17'}).at.slice(3,5))};
  if(t.conflict) R.events.push({type:'conflict', at:t.conflict.at});
  if(t.merged) R.events.push({type:'merge', at:t.merged.at});
  var save = REL; REL = R; var m = 0; R.runs.forEach(function(r){ m = Math.max(m, tmin(r.at), r.at2 ? tmin(r.at2) : 0); }); R.events.forEach(function(e){ m = Math.max(m, tmin(e.at)); }); R.clock = Math.max(m, 16*60+40); REL = save;
  return R;
}
var STATIC = {};
function saveStatic(){ ['c2-areas','c2-checks','c2-audit','c-meta','c2-back'].forEach(function(id){ var e = $('#'+id); if(e) STATIC[id] = e.innerHTML; }); }
function restoreStatic(){ if(TD) return; Object.keys(STATIC).forEach(function(id){ var e = $('#'+id); if(e) e.innerHTML = STATIC[id]; }); }
function useTask(key){
  if(key!=='gix-10011' && !GD.T[key]) key = 'gix-10011';
  if(key!==TK){ RELS[TK] = REL; TK = key; }
  TD = key==='gix-10011' ? null : Object.assign({key:key}, GD.T[key]);
  if(!TD){ REL = RELS[key] && RELS[key].name!=='task' ? RELS[key] : null; if(!REL){ scenario('dev'); RELS[key] = REL; } CHECKS = gixChecks(); setChk(); }
  else { CHECKS = chkRows(TD); setChk(); UNDO_T = '<b>撤回</b><span>'+(TD.undo||'回退合入请求即可')+'</span>'; REL = RELS[key] || buildREL(TD); }
  restoreStatic(); regSrc();
}
var UNDO_T = '';
var TSRC = [];
function regSrc(){
  TSRC.forEach(function(k){ delete SRC[k]; }); TSRC = [];
  if(!TD) return;
  function put(k, v){ SRC[k] = v; TSRC.push(k); }
  effChecks(TD).forEach(function(c){ put('rep:'+c.id, {t:'原始报告 · '+c.id+' '+c.name.replace(/（.*?）/g,''), s:(HOWSRC[c.how]||c.how)+' · @@V@@', fn:function(){ return gCheckReport(c.id); }}); });
  put('gate', {t:'检查', tfn:function(){ return mergedEv() ? '合入前检查' : isStale() ? '检查 · 这一版 '+REL.head+' 运行中' : '检查 '+passN()+'/'+CHECKS.length+' · 这一版 '+REL.head; }, s:'合入门', fn:function(){ return gateReport(); }});
  put('cmp', {t:'开工约定新旧', s:TD.ref, fn:function(){ return gCmp(); }});
  put('tconflict', {t:'和主干的冲突', s:agentShort()+' 在处理', fn:function(){ var c = TD.conflict; return '<div class="blk cur"><div class="bl">冲突 1 处</div>'+c.file+' 第 '+c.line+' 行：'+c.why+'。</div><div class="small">'+agentShort()+' '+c.at+' 收到通知，正在同步主干；同步后重跑检查。你现在不用做什么。</div>'; }});
  TD.devs.forEach(function(d){ if(d.diff) put('dev:'+d.id, {t:'改动 · '+d.title, s:d.diff.file, fn:function(){ return DIFF(d.diff.file, REL.head, d.diff.lines); }}); });
  (TD.areas||[]).forEach(function(a){ put('file:'+a[1], {t:'改动 · '+a[1].split('/').pop(), s:'+'+a[2]+' −'+a[3], fn:function(){ var dv = TD.devs.filter(function(d){ return d.diff && d.diff.file===a[1]; })[0];
    return dv ? DIFF(a[1], REL.head, dv.diff.lines) : '<div class="muted small">'+a[1]+' · 提交 '+REL.head+'</div><div class="blk cur">'+a[0]+'：+'+a[2]+' −'+a[3]+' 行。'+(a[4]==='在' ? '在开工约定的范围内。' : '')+'</div><div class="muted small">示意原型：不附完整代码，GitLab 上看全文。</div>'; }}); });
}
function gBadge(d){ if(d.kind==='info') return 'i'; return devState(d)==='back' ? '↩' : '!'; }
function gCard(d, ctx){
  var info = d.kind==='info', b = gBadge(d), vr = devVerified(d);
  var rows = '<dl class="kv">'+d.rows.map(function(r){ return '<dt>'+r[0]+'</dt><dd>'+r[1]+'</dd>'; }).join('')+
    (d.verify!==undefined ? '<dt>核实</dt><dd class="vrow">'+(d.verify ? (d.verifyName || (CHK[d.verify] ? CHK[d.verify][1] : d.verify))+'：'+(vr ? '这一版 '+REL.head+' ✓' : '<b class="no2">这一版 '+REL.head+' 还没验证</b>')+' <button class="src" data-src="rep:'+d.verify+'">报告</button>' : '没有对应的验证记录（审核意见类，不涉及行为）')+'</dd>' : '')+
    (d.diff ? '<dt>改动</dt><dd><button class="src" data-src="dev:'+d.id+'">'+d.diff.file.split('/').pop()+'</button></dd>' : '')+'</dl>';
  var c = '<div class="card '+(info ? 'info' : 'must')+'" data-focus="'+d.id+'">'+(info ? '' : '<div class="cat noback">'+d.cat+' · 没回开始门问你</div>')+'<button class="hd"><span class="bd'+(info ? ' i' : '')+'">'+b+'</span>'+d.title+(ctx==='m' ? '' : '<span class="loc">⌖ 在图上看</span>')+'</button>'+
    (info ? '<div class="infobody" hidden>'+rows+qboxHTML(d.id)+gActs(d, true)+'</div>' : (d.before ? '<div class="ra-ba"><div class="bef"><div class="h3">改前（开工约定）</div>'+d.before+'</div><div class="aft" style="border-color:var(--warn);background:var(--warn-soft)"><div class="h3">改后（实际）</div>'+d.after+'</div></div>' : '')+rows+qboxHTML(d.id)+gActs(d, false));
  return c+'</div>';
}
function gActs(d, info){
  var s = devState(d), id = d.id, a = agentShort();
  if(s==='merged') return '<div class="state">合入时这处和约定不一样，你看过后合入了。</div>';
  if(s==='closed') return '<div class="state">本轮已结束（你整单打回）。撤销整单打回后恢复。</div>';
  if(s==='back') return '<div class="state">'+(info ? '已推翻：'+a+' 改回约定的做法，改完重跑检查' : '已打回这处：'+a+' 撤出这块改动并重跑检查')+' · <button class="link" data-act="undo" data-dev="'+id+'">撤销</button></div>';
  if(REL.backAsk===id) return '<div class="inline-confirm">'+(info ? '推翻：'+a+' 改回开工约定里的做法，重跑检查；其余改动不动。' : '打回这处：'+a+' 撤出这块改动（改回「'+(d.before||'约定的样子')+'」），重跑检查；其余改动不动。打回期间不能合。')+'<div class="acts"><button class="btn p" data-act="backyes" data-dev="'+id+'">确认</button><button class="btn g" data-act="backno" data-dev="'+id+'">取消</button></div></div>';
  return '<div class="acts" style="margin-top:8px">'+askBtn(id)+'<button class="btn" data-act="back" data-dev="'+id+'">'+(info ? '推翻…' : '打回这处…')+'</button></div>';
}
function gAuth(){ var s = raOf(TD.key), R = GD.RA[TD.key]; if(!R) return '';
  if(!s) return '<div class="authline">回开始门 1 次，还没答：'+R.title+' · <a class="link" href="#r@'+TD.key+'">去看 ›</a></div>';
  return '<div class="authline">验收改过 1 次：'+(s.v==='A' ? 'C4 录外放声音 → 读电平曲线 ×5' : '删去 C4（Android 起播爆音不验）')+' · <span class="ok2">你已授权（'+s.at+'）</span> <a class="link" href="#r@'+TD.key+'">来历</a></div>'; }
function gRight(){
  var h = '<div class="lbl">和开始时定的对照 <span class="r">偏离只提示，不拦合入；合不合由你定</span></div>';
  if(TD.nomr) return h + '<div class="small">'+TD.nomr+'。还没有方案可对照。</div>';
  h += gAuth();
  var ds = TD.devs.filter(function(d){ return d.kind==='dev'; }), is = TD.devs.filter(function(d){ return d.kind==='info'; });
  if(TD.origin==='agent') h += '<div class="startnote" style="margin-top:6px"><b>这份约定是开工时智能体的理解，你没确认过。</b>验收也一并看：'+(TD.contract||[]).filter(function(r){ return /怎么算做到/.test(r[0]); }).map(function(r){ return '「'+r[1]+'」'; }).join('；')+'</div>';
  h += '<div class="cgrp"><b>和约定不一样 · '+ds.length+' 处</b>'+(ds.length ? '<span class="sub2">没回开始门就改了，写清改前改后</span>' : '')+'</div>' + ds.map(function(d){ return gCard(d, 'd'); }).join('');
  if(is.length) h += '<div class="cgrp"><b>智能体自己定的 · '+is.length+' 处</b><span class="sub2">知会，可推翻</span></div>' + is.map(function(d){ return gCard(d, 'd'); }).join('');
  var okn = (TD.contract||[]).filter(function(r){ return !r[3] && r[2]==='同左'; }).length;
  if(okn) h += '<div class="okline">其余 '+okn+' 条和开工约定一致 · <button class="link" data-src="cmp">看开工约定新旧 ›</button></div>';
  if(TD.post) h += '<div class="small muted" style="margin-top:8px">'+TD.post+'</div>';
  return h;
}
function gDiagram(){
  var h = '<div class="flow">';
  TD.flow.forEach(function(l){ h += '<div class="lane"><div class="ln">'+l[0]+'</div><div class="row">'+l[1].map(function(n){ var d = n[2] ? devById(n[2]) : null, b = d ? gBadge(d) : '';
    var cls = n[1] || ''; if(d && d.kind==='dev') cls = 'extra';
    return '<div class="nd '+cls+'"'+(d ? ' data-node="'+d.id+'"' : '')+'>'+(b ? '<span class="badge'+(b==='i' ? ' i' : '')+'">'+b+'</span>' : '')+(n[1]==='done' && cls!=='extra' ? '✓ ' : '')+n[0]+(cls==='extra' ? '<span class="cond">和约定不一样</span>' : '')+(n[3] ? '<span class="how">'+n[3]+'</span>' : '')+'</div>'; }).join('<span class="ar">→</span>')+'</div></div>'; });
  return h+'</div>';
}
function depOpen(){ if(!TD || !TD.dep) return false; var g = gateFor(TD.dep); return g.k!=='merged'; }
function youItems(){ var b = badChecks(); return b.filter(function(c){ var w = noneWhy(c[0]); return w && w.you && resOf(c[0])!=='fail'; }); }
function gBlocker(){ var b = badChecks(), a = agentShort();
  if(REL.conflict) return '和主干冲突 1 处，'+a+' 在同步';
  if(isStale()) return '这一版 '+REL.head+' 的检查还在跑';
  if(b.length){ var y = youItems();
    if(y.length) return b.length+' 项检查还没结果，其中 '+y.length+' 项等你：'+y.map(function(c){ var w = noneWhy(c[0]); return w.you==='chat' ? c[0]+' 在 '+a+' 对话里许可出声' : c[0]+' 回开始门重新授权验收'; }).join('；');
    var fail = b.some(function(c){ return resOf(c[0])==='fail'; }); return b.map(badTxt).join('、')+'，'+(TD.unclaimed ? '还没有智能体领' : a+(fail ? ' 在修' : ' 在补跑')); }
  if(depOpen()) return '等 '+refOf(TD.dep)+' 先合入';
  return ''; }
function gGate(){
  if(TD.nomr) return TD.wait ? {k:'none', can:false, main:'停在对话里等你回答', sub:'等了 '+mins(TD.wait.min)} : {k:'none', can:false, main:'还没提交合入', sub:TD.nomr};
  var mg = mergedEv(), mi = TD.merged || {}; if(mg) return {k:'merged', can:false, main: mi.bypass ? '已合入（没过门）' : '已合入', sub: mg.at+(mg.commit ? ' · 合入的是 '+mg.commit : '')+(mi.bypass ? ' · '+mi.bypass : '')};
  if(closed()){ var rj = lastRej(); return {k:'rejected', can:false, main:'已整单打回', sub:'本轮结束，任务回到执行中'+(rj.note ? '；你的意见：「'+esc(rj.note)+'」' : '')}; }
  var bk = TD.devs.filter(function(d){ return isBack(d.id); })[0];
  if(bk) return {k:'back', can:false, main:'不能合', sub:'等 '+agentShort()+' 撤出你打回的那处，撤完重跑检查'};
  var b = gBlocker(), dl = devLine();
  if(b) return {k:'blocked', can:false, main:'不能合', sub: b + (youItems().length ? '' : '，你现在不用做什么') + (dl ? '；另外'+dl : ''), you: youItems().length};
  return {k:'ok', can:true, main:'可以合', sub: (dl || '和约定一致') + (TD.origin==='agent' ? '；约定是开工时智能体的理解，你没确认过' : ''), dev: !!dl};
}
function gBar(g, v, f){
  if(g.k==='none') return v;
  if(g.k==='merged') return v + f + '<span class="acts"><button class="btn" data-src="tl">看记录</button></span>';
  if(g.k==='rejected') return v + '<span class="acts"><button class="btn" data-act="rejundo">撤销整单打回</button></span>';
  var y = g.k==='blocked' ? youItems() : [], ra = y.filter(function(c){ return noneWhy(c[0]).you==='reauth'; })[0];
  var d0 = TD.devs.filter(function(d){ return d.kind==='dev'; })[0]; if(g.dev && d0) f = '<button class="fact w" data-godev="'+d0.id+'">和约定不一样 1 处 · 去看 ›</button>' + f;
  var chat = y.filter(function(c){ return noneWhy(c[0]).you==='chat'; })[0];
  var acts = (ra ? '<a class="btn p" href="'+noneWhy(ra[0]).href+'">'+ra[0]+' 去重新授权 ›</a>' : '') + (chat ? '<button class="btn" data-jump="[data-screen=c] [data-risk]">'+chat[0]+' 去对话许可 ›</button>' : '') + askBtn() + '<button class="btn" data-act="rejall">整单打回…</button>' +
    '<button class="btn'+(g.can ? ' p' : '')+'"'+(g.can ? ' data-act="mergeask"' : ' disabled')+'>去 GitLab 合入</button>';
  return v + f + '<span class="acts">'+acts+'</span>' + (REL.rejAsk ? rejConfirmHTML() : '') + (REL.mergeAsk ? mergeConfirmHTML() : '');
}
function gMbar(g){
  if(g.k==='none') return '<span class="st">'+g.main+' · '+g.sub+'</span>';
  if(g.k==='merged') return '<span class="st">'+g.main+'</span><button class="btn" data-src="tl">看记录</button>';
  if(g.k==='rejected') return '<span class="st">已整单打回</span><button class="btn g" data-act="rejundo">撤销整单打回</button>';
  if(g.k==='back') return '<span class="st">等撤出打回的那处</span><button class="btn" disabled>去 GitLab 合入</button>';
  if(g.k==='blocked'){ var y = youItems(); if(y.length){ var ra = y.filter(function(c){ return noneWhy(c[0]).you==='reauth'; })[0]; return '<span class="st">不能合 · '+y.length+' 项等你</span>'+(ra ? '<a class="btn p" href="'+noneWhy(ra[0]).href+'">去重新授权</a>' : '<span class="st">到 '+agentShort()+' 对话里回答</span>'); }
    var bd = badChecks(); return bd.length && !REL.conflict ? '<span class="st">不能合 · 检查没过，'+agentShort()+' 在处理</span><button class="btn" data-src="'+bd[0][2]+'">'+(resOf(bd[0][0])==='fail' ? '看失败证据' : '看缺失证据')+'</button>' : '<span class="st">不能合 · 你现在不用做什么</span><button class="btn" disabled>去 GitLab 合入</button>'; }
  var d0 = TD.devs.filter(function(d){ return d.kind==='dev'; })[0];
  return okMbar(g, d0 ? d0.id : null);
}
function gRisk(){
  var h = '';
  if(TD.wait && !TD.nomr) h += '<div class="risk" data-riskline><span class="waitpill">停在对话里等你回答 · 等了 '+mins(TD.wait.min)+'</span> <span class="muted small">去哪里答：'+(TD.wait.where||TD.wait.who)+'；GIX 不出题，只记一笔</span></div>';
  if(TD.merged && TD.merged.bypass) return h + '<div class="risk bad" data-riskline><b>没过门就合入：</b>'+TD.merged.bypass+' <a class="src" href="#d@by-1116">看绕过核对</a></div>';
  if(TD.risk) return h + '<div class="risk" data-riskline><b>审核</b>'+TD.risk+'</div>';
  if(TD.dep && depOpen()) return h + '<div class="risk" data-riskline><b>依赖</b>要等 '+refOf(TD.dep)+' 先合入 <a class="src" href="'+hashOf(TD.dep)+'">'+refOf(TD.dep)+'</a></div>';
  if(TD.unclaimed) return h + '<div class="risk" data-riskline><b>没人领</b>上一位智能体已释放，写进待办等人领</div>';
  return h; }
function gCheckReport(id){
  var h = checkReport(id), w = noneWhy(id);
  if(w && resOf(id)!=='pass') h += '<div class="small" style="margin-top:8px">原因：'+w.t+'。'+(w.you==='reauth' ? ' <a class="link" href="'+w.href+'">去重新授权 ›</a>' : w.you==='chat' ? ' 回答在 '+agentShort()+' 的对话里，GIX 不出题。' : '')+'</div>';
  return h; }
function gEvid(){
  if(TD.nomr) return '<div class="lbl">能信吗</div><div class="small muted">还没有合入请求，还没有证据。</div>';
  var rows = effChecks(TD).map(function(c){ var w = noneWhy(c.id), why = w ? w.t + (w.you==='reauth' ? ' <a class="link" href="'+w.href+'">去重新授权 ›</a>' : '') : '';
    return '<tr><td>'+c.name+'<div class="who">'+c.id+' · 证据：'+(HOWSRC[c.how]||c.how)+(c.how==='人工听' || c.how==='人工看' ? '' : '（GIX 自己取）')+'</div></td><td class="r">'+resCell(c.id, why)+'</td><td class="r">'+(resOf(c.id)==='pass' || resOf(c.id)==='fail' ? '<button class="link" data-src="rep:'+c.id+'">原始报告</button>' : w && w.you==='reauth' ? '<a class="link" href="'+w.href+'">去授权</a>' : w && w.you==='chat' ? '<a class="link" href="#c@'+TK+'" data-jump="[data-screen=c] [data-risk]">看对话位置</a>' : '<button class="link" data-src="rep:'+c.id+'">看缺什么</button>')+'</td></tr>'; }).join('');
  var rv = TD.review||{};
  var rvRow = rv.skip ? '<tr id="ev-review"><td>换模型审核<div class="who">智能体判断任务很简单，免了</div></td><td class="r" colspan="2"><span class="wait2">免了</span><div class="who">理由：'+rv.skip+'</div></td></tr>'
    : '<tr><td>换模型审核<div class="who">'+(rv.by||'换模型')+' 只读审</div></td><td class="r" colspan="2">'+(rv.open ? '<span class="wait2">'+rv.n+' 条，'+rv.open+' 条没结论</span>' : rv.n===1 ? '1 条意见，有结论' : rv.n+' 条都有结论')+' <a class="link" href="#c2@'+TK+'">看意见 ↓</a></td></tr>';
  var lbl = mergedEv() ? '能信吗 · 合入前的证据' : '能信吗 · 证据是 GIX 自己去取的';
  return '<div class="lbl">'+lbl+' <span class="r"><a class="link" href="#c2@'+TK+'">展开检查项和审核 ↓</a></span></div><table class="evtbl">'+rows+rvRow+'</table><div class="undo" style="margin-top:10px">'+UNDO_T+'</div>';
}
function gC2(){
  var A = TD.areas||[], tf = 0, tp = 0, tm = 0; A.forEach(function(a){ tf++; tp += a[2]; tm += a[3]; });
  var nd = TD.devs.filter(function(d){ return d.kind==='dev'; }).length;
  var sum = $('#c2-sum'); if(sum) sum.textContent = A.length ? A.length+' 块 · '+tf+' 个文件 · +'+tp+' −'+tm+(nd ? ' · '+nd+' 处和约定不一样' : ' · 和约定一致') : '还没有改动';
  var ar = $('#c2-areas'); if(ar) ar.innerHTML = A.length ? '<div class="tscroll"><table class="tbl g4"><tr><th>改了什么</th><th style="width:120px">规模</th><th style="width:90px">约定</th><th style="width:56px"></th></tr>'+A.map(function(a){ return '<tr><td>'+a[0]+'<div class="muted small mono">'+a[1]+'</div></td><td class="num">+'+a[2]+' −'+a[3]+'</td><td>'+a[4]+'</td><td><button class="link" data-src="file:'+a[1]+'">看改动</button></td></tr>'; }).join('')+'</table></div><div class="small muted" style="margin-top:6px">撤回：'+(TD.undo||'回退合入请求即可')+'</div>' : '<div class="small muted">还没有合入请求。</div>';
  var cc = $('#c2-chk'); if(cc) cc.textContent = TD.nomr ? '还没跑' : chkSum();
  var ck = $('#c2-checks'); if(ck) ck.innerHTML = TD.checks.length ? '<div class="tscroll"><table class="tbl">'+effChecks(TD).map(function(c){ var w = noneWhy(c.id);
    return '<tr><td>'+c.id+' '+c.name+(w && resOf(c.id)!=='pass' ? '<div class="muted small">'+w.t+'</div>' : '')+'<div class="muted small">证据：'+(HOWSRC[c.how]||c.how)+'</div></td><td style="width:64px">'+c.how+'</td><td style="width:130px">'+(TD.nomr ? '还没跑' : resCell(c.id))+'</td><td style="width:70px">'+(TD.nomr ? '' : '<button class="link" data-src="rep:'+c.id+'">原始报告</button>')+'</td></tr>'; }).join('')+'</table></div>'+(TD.post ? '<div class="small muted" style="margin-top:6px">'+TD.post+'</div>' : '') : '<div class="small muted">还没有检查项。</div>';
  var au = TD.audit||[], rv = TD.review||{};
  var rs = $('#c2-revsum'); if(rs) rs.textContent = rv.skip ? '免了：'+rv.skip : au.length ? '换模型审核 '+au.length+' 条'+(rv.open ? '：'+rv.open+' 条没结论' : '都有结论') : '没有审核意见';
  var ad = $('#c2-audit'); if(ad) ad.innerHTML = rv.skip ? '<div class="small">智能体判断任务很简单，免了换模型审核。理由：'+rv.skip+'。你不同意可以追问，或整单打回要求补审。</div>' : au.length ? '<div class="tscroll"><table class="tbl"><tr><th style="width:44px">严重</th><th>意见</th><th style="width:240px">怎么处理的</th></tr>'+au.map(function(a){ return '<tr><td><span class="pill'+(a[0]==='高' ? ' k' : '')+'">'+a[0]+'</span></td><td>'+a[1]+'</td><td>'+a[2]+(a[3] ? ' <span class="src">'+a[3]+'</span>' : '')+'</td></tr>'; }).join('')+'</table></div>' : '<div class="small muted">没有审核意见。</div>';
  var mt = $('#c-meta'); if(mt) mt.innerHTML = TD.ref+(TD.mr ? ' · '+TD.mr : '')+' · '+TD.title+' · '+TD.agent+(TD.nomr ? '' : ' · <a class="link" href="#c2@'+TK+'">动了哪里 ↓</a> · <a class="link" href="#c3@'+TK+'">证据与记录 ›</a>');
  var bk = $('#c2-back'); if(bk) bk.innerHTML = '<a class="link" href="#c@'+TK+'">← 回到首层</a> · '+TD.ref+' '+TD.title;
}
var ORGTXT = {you:'你确认过的', agent:'开工时智能体的理解', ai:'智能体自己定的'};
function gCmp(){
  var rows = TD.contract||[], s = raOf(TD.key);
  if(!rows.length) return '<div class="small muted">还没有开工约定。</div>';
  return '<div class="muted small" style="margin-bottom:6px">左：开工约定（唯一基准）· 右：现在 · 加框 = 有实质变化 · 每条标来历</div><div class="cmp"><div class="hd">开工约定</div><div class="hd">现在</div>'+
    rows.map(function(r){ var d = r[3] ? devById(r[3]) : null, org = r[4]||'you', now = r[2];
      if(/C4/.test(r[0]) && s){ now = (s.v==='A' ? 'Android 弱网起播电平曲线 ×5（代理指标：不证明外放听感）' : '（删去 C4）Android 起播爆音不验')+' <span class="muted small">回开始门 · 你 '+s.at+' 授权</span>'; }
      return '<div><b class="small">'+r[0]+'</b> '+ORG[org]+'<br>'+r[1]+'</div><div'+(d || now!=='同左' ? ' class="chg"' : '')+'><b class="small">'+r[0]+'</b><br>'+now+(d ? ' <span class="muted small">'+(d.kind==='info' ? '智能体自己定的 · 知会' : '和约定不一样 · 没回开始门问你')+'</span>' : '')+'</div>'; }).join('')+'</div>';
}
function gEvt(e){ var d = e.dev ? devById(e.dev) : null;
  if(e.type==='back') return (d && d.kind==='info' ? '你推翻' : '你打回')+'「'+(d ? d.title : '')+'」';
  if(e.type==='backundo') return '你撤销了对「'+(d ? d.title : '')+'」的打回';
  if(e.type==='ask') return '你追问'+(d ? '（'+d.title+'）' : '')+'：「'+esc(e.q)+'」'+(e.a ? '；答：'+esc(e.a) : '；等回答');
  if(e.type==='merge') return TD.merged && TD.merged.bypass ? '合入主干（没过门：'+TD.merged.bypass+'）' : '你在 GitLab 合入主干';
  if(e.type==='conflict') return '和主干冲突（'+TD.conflict.file+'），'+agentShort()+' 同步中';
  return EVTXT[e.type] ? EVTXT[e.type](e) : null; }
function gTimeline(){
  var L = (TD.tl||[]).map(function(x){ return ['', x[0], x[1]]; });
  var s = raOf(TD.key); if(s) L.push(['k', s.at, '回开始门（① 验收要改）：你选 '+s.v+'，'+GD.RA[TD.key].done[s.v]+'；写进开工约定']);
  REL.runs.forEach(function(r){ var bad = runChecks(r).some(function(c){ return r.res[c[0]]!=='pass'; });
    L.push([bad ? 'bad' : 'k', r.at, r.commit+' · 检查（流水线 '+r.pipeline+'）开始']);
    L.push([bad ? 'bad' : 'k', r.at2||r.at, r.commit+' 检查 '+runTxt(r)+'（按那次运行时的 '+runChecks(r).length+' 项）']); });
  REL.events.forEach(function(e){ var t = gEvt(e); if(t) L.push(['k', e.at, t]); });
  L.forEach(function(x, i){ x.push(i); }); L.sort(function(a, b){ return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[3]-b[3]; });
  return '<ul class="tline">'+L.map(function(x){ return '<li'+(x[0] ? ' class="'+x[0]+'"' : '')+'><span class="tm">'+x[1]+'</span>'+x[2]+'</li>'; }).join('')+'</ul>';
}
function gC3(k){
  if(k==='report') return TD.nomr ? '<div class="small muted">还没有运行记录。</div>' : gateReport();
  var h = TD.devs.filter(function(d){ return d.diff; }).map(function(d){ return '<div class="lbl">'+d.title+'</div>'+DIFF(d.diff.file, REL.head, d.diff.lines); }).join('<div style="height:10px"></div>');
  return h || ((TD.areas||[]).length ? '<div class="small">'+TD.areas.map(function(a){ return a[1]+' +'+a[2]+' −'+a[3]; }).join('<br>')+'</div><div class="muted small" style="margin-top:6px">示意原型：不附完整代码。</div>' : '<div class="small muted">还没有改动。</div>'); }
SRC['tl'] = {t:'时间线', s:'任务记录', fn:function(){ return timelineHTML(); }};

/* ---------- 放行门渲染：所有层从同一份 REL + gate() ---------- */
var curKey = null;
function renderC(){
  if(TD){ CHECKS = chkRows(TD); setChk(); }
  $$('[data-bar]').forEach(function(b){ b.innerHTML = barHTML(); });
  $$('[data-qslot=top]').forEach(function(q){ q.innerHTML = qboxHTML(null); });
  $$('[data-risk]').forEach(function(r){ var h = riskHTML(); r.outerHTML = h ? h.replace(/data-riskline/g, 'data-risk') : '<div class="risk" data-risk hidden></div>'; });
  taskHTML();
  $('#c-diagram').innerHTML = TD ? gDiagram() : diagram(devOf('dev') ? 'c' : 'nodev');
  $('#c-right').innerHTML = rightHTML();
  $('#c-evid').innerHTML = evidHTML();
  $('#c-showall').hidden = true;
  $('#m-c-title').textContent = (TD ? TD.ref : 'gix#10011')+' · 放行门';
  $('#m-c-body').innerHTML = phoneC(); $('#m-c-bar').innerHTML = mbarC();
  $$('[data-mbar=c]').forEach(function(m){ m.innerHTML = mbarC(); });
  $$('[data-msheet=c]').forEach(function(m){ m.hidden = !REL.rejAsk && !REL.mergeAsk; m.innerHTML = REL.rejAsk ? rejConfirmHTML() : REL.mergeAsk ? mergeConfirmHTML() : ''; });
  $$('#c-var button').forEach(function(b){ b.classList.toggle('on', !TD && b.dataset.cvar===REL.name); });
  renderC2();
  if(curKey && drawer.classList.contains('open') && SRC[curKey]){ $('#dt').textContent = drawerTitle(SRC[curKey]); $('#ds').textContent = fillV(SRC[curKey].s); $('#db').innerHTML = drawerHTML(curKey); markRow(SRC[curKey].row); }
  var on = $('#c3-tabs .on'); if(on) $('#c3-body').innerHTML = c3Tab(on.dataset.tab);
  renderW();
}
function relAct(k, el){
  var id = el && el.dataset.dev || null, d = id ? REL.devs.filter(function(x){ return x.id===id; })[0] : null;
  if(k==='back'){ if(d && devState(d)==='open') REL.backAsk = id; }
  else if(k==='backno') REL.backAsk = false;
  else if(k==='backyes'){ REL.backAsk = false; if(d && devState(d)==='open') REL.events.push({type:'back', dev:id, at:now()}); }
  else if(k==='undo'){ if(d && isBack(id)) REL.events.push({type:'backundo', dev:id, at:now()}); }
  else if(k==='ask'){ REL.askOpen = id || 'top'; }
  else if(k==='askno'){ REL.askOpen = false; }
  else if(k==='asksend'){ var box = el.closest('.qbox'), inp = box && box.querySelector('[data-askin]'), q = inp ? inp.value.trim() : '';
    if(!q){ if(inp){ inp.focus(); pulse(inp); } return; }
    REL.events.push({type:'ask', dev:id, at:now(), q:q}); REL.askOpen = false; }
  else if(k==='rejall'){ if(!closed()) REL.rejAsk = true; }
  else if(k==='rejallno') REL.rejAsk = false;
  else if(k==='rejallyes'){ var bx = el && el.closest('.inline-confirm'), ip = bx && bx.querySelector('.infx');
    REL.rejAsk = false; REL.backAsk = false; REL.events.push({type:'rejall', at:now(), note: ip ? ip.value.trim() : ''}); }
  else if(k==='rejundo') REL.events.push({type:'rejundo', at:now()});
  else if(k==='mergeask'){ if(gate().can) REL.mergeAsk = true; }
  else if(k==='mergeno'){ REL.mergeAsk = false; }
  else if(k==='mergenow' || k==='voiddemo' || k==='mergeyes'){ REL.mergeAsk = false;
    if(k==='voiddemo'){ bAsk = '1'; RAS['gix-10011'] = null; useTask('gix-10011'); scenario('dev'); RELS['gix-10011'] = REL; }
    if(gate().can){ var mt = TD ? demoNow() : now(); REL.events.push({type:'merge', at:mt, commit:REL.head, bypass:null}); if(!TD && bAsk==='1' && !RAS['gix-10011']) RAVOID['gix-10011'] = mt; if(!TD && A0PEND && !RAS['L36-10011']){ RAVOID['L36-10011'] = mt; a0Out(); } } syncB(); }
  else if(k==='runfinish'){ var r = REL.runs[REL.runs.length-1]; if(!r.done){ r.at2 = now(); r.checks = CHECKS.map(function(c){ return c[0]; }); finishRun(r, allPass(), REL.runs.length); if(r.commit==='9c4e1b2'){ REL.prevRegress = null; } } }
  renderC();
  if(k==='ask'){ setTimeout(function(){ var q = $('.screen:not([hidden]) .qbox [data-askin]'); if(q) q.focus(); }, 30); }
}
/* 每个任务的结论，给「等你」和外壳用；临时切过去算完再切回 */
function gateFor(key){
  if(key===TK) return gate();
  var save = {TK:TK, TD:TD, REL:REL, CHECKS:CHECKS, CHK:CHK};
  TK = key; TD = key==='gix-10011' ? null : Object.assign({key:key}, GD.T[key]);
  if(!TD){ CHECKS = gixChecks(); REL = RELS[key] && RELS[key].name!=='task' ? RELS[key] : null; if(!REL){ scenario('dev'); RELS[key] = REL; } }
  else { CHECKS = chkRows(TD); REL = RELS[key] || (RELS[key] = buildREL(TD)); }
  setChk();
  var g = gate();
  TK = save.TK; TD = save.TD; REL = save.REL; CHECKS = save.CHECKS; CHK = save.CHK;
  return g;
}

/* ---------- 等你：按道门分组；标题计数 = 各组行数之和 ---------- */
var DONE = {};
function wRow(o){ return '<div class="inrow'+(o.ro ? ' ro' : '')+'" data-row="'+o.id+'"><span class="pill'+(o.pc ? ' '+o.pc : '')+'">'+o.pill+'</span><div>'+o.title+'<div class="sub'+(o.dev ? ' devsub' : '')+'">'+o.sub+'</div></div><span class="wt">'+o.wt+'</span><span class="ac">'+o.btn+'</span></div>'; }
function renderW(){
  var box = $('#w-inbox'); if(!box) return;
  var G = [['放行门',[]],['开始门',[]],['智能体自建',[]],['停在对话里等你',[]]];
  function add(i, o){ G[i][1].push(o); }
  /* 放行门：可以合的任务 + 绕过汇总卡 */
  GD.LIST.forEach(function(l){ if(l.screen!=='c') return; var g = gateFor(l.key), t = GD.T[l.key];
    if(g.k!=='ok') return;
    var n = t ? t.devs.filter(function(d){ return d.kind==='dev'; }).length : (RELS['gix-10011'] || REL).devs.filter(function(d){ return d.kind==='dev'; }).length;
    var ni = t ? t.devs.filter(function(d){ return d.kind==='info'; }).length : 0;
    add(0, {id:l.key, w:(t && t.waited) || 15, pill:'放行门', pc:'k', dev:g.dev, title:l.ref+' '+l.title, sub:g.main+' · '+g.sub+(ni ? ' · 智能体自己定的 '+ni+' 处' : ''), wt:mins((t && t.waited) || 15), btn:'<a class="btn" href="'+hashOf(l.key)+'">'+(g.dev ? '审查偏离' : '去合入')+'</a>'}); });
  if(!DONE['by-1116']){ var D0 = GD.D['by-1116']; add(0, {id:'by-1116', w:D0.waited, pill:'绕过', pc:'k', title:D0.title, sub:'放行门的例外 · 一次核对合成一张', wt:mins(D0.waited), btn:'<a class="btn" href="#d@by-1116">去处理</a>'}); }
  /* 开始门：立项卡、已有 issue 的开始门、回开始门重新授权 */
  Object.keys(GD.K).forEach(function(k){ var K0 = GD.K[k], C0 = CARD[K0.screen]; if(K0.replay) return; if(C0 && C0.done && C0.done!=='hold') return;
    add(1, {id:k, w:K0.waited, pill:'立项卡', title:k+' '+K0.title, sub:K0.one+(K0.screen==='a' && CARD.a.redo==='new' ? ' · 重写回来的第 2 版' : ''), wt:mins(K0.waited), btn:'<a class="btn" href="#'+K0.screen+'">看立项</a>'}); });
  Object.keys(GD.I).forEach(function(k){ var I0 = GD.I[k]; if(CARD.i.done) return;
    add(1, {id:k, w:I0.waited, pill:'issue 开始门', title:I0.ref+' '+I0.title, sub:I0.one, wt:mins(I0.waited), btn:'<a class="btn" href="#i">看验收</a>'}); });
  Object.keys(GD.RA).forEach(function(k){ var R = GD.RA[k], s = RAS[k], T0 = GD.T[R.task || k]; if(s || RAVOID[k]) return; if(k==='gix-10011' && bAsk!=='1') return; if(k==='L36-10011' && !A0PEND) return;
    add(1, {id:'ra-'+k, w:R.waited, pill:'回开始门', pc:'k', title:refOf(R.task || k)+' '+(T0 ? T0.title : '线索到任务的入口'), sub:R.caseText.split('：')[0]+'：'+R.title+' · 等你重新授权'+(T0 && T0.wait ? ' · 这个任务另有 1 件停在对话里等你（C3 出声许可）' : ''), wt:mins(R.waited), btn:'<a class="btn" href="#r@'+k+'">去授权</a>'}); });
  /* 智能体自建 */
  add(2, {self:true, w:60, done:!!SELF});
  /* 停在对话里等你（只读）：不放题目、不放回答按钮 */
  Object.keys(GD.T).forEach(function(k){ var t = GD.T[k]; if(!t.wait) return;
    add(3, {id:'wait-'+k, w:t.wait.min, ro:true, pill:'对话里', title:t.ref+' '+t.title, sub:'停在对话里等你回答 · 去哪里答：'+(t.wait.where||t.wait.who)+(GD.RA[k] && !RAS[k] && !RAVOID[k] ? ' · 这个任务另有 1 件在开始门等你重新授权（C4）' : ''), wt:mins(t.wait.min), btn:'<a class="btn g" href="'+hashOf(k)+'">看对话位置</a>'}); });
  var n = 0, h = '';
  G.forEach(function(g){ var rows = g[1]; if(!rows.length) return; rows.sort(function(a, b){ return b.w-a.w; }); var live = rows.filter(function(r){ return !r.done; }).length; n += live;
    h += '<div class="inhd">'+g[0]+' · '+live+' 件'+(live < rows.length ? ' <span class="ro2">· 刚处理 '+(rows.length-live)+' 件，可撤销，不计数</span>' : '')+(g[0]==='停在对话里等你' ? ' <span class="ro2">· 只读：回答在智能体自己的对话里，GIX 只记一笔</span>' : g[0]==='放行门' ? ' <span class="ro2">· 检查没过、冲突、在跑的不在这里，你不用做什么</span>' : '')+'</div>' + rows.map(function(r){ return r.self ? '<div data-selfslot></div>' : wRow(r); }).join(''); });
  var hold = $('#w-selfhold'), selfEl = $('#w-self'); if(hold && selfEl && selfEl.parentNode!==hold) hold.appendChild(selfEl);   /* 先把自建那一行放回原处，再重画，否则 innerHTML 会把它连同状态一起删掉 */
  box.innerHTML = h;
  var slot = $('[data-selfslot]', box), self = $('#w-self'); if(slot && self) slot.replaceWith(self);
  $$('[data-wn]').forEach(function(x){ x.textContent = n; });
  try{ if(window.parent!==window){ window.parent.postMessage({gixGate:'count', n:n}, '*'); window.parent.postMessage({gixGate:'status', st:statusAll()}, '*'); } }catch(_){}
}
/* 外壳任务列表、侧栏角标和这里读同一份记录：每次重画「等你」都把所有任务的结论发给外壳 */
var SELF = null;
function statusAll(){ var o = window.__statusTable();
  o['h5player-312'] = CARD.i.done==='go' ? {k:'none', main:'进行中', sub:'开始门已确认（你确认过的），Claude Code 开工'} : CARD.i.done==='back' ? {k:'rewrite', main:'开始门 · 智能体在重写', sub:'你退回了任务理解，等重写回来再确认'} : {k:'start', main:'开始门', sub:'issue 没写怎么验：等你确认 2 条推断的验收和 1 道方向题'};
  if(SELF==='keep') o['gix-10014'] = {k:'none', main:'进行中', sub:'智能体自建 · 你已留着，codex 继续做'};
  if(SELF==='drop') o['gix-10014'] = {k:'closed', main:'已叫停', sub:'智能体自建 · 你叫停了，改动不合入'};
  Object.keys(GD.RA).forEach(function(k){ var R = GD.RA[k], tk = R.task || k; if(RAS[k] || RAVOID[k]) return; if(k==='gix-10011' && bAsk!=='1') return; if(k==='L36-10011' && !A0PEND) return;
    if(o[tk]) o[tk].ra = (o[tk].ra ? o[tk].ra+'；' : '')+'回开始门待你授权：'+R.title; });
  return o; }
window.__statusTable = function(){ var o = {}; GD.LIST.forEach(function(l){ if(l.st) return; var g = gateFor(l.key); o[l.key] = {k:g.k, main:g.main, sub:g.sub||''}; }); return o; };
window.__gate = function(key){ return gateFor(key); };

/* ---------- 绕过核对（d） ---------- */
function renderDec(id){
  var D0 = GD.D[id], box = $('#d-body'); if(!box) return; if(!D0){ box.innerHTML = '<div class="small">没有这张卡。<a class="link" href="#w">回等你</a></div>'; return; }
  var dn = DONE[id], nm = 'dec-'+id;
  box.innerHTML = '<div class="meta" style="margin-bottom:6px"><a class="link" href="#w">← 等你</a></div>'+
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill k">'+D0.kind+'</span><h2 class="t">'+D0.title+'</h2></div><div class="meta" style="margin-top:4px">'+D0.who+' · 等了 '+mins(D0.waited)+'</div>'+
    '<div class="box" style="margin-top:12px"><div class="lead" style="font-size:15px;font-weight:500">'+D0.bg+'</div><div class="tscroll" style="margin-top:8px"><table class="tbl">'+D0.facts.map(function(f){ return '<tr><td style="width:38%" class="muted">'+f[0]+'</td><td>'+f[1]+'</td></tr>'; }).join('')+'</table></div></div>'+
    '<div class="box q" data-d1><div class="lbl">怎么补救</div>'+
    (dn ? '<div class="state">你选了「'+D0.opts[dn.i][0]+'」：'+D0.opts[dn.i][1]+(dn.note ? '；补充：「'+esc(dn.note)+'」' : '')+'（'+dn.at+'，原型演示）· <button class="link" data-dundo="'+id+'">撤销</button></div>'
       : '<div class="dopts">'+D0.opts.map(function(o, i){ return '<label class="dopt"><input type="radio" name="'+nm+'" value="'+i+'"><span><b>'+o[0]+'</b><span class="muted small"> '+o[1]+'</span></span></label>'; }).join('')+'</div>'+
         '<div class="small" style="margin-top:8px;background:var(--fill);padding:6px 10px;border-radius:8px"><b>建议：</b>'+D0.rec+'（不预选）</div>'+
         (D0.ph ? '<input class="infx" id="dnote" placeholder="补充（'+D0.ph+'）">' : '')+'<div class="acts" style="margin-top:8px"><button class="btn p" data-dsubmit="'+id+'">提交</button></div>')+'</div>';
}

/* ---------- 抽屉：固定在视口右侧，推开页面；按页面顺序逐条走；关闭后回到原处 ---------- */
var drawer = $('#drawer'), curList = [], curIdx = -1, lastBtn = null;
function visibleSources(){
  var scr = $('.screen:not([hidden])'); if(!scr) return [];
  return $$('[data-src]', scr).filter(function(e){ return e.getClientRects().length && !e.closest('.mbar'); });
}
function openSrc(btn){
  var it = SRC[btn.dataset.src]; if(!it) return;
  curKey = btn.dataset.src;
  $('#dt').textContent = drawerTitle(it); $('#ds').textContent = fillV(it.s); $('#db').innerHTML = drawerHTML(curKey); $('#db').scrollTop = 0;
  drawer.classList.add('open'); document.body.classList.add('dopen');
  $$('.src.on').forEach(function(e){ e.classList.remove('on'); });
  btn.classList.add('on'); lastBtn = btn;
  curList = visibleSources(); curIdx = curList.indexOf(btn);
  $('#dpos').textContent = curIdx>=0 ? (curIdx+1)+' / '+curList.length+' 处' : '';
  $('#dprev').disabled = curIdx<=0; $('#dnext').disabled = curIdx<0 || curIdx>=curList.length-1;
  markRow(it.row);
}
function markRow(row){ if(!row) return; var tg = $$('#db [data-row="'+row+'"]'); tg.forEach(function(e){ e.classList.add('tgt'); }); if(tg[0]) setTimeout(function(){ tg[0].scrollIntoView({block:'center'}); }, 30); }
function closeDrawer(restore){
  var was = drawer.classList.contains('open');
  drawer.classList.remove('open'); document.body.classList.remove('dopen'); $$('.src.on').forEach(function(e){ e.classList.remove('on'); });
  if(restore && was && lastBtn && lastBtn.offsetParent !== null){ setTimeout(function(){ lastBtn.scrollIntoView({block:'center'}); lastBtn.focus({preventScroll:true}); }, 200); }
}
function step(k){ var b = curList[curIdx+k]; if(!b) return; openSrc(b); b.scrollIntoView({behavior:'smooth', block:'center'}); }
$('#dclose').addEventListener('click', function(){ closeDrawer(true); });
$('#dprev').addEventListener('click', function(){ step(-1); });
$('#dnext').addEventListener('click', function(){ step(1); });
document.addEventListener('keydown', function(e){ if(e.key==='Escape') closeDrawer(true); });

/* ---------- 卡片 ⇄ 图 双向定位 ---------- */
function focusId(id, scroll){
  var scr = $('[data-screen=c]'); var flow = $('#c-diagram .flow'); if(!flow) return;
  var card = $('.card[data-focus="'+id+'"]', scr);
  var was = card && card.classList.contains('on');
  $$('.card', scr).forEach(function(c){ c.classList.remove('on'); var ib=$('.infobody', c); if(ib) ib.hidden = true; });
  $$('.nd', flow).forEach(function(n){ n.classList.remove('hl'); });
  if(was){ flow.classList.remove('focus'); $('#c-showall').hidden = true; return; }
  if(card){ card.classList.add('on'); var ib = $('.infobody', card); if(ib) ib.hidden = false; }
  var node = $('[data-node="'+id+'"]', flow);
  if(node){ node.classList.add('hl'); flow.classList.add('focus'); $('#c-showall').hidden = false; if(scroll) node.scrollIntoView({behavior:'smooth', block:'center', inline:'center'}); }
}
function setTab(k){ $$('#c3-tabs button').forEach(function(b){ b.classList.toggle('on', b.dataset.tab===k); }); $('#c3-body').innerHTML = c3Tab(k); }
function pulse(el){ el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }
function refreshAll(){ syncB(); if(curScreen==='r') renderRA(curArg); if(curScreen==='c' || curScreen==='c2' || curScreen==='c3'){ renderC(); } else renderW(); if(curScreen==='m') renderC(); }

document.addEventListener('click', function(e){
  var t = e.target;
  var s = t.closest('[data-src]'); if(s && s.tagName!=='A'){ e.preventDefault(); openSrc(s); return; }
  var a = t.closest('[data-act]'); if(a){ relAct(a.dataset.act, a); return; }
  var gd = t.closest('[data-godev]'); if(gd){ var did = gd.dataset.godev, ph3 = gd.closest('.phone'), root = ph3 || $('.screen:not([hidden])'), cd = root && $('.card[data-focus="'+did+'"]', root);
    if(!cd && !ph3){ location.hash = TD ? 'c@'+TK : 'c'; setTimeout(function(){ var c2 = $('[data-screen=c] .card[data-focus="'+did+'"]'); if(c2){ c2.scrollIntoView({block:'start'}); pulse(c2); } }, 150); return; }
    if(cd){ cd.scrollIntoView({block:'start'}); pulse(cd); } return; }
  var gf = t.closest('[data-gofocus]'); if(gf){ var fid = gf.dataset.gofocus; setTimeout(function(){ var card = $('[data-screen=c] .card[data-focus="'+fid+'"]'); if(card){ if(!card.classList.contains('on')) focusId(fid, false); card.scrollIntoView({behavior:'smooth', block:'center'}); pulse(card); } }, 120); return; }
  var c = t.closest('[data-focus]'); if(c && !t.closest('a,input,label,summary,details,button:not(.hd),.qbox')){ var ph = c.closest('.phone'); if(ph){ var ib = $('.infobody', c); if(ib) ib.hidden = !ib.hidden; return; } focusId(c.dataset.focus, true); return; }
  var nd = t.closest('#c-diagram [data-node]'); if(nd && $('[data-screen=c] .card[data-focus="'+nd.dataset.node+'"]')){ focusId(nd.dataset.node, false); $('[data-screen=c] .card[data-focus="'+nd.dataset.node+'"]').scrollIntoView({behavior:'smooth', block:'nearest'}); return; }
  if(t.closest('#c-showall')){ var on=$('[data-screen=c] .card.on'); if(on) focusId(on.dataset.focus); return; }
  var sc = t.closest('[data-sc]'); if(sc && CARD[sc.dataset.sc.split('|')[0]].done==='go') return;
  var sc = t.closest('[data-sc]'); if(sc){ var p = sc.dataset.sc.split('|'), C = CARD[p[0]]; if(p[2]==='no'){ if(!C.rev[p[1]]) C.rev[p[1]] = {mode:null, text:''}; } else delete C.rev[p[1]]; C.done=null; syncCard(p[0]); return; }
  var gc = t.closest('[data-goconfirm]'); if(gc){ goConfirm(gc.dataset.goconfirm); return; }
  var ad = t.closest('[data-ad]'); if(ad){ var q = ad.dataset.ad.split('|'); cardAct(q[0], q[1]); return; }
  var rd = t.closest('[data-redo]'); if(rd){ CARD.a.redo = rd.dataset.redo; if(CARD.a.redo){ CARD.a.done = null; CARD.a.sheet = null; CARD.a.rev = {}; CARD.a.dec = null; } syncCard('a'); window.scrollTo(0,0); return; }
  var jq = t.closest('[data-jumpq]'); if(jq){ var ph2 = jq.closest('.phone'), k2 = jq.dataset.jumpq; var tq = ph2 ? $('#m-q') : (k2==='i' ? $('#qi') : $('#qa1')); tq.scrollIntoView({behavior:'smooth', block:'start'}); pulse(tq); return; }
  var a0b = t.closest('[data-a0act]'); if(a0b && a0b.dataset.a0act==='merge'){ A0PEND = true; delete RAS['L36-10011']; RAS['L36-10011'] = null; a0Out(); renderW(); return; }
  if(a0b){ var o0 = A0OUT[a0b.dataset.a0act]; $('#a0-out').innerHTML = '<div class="state">'+(typeof o0==='string'?o0:o0[a0v])+'（原型演示）</div>'; return; }
  var wb = t.closest('[data-w]'); if(wb){ var o = $('#w-selfout'); SELF = wb.dataset.w==='keep' ? 'keep' : wb.dataset.w==='dropyes' ? 'drop' : wb.dataset.w==='undo' ? null : SELF; setTimeout(renderW, 0);
    o.innerHTML = wb.dataset.w==='keep' ? '<div class="state" style="margin-top:6px">已留着：codex 继续做，做完走放行门。<button class="link" data-w="undo">撤销</button></div>'
      : wb.dataset.w==='drop' ? '<div class="inline-confirm"><input class="infx" id="w-why" placeholder="叫停的理由（必填）"><div class="small" style="margin-top:4px">确认后：任务关闭，codex 停手，已做的改动不合入，记录留在任务页，能改回。</div><div class="acts"><button class="btn p" data-w="dropyes" id="w-dropyes" disabled>确认叫停（先写理由）</button><button class="btn g" data-w="undo">取消</button></div></div>'
      : wb.dataset.w==='dropyes' ? '<div class="state" style="margin-top:6px">已叫停：任务关闭，改动不合入。<button class="link" data-w="undo">改回</button></div>' : '';
    return; }
  var tb = t.closest('[data-tab]'); if(tb){ setTab(tb.dataset.tab); return; }
  var j = t.closest('[data-jump]'); if(j){ var qq=$(j.dataset.jump); if(qq.tagName==='DETAILS') qq.open = true; qq.scrollIntoView({behavior:'smooth',block:'start'}); pulse(qq); return; }
  var cv = t.closest('[data-cvar]'); if(cv){ if(TK!=='gix-10011'){ location.hash = 'c'; } useTask('gix-10011'); scenario(cv.dataset.cvar); RELS['gix-10011'] = REL; renderC(); return; }
  var bv = t.closest('[data-bvar]'); if(bv){ var v = bv.dataset.bvar; bAsk = v; raAnswer('gix-10011', (v==='A'||v==='B') ? v : null, true); return; }
  var rs = t.closest('[data-rasubmit]'); if(rs){ var rid = rs.dataset.rasubmit, pk = RAPICK[rid]; if(!pk){ var ans = rs.closest('.answer'); if(ans) pulse(ans); return; } raAnswer(rid, pk); return; }
  var ru = t.closest('[data-raundo]'); if(ru){ var uid = ru.dataset.raundo; if(uid==='gix-10011') bAsk = '1'; raAnswer(uid, null); return; }
  var av = t.closest('[data-a0]'); if(av){ a0v = av.dataset.a0; $$('#a0-var button').forEach(function(b){b.classList.toggle('on',b===av)}); syncA0(); return; }
  var qv = t.closest('[data-q1var]'); if(qv){ if(CARD.a.done==='go') return; Q1 = qv.dataset.q1var || null; syncA(); return; }
  var dg = t.closest('[data-diag]'); if(dg){ var scr = dg.closest('[data-screen]'); scr.classList.toggle('showdiag'); dg.textContent = scr.classList.contains('showdiag') ? '收起任务图解' : '看任务图解 ›'; return; }
  var ds = t.closest('[data-dsubmit]'); if(ds){ var id = ds.dataset.dsubmit, r = $('input[name="dec-'+id+'"]:checked'); if(!r){ pulse($('.dopts')); return; } var ntt = $('#dnote');
    DONE[id] = {i:+r.value, note: ntt ? ntt.value.trim() : '', at:'11-18 16:42'}; renderDec(id); renderW(); return; }
  var du = t.closest('[data-dundo]'); if(du){ delete DONE[du.dataset.dundo]; renderDec(du.dataset.dundo); renderW(); return; }
  var dm = t.closest('[data-demo]'); if(dm){
    var el = $(dm.dataset.demo); if(!el) return;
    var pd = el.parentElement && el.parentElement.closest('details'); if(pd && el.tagName!=='SUMMARY') pd.open = true;
    if(el.offsetParent!==null) el.scrollIntoView({behavior:'smooth',block:'center'});
    pulse(el);
    setTimeout(function(){ if(el.tagName==='SUMMARY'){ el.parentNode.open = !el.parentNode.open; } else el.click(); }, 450);
    return; }
});
document.addEventListener('change', function(e){
  var t = e.target;
  if(t.name==='q1' || t.name==='q1m'){ if(CARD.a.done==='go'){ syncA(); return; } Q1 = t.value; syncA(); }
  if(t.name==='qi'){ if(CARD.i.done==='go'){ syncCard('i'); return; } QI = t.value; syncCard('i'); }
  if(t.dataset.rapick){ RAPICK[t.dataset.rapick] = t.value; }
  if(t.dataset.rvm){ var p = t.dataset.rvm.split('|'), C = CARD[p[0]], ctx = t.closest('.sheet') ? 's' : t.closest('[data-ctx]') ? t.closest('[data-ctx]').dataset.ctx : (t.closest('.mcards.narrow-only') ? 'n' : t.closest('[data-cards]') ? 'm' : 'd'); if(C.rev[p[1]].mode && C.rev[p[1]].mode!==p[2]) C.rev[p[1]].text = ''; C.rev[p[1]].mode = p[2]; syncCard(p[0]);
    if(p[2]==='rep' || p[2]==='todo'){ setTimeout(function(){ var inp = $('#rvt-'+ctx+'-'+p[0]+'-'+p[1]); if(inp) inp.focus(); }, 0); } }
  if(t.dataset.dec){ var d = t.dataset.dec.split('|'), C2 = CARD[d[0]], inSheet = !!t.closest('.sheet'); C2.dec = d[1]; if(C2.sheet!=='other') C2.sheet = null; syncLight(d[0]);
    if(d[1]==='drop'){ var w = inSheet ? $('#why-m-'+d[0]) : $('#why-d-'+d[0]); if(w) w.focus(); } }
  if(t.id==='kc35m' || t.id==='kc36m'){ $('#'+t.id.slice(0,4)).checked = t.checked; }
  if(t.id==='kc35m' || t.id==='kc36m' || t.id==='kc35' || t.id==='kc36'){ $('#kc35m').checked = $('#kc35').checked; $('#kc36m').checked = $('#kc36').checked; var n = 3 + $$('#kc35:checked, #kc36:checked').length; var bn = $('#a-batchn'); bn.hidden = (n===3); bn.textContent = '这批 '+n+' 条，超 6 条会提醒「别大到难审」'; }
});
document.addEventListener('input', function(e){
  var t = e.target;
  if(t.dataset.rvt){ var p = t.dataset.rvt.split('|'), C = CARD[p[0]], rv = C.rev[p[1]]; rv.text = t.value;
    $$('[data-rvt="'+t.dataset.rvt+'"]').forEach(function(x){ if(x!==t) x.value = t.value; });
    $$('[data-revs="'+t.dataset.rvt+'"]').forEach(function(x){ x.innerHTML = revStatus(rv); });
    if(t.closest('.sheet')){ syncUpper(p[0]); var bd = revCounts(p[0]).bad; $$('.sheet [data-ad="'+p[0]+'|confirm"]').forEach(function(x){ if(x.dataset.backyes) return; x.disabled = !!bd; x.textContent = bd ? '先把标错的那条写清' : (C.issue ? '确认，开工' : '确认立项'); }); return; }
    syncLight(p[0]); return; }
  if(t.dataset.why){ var k = t.dataset.why, C3 = CARD[k]; C3.why = t.value; var b = btnState(k);
    $$('[data-ad="'+k+'|go"]').forEach(function(x){ x.disabled = !b.ok; x.textContent = b.label; });
    $$('[data-why="'+k+'"]').forEach(function(x){ if(x!==t) x.value = t.value; }); return; }
  if(t.dataset.backnote){ var bk = t.dataset.backnote, ok2 = revCounts(bk).n > 0 || !!t.value.trim();
    $$('[data-backyes="'+bk+'"]').forEach(function(x){ x.disabled = !ok2; x.textContent = ok2 ? '确认退回' : '确认退回（先标错一条或写一句）'; });
    $$('[data-backnote="'+bk+'"]').forEach(function(x){ if(x!==t) x.value = t.value; }); return; }
  if(t.id==='w-why'){ var y = $('#w-dropyes'); y.disabled = !t.value.trim(); y.textContent = t.value.trim() ? '确认叫停' : '确认叫停（先写理由）'; }
});
window.__c3 = function(k){ var d=document.createElement('div'); d.innerHTML = c3Tab(k); return d.innerText; };
window.__state = function(o){
  if('q1' in o){ Q1 = o.q1; syncA(); }
  if('qi' in o){ QI = o.qi; syncCard('i'); }
  if('redo' in o){ CARD.a.redo = o.redo; syncCard('a'); }
  if('ra' in o){ for(var k in o.ra){ if(k==='gix-10011') bAsk = o.ra[k] || '1'; raAnswer(k, o.ra[k]); } }
  if('b' in o){ bAsk = o.b; raAnswer('gix-10011', (o.b==='A'||o.b==='B') ? o.b : null, true); }
  if('c' in o){ useTask('gix-10011'); scenario(o.c); RELS['gix-10011'] = REL; renderC(); }
  if('card' in o){ var C=CARD[o.card]; ['rev','dec','why','sheet','done'].forEach(function(f){ if(f in o) C[f]=o[f]; }); syncCard(o.card); } };

/* ---------- 路由 ---------- */
var screens = $$('[data-screen]');
var savedY = {}, curScreen = null, curArg = '';
function route(){
  if(curScreen) savedY[curScreen] = window.scrollY;
  var raw = (location.hash||'#w').slice(1), k = raw.split('@')[0], arg = raw.split('@')[1]||''; var ok=false;
  curScreen = k; curArg = arg;
  if(k==='c'||k==='c2'||k==='c3'){ useTask(arg||'gix-10011'); renderC(); }
  else if(k==='m'){ useTask('gix-10011'); renderC(); }
  else if(k==='d'){ renderDec(arg); }
  else if(k==='r'){ renderRA(arg); }
  screens.forEach(function(s){ var on = s.dataset.screen===k; s.hidden=!on; if(on) ok=true; });
  if(!ok){ k='w'; curScreen = 'w'; screens[0].hidden=false; }
  $$('.tabs a').forEach(function(a){ a.classList.toggle('on', a.getAttribute('href').split('@')[0]==='#'+k); });
  closeDrawer(false);
  window.scrollTo(0, (k==='c'||k==='c2') && savedY[k] ? savedY[k] : 0);
}
function navh(){ document.documentElement.style.setProperty('--navh', $('#topnav').offsetHeight+'px'); }
window.addEventListener('resize', navh); navh();

saveStatic();
syncA(); syncCard('a2'); syncCard('a3'); syncCard('i'); syncA0(); scenario('dev'); RELS['gix-10011'] = REL; syncB(); W_READY = true; renderC(); setTab('model');
window.addEventListener('hashchange', route); route();

/* ---------- 注记开关 ---------- */
var nt = $('#notetoggle');
function setNotes(off){ document.body.classList.toggle('nonotes', off); nt.textContent = off?'显示设计注记':'隐藏设计注记'; try{localStorage.setItem('gix-v6-notes', off?'0':'1')}catch(_){} }
try{ if(localStorage.getItem('gix-v6-notes')==='0') setNotes(true); }catch(_){}
nt.addEventListener('click', function(){ setNotes(!document.body.classList.contains('nonotes')); });

/* ---------- 高保真外壳：演示面板、设计注记（默认收起）、主题、和 prototype.html 联动 ---------- */
var EMB = window.parent !== window;
var SCR_NAMES = {w:'等你', a0:'记线索', a:'立项卡 K-20', a2:'小缺陷卡 K-17', a3:'立项卡 K-15', i:'issue 开始门 h5player#312', b:'开工约定 gix#10011', r:'回开始门', c:'放行门首层', c2:'展开层', c3:'证据抽屉', m:'手机竖排', d:'绕过核对'};
var JUMPS = [['w','等你'],['a0','记线索'],['a','立项卡 K-20'],['a2','小缺陷卡 K-17'],['a3','立项卡 K-15'],['i','issue 开始门 #312'],['b','开工约定 gix#10011'],['r@h5player-517','回开始门 · 验收要改'],['r@gix-10011','回开始门 · 范围要变'],['c','放行门 gix#10011'],['c@h5player-505','放行门 #505'],['c@h5player-511','放行门 #511 免审'],['c@h5player-517','放行门 #517'],['c2','展开层'],['c3','证据抽屉'],['m','手机竖排'],['d@by-1116','绕过核对']];
var tools = document.createElement('div'); tools.className = 'htools';
tools.innerHTML = '<button id="h-demo" aria-expanded="false">演示</button><button id="h-note" aria-expanded="false">设计注记</button>';
document.body.appendChild(tools);
var pop = document.createElement('div'); pop.className = 'dpop'; pop.hidden = true; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', '演示');
pop.innerHTML = '<h4>跳到</h4><div class="jump">'+JUMPS.map(function(j){ return '<a href="#'+j[0]+'" data-j="'+j[0]+'">'+j[1]+'</a>'; }).join('')+'</div>';
document.body.appendChild(pop);
$$('.screen').forEach(function(sec){
  var k = sec.dataset.screen, note = $('.note', sec); if(!note) return;
  var box = document.createElement('div'); box.dataset.for = k;
  Array.prototype.slice.call(note.children).forEach(function(el){
    if(el.classList.contains('variant') || el.classList.contains('demo')){ var h = el.previousElementSibling; if(h && h.tagName==='H3') box.appendChild(h); box.appendChild(el); } });
  if(box.children.length) pop.appendChild(box);
  var cap = $('.cap', sec), hd = document.createElement('div'); hd.className = 'notehd';
  hd.innerHTML = '设计注记 · '+SCR_NAMES[k]+'<button data-closenote aria-label="收起设计注记">✕</button>';
  note.insertBefore(hd, note.firstChild);
  if(cap){ var c = document.createElement('div'); c.className = 'notecap'; c.innerHTML = cap.innerHTML; note.insertBefore(c, hd.nextSibling); }
});
function hifiRoute(){
  var raw = (location.hash||'#w').slice(1), k = raw.split('@')[0]; if(!SCR_NAMES[k]){ k = 'w'; raw = 'w'; }
  $$('.dpop [data-for]').forEach(function(b){ b.hidden = b.dataset.for!==k; });
  $$('.dpop [data-j]').forEach(function(a){ a.classList.toggle('on', a.dataset.j===raw || (a.dataset.j===k && raw===k)); });
  try{ if(EMB) window.parent.postMessage({gixGate:'nav', s:raw}, '*'); }catch(_){}
}
function setNotesOpen(on){ document.body.classList.toggle('notes-open', on); $('#h-note').classList.toggle('on', on); $('#h-note').setAttribute('aria-expanded', on); }
function setDemoOpen(on){ pop.hidden = !on; $('#h-demo').classList.toggle('on', on); $('#h-demo').setAttribute('aria-expanded', on); }
$('#h-note').addEventListener('click', function(){ setNotesOpen(!document.body.classList.contains('notes-open')); });
$('#h-demo').addEventListener('click', function(){ setDemoOpen(pop.hidden); });
document.addEventListener('click', function(e){ if(e.target.closest('[data-closenote]')) setNotesOpen(false); if(e.target.closest('.dpop [data-j]')) setDemoOpen(false); });
document.addEventListener('keydown', function(e){ if(e.key==='Escape'){ setDemoOpen(false); setNotesOpen(false); } });
window.addEventListener('hashchange', hifiRoute); hifiRoute();
function syncTheme(){ try{ var t = window.parent.document.documentElement.getAttribute('data-theme'); if(t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme'); }catch(_){} }
if(EMB){ syncTheme(); try{ new MutationObserver(syncTheme).observe(window.parent.document.documentElement, {attributes:true, attributeFilter:['data-theme']}); }catch(_){} }
window.addEventListener('message', function(e){ var d = e.data||{}; if(d.type==='gix-theme'){ syncTheme(); } if(d.gixGate==='go' && d.s && ('#'+d.s)!==location.hash){ location.hash = d.s; } });
window.__hifi = {setNotesOpen:setNotesOpen, setDemoOpen:setDemoOpen};

})();
