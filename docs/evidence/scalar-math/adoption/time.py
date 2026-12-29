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
import io
import json
import os
from pathlib import Path
import platform
import resource
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import traceback
import types

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
RUNNER = ROOT / "docs/evidence/uri-encode-c-baseline/measure.py"
RUNNER_SHA256 = (
    "d79707ca7ca3786bbbd99b37d8ebc7fb2d8753b9ac5e2e7b0a1a0000e3419e01")
# Calls that each input makes to the four functions. The runner divides by it.
ITERATIONS = {
    "primitive": 1_000_001,
    "coercion": 1_000_001,
    "error": 500_001,
    "mixed": 833_344,
}
BUILD_PAIRS, CALL_SAMPLES = 3, 7
NATIVE = "packages/runtime-c/native"
# The runtime_math.c that computed the four functions in C, and its successor.
CONTROL_SHA256 = (
    "a99bcac6400de899d667ef9c129f2b5d4f0f4644da912c84407beefa6a5f96b2")
SOURCE, HEADER = "runtime_math.c", "runtime_math_scalar.generated.h"
HOST = ("revision", "kernel", "cpu_model", "logical_cpu", "thread_siblings",
        "available_cpus")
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


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_runner(root):
    """The frozen runner, with this unit's inputs and one staged CLI."""
    # Run the bytes that were checked, not a bytecode cache of others.
    text = RUNNER.read_bytes()
    if sha256(text) != RUNNER_SHA256:
        raise RuntimeError("the frozen runner has changed")
    runner = types.ModuleType("runner")
    runner.__file__ = str(RUNNER)
    exec(compile(text, str(RUNNER), "exec"), runner.__dict__)
    if (runner.BUILD_PAIRS, runner.CALL_SAMPLES) != (BUILD_PAIRS, CALL_SAMPLES):
        raise RuntimeError("the runner takes other sample counts")
    runner.INPUTS = HERE
    runner.ROOT = root
    runner.ITERATIONS = ITERATIONS
    runner.ROLES = tuple(ITERATIONS)
    return runner


def implementation(root):
    """Digests of the unit's native files. The control has no header."""
    return {name: sha256((root / NATIVE / name).read_bytes())
            for name in (SOURCE, HEADER) if (root / NATIVE / name).exists()}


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
        result[side]["implementation"] = implementation(stage / side)
    counts = (1, 1) if rehearse else (BUILD_PAIRS, CALL_SAMPLES)
    validate(result, *counts)
    return result


def expect(condition, message):
    if not condition:
        raise RuntimeError(message)


def validate(result, builds=BUILD_PAIRS, calls=CALL_SAMPLES):
    """Refuse a result that this protocol did not produce."""
    c, ts = result["c"], result["ts"]
    expect(c["implementation"] == {SOURCE: CONTROL_SHA256},
           "the first side is not the control")
    expect(ts["implementation"] == implementation(ROOT)
           and HEADER in ts["implementation"],
           "the second side is not the runtime of this checkout")
    for key in HOST:
        expect(c[key] == ts[key], f"the two sides differ in {key}")
    inputs = {role: sha256((HERE / f"{role}.js").read_bytes())
              for role in ITERATIONS}
    protocol = sha256((HERE / "PROTOCOL.md").read_bytes())
    for side in (c, ts):
        expect(side["runner_sha256"] == RUNNER_SHA256, "another runner")
        expect(side["protocol_sha256"] == protocol, "another protocol")
        expect(side["input_sha256"] == inputs, "other inputs")
        expect(side["iterations"] == ITERATIONS, "other call counts")
        expect(side["foreign_cpus"] >= 0, "no load figure")
        expect(set(side["build_ns"]) == {"cold_build_ns", "warm_build_ns"},
               "missing build series")
        expect(set(side["call_ns"]) == set(ITERATIONS), "missing call series")
        expect(set(side["executable_bytes"]) == set(ITERATIONS),
               "missing sizes")
        for series, count in ((side["build_ns"], builds),
                              (side["call_ns"], calls)):
            for values in series.values():
                expect(len(values) == count and min(values) > 0,
                       "incomplete samples")
        expect(min(side["executable_bytes"].values()) > 0, "missing sizes")
        expect(len(side["archive_sha256"]) == builds
               and len(set(side["archive_sha256"])) == 1,
               "one side linked different archives")
    expect(not set(c["archive_sha256"]) & set(ts["archive_sha256"]),
           "both sides linked the same archive")


def compare(c, ts):
    """Ratio of the medians, and the larger relative deviation."""
    medians, noise = [], []
    for values in (c, ts):
        median = statistics.median(values)
        medians.append(median)
        noise.append(statistics.median(
            abs(value - median) for value in values) / median)
    return medians[1] / medians[0], max(noise)


def criteria(result):
    """Yield name, ratio, limit, and whether the series is eligible."""
    c, ts = result["c"], result["ts"]
    quiet = max(c["foreign_cpus"], ts["foreign_cpus"]) <= FOREIGN_CPUS
    for role in ITERATIONS:
        ratio, noise = compare(c["call_ns"][role], ts["call_ns"][role])
        yield (f"{role} call", ratio, CALL_LIMIT,
               quiet and noise <= CALL_NOISE)
    for name, limit in (("cold", COLD_LIMIT), ("warm", WARM_LIMIT)):
        key = f"{name}_build_ns"
        ratio, noise = compare(c["build_ns"][key], ts["build_ns"][key])
        yield (f"{name} build", ratio, limit,
               quiet and noise <= BUILD_NOISE)
    for role in ITERATIONS:
        sizes = [s["executable_bytes"][role] for s in (c, ts)]
        yield f"{role} bytes", sizes[1] / sizes[0], SIZE_LIMIT, True


def eligible(result):
    return all(row[3] for row in criteria(result))


def judge(attempts):
    """Judge every criterion alone, by its worst eligible measurement.

    A repetition replaces a noisy series. It cannot replace a failure that an
    eligible series showed.
    """
    expect(1 <= len(attempts) <= 2, "expected one or two attempts")
    for result in attempts:
        validate(result)
    if len(attempts) == 2:
        first, second = attempts
        expect(not eligible(first), "an eligible attempt was repeated")
        for side in ("c", "ts"):
            for key in (*HOST, "archive_sha256"):
                expect(first[side][key] == second[side][key],
                       f"the attempts differ in {key}")
    verdicts = set()
    for rows in zip(*map(criteria, attempts)):
        name, _, limit, _ = rows[0]
        ratios = [ratio for _, ratio, _, usable in rows if usable]
        if not ratios:
            verdict = "UNRESOLVED"
        elif max(ratios) <= limit:
            verdict = "pass"
        else:
            verdict = "FAIL"
        verdicts.add(verdict)
        shown = max(ratios or [ratio for _, ratio, _, _ in rows])
        print(f"{name:16} {shown:8.4f}  limit {limit:.2f}  {verdict}")
    if "FAIL" in verdicts:
        status = FAIL
    elif "UNRESOLVED" in verdicts:
        status = UNRESOLVED
    else:
        status = PASS
    print("attempts:", len(attempts))
    print("VERDICT:", ("PASS", "FAIL", "UNRESOLVED")[status])
    return status


def self_test():
    base = 100_000_000

    def series(count, value=base, noise=0):
        """Samples with this median and this median absolute deviation."""
        low = [value - noise] * (count // 2)
        return [*low, value, *[value + noise] * (count // 2)]

    def side(name):
        return {
            "revision": "r", "cpu_model": "m", "logical_cpu": 0,
            "kernel": "k", "foreign_cpus": 0.5, "thread_siblings": "0",
            "available_cpus": [0, 1],
            "runner_sha256": RUNNER_SHA256,
            "protocol_sha256": sha256((HERE / "PROTOCOL.md").read_bytes()),
            "input_sha256": {
                role: sha256((HERE / f"{role}.js").read_bytes())
                for role in ITERATIONS},
            "iterations": dict(ITERATIONS),
            "archive_sha256": [name] * BUILD_PAIRS,
            "implementation": ({SOURCE: CONTROL_SHA256} if name == "c"
                               else implementation(ROOT)),
            "build_ns": {
                key: series(BUILD_PAIRS, noise=base // 10)
                for key in ("cold_build_ns", "warm_build_ns")},
            "call_ns": {
                role: series(CALL_SAMPLES, noise=base // 20)
                for role in ITERATIONS},
            "executable_bytes": dict.fromkeys(ITERATIONS, 10_000),
        }

    def made(*changes):
        result = {"c": side("c"), "ts": side("ts")}
        for *path, last, value in changes:
            target = result["ts"]
            for key in path:
                target = target[key]
            target[last] = value
        return result

    def call(role, value=base, noise=0):
        return "call_ns", role, series(CALL_SAMPLES, value, noise)

    def build(key, value=base, noise=0):
        return "build_ns", key, series(BUILD_PAIRS, value, noise)

    good = made()
    noise = call("mixed", noise=5_100_000)
    noisy = made(noise)
    slow = [
        *(made(call(role, 110_100_000)) for role in ITERATIONS),
        made(build("cold_build_ns", 115_100_000)),
        made(build("warm_build_ns", 110_100_000)),
        made(("executable_bytes", "error", 10_101)),
    ]
    edge = made(call("primitive", 110_000_000),
                build("cold_build_ns", 115_000_000),
                ("executable_bytes", "error", 10_100))
    busy = made(("foreign_cpus", 0.51))
    # The repetition is quiet, but the first run had already failed a limit.
    failed = made(noise, call("primitive", 112_000_000))
    # Complementary noise must not join two revisions into one verdict.
    moved = made(call("primitive", noise=5_100_000))
    for name in moved:
        moved[name]["revision"] = "later"
    cases = [
        ([good], PASS), ([edge], PASS), ([noisy, good], PASS),
        ([busy, good], PASS),
        ([noisy, made(call("primitive", noise=5_100_000))], PASS),
        ([noisy], UNRESOLVED), ([busy], UNRESOLVED),
        ([noisy, noisy], UNRESOLVED), ([busy, busy], UNRESOLVED),
        ([noisy, busy], UNRESOLVED),
        ([made(build("cold_build_ns", noise=11_000_000))] * 2, UNRESOLVED),
        ([noisy, slow[0]], FAIL), ([failed, good], FAIL),
        ([failed, failed], FAIL), *(([one], FAIL) for one in slow),
        # Results that this protocol cannot have produced.
        ([], ERROR), ([good, good], ERROR), ([noisy] * 3, ERROR),
        ([made(("archive_sha256", ["c"] * BUILD_PAIRS))], ERROR),
        ([made(("archive_sha256", ["ts", "ts", "x"]))], ERROR),
        ([made(("archive_sha256", ["ts"]))], ERROR),
        ([{"c": good["ts"], "ts": good["c"]}], ERROR),
        ([noisy, moved], ERROR),
        ([made(("revision", "other"))], ERROR),
        ([made(("available_cpus", [0]))], ERROR),
        ([made(("runner_sha256", "other"))], ERROR),
        ([made(("protocol_sha256", "other"))], ERROR),
        ([made(("input_sha256", "error", "other"))], ERROR),
        ([made(("iterations", "mixed", 1))], ERROR),
        ([made(("call_ns", "error", [base]))], ERROR),
        ([made(("call_ns", {}))], ERROR),
    ]
    for number, (attempts, expected) in enumerate(cases):
        with contextlib.redirect_stdout(io.StringIO()):
            try:
                actual = judge(copy.deepcopy(attempts))
            except RuntimeError:
                actual = ERROR
        expect(actual == expected,
               f"case {number}: expected {expected}, but got {actual}")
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
            # Keep a noisy attempt as well, and replace the file at once, so
            # that no attempt can get lost.
            with tempfile.NamedTemporaryFile(
                    "w", dir=output.parent, delete=False) as partial:
                json.dump({
                    "script_sha256": sha256(Path(__file__).read_bytes()),
                    "attempts": attempts,
                }, partial, indent=2)
                partial.write("\n")
            os.replace(partial.name, output)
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
