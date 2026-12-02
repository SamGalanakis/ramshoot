"""Run the release build of the 254-socket law and enforce the tick budget."""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile


DEFINITION = "ramshoot.ai/server@0/server/law_3_254_bot_loopback_udp_soak"
TICK_BUDGET_NS = 8_330_000
BASELINE_P50_NS = 6_465_000
BASELINE_MAX_NS = 7_460_000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hirsel", required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="ramshoot-soak-") as directory:
        subprocess.run(
            [
                args.hirsel.resolve(), "test", "server", "--release", "--locked", "--rerun",
                "--exact", DEFINITION, "--test-outputs", directory, "-j", "2",
                "--test-timeout", "300",
            ],
            cwd=root,
            check=True,
        )
        output = (Path(directory) / (DEFINITION + ".stdout")).read_text()
    print(output, end="")
    summary = re.search(
        r"^SOAK_254_UDP: sockets=254 hz=120 shards=8 ticks=(\d+) uplink=(\d+) downlink=(\d+)"
        r" drops=0 max_bytes=(\d+) bound0_refusals=0$",
        output,
        re.MULTILINE,
    )
    if summary is None:
        raise SystemExit("Missing sustained 254-socket soak summary")
    ticks, uplink, downlink, maximum_bytes = map(int, summary.groups())
    if not (60 <= ticks <= 120 and uplink == downlink == 254 * ticks and 0 < maximum_bytes <= 1200):
        raise SystemExit("Soak summary violates the duration, delivery or datagram bound")
    total = re.search(
        r"^SOAK_254_TIMING_NS total p50=(\d+) p95=\d+ p99=(\d+) max=(\d+)$",
        output,
        re.MULTILINE,
    )
    if total is None:
        raise SystemExit("Missing live server timing")
    p50, p99, maximum = map(int, total.groups())
    if p99 >= TICK_BUDGET_NS:
        raise SystemExit(f"120 Hz FAIL: p99 {p99 / 1e6:.3f} ms exceeds the strict 8.33 ms budget")
    if p50 >= BASELINE_P50_NS or maximum >= BASELINE_MAX_NS:
        raise SystemExit(
            f"120 Hz FAIL: p50/max {p50 / 1e6:.3f}/{maximum / 1e6:.3f} ms "
            "must improve on 6.465/7.460 ms"
        )
    print(f"120 Hz PASS: p50/p99/max {p50 / 1e6:.3f}/{p99 / 1e6:.3f}/{maximum / 1e6:.3f} ms")


if __name__ == "__main__":
    main()
