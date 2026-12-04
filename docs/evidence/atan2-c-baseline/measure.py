"""Record the Linux atan2 baseline or candidate using the frozen procedure."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import tempfile
import time

INPUTS = Path(__file__).resolve().parent
ROOT = INPUTS.parents[2]
ITERATIONS = 1_000_001
TARGET = "linux-x86_64-gnu"
BUILD_PAIRS = 3
CALL_SAMPLES = 7
ROLES = ("primitive", "coercion")


def capture(args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def timed(args, env):
    start = time.perf_counter_ns()
    result = subprocess.run(
        args, cwd=ROOT, check=True, env=env, stdout=subprocess.PIPE
    )
    return time.perf_counter_ns() - start, result.stdout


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


def main():
    zig = Path(shutil.which("zig") or "").resolve(strict=True)
    node = capture(["node", "--version"])
    zig_version = capture([zig, "version"])
    if (node, zig_version) != ("v24.22.3", "0.17.1"):
        raise RuntimeError("expected Node.js v24.22.3 and Zig 0.17.1")
    if 2 not in os.sched_getaffinity(0):
        raise RuntimeError("logical CPU 2 is unavailable")

    samples = {"cold_build_ns": [], "warm_build_ns": []}
    sizes = {}
    call_costs = {role: [] for role in ROLES}
    archive_hashes = []
    command = [
        "node", "packages/cli/dist/main.js", "build",
        "--target", TARGET, "--build-config", "optimized", "--zig", zig,
    ]
    env = os.environ.copy()
    for name in tuple(env):
        if name.startswith(("OSEO_", "ZIG_")) or name == "NODE_OPTIONS":
            del env[name]

    with tempfile.TemporaryDirectory(prefix="oseo-atan2-") as tmp:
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
            elapsed, _ = timed([*command, primitive, "-o", warm], env)
            samples["warm_build_ns"].append(elapsed)
            if archive_record(cache) != record:
                raise RuntimeError("warm build changed the runtime archive")
            archive_hashes.append(record[3])

        coercion = work / "coercion"
        trace = work / "warm-link.trace"
        subprocess.run(
            ["strace", "-f", "-s", "4096", "-e", "trace=execve", "-o", trace,
             *command, INPUTS / "coercion.js", "-o", coercion],
            check=True, cwd=ROOT, env=env,
        )
        if archive_record(cache) != record:
            raise RuntimeError("coercion build changed the runtime archive")
        zig_cc = [
            line for line in trace.read_text(encoding="utf-8").splitlines()
            if f'execve("{zig}", [' in line and '", "cc",' in line
        ]
        if len(zig_cc) != 1 or record[0] not in zig_cc[0]:
            raise RuntimeError("warm link did not use the cached archive")

        binaries = {"primitive": warm, "coercion": coercion}
        for role, binary in binaries.items():
            sizes[role] = binary.stat().st_size
        for index in range(CALL_SAMPLES + 1):
            order = ROLES if index % 2 == 0 else reversed(ROLES)
            for role in order:
                elapsed, stdout = timed(
                    ["taskset", "-c", "2", binaries[role]], env
                )
                if stdout != b"true\n":
                    raise RuntimeError(f"{role} checksum failed: {stdout!r}")
                if index > 0:
                    call_costs[role].append(elapsed)

    print(json.dumps({
        "revision": capture(["git", "rev-parse", "HEAD"]),
        "kernel": capture(["uname", "-sr"]),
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
        "traced_warm_link": {"zig_cc_invocations": len(zig_cc),
                             "uses_cached_archive": True},
        "build_ns": samples,
        "median_build_ns": {
            name: statistics.median(values) for name, values in samples.items()
        },
        "call_ns": call_costs,
        "median_ns_per_call": {
            role: statistics.median(values) / ITERATIONS
            for role, values in call_costs.items()
        },
        "executable_bytes": sizes,
    }, indent=2))


if __name__ == "__main__":
    main()
