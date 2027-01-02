"""Run once per fresh build. Retry only empty traces, preserving logs."""
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import os
import re
import subprocess
import sys

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE.")
measure = Path(__file__).resolve().parents[1] / "measure.py"
base = Path(sys.argv[1]).resolve()
sides, runs = {"control": (["c"], "123456"), "both": (["c", "ts"], "123")}[
    sys.argv[2]]


def observe(args):
    build, program, gc, side, run = args
    name = "cc" if build != "clang" and side == "c" else side
    exe = base / build / f"{name}-{program}"
    raw = f"{exe}-{gc}-{run}"
    prefix = base / build / f"{side}-{program}-{gc}-{run}"
    extensions = ["rows", "out", "watch"]
    env = os.environ.copy()
    if build != "clang":
        env["OSEO_STUBS"] = str(exe) + ".stubs"
        extensions.extend(["watch.paths", "watch.heap"])
    for attempt in range(1, 12):
        for ext in extensions:
            for stem in (raw, prefix):
                assert not Path(f"{stem}.{ext}").exists(), stem
        result = subprocess.run([sys.executable, measure, exe, gc, run],
                                env=env, capture_output=True, text=True)
        if not result.returncode:
            for ext in extensions:
                Path(f"{raw}.{ext}").rename(f"{prefix}.{ext}")
            print("complete", prefix, flush=True)
            return
        print("stopped", prefix, attempt, result.stdout, result.stderr,
              flush=True)
        # measure.py reports the precise child status via CalledProcessError.
        assert re.search(r"returned non-zero exit status 11[34]\.$",
                         result.stderr.rstrip()), raw
        assert Path(raw + ".rows").stat().st_size == 0, raw
        for ext in extensions:
            f = Path(raw + "." + ext)
            if f.exists():
                f.rename(f"{raw}.{ext}.error{attempt}")
    raise RuntimeError(raw)


with ThreadPoolExecutor(4) as pool:
    for gc, build, program in product(("ordinary", "forced"),
                                      ("optimized", "checked", "clang"),
                                      ("mixed", "math")):
        print("start", build, program, gc, flush=True)
        list(pool.map(observe, [(build, program, gc, side, run)
                               for run in runs for side in sides]))
