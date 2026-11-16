# 能力：CI（media-platform GitLab 流水线）

真源：仓库 `.gitlab-ci.yml`、`.gitlab/web-player.yml`（注释即契约）、`apps/web-player-demo/deploy/README.md`、`docs/development/24-web-player-build-and-release.md` 第 5 节、`docs/development/03-workspace-build-release.md` 第 1 节。

## 它能证明什么
- MR 流水线（`merge_request_event`）恒有：`core`（文档/轻量检查，~15 s）、`timeshift:publishing`（Rust 时移发布单测，~80 s）。**都不跑 Web 播放器单测。**
- 改到播放器路径（`media-wasm/** media-web/** media-sdk-kits/packages/media-player/** apps/web-player-demo/** …`）时另有：
  - `web-player:wasm`（解码模块，命中缓存 ~2 min）→ `web-player:release`（`release-web-player.mjs --dev --quick`：打包单测 + 命名检查 + 6 包 tsc + 打包 + **只 2 场冒烟 main,hls-vod-wasm** + 演示站布局套件，~4–5 min）。
  - `web-player:deploy-scripts`；`preview` / `preview-deploy` 为手动。
- 结论：CI 绿 ≈「能构建、能打包、主路径能播」，**不证明时移事件 / 倍速 / 分片调度对**。时移场景、单测要靠本机冒烟能力补证据。

## 怎么用
1. 推分支、建 MR（目标 `release/0.0.1`）后等 MR 流水线；只看 MR 流水线，不看分支 push 流水线（有 MR 时 push 流水线被 workflow 规则跳过）。
2. 查结果（只读）：
   `export NO_PROXY="$NO_PROXY,gitlab.iptco.me" no_proxy="$NO_PROXY,gitlab.iptco.me" GITLAB_HOST=gitlab.iptco.me`
   `glab api "projects/356/merge_requests/<iid>/pipelines"` → `glab api "projects/356/pipelines/<id>/jobs"`
3. 交给 GIX 的证据 = 流水线号 + MR 头提交 sha（必须是同一个提交）。没有 junit 报告（`test_report_summary` 恒为 0），不要声称「CI 测试 N 条通过」。
4. 失败证据：`web-player:release` 产物 `.build/media-test/`（冒烟失败时有 `report.json` + 每场截图/控制台），保留 7 天。

## 注意
- 项目 `only_allow_merge_if_pipeline_succeeds=false`：CI 红也能点合入，合入门不能只靠 CI。
- 没有 web-player 改动的 MR 不出 web-player 作业，这不是「跳过=通过」。
- 不要手动触发 `preview-deploy`（会部署到演示站，属对外操作，先问人）。
- 合入门 `gix/gate`：GIX 判完写到 MR 头提交的 commit status；CI 里读它的 job 目前**不存在**，接入需改 `.gitlab-ci.yml` 并推送（见 README-走查准备.md「需要用户出手」）。
