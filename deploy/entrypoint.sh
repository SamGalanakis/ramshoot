#!/bin/sh
set -eu

if [ -n "${FLY_MACHINE_ID:-}${FLY_APP_NAME:-}" ]; then
    udp_bind=$(getent ahostsv4 fly-global-services | awk 'NR == 1 {print $1}')
    if [ -z "$udp_bind" ]; then
        echo "ramshoot-server: Fly UDP address fly-global-services did not resolve" >&2
        exit 1
    fi
else
    udp_bind=0.0.0.0
fi

exec /usr/local/bin/ramshoot-server \
    --bind "$udp_bind:27015" --udp-buffer-bytes 212992 --http-bind 0.0.0.0:8080 \
    --tick-hz 120 --bots 64 --shards 8 --idle-shutdown-secs 600 \
    --region "${FLY_REGION:-fra}" --public-endpoint ramshoot.hirsel.ai:27015
