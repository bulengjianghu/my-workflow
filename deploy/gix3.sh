#!/bin/bash
# gix3 装机：gix3.sh install|restart|status|uninstall|logs [-f]|project add <key> <路径> <本机仓库> [--branch main] [--cap-dir <目录>] [--forge gitlab|local|github]|project archive|unarchive <key>|hooks install|uninstall|codex install|uninstall|skills install|check
#
# 注意：本脚本要能在 macOS 自带的 bash 3.2 下跑。变量后面紧跟全角标点时必须写 ${变量}——
# bash 3.2 会把「$变量：」的全角冒号首字节并进变量名，在 set -u 下直接报 unbound variable 退出。
#
# install   建数据目录（config.yaml、token、evidence/、explain/、logs/、backup/）→ 同步运行副本 → 跑迁移 →
#           装 launchd 服务并等 /healthz → 注册 Claude Code MCP、配置 Codex 的 GIX3_TOKEN → 同步技能到 ~/.claude/skills 和 ~/.codex/skills 并逐文件核对（旧同名技能先备份）→
#           把执行记录钩子写进 ~/.claude/settings.json 的 Stop / SessionEnd（先备份到 <数据目录>/backup/，幂等）。
#           重复执行 = 升级（配置与令牌已存在时不动）。
# restart   重启服务（不同步代码；改了代码请重新 install）
# status    服务状态、健康检查、已登记项目、MCP 与技能概况
# uninstall 卸服务、删 MCP 注册、删本次装的技能并从备份还原旧技能、撤掉执行记录钩子；数据目录保留
# logs      看服务日志（-f 跟随）
# project   登记 / 更新项目（GIX 里的项目 = 托管端上的一个仓库），可一并登记能力指南：
#             gix3.sh project add <key> <路径> <本机仓库> [--branch <默认分支 / 合入目标>] [--cap-dir <目录>] [--forge gitlab|local|github]
#           路径：GitLab 如 lsst/lss/frontend/h5player；GitHub 托管的项目写 owner/repo 并带 --forge github
#           --cap-dir 目录里的 ci.md / remote.md / local-smoke.md / human.md 按文件名登记成 ci / remote / local_smoke / human 能力
#           （名称 = 文件名去 .md，一句话 = 第一行标题去掉「# 能力：」）；要服务在跑。旧写法 project <key> <gitlab_path> [--repo p] [--branch b] 仍可用
#           gix3.sh project archive <key> / unarchive <key>   归档 / 恢复项目（只打标记不删数据，PA-D1）
# hooks     只写 / 只撤执行记录钩子（install / uninstall 已包含；单独用于补装或测试）
# codex     只写 / 只撤 Codex 的 gix3 MCP 配置与 gix3-codex 包装命令（同上）
# skills    install：只同步技能（Claude、Codex 两份）并核对，不动服务；check：只核对两份已装的和仓库是否逐文件一致（不一致退出码 1）
#
# 环境变量（全部可省，默认就是本机正式装法；测试时指向临时目录）：
#   GIX3_HOME          数据目录，默认 ~/.gix3
#   GIX3_PORT          端口，默认 7331（只在首次生成 config.yaml 时写入）
#   GIX3_DATABASE_URL  库，默认 postgres://gix3_app:gix3_app_dev@127.0.0.1:5432/gix3（同上）
#   GIX3_DB_SCHEMA     schema，默认 public（同上）
#   GIX3_ARCH_DESK     架构台检出目录（执行机跑架构检查用的 $ARCH_DESK），首次生成 config.yaml 时写进 runner.env；
#                      （同时写 ARCH_LEDGER: tracked）；已有 config.yaml 的实例手动加（见下面生成的注释），改完 gix3.sh restart
#   GIX3_ARCH_DESK_URL 架构台页面地址（放行门「在架构台里看」深链），首次生成时写进 archDesk.url；项目对应 archDesk.projects 手动加
#                      （archDesk.projects 也是回合结束钩子 deploy/hooks/arch-turn.mjs 找架构台项目 ID 的依据；那个钩子要手动装，见它的文件头）
#   GIX3_LABEL         launchd 标签，默认 com.iptco.gix3.server
#   LAUNCHD_DIR        plist 放哪，默认 ~/Library/LaunchAgents
#   CLAUDE_SKILLS_DIR  技能装到哪，默认 ~/.claude/skills
#   CODEX_SKILLS_DIR   Codex 那份技能装到哪，默认 $CODEX_HOME/skills（GIX3_SKIP_CODEX=1 不装）
#   GIX3_SKIP_MCP=1    不调 claude mcp add / remove；GIX3_MCP_NAME 默认 gix3；GIX3_MCP_SCOPE 默认 user
#   GIX3_NODE          node 22 可执行文件；默认 nvm which 22
#   GIX3_PROJECT       install 时顺带登记项目，写法 <key>=<gitlab_path>，如 h5player=lsst/lss/frontend/h5player
#   CLAUDE_SETTINGS    Claude Code 用户设置文件，默认 ~/.claude/settings.json；GIX3_SKIP_HOOKS=1 不碰它
#   CODEX_HOME         Codex 配置目录，默认 ~/.codex（改其中 config.toml，先备份）；GIX3_SKIP_CODEX=1 不碰它
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"   # gix3/
expand() { case "$1" in "~") echo "$HOME" ;; "~/"*) echo "$HOME/${1#\~/}" ;; *) echo "$1" ;; esac; }

HOME_DIR="$(expand "${GIX3_HOME:-$HOME/.gix3}")"
PORT="${GIX3_PORT:-7331}"
DB_URL="${GIX3_DATABASE_URL:-postgres://gix3_app:gix3_app_dev@127.0.0.1:5432/gix3}"
SCHEMA="${GIX3_DB_SCHEMA:-public}"
LABEL="${GIX3_LABEL:-com.iptco.gix3.server}"
AGENTS_DIR="$(expand "${LAUNCHD_DIR:-$HOME/Library/LaunchAgents}")"
SKILLS_DST="$(expand "${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}")"
CODEX_SKILLS_DST="$(expand "${CODEX_SKILLS_DIR:-${CODEX_HOME:-$HOME/.codex}/skills}")"
MCP_NAME="${GIX3_MCP_NAME:-gix3}"
MCP_SCOPE="${GIX3_MCP_SCOPE:-user}"
APP_DIR="$HOME_DIR/app"
PLIST="$AGENTS_DIR/$LABEL.plist"
DOMAIN="gui/$(id -u)"
MARKER=".gix3-installed"            # 本脚本装的技能目录里放这个文件，卸载 / 升级时据此认
REPLACED_OLD=(gix-signal gix-merge)  # 被取代 / 删掉、装时备份后移除的旧技能（gix-merge：K3 合入回到人手上）
CLAUDE_SETTINGS_FILE="$(expand "${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}")"
CODEX_CONFIG="$(expand "${CODEX_HOME:-$HOME/.codex}")/config.toml"

say() { printf '%s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }

resolve_node() {
  if [[ -n "${GIX3_NODE:-}" ]]; then echo "$GIX3_NODE"; return; fi
  # shellcheck disable=SC1091
  source "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1 || true
  local n
  n="$(nvm which 22 2>/dev/null || true)"
  [[ -x "$n" ]] || die "找不到 Node 22（nvm install 22，或设 GIX3_NODE）"
  echo "$n"
}

conf_port() { awk '/^port:/{print $2; exit}' "$HOME_DIR/config.yaml" 2>/dev/null || true; }
port() { local p; p="$(conf_port)"; echo "${p:-$PORT}"; }
token() { tr -d ' \n\r\t' <"$HOME_DIR/token" 2>/dev/null || true; }
health_url() { echo "http://127.0.0.1:$(port)/healthz"; }

wait_health() {
  local i
  for i in $(seq 1 60); do
    curl -sf --noproxy '*' --max-time 1 "$(health_url)" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  return 1
}

# ───── 数据目录、配置、令牌 ─────
write_home() {
  mkdir -p "$HOME_DIR"/{evidence,explain,logs,backup,bin}
  chmod 700 "$HOME_DIR"
  if [[ ! -e "$HOME_DIR/config.yaml" ]]; then
    local ARCH_DESK_ENV="" ARCH_DESK_CONF="# archDesk: { url: http://localhost:5720, projects: { gix3: gix3 } }"
    [[ -n "${GIX3_ARCH_DESK:-}" ]] && ARCH_DESK_ENV=" ARCH_DESK: \"${GIX3_ARCH_DESK}\", ARCH_LEDGER: tracked "
    [[ -n "${GIX3_ARCH_DESK_URL:-}" ]] && ARCH_DESK_CONF="archDesk: { url: \"${GIX3_ARCH_DESK_URL}\", projects: {} }"
    ( umask 077
      cat >"$HOME_DIR/config.yaml" <<EOF
# gix3 服务配置，由 deploy/gix3.sh install 生成；已存在时不覆盖。改完 gix3.sh restart。
port: $PORT
databaseUrl: $DB_URL
schema: $SCHEMA
logLevel: info
gitlab:
  host: gitlab.iptco.me
# GitHub 托管（GH-D1）：forge = github 的项目走它。企业版 GitHub 把 host 换成自己的域名。
# 令牌：写 token，或 tokenFile 指向一个 0600 的令牌文件（推荐，和 review.glm.apiKeyFile 同一个做法）；都不写才试 gh auth token。
github:
  host: github.com
  # tokenFile: ~/.gix3/github.token
# 执行机（本机 runner）环境：每次执行都带上的环境变量，检查项的 run.env 不写死本机路径（融合 W1 收尾 G-7）。
# 架构检查要 ARCH_DESK = 架构台检出目录；没配时架构检查报「缺环境变量 ARCH_DESK」（环境异常）。
# ARCH_LEDGER: tracked = 执行机上写前判定记进入库的 ledger.jsonl（不设时记到不入库的 ledger.local.jsonl；融合 W3 E-3）。
runner:
  env: {${ARCH_DESK_ENV}}
# 架构台（融合 W2 G9）：放行门页头「在架构台里看」的深链；projects = GIX 项目 key → 架构台项目 ID，没列的项目不出深链。
${ARCH_DESK_CONF}
EOF
    )
    say "已生成 $HOME_DIR/config.yaml"
  fi
  if [[ ! -s "$HOME_DIR/token" ]]; then
    ( umask 077; printf 'gix3_%s\n' "$(openssl rand -base64 24 | tr '+/' '-_' | tr -d '=\n')" >"$HOME_DIR/token" )
    chmod 600 "$HOME_DIR/token"
    say "已生成令牌 $HOME_DIR/token（0600）"
  fi
}

# ───── 运行副本（launchd 读不了 ~/Documents）─────
sync_app() {
  [[ -d "$ROOT/node_modules" ]] || (cd "$ROOT" && PATH="$(dirname "$NODE"):$PATH" pnpm install --frozen-lockfile) || die "pnpm install 失败"
  mkdir -p "$APP_DIR"
  rsync -a --delete --exclude '.git' "$ROOT/" "$APP_DIR/"
  # 命令行入口
  cat >"$HOME_DIR/bin/gix3" <<EOF
#!/bin/bash
GIX3_HOME="\${GIX3_HOME:-$HOME_DIR}" exec "$NODE" "${APP_DIR}/packages/cli/src/bin.ts" "\$@"
EOF
  chmod 755 "$HOME_DIR/bin/gix3"
  say "运行副本已同步：${APP_DIR}；命令行：${HOME_DIR}/bin/gix3"
}

ops() { GIX3_HOME="$HOME_DIR" "$NODE" "${APP_DIR}/packages/server/src/ops.ts" "$@"; }

# ───── launchd ─────
xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
service_path() {
  local p="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" c d
  # gh：GitHub 托管项目没配令牌时，适配器兜底跑 gh auth token（launchd 的 PATH 里要找得到它）
  for c in glab git gh; do
    d="$(dirname "$(command -v "$c" 2>/dev/null || echo /usr/bin/x)")"
    [[ ":$p:" == *":$d:"* ]] || p="$d:$p"
  done
  d="$(dirname "$NODE")"; [[ ":$p:" == *":$d:"* ]] || p="$d:$p"
  echo "$p"
}
render_plist() {
  local np="gitlab.iptco.me,127.0.0.1,localhost" envf tmp kv
  envf="$(mktemp)"; tmp="$(mktemp)"
  for kv in "HOME=$HOME" "PATH=$(service_path)" "GIX3_HOME=$HOME_DIR" "NO_PROXY=$np" "no_proxy=$np"; do
    printf '    <key>%s</key><string>%s</string>\n' "${kv%%=*}" "$(xml_escape "${kv#*=}")" >>"$envf"
  done
  awk -v envfile="$envf" '/@@ENV@@/ { while ((getline l < envfile) > 0) print l; next } { print }' \
    "$ROOT/deploy/launchd/com.iptco.gix3.server.plist.tmpl" |
    sed -e "s|@@LABEL@@|$LABEL|g" -e "s|@@NODE@@|$NODE|g" -e "s|@@APP@@|$APP_DIR|g" -e "s|@@HOME_DIR@@|$HOME_DIR|g" >"$tmp"
  plutil -lint -s "$tmp" >/dev/null || die "plist 渲染不合法：$tmp"
  mkdir -p "$AGENTS_DIR"
  mv "$tmp" "$PLIST"; rm -f "$envf"
}
bootout() {
  if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    for _ in $(seq 1 50); do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 0.2; done
  fi
}

# ───── MCP ─────
mcp_add() {
  if [[ "${GIX3_SKIP_MCP:-}" == "1" ]]; then say "跳过 MCP 注册（GIX3_SKIP_MCP=1）；手动：claude mcp add --scope $MCP_SCOPE --transport http $MCP_NAME http://127.0.0.1:$(port)/mcp --header \"Authorization: Bearer <$HOME_DIR/token>\""; return 0; fi
  command -v claude >/dev/null 2>&1 || { say "没找到 claude 命令，MCP 没注册；装好 Claude Code 后重跑 install"; return 0; }
  (cd "$HOME" && claude mcp remove "$MCP_NAME" --scope "$MCP_SCOPE" >/dev/null 2>&1) || true
  # --header 是变长参数，必须放在名字和地址之后
  (cd "$HOME" && claude mcp add --scope "$MCP_SCOPE" --transport http "$MCP_NAME" "http://127.0.0.1:$(port)/mcp" --header "Authorization: Bearer $(token)" >/dev/null) \
    || die "claude mcp add 失败"
  say "已注册 MCP ${MCP_NAME}（scope ${MCP_SCOPE}）→ http://127.0.0.1:$(port)/mcp"
}
mcp_remove() {
  if [[ "${GIX3_SKIP_MCP:-}" == "1" ]]; then say "跳过 MCP 删除（GIX3_SKIP_MCP=1）"; return 0; fi
  command -v claude >/dev/null 2>&1 || { say "没找到 claude 命令：请自己 claude mcp remove $MCP_NAME --scope $MCP_SCOPE"; return 0; }
  if (cd "$HOME" && claude mcp remove "$MCP_NAME" --scope "$MCP_SCOPE" >/dev/null 2>&1); then say "已删除 MCP $MCP_NAME"; else say "MCP $MCP_NAME 本来就没注册"; fi
}

# ───── Codex MCP（gix#10006）─────
# 只增改 gix3 需要的键，别的段原样保留；改前备份到 <数据目录>/backup/；认不出的文件不改、install 报错停下（不再退回整文件覆盖）。
codex_mcp_setup() {
  if [[ "${GIX3_SKIP_CODEX:-}" == "1" ]]; then say "跳过 Codex 配置（GIX3_SKIP_CODEX=1）"; return 0; fi
  "$NODE" "$ROOT/deploy/hooks/codex-config.mjs" add "$CODEX_CONFIG" "$HOME_DIR/backup" "http://127.0.0.1:$(port)/mcp" | sed 's/^/  /' \
    || die "Codex 配置没改（见上面的原因）：$CODEX_CONFIG"
  mkdir -p "$HOME_DIR/bin"
  cat >"$HOME_DIR/bin/gix3-codex" <<EOF
#!/bin/bash
# 每次启动时从令牌文件读 GIX3_TOKEN；连本机服务不走代理
export GIX3_TOKEN="\$(tr -d ' \\n\\r\\t' <"$HOME_DIR/token")"
export NO_PROXY="127.0.0.1,localhost\${NO_PROXY:+,\$NO_PROXY}" no_proxy="127.0.0.1,localhost\${no_proxy:+,\$no_proxy}"
exec codex "\$@"
EOF
  chmod 755 "$HOME_DIR/bin/gix3-codex"
  say "  已写入 Codex 包装命令：$HOME_DIR/bin/gix3-codex（调用时从令牌文件读取 GIX3_TOKEN）"
}

codex_mcp_remove() {
  if [[ "${GIX3_SKIP_CODEX:-}" == "1" ]]; then say "跳过 Codex 配置（GIX3_SKIP_CODEX=1）"; return 0; fi
  rm -f "$HOME_DIR/bin/gix3-codex"
  [[ -f "$CODEX_CONFIG" ]] || { say "  $CODEX_CONFIG 不存在，没有 Codex 配置要撤"; return 0; }
  "$NODE" "$ROOT/deploy/hooks/codex-config.mjs" remove "$CODEX_CONFIG" "$HOME_DIR/backup" | sed 's/^/  /' \
    || say "  Codex 配置没改（见上面的原因）：$CODEX_CONFIG"
}

# ───── 技能 ─────
skill_version() { awk '/^version:/{print $2; exit}' "$1/SKILL.md" 2>/dev/null || true; }
# 装到哪几处：Claude Code 一份；Codex 一份（L-65：以前只装 Claude，Codex 那份停在旧版）
skill_dsts() { echo "claude $SKILLS_DST"; [[ "${GIX3_SKIP_CODEX:-}" == "1" ]] || echo "codex $CODEX_SKILLS_DST"; }
skill_roots() { skill_dsts | cut -d" " -f2- | tr '\n' ' '; }
install_skills() {
  local ts bdir name src dst root kind
  ts="$(date +%Y%m%d-%H%M%S)"
  while read -r kind root; do
    bdir="$HOME_DIR/backup/skills-$ts/$kind"
    mkdir -p "$root"
    for src in "$ROOT"/skills/*/; do
      name="$(basename "$src")"; dst="$root/$name"
      # 不是本脚本装的才备份
      if [[ -d "$dst" && ! -e "$dst/$MARKER" ]]; then
        mkdir -p "$bdir"; cp -R "$dst" "$bdir/$name"; echo "$name" >>"$bdir/manifest.txt"
        say "  已备份旧技能 $dst → $bdir/$name"
      fi
      rm -rf "$dst"; cp -R "$src" "$dst"; date -u +%Y-%m-%dT%H:%M:%SZ >"$dst/$MARKER"
      say "  技能 $name v$(skill_version "$dst") → $root"
    done
    for name in "${REPLACED_OLD[@]}"; do
      [[ -d "$root/$name" ]] || continue
      if [[ ! -e "$root/$name/$MARKER" ]]; then mkdir -p "$bdir"; cp -R "$root/$name" "$bdir/$name"; echo "$name" >>"$bdir/manifest.txt"; fi
      rm -rf "${root:?}/$name"; say "  已移除旧技能 $root/$name"
    done
  done < <(skill_dsts)
  check_skills || die "技能装完核对不一致（见上）"
  say "技能已同步：$(skill_roots)"
}
# 核对：每一处已装的技能和仓库逐文件一致（不算本脚本放的标记文件）
check_skills() {
  local root name bad=0 kind
  while read -r kind root; do
    for d in "$ROOT"/skills/*/; do
      name="$(basename "$d")"
      if [[ ! -d "$root/$name" ]]; then say "  缺：$root/$name"; bad=1; continue; fi
      if ! diff -rq -x "$MARKER" "$d" "$root/$name" >/dev/null; then
        say "  不一致：$root/$name"; diff -rq -x "$MARKER" "$d" "$root/$name" | sed 's/^/    /' | head -10; bad=1
      fi
    done
  done < <(skill_dsts)
  [[ $bad == 0 ]] && say "  核对：$(skill_roots)与仓库 skills/ 逐文件一致"
  return $bad
}
uninstall_skills() {
  local d name b root kind
  while read -r kind root; do
    for d in "$root"/*/; do
      [[ -e "$d$MARKER" ]] || continue
      rm -rf "$d"; say "  已删除技能 $d"
    done
  done < <(skill_dsts)
  # 从最早的备份开始还原：每个技能取第一次被覆盖前的那份（备份在 skills-<时间>/claude|codex/ 下；更早的旧备份直接放在 skills-<时间>/ 下，是 Claude 那份）
  for b in $(ls -d "$HOME_DIR"/backup/skills-* 2>/dev/null | sort); do
    for d in "$b"/*/; do
      [[ -d "$d" ]] || continue
      name="$(basename "$d")"
      case "$name" in
        claude|codex)
          root="$SKILLS_DST"; [[ "$name" == codex ]] && root="$CODEX_SKILLS_DST"
          [[ "$name" == codex && "${GIX3_SKIP_CODEX:-}" == "1" ]] && continue
          for e in "$d"*/; do
            [[ -d "$e" ]] || continue
            [[ -e "$root/$(basename "$e")" ]] && continue
            cp -R "$e" "$root/$(basename "$e")"; say "  已还原旧技能 $root/$(basename "$e")（来自 ${b}）"
          done ;;
        *)
          [[ -e "$SKILLS_DST/$name" ]] && continue
          cp -R "$d" "$SKILLS_DST/$name"; say "  已还原旧技能 ${name}（来自 ${b}）" ;;
      esac
    done
  done
}

# ───── Claude Code 执行记录钩子（K2，X6）─────
hooks_install() {
  if [[ "${GIX3_SKIP_HOOKS:-}" == "1" ]]; then say "跳过执行记录钩子（GIX3_SKIP_HOOKS=1）"; return 0; fi
  # 钩子跑运行副本里的脚本（launchd 同理读不了 ~/Documents）；GIX3_HOME 非默认时带上
  local cmd="\"$NODE\" \"$APP_DIR/deploy/hooks/gix3-trail.mjs\""
  [[ "$HOME_DIR" == "$HOME/.gix3" ]] || cmd="GIX3_HOME=\"$HOME_DIR\" $cmd"
  "$NODE" "$ROOT/deploy/hooks/claude-settings.mjs" add "$CLAUDE_SETTINGS_FILE" "$HOME_DIR/backup" "$cmd" | sed 's/^/  /' \
    || { say "  执行记录钩子没写进 ${CLAUDE_SETTINGS_FILE}（见上面的原因）；不影响其它功能"; return 0; }
}
hooks_uninstall() {
  if [[ "${GIX3_SKIP_HOOKS:-}" == "1" ]]; then say "跳过执行记录钩子（GIX3_SKIP_HOOKS=1）"; return 0; fi
  [[ -f "$CLAUDE_SETTINGS_FILE" ]] || { say "  $CLAUDE_SETTINGS_FILE 不存在，没有钩子要撤"; return 0; }
  "$NODE" "$ROOT/deploy/hooks/claude-settings.mjs" remove "$CLAUDE_SETTINGS_FILE" "$HOME_DIR/backup" | sed 's/^/  /' || true
}

# ───── 命令 ─────
cmd_install() {
  NODE="$(resolve_node)"
  command -v rsync >/dev/null || die "缺 rsync"
  write_home
  sync_app
  say "迁移数据库 …"; ops migrate
  if [[ -n "${GIX3_PROJECT:-}" ]]; then ops project "${GIX3_PROJECT%%=*}" "${GIX3_PROJECT#*=}"; fi
  bootout
  render_plist
  launchctl bootstrap "$DOMAIN" "$PLIST"
  wait_health || die "服务 30 秒内没有健康，看 $0 logs"
  say "服务 $LABEL 已启动：$(health_url)"
  sched_check
  mcp_add
  say "Codex MCP 配置 …"; codex_mcp_setup
  say "同步技能 …"; install_skills
  say "执行记录钩子 …"; hooks_install
  say "安装完成。新开 Claude Code 会话后生效；自检：$HOME_DIR/bin/gix3 doctor"
  say "会话结束提醒钩子（可选）：见 $ROOT/deploy/hooks/session-end.sh 文件头"
  say "架构台回合结束判定钩子（可选，有架构台检出时）：见 $ROOT/deploy/hooks/arch-turn.mjs 文件头"
}
cmd_uninstall() {
  bootout; rm -f "$PLIST"; say "已卸载服务 $LABEL"
  mcp_remove
  NODE="$(resolve_node)"; say "撤 Codex MCP 配置 …"; codex_mcp_remove
  say "还原技能 …"; uninstall_skills
  NODE="$(resolve_node)"; say "撤执行记录钩子 …"; hooks_uninstall
  say "数据目录 $HOME_DIR 保留（令牌、证据、备份都在）；彻底删除请自己 rm -rf"
}
cmd_restart() {
  launchctl kickstart -k "$DOMAIN/$LABEL" || die "服务没装：先 install"
  wait_health && say "已重启：$(health_url)" || die "重启后 30 秒内没有健康，看 $0 logs"
}
# R-D10：服务（及本机 runner 子进程）的调度等级；PRI 4 = 后台，会让时序测试误判
sched_check() {
  local pid pri pt
  pid="$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null | awk '/^\tpid = /{print $3; exit}')"
  pt="$(plutil -extract ProcessType raw "$PLIST" 2>/dev/null || echo '?')"
  [[ -n "$pid" ]] || { say "调度等级：服务没在跑"; return 0; }
  pri="$(ps -o pri= -p "$pid" 2>/dev/null | tr -d ' ')"
  if [[ "${pri:-0}" -le 4 ]]; then say "! 调度等级：ProcessType=${pt}，PRI ${pri:-?}（后台）——本机 runner 的时序测试会被拖慢；重跑 install 换成 Interactive"
  else say "调度等级：ProcessType=${pt}，PRI ${pri}"; fi
}

cmd_status() {
  local ok=0 st pid h name
  if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    st="$(launchctl print "$DOMAIN/$LABEL" | awk '/^\tstate = /{print $3; exit}')"
    pid="$(launchctl print "$DOMAIN/$LABEL" | awk '/^\tpid = /{print $3; exit}')"
    say "服务 ${LABEL}：state=${st:-?} pid=${pid:--}"
    [[ "$st" == "running" ]] || ok=1
  else
    say "服务 ${LABEL}：未安装"; ok=1
  fi
  if h="$(curl -sf --noproxy '*' --max-time 2 "$(health_url)")"; then say "health：$h"; else say "health：不通（$(health_url)）"; ok=1; fi
  sched_check
  if [[ -x "$HOME_DIR/bin/gix3" ]]; then
    NODE="$(resolve_node)"
    say "已登记项目（key / 托管端路径 / 默认分支 / 本机仓库；默认不含已归档的）："
    ops projects | sed 's/^/  /' || ok=1
  fi
  say "技能（$(skill_roots)）："
  for d in "$ROOT"/skills/*/; do
    name="$(basename "$d")"
    say "  $name 仓库 v$(skill_version "$d") / Claude v$(skill_version "$SKILLS_DST/$name")$([[ "${GIX3_SKIP_CODEX:-}" == "1" ]] || echo " / Codex v$(skill_version "$CODEX_SKILLS_DST/$name")")"
  done
  check_skills || ok=1
  return $ok
}
# ───── 项目登记 + 能力指南（K5）─────
cap_kind() { case "$1" in ci) echo ci ;; remote) echo remote ;; local-smoke|local_smoke) echo local_smoke ;; human) echo human ;; *) echo "" ;; esac; }
cap_summary() { # 第一行 markdown 标题，去掉「# 」与「能力：」，≤200 字
  local t; t="$(awk '/^# /{sub(/^# +/,""); print; exit}' "$1")"; t="${t#能力：}"; t="${t#能力:}"
  [[ -n "$t" ]] || t="$(basename "$1" .md)"
  printf '%s' "$t" | cut -c1-600 | awk '{print substr($0,1,200)}'
}
register_caps() { # $1 项目 key，$2 目录
  local key="$1" dir f name kind n=0
  dir="$(cd "$2" 2>/dev/null && pwd)" || die "能力目录不存在：$2"
  curl -sf --noproxy '*' --max-time 2 "$(health_url)" >/dev/null 2>&1 || die "服务没在跑（$(health_url)）：能力登记要经服务读指南，先 install / restart"
  for f in "$dir"/*.md; do
    [[ -f "$f" ]] || continue
    name="$(basename "$f" .md)"; kind="$(cap_kind "$name")"
    if [[ -z "$kind" ]]; then say "  跳过 ${f}（文件名不是 ci / remote / local-smoke / human）"; continue; fi
    "$HOME_DIR/bin/gix3" capability add "$key" "$kind" "$name" --summary "$(cap_summary "$f")" --guide "$f" | sed 's/^/  /' || die "登记能力 $name 失败"
    n=$((n + 1))
  done
  say "  能力登记 $n 条（gix3 capability list $key 查看）"
}
cmd_project() {
  NODE="$(resolve_node)"; [[ -d "$APP_DIR" ]] || die "先 install"
  case "${1:-}" in
    add) ;;
    # 归档 / 恢复 / 全部列出直接转给运维入口（ops archive / unarchive / projects）
    archive|unarchive|projects) ops "$@"; return ;;
    *) ops project "$@"; return ;;
  esac
  shift
  local key="${1:-}" gl="${2:-}" repo="${3:-}" branch="" capdir="" forge=""
  [[ -n "$key" && -n "$gl" && -n "$repo" && "$repo" != --* ]] || die "用法：$0 project add <key> <路径> <本机仓库> [--branch <默认分支>] [--cap-dir <目录>] [--forge gitlab|local|github]"
  shift 3
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --branch) branch="${2:-}"; shift 2 ;;
      --cap-dir) capdir="${2:-}"; shift 2 ;;
      --forge) forge="${2:-}"; [[ "$forge" == gitlab || "$forge" == local || "$forge" == github ]] || die "--forge 只能是 gitlab、local 或 github"; shift 2 ;;
      *) die "不认识的参数：$1" ;;
    esac
  done
  [[ -d "$repo" ]] || say "  提醒：本机仓库 $repo 不存在（在途对账 / 本机 blame 用不上）"
  local extra=()
  [[ -z "$branch" ]] || extra+=(--branch "$branch")
  [[ -z "$forge" ]] || extra+=(--forge "$forge")
  ops project "$key" "$gl" --repo "$repo" ${extra[@]+"${extra[@]}"}
  [[ -z "$capdir" ]] || register_caps "$key" "$capdir"
}

cmd_logs() {
  local files=("$HOME_DIR/logs/server.log" "$HOME_DIR/logs/server.stderr.log")
  if [[ "${1:-}" == "-f" ]]; then tail -n 50 -F "${files[@]}"; else tail -n 50 "${files[@]}" 2>/dev/null || true; fi
}

case "${1:-}" in
  install) cmd_install ;;
  uninstall) cmd_uninstall ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  logs) shift; cmd_logs "$@" ;;
  project) shift; cmd_project "$@" ;;
  hooks)
    NODE="$(resolve_node)"
    case "${2:-}" in install) hooks_install ;; uninstall) hooks_uninstall ;; *) die "用法：$0 hooks install|uninstall" ;; esac ;;
  codex)
    NODE="$(resolve_node)"
    case "${2:-}" in install) codex_mcp_setup ;; uninstall) codex_mcp_remove ;; *) die "用法：$0 codex install|uninstall" ;; esac ;;
  skills)
    case "${2:-}" in install) install_skills ;; check) check_skills ;; *) die "用法：$0 skills install|check" ;; esac ;;
  *) sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
