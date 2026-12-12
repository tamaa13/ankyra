#!/usr/bin/env bash
# Long Tail devnet services (pusher, keeper, mm, vol, watchdog) under a dedicated tmux session, each in
# a restart loop (scripts/svc-run.sh), so they keep running when the shell or agent that started
# them goes away. Works on macOS and Linux (needs bash, tmux, node).
#
#   scripts/svc.sh start [svc|all]      start one service, or every service not already running
#   scripts/svc.sh stop <svc|all>       stop ONE service (its window only), or with 'all' the whole session
#   scripts/svc.sh restart <svc|all>    restart one service, or with 'all' every service
#   SVC_DRY_RUN=1 scripts/svc.sh ...    print the tmux changes it would make, change nothing
# stop/restart need a service name or the explicit word 'all', so a mistyped or missing name never
# closes the whole session.
#   scripts/svc.sh status           per service: up/down, uptime, restarts, last tx and its age; keeper SOL
#   scripts/svc.sh logs <svc>       follow one service's log
#   scripts/svc.sh attach           attach to the tmux session (detach: Ctrl-b d)
#
# Only the session named exactly "ankyra-svc" is ever touched.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
SESSION=ankyra-svc
T="=$SESSION" # exact-match target (no prefix matching onto other sessions)
SERVICES=(pusher keeper mm vol watchdog) # pusher first: the program refuses a stale oracle
logs=${SVC_LOG_DIR:-$here/logs}
KNOWN=("${SERVICES[@]}" relay) # relay: this Mac's side once the services run on the VPS (alerts to PM_INBOX, logs mirror)
# If the services run on a server: with this marker, this machine refuses to start them (no double-running)
# unless SVC_FALLBACK=1 (server down: stop its systemd unit first).
VPS_MARKER=${SVC_VPS_MARKER:-$HOME/.config/ankyra/bots/RUNS_ON_VPS}
TMUX_BIN=${SVC_TMUX:-tmux} # tests point this at a fake tmux that records calls
command -v "$TMUX_BIN" >/dev/null || { echo "tmux not found" >&2; exit 1; }
command -v node >/dev/null || { echo "node not found" >&2; exit 1; }

# Read-only tmux queries run for real; every change goes through mut (printed, not run, in dry-run).
has_session() { "$TMUX_BIN" has-session -t "$T" 2>/dev/null; }
has_window() { "$TMUX_BIN" list-windows -t "$T" -F '#{window_name}' 2>/dev/null | grep -qx "$1"; }
mut() { if [ "${SVC_DRY_RUN:-0}" = 1 ]; then echo "DRY: tmux $*"; else "$TMUX_BIN" "$@"; fi; }
touch_stop() { if [ "${SVC_DRY_RUN:-0}" = 1 ]; then echo "DRY: touch $logs/$1.stop"; else mkdir -p "$logs"; touch "$logs/$1.stop"; fi; }
known() { local x; for x in "${KNOWN[@]}"; do [ "$x" = "$1" ] && return 0; done; echo "unknown service '$1' (known: ${KNOWN[*]})" >&2; exit 2; }
need_target() { [ -n "${1:-}" ] || { echo "usage: $0 $2 <svc|all>: name one service, or 'all' for every service (refusing to guess)" >&2; exit 2; }; [ "$1" = all ] || known "$1"; }

start_one() {
  local svc=$1
  if [ -f "$VPS_MARKER" ] && [ "${SVC_FALLBACK:-0}" != 1 ] && [ "$svc" != relay ]; then
    echo "$svc: not started here: the services run on the VPS (systemd ankyra-$svc). Fallback only if the VPS is down: stop that unit, then SVC_FALLBACK=1 $0 start $svc" >&2
    return 0
  fi
  if has_session && has_window "$svc"; then echo "$svc: already running"; return; fi
  [ "${SVC_DRY_RUN:-0}" = 1 ] || rm -f "$logs/$svc.stop"
  if has_session; then
    mut new-window -d -t "$T" -n "$svc" -c "$here" -e "PATH=$PATH" "scripts/svc-run.sh $svc"
  else
    mut new-session -d -s "$SESSION" -n "$svc" -c "$here" -e "PATH=$PATH" "scripts/svc-run.sh $svc"
  fi
  echo "$svc: started"
}

stop_all() {
  has_session || { echo "not running"; return; }
  for s in "${KNOWN[@]}"; do touch_stop "$s"; done
  # SIGINT lets each service shut down cleanly (the MM cancels its quotes); the loops then exit.
  for s in "${KNOWN[@]}"; do has_window "$s" && mut send-keys -t "$T:$s" C-c; done
  [ "${SVC_DRY_RUN:-0}" = 1 ] && { mut kill-session -t "$T"; return; }
  for _ in $(seq 1 ${SVC_STOP_TIMEOUT_SEC:-45}); do
    has_session || { echo "stopped all"; return; }
    sleep 1
  done
  mut kill-session -t "$T" && echo "stopped all (session closed after ${SVC_STOP_TIMEOUT_SEC:-45} s; any quotes left resting are replaced on the next start)"
}

# One service only: its own window, never the session.
stop_one() {
  local svc=$1
  if ! has_session || ! has_window "$svc"; then echo "$svc: not running"; return; fi
  touch_stop "$svc"
  mut send-keys -t "$T:$svc" C-c
  if [ "${SVC_DRY_RUN:-0}" != 1 ]; then
    for _ in $(seq 1 ${SVC_STOP_TIMEOUT_SEC:-45}); do has_window "$svc" || break; sleep 1; done
  fi
  if has_window "$svc"; then mut kill-window -t "$T:$svc"; fi
  if [ "${SVC_DRY_RUN:-0}" = 1 ]; then echo "$svc: would stop (dry run)"; else echo "$svc: stopped"; fi
}

restart_one() {
  stop_one "$1" >/dev/null
  start_one "$1"
}

case ${1:-status} in
  start)
    mkdir -p "$logs"
    if [ -n "${2:-}" ] && [ "$2" != all ]; then known "$2"; start_one "$2"; else for s in "${SERVICES[@]}"; do start_one "$s"; done; fi
    echo "session: tmux attach -t $SESSION    logs: $logs/<svc>.log    status: scripts/svc.sh status"
    ;;
  stop)
    need_target "${2:-}" stop
    if [ "$2" = all ]; then stop_all; else stop_one "$2"; fi
    ;;
  restart)
    need_target "${2:-}" restart
    if [ "$2" = all ]; then for s in "${SERVICES[@]}"; do restart_one "$s"; done; else restart_one "$2"; fi
    ;;
  status)
    windows=$("$TMUX_BIN" list-windows -t "$T" -F '#{window_name}' 2>/dev/null | tr '\n' ' ')
    SVC_WINDOWS="$windows" SVC_LOG_DIR="$logs" node "$here/scripts/svc-status.ts"
    ;;
  logs) tail -n 50 -F "$logs/${2:?usage: svc.sh logs <svc>}.log" ;;
  attach) exec tmux attach -t "$T" ;;
  *) echo "usage: $0 start [svc|all] | stop <svc|all> | restart <svc|all> | status | logs <svc> | attach" >&2; exit 2 ;;
esac
