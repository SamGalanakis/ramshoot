#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
HIRSEL=${HIRSEL:-/workspace/code/ramshoot-toolchain/CURRENT/hirsel}
app=hirsel-ramshoot
org=personal
domain=ramshoot.hirsel.ai

mkdir -p target/fly
if [[ -n ${RAMSHOOT_SERVER_BINARY:-} ]]; then
    install -m755 -- "$RAMSHOOT_SERVER_BINARY" target/fly/ramshoot-server
else
    "$HIRSEL" build server_app --locked --release --target x86_64-unknown-linux-gnu -o target/fly/ramshoot-server
fi

apps=$(fly apps list --org "$org" --json)
if ! jq -e --arg app "$app" 'any(.[]; .Name == $app)' <<<"$apps" >/dev/null; then
    fly apps create "$app" --org "$org" --yes
fi

ips=$(fly ips list -a "$app" --json)
if ! jq -e 'any(.[]; .Type == "v4" and .Region == "global")' <<<"$ips" >/dev/null; then
    fly ips allocate-v4 --yes -a "$app"
fi
if ! jq -e 'any(.[]; .Type == "v6" and .Region == "global")' <<<"$ips" >/dev/null; then
    fly ips allocate-v6 -a "$app"
fi
ips=$(fly ips list -a "$app" --json)
get_ip() {
    jq -er --arg type "$1" '
        [.[] | select(.Type == $type and .Region == "global") | .Address]
        | if length == 1 then .[0] else error("Expected one public " + $type + " address") end
    ' <<<"$ips"
}
ipv4=$(get_ip v4)
ipv6=$(get_ip v6)

fly deploy --config fly.toml --regions ams --remote-only --ha=false --yes \
    --env "RAMSHOOT_UDP_IPV4=$ipv4"

certs=$(fly certs list -a "$app" --json)
if ! jq -e --arg domain "$domain" 'any(.[]; .hostname == $domain)' <<<"$certs" >/dev/null; then
    fly certs add "$domain" -a "$app"
fi
deploy/cloudflare-dns.sh "$domain" "$ipv4" "$ipv6"
