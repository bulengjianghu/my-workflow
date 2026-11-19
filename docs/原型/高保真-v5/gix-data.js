/* GIX 原型 v5 · 示例数据（唯一来源）：prototype.html 的任务 / 发版 / 等你计数和 gates.html 的所有新页面都读这一份。
   状态模型同低保真 v5.8：检查按「提交 + 流水线」记运行结果；偏离分「要你认可 / 要你定 / 申请带红合入 / 知会」，认可绑定提交；事件日志推出卡片和时间线。
   gix#10011 的完整演示状态仍由 gates.html 里的 scenario() 生成，这里只登记它的摘要。 */
(function(){
var P = function(n){ return ['✓ '+n, ' Tests  1 passed (1)']; };
var T = {};

/* ───────── h5player#505 弱网降清晰度：1 处要你认可 ───────── */
T['h5player-505'] = {ref:'h5player#505', repo:'h5player', type:'需求', title:'弱网时自动降清晰度', mr:'!306', rel:'5.2.9', agent:'Claude Code · Opus',
  lead:'网变慢时自动降一档清晰度，网速回来并稳住 10 秒再升回；手动选过的不动。地铁弱网 60 秒里转圈从 19 秒降到 5 秒以内。',
  head:'a7e2c19',
  checks:[{id:'C1',name:'连续两段慢就降一档',how:'单测',log:['✓ 连续两段下载慢于当前清晰度要的网速 → 降一档 (14ms)','✓ 只慢一段不降 (9ms)']},
          {id:'C2',name:'网速回来稳住 10 秒才升回',how:'单测',log:['✓ 网速回来 9 秒内不升、第 10 秒升回 (22ms)']},
          {id:'C3',name:'手动选过的不自动切',how:'单测',log:['✓ 手动选 720p 后连续 5 段慢，清晰度不动 (11ms)']},
          {id:'C4',name:'地铁弱网 60 秒，转圈不超过 5 秒',how:'真机',log:['iPhone 14 · 地铁弱网模板 ×5：最长转圈 4.2 秒','Pixel 7 · 地铁弱网模板 ×5：最长转圈 3.9 秒','✓ 10/10 不超过 5 秒']}],
  runs:[{commit:'a7e2c19', pipeline:'#48211', at:'11-17 15:20', at2:'11-17 15:48', res:'all'}],
  devs:[{id:'d1', kind:'must', title:'手动选的清晰度刷新后也记得', node:'n3',
    rows:[['约定','手动选过的不自动切（只管这次播放） <button class="src" data-src="cmp">开工约定 · 怎么算做到第 3 条</button>'],['实际','手动选过的清晰度记在本机，刷新页面后仍算手动选过'],['为什么','审核第 1 轮：刷新后又被自动降档，用户以为没生效'],['核实','手动选 720p → 刷新 → 连续 5 段慢，仍是 720p：a7e2c19 ✓ <button class="src" data-src="rep:C3">报告</button>'],['影响','以前刷新后回到自动，现在一直保持手动，直到用户改回「自动」']],
    diff:{file:'src/abr/controller.ts', lines:[['ctx','loadPref() {'],['add','  const manual = localStorage.getItem("abr.manual");'],['add','  if (manual) this.lock(manual);'],['ctx','}']]}}],
  flow:[['降档',[['网速变慢',''],['连续两段慢 → 降一档','done']]],['升档',[['网速回来',''],['稳住 10 秒 → 升回','done']]],['手动',[['用户选清晰度',''],['刷新后也记得','extra','d1']]]],
  contract:[['怎么算做到 · 第 3 条','手动选过的不自动切（只管这次播放）','手动选过的记在本机，刷新后也不自动切','d1'],['做法','按最近两段下载速度判断','同左']],
  areas:[['自适应码率：降档、升档、手动锁定','src/abr/controller.ts',46,10,'在'],['测试','test/abr/controller.test.ts',58,0,'—']],
  audit:[['中','降档前要排除只慢一段的偶发情况','改了','a7e2c19'],['中','手动选过后刷新页面，还算手动选过吗','改了：记在本机（要你认可）','a7e2c19']],
  tl:[['11-17 13:10','codex 领取，开工约定定稿'],['11-17 14:30','审核第 1 轮 · 2 条 · 修于 a7e2c19'],['11-17 14:40','实施中改写 1 处，没进基准：手动选的清晰度刷新后也记得（要你认可）']],
  undo:'回退合入请求即可；手动偏好存在用户本机，回退后自动失效', waited:120};

/* ───────── h5player#496 MP4 音频在前：可以合，2 处知会 ───────── */
T['h5player-496'] = {ref:'h5player#496', repo:'h5player', type:'缺陷', title:'MP4 音频在前的文件不能播', mr:'!298', rel:'5.2.8', agent:'Claude Code · Opus',
  lead:'读 MP4 文件头时改为按类型找画面那一路，不再固定取第一路。声音排在前面的文件从打开就报错，变成正常出画面；画面在前的文件照旧。',
  head:'4d8c2a1',
  checks:[{id:'C1',name:'声音在前的样本读出画面信息',how:'单测',log:['✓ 3 个声音在前的样本都读出画面那一路 (31ms)','  改前读到的是声音那一路（红在判断条件上）']},
          {id:'C2',name:'画面在前的样本照旧',how:'单测',log:['✓ 5 个画面在前的样本，结果和改前逐字一致 (27ms)']},
          {id:'C3',name:'Safari、Chrome 播声音在前的样本出画面',how:'冒烟',log:['本机冒烟封存报告 smoke-0398','✓ Safari、Chrome 打开 3 个样本，都在 1 秒内出画面']}],
  runs:[{commit:'4d8c2a1', pipeline:'#48102', at:'11-15 16:55', at2:'11-15 17:10', res:'all'}],
  devs:[{id:'i1', kind:'info', title:'也改了读盒子的工具函数', node:'n1',
     rows:[['约定','只改 demuxer.ts 的选轨 <button class="src" data-src="cmp">开工约定 · 做法</button>'],['实际','box.ts 加了按类型取轨（+7 −2），供选轨调用'],['处理','智能体定的做法；C2 画面在前的样本逐字一致，所以只知会']],
     diff:{file:'src/demux/mp4/box.ts', lines:[['add','export function trackByType(moov, type) {'],['add','  return moov.traks.find(t => t.handler === type);'],['add','}']]}},
        {id:'i2', kind:'info', title:'审核意见「找不到画面时报错」没采纳', node:'n2',
     rows:[['意见','读文件头的循环里，找不到画面那一路时要报错（复审 · 换模型）'],['结论','不改：保持原来静默跳过'],['理由','报错会让只有声音的旧文件直接播不了']]}],
  flow:[['打开文件',[['读文件头',''],['按类型找画面那一路','done','i1'],['出画面','done']]],['找不到画面',[['只有声音的文件',''],['静默跳过，照常播声音','','i2']]]],
  contract:[['做法','只改 demuxer.ts 的选轨','选轨 + box.ts 工具函数','i1'],['不做','不改只有声音的文件的处理','同左']],
  areas:[['读 MP4 文件头：按类型选轨','src/demux/mp4/demuxer.ts',28,9,'在'],['工具函数：按类型取轨','src/demux/mp4/box.ts',7,2,'知会 i'],['测试','test/demux/mp4.test.ts',34,0,'—']],
  audit:[['中','读文件头的循环里，找不到画面那一路时要不要报错','不改：报错会让只有声音的旧文件直接播不了',''],['低','按类型找画面那一路时，先比类型再比编号','改了','4d8c2a1']],
  tl:[['11-15 15:40','Claude Code 领取，开工约定定稿'],['11-15 15:55','复现：3 个声音在前的样本都打不开'],['11-15 16:55','换模型复审 · 2 条 · 1 改 1 不改']],
  release:'5.2.8 发版另有一张豁免待批：不补 Android 真机（不影响合入）', undo:'回退合入请求即可', waited:1260};

/* ───────── h5player#501 iPhone 切后台：没有偏离，可以合 ───────── */
T['h5player-501'] = {ref:'h5player#501', repo:'h5player', type:'缺陷', title:'iPhone 切到后台 20 秒再回来，画面卡住', mr:'!307', rel:'5.2.8', agent:'Claude Code · Opus',
  lead:'回到前台时改为看画面动没动：最后一帧旧于 3 秒就重新拉取。复现时 10 次卡 7 次；改后在 iPhone 真机上切走 20 秒，回来 3 秒内恢复。',
  head:'c3d41f8',
  checks:[{id:'C1',name:'切走 20 秒回来，3 秒内恢复 ×5',how:'真机',log:['Remote 作业 77102 · iPhone 14 · iOS 17.4','✓ 5 次都在 3 秒内恢复（最慢 2.4 秒）']},
          {id:'C2',name:'只切走 2 秒，不重新拉、不黑',how:'单测',log:['✓ 最后一帧没旧于 3 秒时不重新拉取 (12ms)']},
          {id:'C3',name:'Android 同样切走 20 秒，和改前一样',how:'真机',log:['Remote 作业 77103 · Pixel 7','✓ 5 次表现和改前一致']},
          {id:'C4',name:'切走 5 秒回来，只黑一下、不卡住',how:'真机',log:['Remote 作业 77104 · iPhone 14','✓ 黑约 0.5 秒后恢复，5 次都不卡住']}],
  runs:[{commit:'c3d41f8', pipeline:'#48230', at:'11-17 10:20', at2:'11-17 11:05', res:'all'}],
  devs:[],
  flow:[['回到前台',[['页面回到前台',''],['最后一帧旧于 3 秒？','done'],['重新拉取','done']]],['没过 3 秒',[['画面在动',''],['不重新拉，不黑','done']]]],
  contract:[['怎么算做到','切走 20 秒回来 3 秒内恢复；只切 2 秒不黑','同左'],['做法','看最后一帧的时间','同左']],
  areas:[['回前台恢复：按最后一帧判断','src/fhls/foreground.ts',43,6,'在'],['测试','test/fhls/foreground.test.ts',22,4,'—']],
  audit:[['中','重新拉取前要先确认页面真的回到前台了','改了','b81e0d2'],['低','3 秒这个门槛写成常量，别散在两处','改了','c3d41f8'],['中','重新拉取失败时要回到原来的等待逻辑','改了','c3d41f8'],['低','C2 改了切走时长，理由要写进提交说明','改了','c3d41f8']],
  tl:[['11-16 16:30','Claude Code 领取，开工约定定稿'],['11-17 09:40','审核 2 轮 · 4 条 · 修于 b81e0d2、c3d41f8']],
  undo:'回退合入请求即可', waited:230};

/* ───────── h5player#498 设置页「关于」：可以合，合入后要你看一眼 ───────── */
T['h5player-498'] = {ref:'h5player#498', repo:'h5player', type:'需求', title:'设置页加「关于」入口', mr:'!304', rel:'5.2.9', agent:'codex',
  lead:'设置列表最后多了「关于」，点进去能看到版本号，点返回回到设置。其他设置项不动。',
  head:'5b10e77',
  checks:[{id:'C1',name:'设置列表最后一项是「关于」',how:'单测',log:['✓ 最后一项是「关于」(8ms)','  改前最后一项是「清除缓存」（红在判断条件上）']},
          {id:'C2',name:'点「关于」看到版本号，返回回到设置',how:'单测',log:['✓ 版本号 5.2.9 来自构建信息 (15ms)','✓ 返回回到设置 (6ms)']}],
  post:'合入后要你在浅色、深色、手机窄屏下各看一眼关于页（C3，人工看）',
  runs:[{commit:'5b10e77', pipeline:'#48190', at:'11-17 11:30', at2:'11-17 11:44', res:'all'}],
  devs:[],
  flow:[['设置',[['打开设置',''],['最后一项「关于」','done'],['关于页显示版本号','done']]]],
  contract:[['怎么算做到','列表最后是「关于」；能看到版本号；返回回到设置','同左'],['不做','不改其他设置项','同左']],
  areas:[['设置列表：加「关于」','src/ui/settings/list.ts',4,0,'在'],['关于页（新）','src/ui/settings/about.ts',38,0,'在'],['测试','test/ui/settings.test.ts',21,0,'—']],
  audit:[['低','关于页的版本号要从构建信息里取，别手写','改了','5b10e77']],
  tl:[['11-17 09:50','codex 领取，开工约定定稿'],['11-17 11:10','审核 1 轮 · 1 条 · 修于 5b10e77']],
  undo:'回退合入请求即可', waited:70};

/* ───────── h5player#511 接入文档：只改文档，可以合 ───────── */
T['h5player-511'] = {ref:'h5player#511', repo:'h5player', type:'需求', title:'更新接入文档', mr:'!305', rel:'—', agent:'codex',
  lead:'接入文档的「设置项」一节补上 5.2.8 新增的两个设置项，各配一段能直接抄的示例。只改文档，播放器本身不动。',
  head:'e91f0a3',
  checks:[{id:'C1',name:'两段示例原样贴进示例工程能跑',how:'冒烟',log:['示例工程 demo-embed · Chrome','✓ 两段示例粘贴后都能起播，设置项生效']}],
  runs:[{commit:'e91f0a3', pipeline:'#48248', at:'11-17 15:40', at2:'11-17 15:52', res:'all'}],
  devs:[],
  flow:[['接入方',[['读接入文档',''],['看到两个新设置项和示例','done'],['照抄能跑','done']]]],
  contract:[['范围','只改 docs/integration.md','同左']],
  areas:[['文档：设置项一节','docs/integration.md',46,12,'在']],
  audit:[], tl:[['11-17 15:10','codex 领取，开工约定定稿']], undo:'回退合入请求即可', waited:30};

/* ───────── h5player#517 起播音量渐入：2 项检查要你定 + 1 项没结果 ───────── */
T['h5player-517'] = {ref:'h5player#517', repo:'h5player', type:'缺陷', title:'起播音量渐入', mr:'!314', rel:'5.2.9', agent:'Claude Code · Opus',
  lead:'起播时声音用 0.5 秒从无到设定音量，不再一出声就很响；中途暂停再播放不渐入。',
  head:'8a41c03',
  checks:[{id:'C1',name:'起播 0.5 秒内音量从 0 升到设定值',how:'单测',log:['✓ 0.5 秒内线性升到设定值 (18ms)','  改前第一帧就是满音量（红在判断条件上）']},
          {id:'C2',name:'暂停后再播放不渐入',how:'单测'},
          {id:'C3',name:'Chrome、Safari 起播听不到爆音',how:'人工听'},
          {id:'C4',name:'Android 弱网下起播不爆音 ×5',how:'真机录音'}],
  runs:[{commit:'8a41c03', pipeline:'#48262', at:'11-17 14:50', at2:'11-17 15:12', res:{C1:'pass'}}],
  devs:[{id:'q3', kind:'decide', check:'C3', title:'C3 要在你这台电脑上出声约 2 分钟', node:'n1',
     rows:[['检查','Chrome、Safari 起播听不到爆音'],['为什么问你','要开扬声器出声约 2 分钟，GIX 不能自己开声音'],['选了之后','许可：现在在你这台电脑上跑，结果记到 8a41c03']],
     ok:'许可出声，现在跑', back:'改成合入后我自己听', okDone:'你许可了出声', backDone:'改成合入后由你听', backText:'C3 改成合入后由你在 Chrome、Safari 各听一次起播；合入前不再要求这一项。'},
        {id:'q4', kind:'decide', check:'C4', title:'C4 GIX 取不到证据，要你定换什么方式', node:'n2',
     rows:[['检查','Android 弱网下起播不爆音 ×5（录外放声音）'],['为什么问你','Remote 不能录外放声音，这类证据 GIX 取不到'],['建议','改成读音频输出的电平曲线（Remote 能录），判断 0.5 秒内是否平滑升起']],
     ok:'按建议改成电平曲线', back:'这项去掉', okDone:'你同意改成电平曲线', backDone:'你去掉了 C4', backText:'C4 从检查项里去掉，开工约定记一条「Android 起播爆音不验」。'}],
  flow:[['起播',[['点播放',''],['0.5 秒渐入','done'],['到设定音量','done']]],['暂停再播',[['暂停',''],['不渐入','done']]],['验证',[['人工听爆音','','q3'],['录外放声音','','q4']]]],
  contract:[['怎么算做到','C1–C4 都通过','C2 测试还没推；C3、C4 要你定'],['做法','渐入写在播放器起播处','同左']],
  areas:[['音量渐入（新）','src/audio/fade.ts',34,0,'在'],['起播接入渐入','src/player/start.ts',6,2,'在'],['测试','test/audio/fade.test.ts',29,0,'—']],
  audit:[['低','渐入时长写成常量，别散在两处','改了','8a41c03']],
  tl:[['11-17 13:20','Claude Code 领取，开工约定定稿'],['11-17 14:30','审核 1 轮 · 1 条 · 修于 8a41c03']],
  noneWhy:{C2:'测试还没推上来，Claude Code 在补'}, undo:'回退合入请求即可', waited:40};

/* ───────── h5player#524 字幕跟随系统：申请带红合入 ───────── */
T['h5player-524'] = {ref:'h5player#524', repo:'h5player', type:'缺陷', title:'字幕样式跟随系统', mr:'!315', rel:'5.2.9', agent:'codex',
  lead:'字幕的字号和颜色改为跟随系统的辅助功能设置：系统里调大字幕后，播放器里也跟着变大。',
  head:'f3c7d52',
  checks:[{id:'C1',name:'读到系统字幕设置后按它画字幕',how:'单测',log:['✓ 系统字幕设为大号黄色后，字号和颜色跟着变 (21ms)']},
          {id:'C2',name:'Safari、Chrome 下把系统字幕调大后变大',how:'冒烟',log:['本机冒烟封存报告 smoke-0412','✓ Safari、Chrome 各调大一次，播放器字幕都跟着变大']},
          {id:'P1',name:'流水线作业 e2e:safari',how:'流水线',fail:'e2e:safari 没过（main 上 11-14 起就红）',failLog:['✗ e2e:safari · 播放页加载超时 (60s)','  main 上 #48170（11-14）起同样失败，和本改动无关','  本任务没改到 e2e 覆盖的页面']}],
  runs:[{commit:'f3c7d52', pipeline:'#48270', at:'11-17 16:05', at2:'11-17 16:31', res:{C1:'pass',C2:'pass',P1:'fail'}}],
  devs:[{id:'r1', kind:'red', check:'P1', title:'申请带红合入：e2e:safari 原来就红', node:'n1',
     rows:[['失败','e2e:safari 播放页加载超时 <button class="src" data-src="rep:P1">失败报告</button>'],['来历','main 上 11-14 的 #48170 起就同样失败，本任务没改到它覆盖的页面'],['申请','codex 申请带这一项红合入；其余检查都过']],
     ok:'同意带红合入', back:'不同意，先修好', okDone:'你同意带红合入', backDone:'你不同意带红合入，codex 等 main 修好', backText:'不同意：这次不合入，codex 等 main 上的 e2e:safari 修好后重跑。'}],
  flow:[['系统设置',[['用户调大系统字幕',''],['读到系统字幕设置','done'],['按它画字幕','done']]],['读不到',[['旧系统',''],['回到默认样式','done']]]],
  contract:[['怎么算做到','字号、颜色跟随系统；读不到回默认','同左']],
  areas:[['字幕样式：读系统设置','src/subtitle/style.ts',31,6,'在'],['测试','test/subtitle/style.test.ts',26,0,'—']],
  audit:[['低','读不到系统设置时回到默认样式','改了','f3c7d52']],
  tl:[['11-17 14:00','codex 领取，开工约定定稿'],['11-17 16:40','codex 申请带红合入']],
  undo:'回退合入请求即可', waited:35};

/* ───────── h5player#521 弱网首帧：等 #505 先合入，发问先按建议在做 ───────── */
T['h5player-521'] = {ref:'h5player#521', repo:'h5player', type:'需求', title:'弱网下首帧更快', mr:'!310', rel:'5.2.9', agent:'Claude Code · Sonnet',
  lead:'弱网时先用 360p 起播，3 秒内出画，再按网速往上升。', head:'3c90b46', dep:'h5player-505', ask:'ask-521',
  checks:[{id:'C1',name:'弱网时先用 360p 起播',how:'单测',log:['✓ 模拟 4G 弱信号，起播清晰度是 360p (16ms)']},
          {id:'C2',name:'4G 弱信号 3 秒内出画 ×5（iPhone）',how:'真机',log:['Remote 作业 77131 · iPhone 14','✓ 5 次出画 1.8–2.6 秒']},
          {id:'C3',name:'4G 弱信号 3 秒内出画 ×5（Android）',how:'真机',log:['Remote 作业 77132 · Pixel 7','✓ 5 次出画 2.0–2.9 秒']}],
  runs:[{commit:'3c90b46', pipeline:'#48244', at:'11-17 15:10', at2:'11-17 15:58', res:'all'}],
  devs:[],
  flow:[['起播',[['弱网点播放',''],['先用 360p','done'],['3 秒内出画','done'],['按网速升档','']]]],
  contract:[['怎么算做到','弱网 3 秒内出画','同左'],['做法','低清起播用 360p（发问里先按建议在做）','同左']],
  areas:[['起播清晰度','src/abr/startup.ts',44,6,'在'],['码率策略','src/abr/policy.ts',3,1,'在'],['测试','test/abr/startup.test.ts',40,0,'—']],
  audit:[['中','起播清晰度的选择要放在升档逻辑之前','改了','3c90b46']],
  tl:[['11-17 13:40','Claude Code 领取，开工约定定稿'],['11-17 14:05','发问：低清起播用 360p 还是 480p？先按建议 360p 在做']],
  undo:'回退合入请求即可'};

/* ───────── h5player#488 回看缩略图：一项没结果（Remote 排队），审核 1 条没结论 ───────── */
T['h5player-488'] = {ref:'h5player#488', repo:'h5player', type:'需求', title:'回看拖动进度条预览缩略图', mr:'!301', rel:'5.2.8', agent:'codex',
  lead:'拖动进度条停 0.2 秒就显示那一刻的缩略图，取不到时显示灰色占位和时间。', head:'9f21a64',
  checks:[{id:'C1',name:'拖动停 0.2 秒内出缩略图 ×5（iPhone）',how:'真机'},
          {id:'C2',name:'拖动停 0.2 秒内出缩略图 ×5（桌面）',how:'冒烟',log:['✓ 5 次缩略图都在 0.2 秒内出现']},
          {id:'C3',name:'缓存满 60 张时丢最旧的',how:'单测',log:['✓ 塞入第 61 张时最早的一张被丢掉 (9ms)']},
          {id:'C4',name:'取不到时显示灰色占位 + 时间',how:'单测',log:['✓ 显示灰色占位和「12:34」(7ms)']}],
  runs:[{commit:'9f21a64', pipeline:'#48236', at:'11-16 17:40', at2:'11-16 18:02', res:{C2:'pass',C3:'pass',C4:'pass'}}],
  noneWhy:{C1:'Remote 作业 77140 排队中，codex 在补'},
  devs:[],
  flow:[['拖动',[['拖动进度条',''],['停 0.2 秒','done'],['显示缩略图','done']]],['取不到',[['缩略图请求失败',''],['灰色占位 + 时间','done']]]],
  contract:[['怎么算做到','停 0.2 秒内出缩略图；缓存 60 张','同左']],
  areas:[['缩略图请求','src/core/fhls/thumb.ts',88,4,'在'],['缩略图缓存（新）','src/core/fhls/thumb-cache.ts',40,0,'在'],['进度条预览','src/ui/seekbar/preview.ts',52,10,'在'],['测试','test/fhls/thumb.test.ts',64,0,'—']],
  audit:[['中','缩略图请求要能取消，拖得快时别排长队','改了','9f21a64'],['中','缓存上限 30 张太小，回看一小时就不够','改了：60 张','9f21a64'],['低','占位图上的时间格式和进度条保持一致','改了','9f21a64'],['低','取缩略图失败不要打到错误日志里刷屏','改了','9f21a64'],['低','停 0.2 秒的判断放到拖动结束后也要生效','改了','9f21a64'],['低','缩略图缓存上限应写成配置项','范围外：记成线索 L-40',''],['低','占位图在深色模式下太亮','没结论：codex 在看','']],
  tl:[['11-16 14:20','codex 领取，开工约定定稿'],['11-16 17:20','审核 2 轮 · 7 条']],
  risk:'审核 1 条没结论：占位图在深色模式下太亮', post:'合入后要你在深浅色下各看一眼占位图（C5，人工看）', undo:'回退合入请求即可；缓存只在内存里'};

/* ───────── media-platform#509 直播延迟状态栏：检查失败 ───────── */
T['media-platform-509'] = {ref:'media-platform#509', repo:'media-platform', type:'需求', title:'直播延迟显示到状态栏', mr:'!88', rel:'5.2.8', agent:'codex',
  lead:'状态栏右侧显示直播延迟秒数，每秒刷新；拿不到时显示「—」。', head:'77ab3e5',
  checks:[{id:'C1',name:'延迟数字每秒刷新',how:'单测',log:['✓ 10 秒内刷新 10 次 (1004ms)']},
          {id:'C2',name:'窄屏下状态栏不换行（1024 / 1280 / 1440）',how:'冒烟',fail:'窄屏下状态栏会换行',failLog:['✓ 1440：一行','✗ 1280：延迟数字掉到第二行','✗ 1024：延迟数字掉到第二行','  web/statusbar/index.tsx 没给延迟留最小宽度']},
          {id:'C3',name:'拿不到延迟时显示「—」',how:'单测',log:['✓ 断开统计接口时显示「—」(11ms)']}],
  runs:[{commit:'77ab3e5', pipeline:'#9120', at:'11-17 10:40', at2:'11-17 11:02', res:{C1:'pass',C2:'fail',C3:'pass'}}],
  devs:[],
  flow:[['状态栏',[['拿到延迟',''],['每秒刷新数字','done'],['超过 10 秒标橙','done']]],['拿不到',[['统计接口断开',''],['显示「—」','done']]]],
  contract:[['怎么算做到','每秒刷新；窄屏不换行；拿不到显示「—」','窄屏会换行（C2 没过）']],
  areas:[['状态栏延迟（新）','web/statusbar/latency.tsx',36,2,'在'],['状态栏布局','web/statusbar/index.tsx',5,1,'在'],['测试','test/statusbar/latency.test.tsx',30,0,'—']],
  audit:[['低','延迟超过 10 秒时数字标成橙色','改了','77ab3e5']],
  tl:[['11-17 09:00','codex 领取，开工约定定稿']], undo:'回退合入请求即可'};

/* ───────── media-platform#515 回看时移事件：检查失败，没人领 ───────── */
T['media-platform-515'] = {ref:'media-platform#515', repo:'media-platform', type:'需求', title:'回看时移发布事件', mr:'!91', rel:'5.2.9', agent:'（待领）',
  lead:'回看时移的位置一变，服务端就发一条「时移位置」事件，进度条和播放统计都按它更新。', head:'6d2b8f0', unclaimed:true,
  checks:[{id:'C1',name:'时移位置一变就发事件',how:'单测',log:['✓ 拖动 10 次，每次收到一条事件 (40ms)']},
          {id:'C2',name:'回看拖动后进度条跟着事件走',how:'冒烟',log:['✓ Chrome、Safari 各拖 10 次，进度条跟着事件走（会出声，按常驻授权直接跑）']},
          {id:'C3',name:'事件里带时移秒数',how:'单测',log:['✓ 时移秒数与拖到的位置一致 (8ms)']},
          {id:'P1',name:'流水线作业 timeshift:publishing',how:'流水线',fail:'发布事件的集成测试没过',failLog:['✗ timeshift:publishing · 合并多条事件时丢了最后一条','  release/0.0.1 上 11-16 还是通过的，是本改动引入的']}],
  runs:[{commit:'6d2b8f0', pipeline:'#9188', at:'11-17 09:30', at2:'11-17 09:55', res:{C1:'pass',C2:'pass',C3:'pass',P1:'fail'}}],
  devs:[],
  flow:[['服务端',[['时移位置变化',''],['发「时移位置」事件','done'],['太频繁时合并','done']]],['页面',[['收到事件',''],['进度条、统计更新','done']]]],
  contract:[['怎么算做到','位置一变就发；进度条跟着走','合并事件时丢最后一条（P1 没过）']],
  areas:[['发布时移事件','server/timeshift/publish.go',38,4,'在'],['页面收事件','web/player/timeshift.ts',22,3,'在'],['测试','test/timeshift/publish.test.ts',41,0,'—']],
  audit:[['低','事件发得太频繁时合并成一条','改了','6d2b8f0']],
  tl:[['11-16 15:00','codex 领取，开工约定定稿'],['11-17 10:10','codex 释放任务：写进待办，等人领']], undo:'回退合入请求即可'};

/* ───────── h5player#507 Android 切清晰度黑屏：和 main 冲突 ───────── */
T['h5player-507'] = {ref:'h5player#507', repo:'h5player', type:'缺陷', title:'Android 切清晰度偶发黑屏', mr:'!309', rel:'5.2.8', agent:'Claude Code · Opus',
  lead:'切清晰度时先留住上一帧，新清晰度准备好再换，不再黑屏。', head:'2e5d9c1',
  conflict:{file:'src/core/fhls/switch.ts', line:'40–58', why:'main 上 11-17 合入的 !296（h5player#466）也改了切换入口', at:'11-17 16:10'},
  checks:[{id:'C1',name:'Android 切清晰度 50 次不黑屏',how:'真机',log:['Remote 作业 77120 · Pixel 7','✓ 50 次切换都没有黑屏']},
          {id:'C2',name:'iPhone 切清晰度照旧',how:'真机',log:['Remote 作业 77121 · iPhone 14','✓ 5 次表现和改前一致']},
          {id:'C3',name:'桌面切清晰度',how:'冒烟',log:['✓ Safari、Chrome 各切 10 次正常']},
          {id:'C4',name:'切换时先留住上一帧',how:'单测',log:['✓ 切换期间画面一直是上一帧 (13ms)']}],
  runs:[{commit:'2e5d9c1', pipeline:'#48251', at:'11-17 11:40', at2:'11-17 12:30', res:'all'}],
  devs:[],
  flow:[['切清晰度',[['用户切清晰度',''],['留住上一帧','done'],['新清晰度就绪再换','done']]]],
  contract:[['怎么算做到','切 50 次不黑屏；iPhone、桌面照旧','同左']],
  areas:[['切换：留住上一帧','src/core/fhls/switch.ts',26,8,'在'],['测试','test/fhls/switch.test.ts',30,0,'—']],
  audit:[],
  tl:[['11-17 09:10','Claude Code 领取，开工约定定稿']], undo:'回退合入请求即可'};

/* ───────── h5player#512 iPad 转屏拉伸：进行中，还没提交合入 ───────── */
T['h5player-512'] = {ref:'h5player#512', repo:'h5player', type:'缺陷', title:'iPad 横竖屏切换后画面拉伸', mr:null, rel:'5.2.9', agent:'Claude Code · Opus',
  lead:'转屏后按新的宽高重新排画面，不再沿用转屏前的比例。', head:null, nomr:'Claude Code 改代码中，还没提交合入请求',
  checks:[{id:'C1',name:'转屏后按新宽高重排画面',how:'单测'},{id:'C2',name:'Safari 窗口横竖比例切换 10 次不拉伸',how:'冒烟'}],
  runs:[], devs:[],
  flow:[['转屏',[['iPad 转屏',''],['按新宽高重排','done']]]],
  contract:[['怎么算做到','转屏后不拉伸','同左']],
  areas:[], audit:[], tl:[['11-17 15:30','Claude Code 领取，开工约定定稿'],['11-17 16:00','待批的规则「src/render/**」批准后，这个任务会多一项 ↺#462']], undo:'—'};

/* ───────── h5player#470 回直播延迟为负：已合入，合入后验收排队 ───────── */
T['h5player-470'] = {ref:'h5player#470', repo:'h5player', type:'缺陷', title:'回直播后延迟数字为负', mr:'!295', rel:'5.2.9', agent:'Claude Code · Opus',
  lead:'回直播后延迟从直播画面的时间算，不再从页面打开时算；延迟不再出现负数。', head:'1f6c7a2', merged:{at:'11-16 11:20'},
  checks:[{id:'C1',name:'回直播后延迟从直播画面的时间算',how:'单测',log:['✓ 延迟 = 直播画面时间差 (10ms)']},
          {id:'C2',name:'回直播 10 次延迟都不为负（桌面）',how:'冒烟',log:['✓ 10 次延迟 1.2–3.8 秒']}],
  runs:[{commit:'1f6c7a2', pipeline:'#48061', at:'11-16 10:30', at2:'11-16 10:52', res:'all'}],
  post:'合入后验收：iPhone 真机回直播 10 次（Remote 作业 77160 排队中）',
  devs:[],
  flow:[['回直播',[['点「回直播」',''],['按直播画面时间算延迟','done'],['不再为负','done']]]],
  contract:[['怎么算做到','回直播 10 次延迟不为负','同左']],
  areas:[['回直播延迟','src/player/switch/live.ts',18,7,'在'],['时钟换算','src/player/switch/clock.ts',6,3,'在'],['测试','test/player/switch.test.ts',27,0,'—']],
  audit:[['中','回直播时先清掉旧的延迟值','改了','1f6c7a2'],['中','直播画面时间拿不到时显示「—」','改了','1f6c7a2'],['低','别在每帧都算一次延迟','改了','1f6c7a2'],['低','补一条回直播 10 次的冒烟','改了','1f6c7a2'],['低','时钟换算的地方加一行注释','改了','1f6c7a2']],
  tl:[['11-16 08:40','Claude Code 领取，开工约定定稿'],['11-16 11:20','你合入 !295'],['11-16 12:00','查漏网来源：当时只有自动测试 → 提出规则「src/player/switch/**」待批']], undo:'回退合入请求即可'};

/* ───────── h5player#486 记住倍速：没过门就合入 ───────── */
T['h5player-486'] = {ref:'h5player#486', repo:'h5player', type:'缺陷', title:'记住倍速', mr:'!302', rel:'5.2.9', agent:'codex',
  lead:'倍速改为存在本机，刷新后还是上次选的倍速；看直播时不记。', head:'d90b4e1', merged:{at:'11-16 01:30', bypass:'dev-b 在 GitLab 直接合入，当时 C1 没过'},
  checks:[{id:'C1',name:'刷新后倍速还是上次选的',how:'单测',fail:'Safari 下刷新后倍速丢了',failLog:['✓ Chrome：刷新后是 1.5 倍','✗ Safari：读到空值，回到 1.0']},
          {id:'C3',name:'看直播时不记倍速',how:'单测',log:['✓ 直播选 2 倍，刷新后回到 1.0 (9ms)']}],
  runs:[{commit:'d90b4e1', pipeline:'#48201', at:'11-16 00:30', at2:'11-16 00:50', res:{C1:'fail',C3:'pass'}}],
  devs:[],
  flow:[['选倍速',[['选 1.5 倍',''],['存在本机','done'],['刷新后恢复','done']]]],
  contract:[['怎么算做到','刷新后还是上次的倍速；直播不记','Safari 下没做到（合入时 C1 没过）']],
  areas:[['倍速存取','src/player/rate.ts',18,3,'在'],['倍速菜单','src/ui/rate/menu.ts',5,1,'在'],['测试','test/player/rate.test.ts',24,0,'—']],
  audit:[['低','读不到存的倍速时回到 1.0，别报错','改了','d90b4e1']],
  tl:[['11-15 21:00','codex 领取，开工约定定稿'],['11-16 06:00','绕过核对：!302 没过门就合入 → 进你的「等你」']], undo:'回退合入请求即可'};

/* ───────── h5player#484 字幕拖动：通过后又推了提交，没再判就合入 ───────── */
T['h5player-484'] = {ref:'h5player#484', repo:'h5player', type:'需求', title:'字幕位置可拖动', mr:'!300', rel:'5.2.9', agent:'codex',
  lead:'字幕可以用手指或鼠标拖到画面上下任意位置，松手后记住，全屏和退出全屏都保持。', head:'e07a9b3', merged:{at:'11-15 22:10', bypass:'c41d 上通过后又推了 e07a，没再判就合入（dev-a）'},
  checks:[{id:'C1',name:'拖动后字幕停在松手的位置',how:'单测',log:['✓ 拖到画面上方 20% 处松手，停在那里 (14ms)']},
          {id:'C3',name:'全屏切换后位置不变',how:'单测',log:['✓ 全屏、退出全屏后位置不变 (12ms)']}],
  runs:[{commit:'c41d2f0', pipeline:'#48180', at:'11-15 21:30', at2:'11-15 21:48', res:'all'}],
  devs:[],
  flow:[['拖字幕',[['拖到任意位置',''],['松手后记住（按比例）','done'],['全屏也保持','done']]]],
  contract:[['怎么算做到','拖到哪停哪；全屏保持','同左']],
  areas:[['字幕拖动（新）','src/ui/subtitle/drag.ts',72,0,'在'],['字幕层','src/ui/subtitle/layer.ts',14,5,'在'],['测试','test/ui/subtitle-drag.test.ts',48,0,'—']],
  audit:[['低','拖动时别遮住进度条','改了','c41d2f0'],['低','松手位置存成比例，别存像素','改了','c41d2f0']],
  tl:[['11-15 19:00','codex 领取，开工约定定稿'],['11-16 06:00','绕过核对：!300 最终提交 e07a 没判过 → 进你的「等你」']], undo:'回退合入请求即可'};

/* ───────── h5player#480 播放统计口径：已合入，验收通过 ───────── */
T['h5player-480'] = {ref:'h5player#480', repo:'h5player', type:'需求', title:'播放统计改用媒体起点', mr:'!290', rel:'5.2.8', agent:'codex',
  lead:'播放统计的时间从媒体起点算，跟看板一致；跨天播放不断开。', head:'8a17e40', merged:{at:'11-14 17:30'},
  checks:[{id:'C1',name:'统计时间从媒体起点算',how:'单测',log:['✓ 统计起点 = 媒体起点 (12ms)']},
          {id:'C2',name:'iPhone 上播放统计和看板一致',how:'真机',log:['Remote 作业 77010 · iPhone 14','✓ 10 段播放，统计与看板逐条一致']},
          {id:'C3',name:'跨天播放的统计不断开',how:'单测',log:['✓ 23:59 → 00:01 播放统计连续 (18ms)']},
          {id:'C4',name:'桌面播放统计和看板一致',how:'冒烟',log:['✓ Chrome、Safari 各 10 段，与看板一致']}],
  runs:[{commit:'8a17e40', pipeline:'#47980', at:'11-14 16:40', at2:'11-14 17:10', res:'all'}],
  post:'合入后验收已通过（11-15 09:30）',
  devs:[],
  flow:[['统计',[['开始播放',''],['从媒体起点计时','done'],['跨天不断开','done']]]],
  contract:[['怎么算做到','与看板一致；跨天不断开','同左']],
  areas:[['统计时钟','src/stats/clock.ts',48,22,'在'],['统计上报','src/stats/report.ts',40,18,'在'],['入口','src/stats/index.ts',4,0,'在'],['测试','test/stats/clock.test.ts',40,0,'—']],
  audit:[['低','看板侧的口径说明要同步改','改了','8a17e40'],['中','跨天播放要单独测','改了','8a17e40']],
  tl:[['11-14 14:00','codex 领取，开工约定定稿'],['11-14 17:30','你合入 !290'],['11-15 09:30','合入后验收通过']], undo:'回退合入请求即可'};

/* ───────── h5player#520 Safari 音量记忆：复现中，停着等你回答 ───────── */
T['h5player-520'] = {ref:'h5player#520', repo:'h5player', type:'缺陷', title:'Safari 17 下音量记忆失效', mr:null, rel:'—', agent:'Claude Code · Sonnet',
  lead:'Safari 17 下调了音量，刷新后变回默认。', head:null, nomr:'复现不了，停着等你回答发问', ask:'ask-520',
  checks:[], runs:[], devs:[], flow:[['复现',[['Safari 17.4 调音量',''],['刷新后音量还在（复现不了）','']]]],
  contract:[], areas:[], audit:[], tl:[['11-17 15:20','Claude Code 领取'],['11-17 15:55','发问：复现不了，要不要加日志观察？']], undo:'—'};

/* ───────── gix 的另外三个任务 ───────── */
T['gix-10012'] = {ref:'gix#10012', repo:'gix', type:'缺陷', title:'中文路径误报、断线 ping 误报', mr:'!10008', rel:'—', agent:'codex',
  lead:'改中文文档的任务不再被误报「改到范围外」；断线时 ping、判门、取证、本机跑检查都直接报不通。', head:'649ae88', merged:{at:'11-18 12:40'},
  checks:[{id:'C1',name:'改了 docs/决策.md 不报范围外',how:'单测',log:['✓ 中文路径原样取，判在范围内 (12ms)']},{id:'C2',name:'服务停掉时四个调用都报不通',how:'单测',log:['✓ ping、判门、取证、本机跑检查都报不通 (31ms)']}],
  runs:[{commit:'649ae88', pipeline:'#9311', at:'11-18 12:05', at2:'11-18 12:21', res:'all'}], devs:[],
  flow:[['中文路径',[['改 docs/决策.md',''],['原样取路径','done'],['判在范围内','done']]],['断线',[['服务停掉',''],['四个调用都报不通','done']]]],
  contract:[['怎么算做到','中文路径不误报；断线时如实报不通','同左']],
  areas:[['中文路径原样取','packages/server/src/adapters/git-local-cli.ts',6,2,'在'],['断线不进队列','packages/core/src/modules/system/index.ts',14,9,'在'],['测试','test/offline.test.ts',48,0,'—']],
  audit:[['低','断线报错文案说清是 GIX 服务连不上','改了','649ae88']], tl:[['11-18 10:30','立项 K-17 → codex 领取，开工约定定稿'],['11-18 12:40','你合入 !10008']], undo:'回退合入请求即可'};
T['gix-10013'] = {ref:'gix#10013', repo:'gix', type:'缺陷', title:'断线重连后补发通知', mr:null, rel:'—', agent:'codex',
  lead:'GIX 服务断线时发给智能体的通知会丢；重连后要不要补发，等你定。', head:null, nomr:'停着等你回答发问', ask:'ask-10013',
  checks:[], runs:[], devs:[], flow:[['断线',[['服务断线',''],['通知丢了',''],['重连后补发？','']]]], contract:[], areas:[], audit:[],
  tl:[['11-18 14:50','codex 领取'],['11-18 15:20','发问：断线重连后，没送到的通知要不要补发？']], undo:'—'};
T['gix-10014'] = {ref:'gix#10014', repo:'gix', type:'缺陷', title:'线索页列表分页偶发重复', mr:null, rel:'—', agent:'codex',
  lead:'线索页翻页时偶尔会把上一页最后一条再列一次。codex 做 gix#10011 时自建，已开工。', head:null, nomr:'智能体自建，已开工；在「等你」里可以留着或不做',
  checks:[], runs:[], devs:[], flow:[['翻页',[['翻到第 2 页',''],['按创建时间 + 编号排序','done']]]], contract:[], areas:[], audit:[],
  tl:[['11-18 14:40','codex 做 gix#10011 时自建，标「智能体自建」进等你']], undo:'—'};

/* ───────── 发问、审批、绕过：统一的「要你定」页（d） ───────── */
var D = {};
D['ask-520'] = {kind:'发问 · 停着等你', task:'h5player-520', title:'复现不了，要不要加日志观察？', who:'Claude Code · 停在这一步', waited:25,
  bg:'issue 说 Safari 17 下调了音量刷新后变回默认。在 Safari 17.4 普通窗口和隐私窗口各试了 6 次，音量都记住了，可能跟浏览器设置或特定页面有关。',
  facts:[['Safari 17.4 · 普通窗口','6 次都记住了'],['Safari 17.4 · 隐私窗口','6 次都记住了']],
  opts:[['加日志观察','在保存和读取音量处加日志，上线一版带日志的代码，约 1–3 天能等到',1],['先不做，等更多反馈','任务改为先放着'],['我来提供复现环境','你补充环境信息后继续']],
  rec:'加日志：继续盲试很费时间；日志只记音量值，不记个人信息。', ph:'比如：客户用的是 Safari 17.2，开了「阻止所有 Cookie」'};
D['ask-521'] = {kind:'发问 · 先按建议在做', task:'h5player-521', title:'低清起播用 360p 还是 480p？', who:'Claude Code · 按建议 360p 在做', waited:75,
  bg:'起播先用低清再升档。360p 出画快约 0.6 秒，但前 3 秒画面明显糊；480p 慢约 0.3 秒、清楚不少。两个都能 3 秒内出画。',
  facts:[['360p','出画 1.8–2.6 秒；前 3 秒偏糊'],['480p','出画 2.1–2.9 秒；清楚些']],
  opts:[['360p','维持现在的做法',1],['480p','智能体按建议做的部分要改，约 20 分钟']],
  rec:'360p：弱网下先出画更要紧，升档后很快变清楚。', ph:'可选'};
D['ask-10013'] = {kind:'发问 · 停着等你', task:'gix-10013', title:'断线重连后，没送到的通知要不要补发？', who:'codex · 停在这一步', waited:20,
  bg:'GIX 服务断线时，发给智能体的通知（比如「范围追加了一条」）会丢。重连后可以按断线时长补发，但补发的通知可能已经过时。',
  facts:[['近 7 天断线','3 次，最长 4 分钟'],['断线期间应发的通知','共 11 条，其中 2 条是范围变更']],
  opts:[['补发断线期间的全部通知','重连后按时间顺序补发；过时的由智能体自己判断',1],['只补发范围变更','其余丢掉；智能体下次同步时会重读任务'],['不补发','只提示「有通知可能没收到，请同步任务」']],
  rec:'全部补发：只有 11 条，量很小；漏掉范围变更的代价更大。', ph:'可选'};
D['ap-462'] = {kind:'审批 · 规则变更', task:null, title:'新建规则 src/render/**：挂 ↺#462 首帧 1 秒内出画', who:'智能体（h5player#462 收尾时）', waited:2880,
  bg:'h5player#462 修好后留下回归场景「首帧 1 秒内出画」，但它改的目录 src/render/** 还没有规则可挂。',
  facts:[['现在','src/render/** 没有规则'],['批准后','改到 src/render/** 的合入，合入前都要跑 ↺#462'],['影响在途任务','h5player#512 改到 src/render/**，会多一项检查']],
  opts:[['批准','规则生效，h5player#512 多一项 ↺#462',1],['不批准','不建规则；回归场景只在发版时跑']], rec:'批准：首帧是这批改动最容易退化的地方。'};
D['ap-470'] = {kind:'审批 · 规则变更', task:'h5player-470', title:'新建规则 src/player/switch/**：iPhone 真机 + ↺#470', who:'智能体（h5player#470 查漏网来源后）', waited:1440,
  bg:'h5player#470 的根因在 src/player/switch/clock.ts:57，当时（!231，h5player#441）只有自动测试，没覆盖 iPhone 真机上回直播。',
  facts:[['现在','src/player/switch/** 没有规则'],['批准后','改到这里的合入，合入前要 iPhone 真机 + ↺#470 回直播延迟不为负'],['近 30 天','改到这里 3 次；在途任务没有改到这里的']],
  opts:[['批准','规则生效',1],['只加 ↺#470，不要求真机','合入前只跑自动回归']], rec:'批准：负延迟只在 iPhone 真机上出现。'};
D['wv-496'] = {kind:'审批 · 发版豁免', task:'h5player-496', title:'5.2.8 发版：h5player#496 不补 Android 真机', who:'智能体（h5player#496）', waited:300,
  bg:'规则 src/demux/** 要求发版时有 Android 真机验证。这次只改 MP4 选轨，而 Android 播 MP4 走系统播放器，不经过改动的代码。',
  facts:[['只作用于','5.2.8 发版；不改规则，不影响合入'],['不批准','5.2.8 发版前要排一台 Android 真机跑 3 个样本，约 30 分钟']],
  opts:[['批准豁免','5.2.8 不补 Android 真机',1],['不批准','发版前补跑']], rec:'批准：改动不在 Android 的播放路径上。'};
D['by-1116'] = {kind:'绕过 · 核对', task:null, title:'11-16 06:00 核对：2 个合入请求没过门就合入了', who:'GIX 每日核对', waited:500,
  bg:'这两个合入请求在 GitLab 上被直接合入，合入时 GIX 的放行门不是「可以合」。代码已经在 main 上，GIX 只能补救。',
  facts:[['!302 · h5player#486 记住倍速','dev-b 11-16 01:30 合入；当时 C1 没过（Safari 下刷新后倍速丢了）'],['!300 · h5player#484 字幕拖动','dev-a 11-15 22:10 合入；c41d 上通过后又推了 e07a，没再判']],
  opts:[['两个都补跑并修','#486 在合入的提交上补跑并修 Safari；#484 在 e07a 上补跑',1],['只补跑 #484','#486 另立缺陷'],['都不处理','记录在案']], rec:'都补跑：#486 的问题用户能直接碰到。'};

/* ───────── 立项卡（开始门） ───────── */
var K = {
  'K-20':{screen:'a', title:'线索到任务的入口补 5 处断点', one:'3 条线索 · 1 题要你定', waited:120, q:true},
  'K-17':{screen:'a2', title:'中文路径误报、断线 ping 误报', one:'小缺陷 2 条 · 没有题', waited:40, q:false},
  'K-15':{screen:'a3', title:'首帧统计口径统一', one:'1 条线索 · 没有题', waited:300, q:false}
};

/* ───────── 任务列表（所有页面共用的摘要） ───────── */
var LIST = [
  {key:'gix-10011', ref:'gix#10011', repo:'gix', type:'需求', title:'线索到任务的入口', mr:'!10007', rel:'—', screen:'c'},
];
Object.keys(T).forEach(function(k){ var t = T[k]; LIST.push({key:k, ref:t.ref, repo:t.repo, type:t.type, title:t.title, mr:t.mr, rel:t.rel, screen:'c'}); });

window.GIXDATA = {T:T, D:D, K:K, LIST:LIST};
})();
/* 初始状态表（由 gates.html 的 gate() 算出，供外壳的任务、发版页用） */
window.GIXDATA.ST = {"gix-10011": {"k": "pending", "main": "检查已通过", "sub": "还有 1 处待你认可"}, "h5player-505": {"k": "pending", "main": "检查已通过", "sub": "还有 1 处待你认可"}, "h5player-496": {"k": "ok", "main": "可以合", "sub": ""}, "h5player-501": {"k": "ok", "main": "可以合", "sub": ""}, "h5player-498": {"k": "ok", "main": "可以合", "sub": ""}, "h5player-511": {"k": "ok", "main": "可以合", "sub": ""}, "h5player-517": {"k": "pending", "main": "不能合", "sub": "还有 2 处要你定；暂停后再播放不渐入 尚无验证结果，Claude Code 在补跑"}, "h5player-524": {"k": "pending", "main": "不能合", "sub": "还有 1 处待你批"}, "h5player-521": {"k": "blocked", "main": "不能合", "sub": "等 h5player#505 先合入，你无需处理"}, "h5player-488": {"k": "blocked", "main": "不能合", "sub": "拖动停 0.2 秒内出缩略图 尚无验证结果，codex 在补跑"}, "media-platform-509": {"k": "blocked", "main": "不能合", "sub": "窄屏下状态栏会换行，codex 在修"}, "media-platform-515": {"k": "blocked", "main": "不能合", "sub": "发布事件的集成测试没过，还没有智能体领"}, "h5player-507": {"k": "blocked", "main": "不能合", "sub": "和 main 冲突，Claude Code 在同步，你无需处理"}, "h5player-512": {"k": "none", "main": "还没提交合入", "sub": "Claude Code 改代码中，还没提交合入请求"}, "h5player-470": {"k": "merged", "main": "已合入", "sub": "11-16 11:20"}, "h5player-486": {"k": "merged", "main": "已合入（没过门）", "sub": "11-16 01:30 · dev-b 在 GitLab 直接合入，当时 C1 没过"}, "h5player-484": {"k": "merged", "main": "已合入（没过门）", "sub": "11-15 22:10 · c41d 上通过后又推了 e07a，没再判就合入（dev-a）"}, "h5player-480": {"k": "merged", "main": "已合入", "sub": "11-14 17:30"}, "h5player-520": {"k": "none", "main": "还没提交合入", "sub": "复现不了，停着等你回答发问"}, "gix-10012": {"k": "merged", "main": "已合入", "sub": "11-18 12:40"}, "gix-10013": {"k": "none", "main": "还没提交合入", "sub": "停着等你回答发问"}, "gix-10014": {"k": "none", "main": "还没提交合入", "sub": "智能体自建，已开工；在「等你」里可以留着或不做"}};
