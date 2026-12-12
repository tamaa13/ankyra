#!/usr/bin/env bash
# Server setup for the bots under systemd, run as root (sudo bash deploy/vps-install.sh <step>). It only creates
# files named for this project and never touches other units, users or their files.
#   user <ssh-pubkey>   create the 'ankyra' user (no sudo) with that key in authorized_keys
#   swap                2 GB /swapfile (600), on at boot, vm.swappiness=10 (skipped if any swap is on)
#   units               ankyra.slice (MemoryHigh 550M, MemoryMax 600M for all bots together) and
#                       ankyra-{pusher,keeper,vol,mm,watchdog}.service: per-unit MemoryMax, Node heap cap,
#                       OOMScoreAdjust 900 (pusher 500) so under memory pressure these die before anything else,
#                       output appended to logs/<svc>.log (logrotate: 20 MB x 5). Units are written, not started.
set -euo pipefail
U=${ANKYRA_USER:-ankyra}
step=${1:?usage: vps-install.sh user <pubkey> | swap | units}
case $step in
  user)
    key=${2:?ssh public key}
    id "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash "$U"
    h=$(getent passwd "$U" | cut -d: -f6)
    install -d -m 700 -o "$U" -g "$U" "$h/.ssh" "$h/.config" "$h/.config/ankyra" "$h/.config/ankyra/bots"
    printf '%s\n' "$key" > "$h/.ssh/authorized_keys"
    chown "$U:$U" "$h/.ssh/authorized_keys"; chmod 600 "$h/.ssh/authorized_keys"; chmod 750 "$h"
    echo "user $U ready ($h)"
    ;;
  swap)
    if [ -n "$(swapon --noheadings)" ]; then echo "swap already on: $(swapon --noheadings | tr -s ' ')"; exit 0; fi
    [ -e /swapfile ] && { echo "/swapfile exists but is not on: not touching it" >&2; exit 1; }
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo 'vm.swappiness=10' > /etc/sysctl.d/90-ankyra-swap.conf && sysctl -q -p /etc/sysctl.d/90-ankyra-swap.conf
    swapon --show; echo "swappiness $(cat /proc/sys/vm/swappiness)"
    ;;
  units)
    h=$(getent passwd "$U" | cut -d: -f6)
    dir=${ANKYRA_DIR:-$h/ankyra/bots}
    install -d -m 750 -o "$U" -g "$U" "$dir/logs"
    cat > /etc/systemd/system/ankyra.slice <<SLICE
[Unit]
Description=Ankyra bots (memory-capped together)

[Slice]
MemoryHigh=550M
MemoryMax=600M
SLICE
    unit() { # svc memMaxMB heapMB oomScoreAdjust after
      cat > "/etc/systemd/system/ankyra-$1.service" <<UNIT
[Unit]
Description=Ankyra $1
After=network-online.target${5:+ ankyra-$5.service}
Wants=network-online.target

[Service]
Type=simple
User=$U
WorkingDirectory=$dir
Slice=ankyra.slice
Environment=PATH=/usr/local/bin:/usr/bin:/bin
Environment=SVC_EXEC=1
Environment=SVC_NAME=$1
Environment=NODE_OPTIONS=--max-old-space-size=$3
Environment=COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ExecStart=/bin/bash scripts/svc-run.sh $1
StandardOutput=append:$dir/logs/$1.log
StandardError=append:$dir/logs/$1.log
Restart=always
RestartSec=5
KillSignal=SIGINT
TimeoutStopSec=60
MemoryHigh=$(( $2 * 85 / 100 ))M
MemoryMax=$2M
OOMScoreAdjust=$4

[Install]
WantedBy=multi-user.target
UNIT
    }
    unit pusher 150 96 500 ""
    unit keeper 220 144 900 pusher
    unit vol 120 80 900 keeper
    unit mm 240 160 900 vol
    unit watchdog 150 96 900 mm
    cat > /etc/logrotate.d/ankyra <<ROT
$dir/logs/*.log {
  size 20M
  rotate 5
  copytruncate
  missingok
  notifempty
  su $U $U
}
ROT
    systemctl daemon-reload
    systemctl list-unit-files 'ankyra*' --no-legend
    ;;
  *) echo "unknown step $step" >&2; exit 2 ;;
esac
