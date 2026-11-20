// 用分支上真实的 12-start-gate.js 把 K-38 的卡渲染成静态页：改前（原样）/ 改后（新写法：三句只讲共同点 + 逐项 + 指回编号 + 要点）
import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";
const [,, uiDir, k38Path, out] = process.argv;
const head = readFileSync(`${uiDir}/01-head.html`, "utf8");
const css = head.slice(head.indexOf("<style>") + 7, head.indexOf("</style>"));
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
let sgCss = "";
const ctx = vm.createContext({
  document: { head: { appendChild: (el) => { sgCss += el.textContent || ""; } }, createElement: () => ({}), addEventListener() {}, querySelector: () => null },
  esc, waitTxt: (m) => `${m} 分钟`, lvMd: (x) => String(x).slice(5, 16), lvExplainPath: (u) => (u ? "x" : null),
  xslot: () => `<div class="xslot" style="height:120px;display:flex;align-items:center;justify-content:center;color:var(--fg-3);background:var(--surface-2)">（这里直接嵌着智能体画的任务图解）</div>`,
  qBtn: () => "", qThread: () => "", isMobile: () => false, ICON: { back: "←" }, tyTag: () => "",
  S: { offline: false, polDone: {}, startCards: [], pol: {} }, CUR: { page: "waiting", parts: [] }, T: () => null,
  renderWaiting: () => "", intakeCard: () => "", pageHTML: () => "", crumbHTML: () => "", CSS: { escape: (s) => s }, setTimeout,
});
vm.runInContext(`${readFileSync(`${uiDir}/12-start-gate.js`, "utf8")}\n;globalThis.__G={sgCardHTML};`, ctx);
const G = ctx.__G;
const k = JSON.parse(readFileSync(k38Path, "utf8")).data;
const gist = { s9: "混批时只对没定的线索问「要不要做」", s12: "确认过就算「留着」，已经挂着的也一起消掉", s16: "确认点一下就提交", s19: "任务列表照抄门上写的「谁来补」", s20: "授权卡、审批卡、绕过卡这次不动", s24: "混批照样出卡、全定过不出卡且图还在（自动测试）", s25: "确认后不再催「留着还是叫停」（自动测试）", s26: "只差人工检查时说「要你勾」（自动测试）", s27: "截图看确认、退回各点一下就提交（你看）" };
const plain = {
  problem: "门上有 4 处会让你误判，或要你白点一下。",
  impact: "你可能同意了自己没看过的事，也可能漏掉该你做的事。",
  change: "每处都改成「你看到的就是实际的、一下就能做完」，逐处见下面。",

  each: [
    { what: "一批线索一起立项", now: "其中一条早定过，整批就不给你看卡，说明图也丢了", after: "有一条没定就照样给你看卡，图跟着进任务", refs: ["s8", "s10"] },
    { what: "确认一张卡", now: "要点三下，最后弹出一墙带代码路径的条文", after: "点一下就提交，按钮上方只列这次会变的几行", refs: ["s15", "s16"] },
    { what: "退回重写", now: "选了还要再点一下才出写意见的框，意见常常没交上", after: "选了就出意见框，空着交不了", refs: ["s14"] },
    { what: "任务列表上的说明", now: "只差你勾人工检查时，写「智能体在补跑，你不用管」", after: "写「要你看过并勾选」，并放进「等你」", refs: ["s18"] },
  ],
};
const base = { ...k, code: "K-38", type: "intake", waited_minutes: 31, questions: [], explain_url: "http://x/explain/gix/intake/K-38" };
const before = { ...base, start: { ...k.start, rewrite: null } };
const after = { ...base, code: "K-38n", start: { ...k.start, rewrite: null, plain, items: k.start.items.map((x) => (gist[x.id] ? { ...x, gist: gist[x.id] } : x)) } };
const t = { t: null };
const card = (c) => G.sgCardHTML(t, c, "intake");
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>两层首屏演示</title>
<style>${css}</style><style>${sgCss}
body{padding:16px;background:var(--bg)} h1.demo{font-size:15px;margin:24px 0 8px;color:var(--fg-2)} .demo-wrap{max-width:1180px;margin:0 auto}
</style></head><body><div class="demo-wrap">
<h1 class="demo" id="before">改前：K-38 现在的样子（三句人话每句串 4 件事）</h1>${card(before)}
<h1 class="demo" id="after">改后：同一张卡按新写法（三句只讲共同点 + 逐项列表 + 指回编号 + 要点）</h1>${card(after)}
</div><script>document.addEventListener("click",e=>{const b=e.target.closest("[data-sg=ref]");if(!b)return;const el=document.getElementById(b.dataset.t);if(!el)return;const d=el.closest("details");if(d)d.open=true;el.scrollIntoView({block:"center"});el.classList.add("sg-pulse");setTimeout(()=>el.classList.remove("sg-pulse"),1200)});
document.querySelectorAll("details.sg-srcd").forEach(d=>d.dataset.sgFold="")</script></body></html>`;
writeFileSync(out, html);
console.log("ok", html.length);
