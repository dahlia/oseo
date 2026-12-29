"""Compare the unit's cost with the C control and print a verdict.

    mise exec -- python3 docs/evidence/scalar-math/adoption/time.py RESULTS

RESULTS is a new JSON file. The host has to be idle. README.md has the full
instructions, and PROTOCOL.md froze the limits and the rules applied here.

    time.py --judge RESULTS    judge a saved file again
    time.py --self-test        check the judge on made-up series
    time.py --rehearse         run every step once and discard all timings

Exit status: 0 pass, 1 fail, 2 unresolved, 3 not run, 4 error.
"""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import resource
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

# A bytecode cache next to the runner would make the checkout dirty.
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
RUNNER = ROOT / "docs/evidence/uri-encode-c-baseline/measure.py"
RUNNER_SHA256 = (
    "d79707ca7ca3786bbbd99b37d8ebc7fb2d8753b9ac5e2e7b0a1a0000e3419e01")
ITERATIONS = {
    "primitive": 1_000_001,
    "coercion": 1_000_001,
    "error": 500_001,
    "mixed": 100_001,
}
# Limits on candidate/C, and on median absolute deviation/median.
CALL_LIMIT, COLD_LIMIT, WARM_LIMIT, SIZE_LIMIT = 1.10, 1.15, 1.10, 1.01
CALL_NOISE, BUILD_NOISE = 0.05, 0.10
# Logical CPUs that other processes may use on average.
FOREIGN_CPUS = 0.5
IDLE_SECONDS, IDLE_DEADLINE = 10, 600
PASS, FAIL, UNRESOLVED, NOT_RUN, ERROR = range(5)


def busy_seconds():
    """CPU time that every process on the host has used since boot."""
    fields = Path("/proc/stat").read_text().splitlines()[0].split()[1:]
    user, nice, system, _, _, irq, softirq, steal = map(int, fields[:8])
    ticks = user + nice + system + irq + softirq + steal
    return ticks / os.sysconf("SC_CLK_TCK")


def own_seconds():
    usage = [resource.getrusage(who) for who in
             (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)]
    return sum(u.ru_utime + u.ru_stime for u in usage)


class Foreign:
    """Average number of CPUs that other processes keep busy."""

    def __init__(self):
        self.start = time.monotonic(), busy_seconds(), own_seconds()

    def read(self):
        wall, busy, own = self.start
        used = busy_seconds() - busy - (own_seconds() - own)
        return max(used, 0) / (time.monotonic() - wall)


def wait_until_idle():
    deadline = time.monotonic() + IDLE_DEADLINE
    while True:
        foreign = Foreign()
        time.sleep(IDLE_SECONDS)
        average = foreign.read()
        print(f"other processes use {average:.2f} CPUs", file=sys.stderr)
        if average <= FOREIGN_CPUS:
            return True
        if time.monotonic() > deadline:
            return False


def load_runner(root):
    """The frozen runner, with this unit's inputs and one staged CLI."""
    if hashlib.sha256(RUNNER.read_bytes()).hexdigest() != RUNNER_SHA256:
        raise RuntimeError("the frozen runner has changed")
    spec = importlib.util.spec_from_file_location("runner", RUNNER)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.INPUTS = HERE
    runner.ROOT = root
    runner.ITERATIONS = ITERATIONS
    runner.ROLES = tuple(ITERATIONS)
    return runner


def attempt(stage, rehearse):
    result = {}
    for side in ("c", "ts"):
        runner = load_runner(stage / side)
        if rehearse:
            runner.BUILD_PAIRS = runner.CALL_SAMPLES = 1
        foreign = Foreign()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            runner.main()
        result[side] = json.loads(output.getvalue())
        result[side]["foreign_cpus"] = foreign.read()
    c, ts = result["c"], result["ts"]
    for key in ("input_sha256", "runner_sha256", "revision", "iterations"):
        if c[key] != ts[key]:
            raise RuntimeError(f"the two sides differ in {key}")
    if set(c["archive_sha256"]) & set(ts["archive_sha256"]):
        raise RuntimeError("both sides linked the same archive")
    return result


def criteria(result):
    """Yield name, ratio, limit, and whether the series is eligible."""
    c, ts = result["c"], result["ts"]
    quiet = max(c["foreign_cpus"], ts["foreign_cpus"]) <= FOREIGN_CPUS
    for role in ITERATIONS:
        costs = [s["median_ns_per_call"][role] for s in (c, ts)]
        noise = max(s["call_mad_ratio"][role] for s in (c, ts))
        yield (f"{role} call", costs[1] / costs[0], CALL_LIMIT,
               quiet and noise <= CALL_NOISE)
    for name, limit in (("cold", COLD_LIMIT), ("warm", WARM_LIMIT)):
        key = f"{name}_build_ns"
        costs = [s["median_build_ns"][key] for s in (c, ts)]
        noise = max(s["build_mad_ratio"][key] for s in (c, ts))
        yield (f"{name} build", costs[1] / costs[0], limit,
               quiet and noise <= BUILD_NOISE)
    for role in ITERATIONS:
        sizes = [s["executable_bytes"][role] for s in (c, ts)]
        yield f"{role} bytes", sizes[1] / sizes[0], SIZE_LIMIT, True


def eligible(result):
    return all(row[3] for row in criteria(result))


def judge(attempts):
    """Judge the first eligible attempt, or else the last one."""
    chosen = next((a for a in attempts if eligible(a)), attempts[-1])
    status = PASS
    print(f"attempt {attempts.index(chosen) + 1} of {len(attempts)}")
    for name, ratio, limit, usable in criteria(chosen):
        if not usable:
            verdict = "UNRESOLVED"
            status = status or UNRESOLVED
        elif ratio <= limit:
            verdict = "pass"
        else:
            verdict = "FAIL"
            status = FAIL
        print(f"{name:16} {ratio:8.4f}  limit {limit:.2f}  {verdict}")
    print("VERDICT:", ("PASS", "FAIL", "UNRESOLVED")[status])
    return status


def self_test():
    side = {
        "foreign_cpus": 0.0,
        "median_ns_per_call": dict.fromkeys(ITERATIONS, 100.0),
        "call_mad_ratio": dict.fromkeys(ITERATIONS, 0.05),
        "median_build_ns": {"cold_build_ns": 100, "warm_build_ns": 100},
        "build_mad_ratio": {"cold_build_ns": 0.1, "warm_build_ns": 0.1},
        "executable_bytes": dict.fromkeys(ITERATIONS, 10_000),
    }

    def made(*path, value=None):
        result = {"c": copy.deepcopy(side), "ts": copy.deepcopy(side)}
        if path:
            target = result["ts"]
            for key in path[:-1]:
                target = target[key]
            target[path[-1]] = value
        return result

    good = made()
    noisy = made("call_mad_ratio", "mixed", value=0.051)
    slow = [
        made("median_ns_per_call", role, value=110.1) for role in ITERATIONS
    ] + [
        made("median_build_ns", "cold_build_ns", value=115.1),
        made("median_build_ns", "warm_build_ns", value=110.1),
        made("executable_bytes", "error", value=10_101),
    ]
    edge = made("median_ns_per_call", "primitive", value=110.0)
    both = copy.deepcopy(noisy)
    both["ts"]["median_ns_per_call"]["error"] = 111.0
    cases = [
        ([good], PASS), ([edge], PASS), ([noisy, good], PASS),
        ([noisy, noisy], UNRESOLVED), ([noisy, slow[0]], FAIL),
        ([made("foreign_cpus", value=0.51)] * 2, UNRESOLVED),
        ([made("build_mad_ratio", "cold_build_ns", value=0.11)] * 2,
         UNRESOLVED),
        ([both, both], FAIL), *(([one], FAIL) for one in slow),
    ]
    for attempts, expected in cases:
        with contextlib.redirect_stdout(io.StringIO()):
            actual = judge(attempts)
        if actual != expected:
            raise RuntimeError(f"expected {expected}, but got {actual}")
    print("self-test passed:", len(cases), "cases")
    return PASS


def main(args):
    if args == ["--self-test"]:
        return self_test()
    if len(args) == 2 and args[0] == "--judge":
        return judge(json.loads(Path(args[1]).read_text())["attempts"])
    rehearse = args == ["--rehearse"]
    if len(args) != 1 or (args[0].startswith("-") and not rehearse):
        print(__doc__, file=sys.stderr)
        return NOT_RUN
    output = None if rehearse else Path(args[0]).resolve()
    if output and output.exists():
        print("RESULTS already exists.", file=sys.stderr)
        return NOT_RUN
    if (platform.system(), platform.machine()) != ("Linux", "x86_64"):
        print("Run this on Linux x86-64.", file=sys.stderr)
        return NOT_RUN
    missing = [tool for tool in ("mise", "node", "zig", "strace", "taskset")
               if shutil.which(tool) is None]
    if missing:
        print("Missing tools:", *missing, file=sys.stderr)
        return NOT_RUN
    self_test()

    def git(*command):
        return subprocess.check_output(
            ["git", *command], cwd=ROOT, text=True).strip()

    dirty = git("status", "--porcelain")
    if dirty and not rehearse:
        print("Commit or remove these first:", dirty, file=sys.stderr)
        return NOT_RUN
    cpu = os.environ.get("OSEO_MATH_BENCHMARK_CPU")
    subprocess.run(["mise", "run", "build"], cwd=ROOT, check=True,
                   stdout=sys.stderr)
    # The runner asks Git for the revision from inside a staged copy.
    os.environ["GIT_DIR"] = git("rev-parse", "--absolute-git-dir")
    if cpu is not None:
        os.environ["OSEO_URI_BENCHMARK_CPU"] = cpu
    attempts = []
    with tempfile.TemporaryDirectory(prefix="oseo-math-time-") as directory:
        stage = Path(directory)
        subprocess.run(["node", HERE / "stage.ts", stage], cwd=ROOT,
                       check=True)
        if rehearse:
            result = attempt(stage, True)
            for name, ratio, limit, _ in criteria(result):
                if name.endswith("bytes"):
                    print(f"{name:16} {ratio:8.4f}  limit {limit:.2f}")
            print("Rehearsal complete. No timing was judged or kept.")
            return PASS
        for number in (1, 2):
            if not wait_until_idle():
                print("The host is not idle.", file=sys.stderr)
                break
            print(f"attempt {number}", file=sys.stderr)
            attempts.append(attempt(stage, False))
            # Keep a noisy attempt as well.
            output.write_text(json.dumps({
                "protocol_sha256": hashlib.sha256(
                    (HERE / "PROTOCOL.md").read_bytes()).hexdigest(),
                "script_sha256": hashlib.sha256(
                    Path(__file__).read_bytes()).hexdigest(),
                "attempts": attempts,
            }, indent=2) + "\n")
            if eligible(attempts[-1]):
                break
    if not attempts:
        return NOT_RUN
    return judge(attempts)


if __name__ == "__main__":
    try:
        code = main(sys.argv[1:])
    except Exception:
        traceback.print_exc()
        code = ERROR
    sys.exit(code)
