#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
HIRSEL=$(command -v -- "${HIRSEL:-hirsel}")

run_laws() {
    local route=$1
    shift
    local report result=0
    report=$("$HIRSEL" test "$@" --release --locked --rerun -j 2 --test-timeout 300 --json) || result=$?
    if (( result != 0 )) || ! jq -er --arg route "$route" '
        def fresh:
            .passed == true and (.tests | length) > 0 and
            .summary == {passed: (.tests | length), failed: 0, timed_out: 0, cached: 0, not_run: 0} and
            all(.tests[]; .passed == true and .source == "executed");
        (.passed == true) as $passed |
        (if $route == "workspace" then
            [.members[] | select(.status != "skipped" or .reason != "no_test_suite")]
        else [.]
        end) as $runs |
        select($passed and ($runs | length) > 0 and all($runs[]; fresh)) |
        "\($route) qualification: \([$runs[].summary.passed] | add) fresh passing cases"
    ' <<< "$report"; then
        printf '%s\n' "$report" >&2
        printf '%s qualification requires fresh passing test verdicts\n' "$route" >&2
        return 1
    fi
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
