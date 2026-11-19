// 用法：node shots.cjs <输出目录>   （服务在 127.0.0.1:8774，站点是 docs/原型/高保真-v6 的副本）
const { chromium } = require('/Users/techbosch/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');
const OUT = process.argv[2];
const B = 'http://127.0.0.1:8774/';
const wait = ms => new Promise(r => setTimeout(r, ms));

// [文件名, 页面, 准备脚本（在页面里执行）]
const G = [];
const g = (name, hash, prep) => G.push([name, 'gates.html' + hash, prep || '']);
g('等你', '#w');
g('立项卡K-20-重放', '#a');
g('立项卡K-17', '#a2');
g('立项卡K-15', '#a3');
g('记线索', '#a0');
g('issue开始门-h5player312', '#i');
g('回开始门-517-验收要改', '#r@h5player-517');
g('回开始门-10011-待答', '#r@gix-10011', "__state({b:'1'})");
g('开工约定-10011', '#b');
for (const s of ['dev','nodev','conflict','stale','passed','failed','missing','refail','back','rejected','merged'])
  g('放行门-10011-' + s, '#c', `__state({c:'${s}'})`);
g('放行门-10011-回开始门答B之后', '#c', "__state({c:'dev'}); __state({b:'B'})");
g('放行门-10011-回开始门没答就合入', '#c', "__state({c:'dev'}); __state({b:'1'}); document.querySelector('[data-act=voiddemo]').click()");
g('展开层-10011', '#c2', "__state({c:'dev'})");
g('证据抽屉-开工约定新旧-10011', '#c3', "__state({c:'dev'})");
g('证据抽屉-时间线-10011', '#c3', "__state({c:'dev'}); [...document.querySelectorAll('[data-screen=c3] button,[data-screen=c3] a')].find(b=>b.innerText.trim()==='时间线').click()");
g('放行门-505约定没确认过', '#c@h5player-505');
g('放行门-511免审', '#c@h5player-511');
g('放行门-517有项等你', '#c@h5player-517');
g('放行门-520还没合入请求', '#c@h5player-520');
g('手机竖排', '#m', "__state({c:'dev'})");
g('绕过核对', '#d@by-1116');
G.push(['完整方案图解-10011', 'explain/10011.html', '']);

const P = [['外壳-等你', '#/waiting'], ['外壳-任务列表', '#/tasks'], ['外壳-花费与耗时', '#/stats'], ['外壳-发版已冻结', '#/releases']];
const RULETABS = [['路径规则','paths'], ['回归场景','scenarios'], ['图解写法','explain'], ['常驻授权','grants']];

(async () => {
  const br = await chromium.launch({ channel: 'chrome' });
  for (const [w, h] of [[1440, 900], [375, 812]]) {
    const ctx = await br.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    for (const [name, url, prep] of G) {
      await page.goto(B + url.replace(/#.*/, ''), { waitUntil: 'load' });
      await wait(300);
      const hash = (url.match(/#.*/) || [''])[0];
      if (hash) { await page.evaluate(x => { location.hash = x; }, hash); await wait(300); }
      if (prep) { await page.evaluate(p => { eval(p); }, prep); await wait(300);
        if (hash) { await page.evaluate(x => { location.hash = '#w'; location.hash = x; }, hash); await wait(400); } }
      await page.evaluate(() => { document.querySelectorAll('.notes,.note,[data-notes],aside.注记').forEach(()=>{}); window.scrollTo(0, 0); });
      await page.screenshot({ path: `${OUT}/${w}-${name}.png`, fullPage: true });
    }
    for (const [name, hash] of P) {
      await page.goto(B + 'prototype.html' + hash, { waitUntil: 'load' }); await wait(600);
      await page.screenshot({ path: `${OUT}/${w}-${name}.png`, fullPage: true });
    }
    for (const [t, v] of RULETABS) {
      await page.goto(B + 'prototype.html#/rules?view=' + v, { waitUntil: 'load' }); await wait(600);
      await page.screenshot({ path: `${OUT}/${w}-外壳-规则-${t}.png`, fullPage: true });
    }
    console.log(w, 'errors:', JSON.stringify(errs));
    await ctx.close();
  }
  await br.close();
})().catch(e => { console.error(e); process.exit(1); });
