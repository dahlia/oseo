"""Record the Linux URI Encode baseline or candidate using a fixed procedure."""

import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import statistics
import struct
import subprocess
import tempfile
import time

INPUTS = Path(__file__).resolve().parent
ROOT = INPUTS.parents[2]
TARGET = "linux-x86_64-gnu"
BUILD_PAIRS = 3
CALL_SAMPLES = 7
# Public calls each workload makes, used to divide its elapsed time.
ITERATIONS = {
    "primitive": 1_000_001,
    "coercion": 1_000_001,
    "long": 10_001,
    "error": 500_001,
}
ROLES = tuple(ITERATIONS)


def capture(args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def timed(args, env):
    start = time.perf_counter_ns()
    result = subprocess.run(
        args, cwd=ROOT, check=True, env=env, stdout=subprocess.PIPE
    )
    return time.perf_counter_ns() - start, result.stdout


def timed_warm_build(args, env, archive):
    # Only the timed child uses this private cache while the watch is active.
    # Install the watch before timing and inspect it before hashing the file.
    in_open = 0x20
    libc = ctypes.CDLL(None, use_errno=True)
    watcher = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if watcher < 0:
        raise OSError(ctypes.get_errno(), "could not create archive watch")
    try:
        watch = libc.inotify_add_watch(watcher, os.fsencode(archive), in_open)
        if watch < 0:
            raise OSError(ctypes.get_errno(), "could not watch archive", archive)
        elapsed, _ = timed(args, env)
        try:
            events = os.read(watcher, 4096)
        except BlockingIOError as error:
            raise RuntimeError(
                "warm build did not open the cached archive"
            ) from error
        # A watch on one file carries no name field. Reject an incomplete
        # observation rather than treating a removal or overflow as an open.
        records = list(struct.iter_unpack("=iIII", events))
        if not records or any(
            event != (watch, in_open, 0, 0) for event in records
        ):
            raise RuntimeError("warm build did not keep a valid archive watch")
        return elapsed
    finally:
        os.close(watcher)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def archive_record(cache):
    archives = list((cache / "oseo" / "runtime-archives").glob(
        "liboseo-runtime-*.a"
    ))
    if len(archives) != 1:
        raise RuntimeError(f"expected one runtime archive under {cache}")
    (archive,) = archives
    stat = archive.stat()
    if stat.st_size == 0:
        raise RuntimeError(f"empty runtime archive at {archive}")
    return (archive.name, stat.st_ino, stat.st_mtime_ns, sha256(archive))


def mad_ratio(values):
    median = statistics.median(values)
    deviation = statistics.median(abs(value - median) for value in values)
    return deviation / median


def main():
    found = shutil.which("zig")
    if found is None:
        raise RuntimeError("zig is not on PATH; run through mise exec")
    zig = Path(found).resolve(strict=True)
    node = capture(["node", "--version"])
    zig_version = capture([zig, "version"])
    if (node, zig_version) != ("v24.22.3", "0.17.1"):
        raise RuntimeError("expected Node.js v24.22.3 and Zig 0.17.1")
    available_cpus = os.sched_getaffinity(0)
    cpu_value = os.environ.get("OSEO_URI_BENCHMARK_CPU")
    cpu = min(available_cpus) if cpu_value is None else int(cpu_value)
    if cpu not in available_cpus:
        raise RuntimeError(f"logical CPU {cpu} is unavailable")
    cpu_model = next(
        value.partition(":")[2].strip()
        for value in Path("/proc/cpuinfo").read_text().splitlines()
        if value.partition(":")[0].strip() == "model name"
    )
    siblings = Path(
        f"/sys/devices/system/cpu/cpu{cpu}/topology/thread_siblings_list"
    ).read_text().strip()

    samples = {"cold_build_ns": [], "warm_build_ns": []}
    sizes = {}
    call_costs = {role: [] for role in ROLES}
    archive_hashes = []
    warm_archives_opened = []
    traced = {}
    command = [
        "node", "packages/cli/dist/main.js", "build",
        "--target", TARGET, "--build-config", "optimized", "--zig", zig,
    ]
    env = os.environ.copy()
    for name in tuple(env):
        if name.startswith(("OSEO_", "ZIG_")) or name == "NODE_OPTIONS":
            del env[name]

    with tempfile.TemporaryDirectory(prefix="oseo-uri-encode-") as tmp:
        work = Path(tmp)
        env["ZIG_GLOBAL_CACHE_DIR"] = str(work / "zig-global")
        env["ZIG_LOCAL_CACHE_DIR"] = str(work / "zig-local")
        # Prime Zig's target libc and compiler caches without creating an
        # Oseo archive.
        probe = work / "probe.c"
        probe.write_text("int main(void) { return 0; }\n", encoding="utf-8")
        subprocess.run(
            [zig, "cc", "-target", "x86_64-linux-gnu", probe,
             "-o", work / "probe"],
            check=True, cwd=work, env=env,
        )

        for index in range(BUILD_PAIRS):
            cache = work / f"archive-cache-{index}"
            env["XDG_CACHE_HOME"] = str(cache)
            primitive = INPUTS / "primitive.js"
            cold = work / f"cold-{index}"
            warm = work / f"warm-{index}"

            elapsed, _ = timed([*command, primitive, "-o", cold], env)
            samples["cold_build_ns"].append(elapsed)
            record = archive_record(cache)
            archive = cache / "oseo" / "runtime-archives" / record[0]
            elapsed = timed_warm_build(
                [*command, primitive, "-o", warm], env, archive
            )
            if archive_record(cache) != record:
                raise RuntimeError("warm build changed the runtime archive")
            samples["warm_build_ns"].append(elapsed)
            archive_hashes.append(record[3])
            warm_archives_opened.append(record[0])

        binaries = {"primitive": warm}
        # The remaining inputs link against the last pair's archive outside
        # the timed samples. Each must reuse it through one zig cc call.
        for role in ROLES[1:]:
            binary = work / role
            trace = work / f"{role}.trace"
            subprocess.run(
                ["strace", "-f", "-s", "4096", "-e", "trace=execve",
                 "-o", trace, *command, INPUTS / f"{role}.js",
                 "-o", binary],
                check=True, cwd=ROOT, env=env,
            )
            if archive_record(cache) != record:
                raise RuntimeError(f"{role} build changed the runtime archive")
            zig_cc = [
                line
                for line in trace.read_text(encoding="utf-8").splitlines()
                if f'execve("{zig}", [' in line and '", "cc",' in line
            ]
            if len(zig_cc) != 1 or record[0] not in zig_cc[0]:
                raise RuntimeError(f"{role} link did not use the archive")
            traced[role] = {"zig_cc_invocations": len(zig_cc),
                            "uses_cached_archive": True}
            binaries[role] = binary

        for role, binary in binaries.items():
            sizes[role] = binary.stat().st_size
        for index in range(CALL_SAMPLES + 1):
            order = ROLES if index % 2 == 0 else tuple(reversed(ROLES))
            for role in order:
                elapsed, stdout = timed(
                    ["taskset", "-c", str(cpu), binaries[role]], env
                )
                if stdout != b"true\n":
                    raise RuntimeError(f"{role} checksum failed: {stdout!r}")
                if index > 0:
                    call_costs[role].append(elapsed)

    print(json.dumps({
        "revision": capture(["git", "rev-parse", "HEAD"]),
        "kernel": capture(["uname", "-sr"]),
        "cpu_model": cpu_model,
        "logical_cpu": cpu,
        "thread_siblings": siblings,
        "available_cpus": sorted(available_cpus),
        "node": node,
        "zig": zig_version,
        "target": TARGET,
        "iterations": ITERATIONS,
        "protocol_sha256": sha256(INPUTS / "PROTOCOL.md"),
        "runner_sha256": sha256(Path(__file__)),
        "input_sha256": {
            role: sha256(INPUTS / f"{role}.js") for role in ROLES
        },
        "archive_sha256": archive_hashes,
        "warm_archives_opened": warm_archives_opened,
        "traced_warm_links": traced,
        "build_ns": samples,
        "median_build_ns": {
            name: statistics.median(values) for name, values in samples.items()
        },
        "build_mad_ratio": {
            name: mad_ratio(values) for name, values in samples.items()
        },
        "call_ns": call_costs,
        "median_ns_per_call": {
            role: statistics.median(values) / ITERATIONS[role]
            for role, values in call_costs.items()
        },
        "call_mad_ratio": {
            role: mad_ratio(values) for role, values in call_costs.items()
        },
        "executable_bytes": sizes,
    }, indent=2))


if __name__ == "__main__":
    main()
