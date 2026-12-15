#!/usr/bin/env bash
# Print a service's log lines written since its latest "<svc> up" line, so a restart is verified on what the new
# process logged, never on older lines. With --after <UTC ISO time> (taken just before the restart) it fails while
# the latest "up" line is older than that: the service has not started again yet.
#   t=$(date -u +%Y-%m-%dT%H:%M:%SZ); <restart mm>; scripts/logs-since-up.sh mm --after "$t" | grep '"msg":"tick"'
# Exit 2: no log or no "up" line; exit 3: no "up" line since --after. SVC_LOG_DIR overrides the log folder.
set -euo pipefail
svc=${1:?usage: logs-since-up.sh <svc> [--after <UTC ISO time>]}
after=""
if [ "${2:-}" = --after ]; then after=${3:?--after needs a UTC ISO time}; fi
here=$(cd "$(dirname "$0")/.." && pwd)
log=${SVC_LOG_DIR:-$here/logs}/$svc.log
[ -f "$log" ] || { echo "no log at $log" >&2; exit 2; }
# -a: an unclean shutdown can leave NUL bytes in a log; grep would then call it binary and stop matching there
n=$(grep -an "\"msg\":\"$svc up\"" "$log" | tail -1 | cut -d: -f1 || true)
[ -n "$n" ] || { echo "no '$svc up' line in $log" >&2; exit 2; }
ts=$(sed -n "${n}p" "$log" | grep -aoE '"ts":"[0-9T:.Z-]+"' | head -1 | cut -d'"' -f4)
if [ -n "$after" ] && [[ "${ts:0:19}" < "${after:0:19}" ]]; then
  echo "no '$svc up' since $after (latest: $ts)" >&2
  exit 3
fi
tail -n +"$n" "$log"
