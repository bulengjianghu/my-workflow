# codex 第 1 轮 · 命令与提示词

> 11-19 · 审核子会话（Claude）驱动。以后各轮照着用：换轮次号、换截图目录，第 2 轮起在提示词里加上上一轮 codex 报告原文和「这一轮改了什么」。

## 1. 准备

```bash
git merge claude/proto-v6-4e0423
```

把 `docs/原型/高保真-v6/` 复制到临时目录，在临时目录上起本地服务（`~/Documents` 下直接起会报权限错；端口别用 7311/7312/7321/7322/7331）：

```bash
python3 -I -c "import http.server,functools;H=functools.partial(http.server.SimpleHTTPRequestHandler,directory='<临时目录>/site');http.server.ThreadingHTTPServer(('127.0.0.1',8774),H).serve_forever()"
```

## 2. 截图

脚本：[工具/shots.cjs](工具/shots.cjs)。它用 npx 缓存里的 playwright 1.64.1，加上本机 Chrome（`channel: 'chrome'`，因为缓存里没有匹配的 headless shell）。脚本按 1440×900 和 375×812 两种宽度各截 40 张整页图，1440、375 合计 80 张，每张图截之前用 `window.__state` 切到对应状态。

```bash
source ~/.nvm/nvm.sh && nvm use 22
perl -e 'alarm 400; exec @ARGV' -- node docs/原型/审核记录/v6/工具/shots.cjs "$PWD/docs/原型/审核记录/v6/截图/codex-第1轮"
```

（第 1 轮实际跑的脚本有个错：规则页四个页签是按文字去点的，「常驻授权」没点中，那两张图其实是「路径规则」。仓库里这份已改成按 `#/rules?view=paths|scenarios|explain|grants` 直接打开，下一轮用它。脚本里 playwright 的路径 `/Users/techbosch/.npm/_npx/e41f203b7505f1fb/node_modules/playwright` 是本机 npx 缓存，换机器要改。）

## 3. 调用 codex

- 必须用 ChatGPT 桌面端自带的这个（本轮版本 `codex-cli 0.169.0-alpha.11.1`）：`/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`，不要用 `~/.local/bin/codex`。
- `-i` 会吞掉它后面所有参数，所以图片放在提示词之后、命令的最末尾。
- 本机没有 `timeout`，用 `perl alarm` 包一层；后台运行。

```bash
perl -e 'alarm 2400; exec @ARGV' -- /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex exec -s read-only --skip-git-repo-check --ephemeral -C "$PWD" -o "docs/原型/审核记录/v6/codex-第1轮.md" "$(cat <提示词文件>)" -i docs/原型/审核记录/v6/截图/codex-第1轮/*.png > <日志> 2>&1
```

`$PWD` 是审核工作树根目录。报告原文由 `-o` 直接写进仓库，写出来的内容不要改动。

## 4. 提示词原文（第 1 轮，未放任何审核者自己的意见）

````text
你是 GIX 高保真原型 v6 的独立审核者。全程用简体中文回答。你只出审核意见，不修改任何文件。

## 先读（必须）

1. 审核依据（统一标准）：`docs/原型/审核记录/v6/材料/审核依据-v6.md`。请先完整读它，之后严格按其中的「要审核者回答」（第 1–6 问）、「输出格式」、「通过标准」来审核和输出。
2. 真源：`docs/原型/审核记录/v6/材料/GIX定位与方向-v17.html`（《GIX 定位与方向》第 17 版）。审核依据与它冲突时以它为准。

## 被审对象（都在当前目录下）

- `docs/原型/高保真-v6/index.html`：外壳，iframe 装 `prototype.html`
- `docs/原型/高保真-v6/prototype.html`：导航、任务列表、规则页、花费与耗时等外壳页面
- `docs/原型/高保真-v6/gates.html` + `docs/原型/高保真-v6/gates.js`：等你、开始门（立项卡、issue 开始门、回开始门、开工约定）、放行门（首层、展开层、证据抽屉、手机竖排）、绕过核对
- `docs/原型/高保真-v6/gix-data.js`：样例数据
- `docs/原型/高保真-v6/explain/*.html`：完整方案图解

你在只读沙箱里，不能起服务、不能点页面。所以另外附了截图（在提示词后面作为图片传入，文件也在 `docs/原型/审核记录/v6/截图/codex-第1轮/`）。文件名格式是「宽度-屏-状态.png」：1440 是桌面宽，375 是手机宽，都是整页截图。截图覆盖：等你；立项卡 K-20 / K-17 / K-15、记线索；issue 开始门 h5player#312；回开始门 h5player#517、gix#10011（待答）；开工约定 gix#10011；放行门 gix#10011 的 11 个演示状态（dev 有偏离、nodev 没有偏离、conflict 和主干冲突、stale 新提交检查中、passed 新提交检查通过、failed 新提交检查失败、missing 缺一项结果、refail 失败后又推了新提交、back 打回某处等撤出、rejected 整单打回、merged 已合入）；回开始门答 B 之后的放行门；回开始门没答就合入；展开层、证据抽屉（开工约定新旧、时间线）；h5player#505、#511、#517、#520 的放行门；手机竖排；绕过核对；完整方案图解 gix#10011；外壳的等你、任务列表、花费与耗时、发版页、规则页四个页签。

截图只是某一刻的画面。状态是否一致、交互后会怎样，请结合 `gates.js`、`gix-data.js` 的代码自己核对，在报告里说明哪些是看截图得出的、哪些是读代码推出的。

## 审核要求

- 站在一个没看过这些任务的读者角度，判断人能不能一次通读就理解并做决定。美观不是重点。宁可严，不要照着清单逐条打勾。
- 必须做审核依据第 6 问的「新读者测试」：只读 gix#10011 放行门首层，写出你理解到的「当初要做什么、怎么解决的、哪里不一样、证据是谁取的」；再只读 h5player#312 开始门，写出「这是什么事、怎么算做到、要我定什么」。然后和原型想表达的对比，写出差在哪。
- 如果你认为第 17 版里某条决策本身不利于两个核心目标，直接指出并给理由。
- 输出按审核依据的「输出格式」：分「必须改 / 建议改 / 可以不改」三级。每条写清哪一屏、哪个元素、问题、为什么影响理解或决定、具体改法。必须改的每条都要标类别：【信息架构与交互设计】或【实现层的状态正确性】。
- 最后给两个核心目标（开始门、放行门）各打 1–5 分并说理由。
- 明确回答：必须改里有没有【信息架构与交互设计】类问题？按「通过标准」，这一轮是否通过？
- 说明你实际看了什么（哪些文件、哪些截图），没看到的不要下结论。
````
