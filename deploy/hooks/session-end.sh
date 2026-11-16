#!/usr/bin/env bash
# gix3：Claude Code SessionEnd 钩子（可选）——会话结束时，本会话还有在途轮次没汇报就提醒人。
# 只提醒，不替智能体汇报（汇报只能由智能体按 gix-report 做；没汇报的轮次下一轮接手资料会标「上一轮异常结束」）。
#
# 输入：stdin 是 Claude Code 的 hook JSON（session_id、cwd、reason…）。
# 做什么：按 session_id 调 task_list { mine: true, sessionId }，挑出「在途轮次的领取人 = agent:<session_id>」的任务，
#   写 $GIX3_HOME/logs/session-end.log，打到 stderr，并发一条 macOS 通知。
# 任何失败都不挡会话结束：永远 exit 0，网络超时 3 秒。依赖 bash、curl、jq。
#
# 装法（手动，装机脚本不改 settings.json）：在 ~/.claude/settings.json 的 hooks 里加
#   "SessionEnd": [{ "hooks": [{ "type": "command", "command": "bash <gix3 仓库>/deploy/hooks/session-end.sh" }] }]
# 配置（环境变量）：GIX3_HOME（默认 ~/.gix3，读 token 与 config.yaml 的 port）、GIX3_URL（覆盖服务地址）、
#   GIX3_HOOK_PROJECTS（逗号分隔的项目 key；登记了多个项目时必填）、GIX3_HOOK_NOTIFY=0 不发通知、GIX3_HOOK_DRY_RUN=1 只打印。

GIX3_HOME="${GIX3_HOME:-$HOME/.gix3}"
LOG="$GIX3_HOME/logs/session-end.log"
log() { mkdir -p "$(dirname "$LOG")" 2>/dev/null && printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG" 2>/dev/null; return 0; }

main() {
  command -v jq >/dev/null 2>&1 || { log "跳过：没有 jq"; return 0; }
  local input sid token port url projects p body resp hits=""
  input="$(cat)"
  sid="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
  [ -n "$sid" ] || { log "跳过：没有 session_id"; return 0; }
  token="$(tr -d ' \n\r\t' <"$GIX3_HOME/token" 2>/dev/null)"
  [ -n "$token" ] || { log "跳过：没有令牌 $GIX3_HOME/token"; return 0; }
  port="$(awk '/^port:/{print $2; exit}' "$GIX3_HOME/config.yaml" 2>/dev/null)"
  url="${GIX3_URL:-http://127.0.0.1:${port:-7331}}"
  projects="${GIX3_HOOK_PROJECTS:-}"
  [ -n "$projects" ] || projects="-"
  for p in ${projects//,/ }; do
    if [ "$p" = "-" ]; then body="$(jq -nc --arg s "$sid" '{mine: true, sessionId: $s}')"
    else body="$(jq -nc --arg s "$sid" --arg p "$p" '{project: $p, mine: true, sessionId: $s}')"; fi
    resp="$(curl -sS --noproxy '127.0.0.1,localhost' --connect-timeout 1 --max-time 3 \
      -H "Authorization: Bearer $token" -H "x-gix3-actor: agent:$sid" -H 'content-type: application/json' \
      --data "$body" "$url/api/tools/task_list" 2>&1)" || { log "查询失败 session=$sid：$resp"; continue; }
    if [ "$(printf '%s' "$resp" | jq -r '.ok' 2>/dev/null)" != "true" ]; then
      log "查询失败 session=$sid project=$p：$(printf '%s' "$resp" | jq -r '.message + " / " + .hint' 2>/dev/null)"; continue
    fi
    hits="$hits$(printf '%s' "$resp" | jq -r --arg a "agent:$sid" \
      '.data.tasks[] | select(.active_round != null and .active_round.actor == $a) | "\(.code) 第 \(.active_round.n) 轮（\(.title)），\(.active_round.expires_at) 到期\n"')"
  done
  [ -n "$hits" ] || { log "session=$sid 没有在途轮次"; return 0; }
  local msg
  msg="GIX：本会话还有没汇报的轮次——$(printf '%s' "$hits" | tr '\n' ';' | sed 's/;$//')。回到会话让智能体按 gix-report 汇报，或「领取 GIX 任务 X」接着做。"
  log "session=$sid $msg"
  if [ "${GIX3_HOOK_DRY_RUN:-}" = "1" ]; then printf '%s\n' "$msg"; return 0; fi
  printf '%s\n' "$msg" >&2
  if [ "${GIX3_HOOK_NOTIFY:-1}" = "1" ] && command -v osascript >/dev/null 2>&1; then
    osascript -e "display notification \"$(printf '%s' "$msg" | sed 's/"/\\"/g' | cut -c1-200)\" with title \"GIX 轮次未汇报\"" >/dev/null 2>&1 || true
  fi
  return 0
}

main "$@" || true
exit 0
