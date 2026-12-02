#!/usr/bin/env bash
set +x
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: $0 NAME IPV4 IPV6" >&2
    exit 2
fi
name=$1
ipv4=$2
ipv6=$3
if ! source "$HOME/.config/hirsel/cloudflare.env" >/dev/null 2>&1; then
    echo "Could not load Cloudflare credentials" >&2
    exit 1
fi
: "${CLOUDFLARE_ZONE_ID:?Missing Cloudflare zone ID}"
: "${CLOUDFLARE_API_TOKEN:?Missing Cloudflare API token}"
records_url="https://api.cloudflare.com/client/v4/zones/$CLOUDFLARE_ZONE_ID/dns_records"

cloudflare() {
    local url=$1
    shift
    printf 'url = "%s"\nheader = "Authorization: Bearer %s"\n' "$url" "$CLOUDFLARE_API_TOKEN" |
        curl --disable --config - --fail --silent --connect-timeout 10 --max-time 30 "$@" 2>/dev/null
}

upsert() {
    local type=$1 content=$2 existing id body response
    if ! existing=$(cloudflare "$records_url" --get --data-urlencode "type=$type" \
            --data-urlencode "name=$name") ||
        ! id=$(jq -er '
            if .success != true then error("lookup failed")
            elif .result_info.total_count > 1 then error("multiple matching records")
            else .result[0].id // "" end
        ' <<<"$existing" 2>/dev/null); then
        echo "Could not identify a unique Cloudflare $type record for $name" >&2
        return 1
    fi

    body=$(jq -cn --arg type "$type" --arg name "$name" --arg content "$content" \
        '{type: $type, name: $name, content: $content, ttl: 120, proxied: false}')
    local method=POST url=$records_url
    if [[ -n $id ]]; then
        method=PUT
        url="$records_url/$id"
    fi
    if ! response=$(cloudflare "$url" --request "$method" \
            --header 'Content-Type: application/json' --data "$body") ||
        ! jq -e '.success == true' <<<"$response" >/dev/null 2>&1; then
        echo "Cloudflare could not update the $type record for $name" >&2
        return 1
    fi
    printf 'Cloudflare DNS-only %s %s -> %s\n' "$type" "$name" "$content"
}

upsert A "$ipv4"
upsert AAAA "$ipv6"
