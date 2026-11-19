// 用法：node shots.cjs <输出目录>
// 前提：127.0.0.1:8774 上起着本地服务，站点根目录是 docs/原型/高保真-v6 的副本。
// playwright 用本机 npx 缓存里的那份 + 本机 Chrome（channel: 'chrome'）。
const { chromium } = require('/Users/techbosch/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const OUT = process.argv[2];
const B = 'http://127.0.0.1:8774/';
const wait = ms => new Promise(r => setTimeout(r, ms));

// 每项：[文件名, 页面, 步骤]。步骤是在页面里依次执行的脚本，每步之后等 400ms。
// 字符串步骤以 'GOTO:' 开头时，取上一步脚本的返回值（一个 URL）用 page.goto 打开。
const G = [];
const g = (name, url, ...steps) => G.push([name, url, steps]);
const C = (st) => [`location.hash='#c'`, `__state({c:'${st}'})`, `location.hash='#w'`, `location.hash='#c'`];
const clickText = (scope, re) => `[...document.querySelectorAll('${scope} button, ${scope} a, ${scope} label')].find(b=>${re}.test(b.innerText.trim())).click()`;

g('等你', 'gates.html#w');
g('立项卡K-20-重放', 'gates.html#a');
g('立项卡K-17', 'gates.html#a2');
g('立项卡K-15', 'gates.html#a3');
g('记线索', 'gates.html#a0');
g('issue开始门-h5player312', 'gates.html#i');
g('issue开始门-h5player312-选A后确认清单', 'gates.html#i', `__state({qi:'A'})`, `__state({card:'i', dec:'go', sheet:'go'})`, `location.hash='#w'`, `location.hash='#i'`);
g('回开始门-517-验收要改', 'gates.html#r@h5player-517');
g('回开始门-10011-待答', 'gates.html#r@gix-10011', `__state({b:'1'})`, `location.hash='#w'`, `location.hash='#r@gix-10011'`);
g('回开始门-10011-答B授权单', 'gates.html#r@gix-10011', `__state({b:'1'})`, `location.hash='#w'`, `location.hash='#r@gix-10011'`,
  `[...document.querySelectorAll('[data-screen=r] input')].find(i=>i.value==='B').click()`, clickText('[data-screen=r]', /^提交/));
g('开工约定-10011', 'gates.html#b');
for (const s of ['dev','nodev','conflict','stale','passed','failed','missing','refail','back','rejected','merged'])
  g('放行门-10011-' + s, 'gates.html#c', ...C(s));
g('放行门-10011-回开始门答B之后', 'gates.html#c', ...C('dev'), `__state({b:'1'})`, `location.hash='#r@gix-10011'`,
  `[...document.querySelectorAll('[data-screen=r] input')].find(i=>i.value==='B').click()`, clickText('[data-screen=r]', /^提交/), `location.hash='#c'`);
g('放行门-10011-回开始门没答就合入', 'gates.html#c', ...C('dev'), `__state({b:'1'})`, `document.querySelector('[data-act=voiddemo]').click()`, `location.hash='#w'`, `location.hash='#c'`);
g('放行门-10011-冲突-检查抽屉', 'gates.html#c', ...C('conflict'), clickText('[data-screen=c]', /合入门报告/));
g('放行门-10011-点去GitLab合入后的演示确认', 'gates.html#c', ...C('dev'), `document.querySelector('[data-screen=c] .bar [data-act=mergeask], [data-screen=c] [data-act=mergeask]').click()`);
g('完整方案图解-10011-没有偏离', 'gates.html#c', ...C('nodev'), `document.querySelector('#c-explain a').href`, 'GOTO:');
g('完整方案图解-10011-检查失败', 'gates.html#c', ...C('failed'), `document.querySelector('#c-explain a').href`, 'GOTO:');
g('完整方案图解-10011-直接打开', 'explain/10011.html');
g('展开层-10011', 'gates.html#c2', ...C('dev'), `location.hash='#c2'`);
g('证据抽屉-开工约定新旧-10011', 'gates.html#c3', ...C('dev'), `location.hash='#c3'`);
g('证据抽屉-时间线-10011', 'gates.html#c3', ...C('dev'), `location.hash='#c3'`, clickText('[data-screen=c3]', /^时间线$/));
g('放行门-505约定没确认过', 'gates.html#c@h5player-505');
g('放行门-511免审', 'gates.html#c@h5player-511');
g('放行门-517有项等你', 'gates.html#c@h5player-517');
g('放行门-520还没合入请求', 'gates.html#c@h5player-520');
g('手机竖排', 'gates.html#m');
g('绕过核对', 'gates.html#d@by-1116');
// 外壳
for (const [n, h] of [['等你', '#/waiting'], ['任务列表', '#/tasks'], ['花费与耗时', '#/stats'], ['发版已冻结', '#/releases'],
  ['规则-路径规则', '#/rules?view=paths'], ['规则-回归场景', '#/rules?view=scenarios'], ['规则-图解写法', '#/rules?view=explain'], ['规则-常驻授权', '#/rules?view=grants']])
  g('外壳-' + n, 'prototype.html' + h);
// 外壳任务列表：在外壳里把 gix#10011 切到已合入，再回任务列表
g('外壳-任务列表-10011已合入之后', 'prototype.html#/tasks/gix-10011',
  `(function(){ const w=document.getElementById('gatefr').contentWindow; w.__state({c:'merged'}); return 1; })()`, `location.hash='#/tasks'`);

(async () => {
  const br = await chromium.launch({ channel: 'chrome' });
  for (const [w, h] of [[1440, 900], [375, 812]]) {
    const ctx = await br.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    for (const [name, url, steps] of G) {
      await page.goto('about:blank');
      await page.goto(B + url, { waitUntil: 'load' }); await wait(900);
      let last = null;
      for (const s of steps) {
        if (s === 'GOTO:') { await page.goto(last, { waitUntil: 'load' }); await wait(700); continue; }
        try { last = await page.evaluate(s); } catch (e) { errs.push(name + ': ' + e.message.split('\n')[0]); }
        await wait(400);
      }
      await page.evaluate(() => window.scrollTo(0, 0)); await wait(150);
      await page.screenshot({ path: `${OUT}/${w}-${name}.png`, fullPage: true });
    }
    console.log(w, 'errors:', JSON.stringify(errs));
    await ctx.close();
  }
  await br.close();
})().catch(e => { console.error(e); process.exit(1); });
