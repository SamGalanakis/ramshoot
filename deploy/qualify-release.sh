#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
HIRSEL=$(command -v -- "${HIRSEL:-hirsel}")

run_laws() {
    local route=$1
    shift
    # Hirsel gap: --workspace refuses --json, so consume native verdicts from stdout.
    "$HIRSEL" test "$@" --release --locked --rerun -j 2 --test-timeout 300 |
        awk -v route="$route" '
            { print; fflush() }
            /^pass executed / { executed++; member_executed++ }
            /^test result:/ {
                if ($0 !~ /^test result: [1-9][0-9]* passed, 0 failed, 0 timed out, 0 cached, 0 not run$/)
                    invalid = 1
                if ($3 != member_executed)
                    invalid = 1
                member_executed = 0
                summaries++
            }
            END {
                if (!executed || !summaries || invalid || member_executed) {
                    printf "%s qualification requires fresh passing test verdicts\n", route > "/dev/stderr"
                    exit 1
                }
                printf "%s qualification: %d fresh passing cases\n", route, executed
            }
        '
}

release_sha=$(git rev-parse HEAD)
printf 'Qualifying release source %s\n' "$release_sha"
status=0
run_laws workspace --workspace --fixture assets=assets \
    --grant Foreign=hirsel.ai/gfx@1/gfx/Gfx \
    --grant Foreign=hirsel.ai/miniaudio@1/miniaudio/Audio \
    --grant Foreign=hirsel.ai/opus_dnn@1/opus_dnn/Opus || status=1
run_laws loopback server --exact ramshoot.ai/server@0/server/law_3_254_bot_loopback_udp_soak ||
    status=1
exit "$status"
