"""Run the release build of the 254-socket law and enforce the tick budget."""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile


DEFINITION = "ramshoot.ai/server@0/server/law_3_254_bot_loopback_udp_soak"
TICK_BUDGET_NS = 8_330_000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hirsel", required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="ramshoot-soak-") as directory:
        subprocess.run(
            [
                args.hirsel.resolve(), "test", "server", "--release", "--rerun",
                "--exact", DEFINITION, "--test-outputs", directory, "-j", "2",
            ],
            cwd=root,
            check=True,
        )
        output = (Path(directory) / (DEFINITION + ".stdout")).read_text()
    print(output, end="")
    total = re.search(
        r"^SOAK_254_TIMING_NS total p50=[0-9]+ p95=[0-9]+ p99=([0-9]+) max=[0-9]+$",
        output,
        re.MULTILINE,
    )
    if total is None:
        raise SystemExit("Missing live server timing")
    p99 = int(total[1])
    if p99 >= TICK_BUDGET_NS:
        raise SystemExit(f"120 Hz FAIL: p99 {p99 / 1e6:.3f} ms exceeds the strict 8.33 ms budget")
    print(f"120 Hz PASS: p99 {p99 / 1e6:.3f} ms < 8.33 ms")


if __name__ == "__main__":
    main()
