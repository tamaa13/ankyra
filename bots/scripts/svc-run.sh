#!/usr/bin/env bash
# Restart loop for one devnet service (run by scripts/svc.sh inside tmux; any POSIX host works).
#   scripts/svc-run.sh keeper|mm|vol|health
# Output goes to $SVC_LOG_DIR/<svc>.log (rotated by scripts/rotlog.ts). A crash restarts the
# service after a backoff: 5 s, doubling to 5 min; reset once it has run for 5 min. The loop ends
# when $SVC_LOG_DIR/<svc>.stop exists (scripts/svc.sh stop).
set -u -o pipefail
svc=${1:?usage: svc-run.sh keeper|mm|vol|health|watchdog}
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"

# Config: committed defaults, then an optional private override (never commit secrets here).
set -a
. "$here/scripts/svc.env"
override=${ANKYRA_SVC_ENV:-$HOME/.config/ankyra/bots/svc.env}
[ -f "$override" ] && . "$override"
set +a

logs=${SVC_LOG_DIR:-$here/logs}
mkdir -p "$logs"
export SVC_NAME=$svc SVC_STATE_DIR=$logs

case $svc in
  pusher) cmd=(env ANKYRA_RPC_RPS="${PUSHER_RPC_RPS:-1}" SEND_TPS="${PUSHER_SEND_TPS:-0.2}" node src/pusher/main.ts) ;;
  keeper) cmd=(env ANKYRA_RPC_RPS="${KEEPER_RPC_RPS:-3}" SEND_TPS="$KEEPER_SEND_TPS" KEEPER_TICK_MS="$KEEPER_TICK_MS" node src/keeper/main.ts) ;;
  mm) cmd=(env ANKYRA_RPC_RPS="${MM_RPC_RPS:-4}" SEND_TPS="$MM_SEND_TPS" READ_FALLBACK_PER_MIN="${MM_READ_FALLBACK_PER_MIN:-8}" MM_SCOPE="$MM_SCOPE" MM_TICK_MS="$MM_TICK_MS" MM_MIN_REQUOTE_OUTCOME_SEC="$MM_MIN_REQUOTE_OUTCOME_SEC" MM_MIN_REQUOTE_PERP_SEC="$MM_MIN_REQUOTE_PERP_SEC" node src/mm/main.ts) ;;
  vol) cmd=(env ANKYRA_RPC_RPS="${VOL_RPC_RPS:-0.5}" SEND_TPS="$VOL_SEND_TPS" node src/vol/main.ts) ;;
  relay) cmd=(bash scripts/inbox-relay.sh) ;; # this Mac only, while the services run on the VPS
  watchdog) cmd=(env ANKYRA_RPC_RPS="${WATCHDOG_RPC_RPS:-1}" NO_READ_FALLBACK=1 node src/watchdog/main.ts) ;; # monitoring: no Helius fallback
  *) echo "unknown service $svc" >&2; exit 2 ;;
esac

# Under systemd (SVC_EXEC=1, deploy/vps-install.sh): run the service itself; systemd restarts it and appends its output
# to logs/<svc>.log (StandardOutput=append:), logrotate rotates that file: no supervisor loop, no log-rotation process.
if [ "${SVC_EXEC:-0}" = 1 ]; then exec "${cmd[@]}"; fi

note() { printf '{"ts":"%s","svc":"supervisor","level":"%s","msg":"%s","service":"%s"%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$svc" "${3:-}" | node scripts/rotlog.ts "$logs/$svc.log"; }

rm -f "$logs/$svc.stop"
backoff=5
restarts=0
while :; do
  echo "$restarts" > "$logs/$svc.restarts"
  note info "starting" ",\"restarts\":$restarts"
  started=$(date +%s)
  "${cmd[@]}" 2>&1 | node scripts/rotlog.ts "$logs/$svc.log" "${SVC_LOG_MAX_MB:-20}" "${SVC_LOG_KEEP:-5}"
  code=${PIPESTATUS[0]}
  ran=$(( $(date +%s) - started ))
  if [ -f "$logs/$svc.stop" ]; then
    note info "stopped" ",\"exit\":$code"
    exit 0
  fi
  [ "$ran" -ge 300 ] && backoff=5
  note error "exited, restarting" ",\"exit\":$code,\"ranSec\":$ran,\"backoffSec\":$backoff"
  restarts=$((restarts + 1))
  sleep "$backoff"
  backoff=$(( backoff * 2 > 300 ? 300 : backoff * 2 ))
done
