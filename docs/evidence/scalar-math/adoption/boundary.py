"""Score the second macOS attempt. Exit 0 pass, 1 fail, 2 unresolved."""
import re
import subprocess
import sys
from collections import Counter, namedtuple
from itertools import zip_longest
from pathlib import Path

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE.")

compare = Path(__file__).resolve().parents[1] / "compare.py"
dispatch = "oseo_internal_math_builtin_dispatch"
unary = "math_unary_value"
allocators = {"malloc", "calloc", "realloc", "free"}
unary_libm = set("""
acos acosh asin asinh atan atanh cbrt cos cosh exp expm1 log log1p
log10 log2 sin sinh tan tanh
""".split())
platform = {"__bzero", "_platform_memcmp", "_platform_memmove",
            "_platform_strlen"}
Point = namedtuple("Point", "key bytes site")


def read(path):
    text = path.read_text()
    assert text.endswith("\n"), path
    return [s.split() for s in text.splitlines()]


def heap(rows):
    """Give a fresh ordinal even to a realloc that reuses its address."""
    live, actions, edges = {}, [], {}
    ordinal = last = 0
    for edge, op, a, b, result in rows:
        edge, a, b, result = map(int, (edge, a, b, result))
        assert op in allocators or (op == "realpath" and not edge and not b)
        sizes = {"malloc": (a,), "calloc": (a, b),
                 "realloc": (b,)}.get(op, ())
        old = new = 0
        if op in ("free", "realloc") and a:
            old = live.pop(a)
        if op != "free":
            assert result and result not in live
            ordinal += 1
            live[result] = new = ordinal
        action = op, sizes, old, new
        if edge:
            assert last < edge
            last = edge
            edges[edge] = action
        actions.append((edge, action))
    assert not live, "unreleased allocation"
    return actions, edges


def symbol(label):
    name, offset = label.rsplit("+", 1)
    assert name != "?" and re.fullmatch("[0-9a-f]+", offset), label
    return name


def location(image, callee, branch, link, w0):
    """Only mapped libm sites can move within the changing Math code."""
    library, op = symbol(image), symbol(callee)
    assert callee == op + "+0"
    caller, continuation = symbol(branch), symbol(link)
    if library == "libsystem_m.dylib":
        if op in unary_libm:
            assert (caller, continuation) == (unary, dispatch)
        elif op == "atan2":
            assert caller == continuation == dispatch
        elif op == "fmod":
            assert caller == continuation == "oseo_internal_number_to_uint32"
            return branch, link
        elif op == "pow":
            assert caller == "oseo_internal_number_exponentiate"
            assert continuation == dispatch
            return branch, continuation
        else:
            assert op in ("frexp", "ldexp")
            assert caller == continuation
            assert caller in (unary, "math_round_to_format")
            if op == "ldexp":
                return caller, continuation, int(w0)
        return caller, continuation
    if library == "libsystem_malloc.dylib":
        assert op in allocators, op
    else:
        assert library == "libsystem_platform.dylib" and op in platform, op
    return branch, link


def trace(prefix, program):
    def file(ext):
        return read(Path(str(prefix) + "." + ext))

    rows, paths, log = file("rows"), file("watch.paths"), file("watch.heap")
    end, count, edges, events, total = log.pop()
    count, edges, total = map(int, (count, edges, total))
    assert end == "end" and int(events) == len(rows)
    assert total == {"math": 135, "mixed": 94}[program]
    assert len(log) == count + total + edges and min(count, edges) > 0
    actions, pending = heap(log[:count])
    peaks = []
    for d, name, size, extra in rows:
        assert int(d) == len(peaks) + 1 and int(extra) > 0
        if name == "peak":
            peaks.append(int(size))
    assert len(peaks) == total
    other = iter(paths[:-edges])
    points = []
    for d, whole in enumerate(peaks, 1):
        tag, index, high, value, _, _ = next(other)
        assert (tag, int(index), int(high)) == ("peak", d, whole)
        assert 0 <= int(value) <= whole
        while True:
            tag, index, sp, _, _ = next(other)
            assert tag == "return" and int(index) == d
            if int(sp) == 0:
                break
        tag, index, image, site = log[count + d - 1]
        assert tag == "local" and int(index) == d
        points.append(Point((d, "local"), int(value), site))
    assert next(other, None) is None
    previous = 0
    for i, row in enumerate(paths[-edges:], 1):
        tag, d, sp, origin, _, ret, link, image, callee, *args = row
        d, sp = int(d), int(sp)
        assert tag == "exit" and 1 <= d <= total and d >= previous
        assert 0 <= sp <= points[d - 1].bytes
        previous = d
        kind, index, address, branch, w0 = log[count + total + i - 1]
        assert kind == "site" and int(index) == i
        assert symbol(address) == symbol(origin) == symbol(ret)
        mapped = location(image, callee, branch, link, w0)
        action = pending.pop(i, None)
        if symbol(callee) in allocators:
            assert action and action[0] == symbol(callee)
            assert action[1] == tuple(map(int, args))
        else:
            assert not args and not action
        key = d, i, image, callee, mapped, action
        points.append(Point(key, sp, branch + "/" + link))
    assert not pending
    return actions, points


def difference(name, left, right):
    for i, (a, b) in enumerate(zip_longest(left, right), 1):
        if a != b:
            print("FAIL", name, i, a, b)
            return True
    return False


def boundary(directory, program, gc, table):
    label = directory.name, program, gc
    runs = []
    failed = False
    for side in ("c", "ts"):
        for run in "123":
            name = f"{side}-{program}-{gc}-{run}"
            actions, points = trace(directory / name, program)
            if not runs:
                ledger, keys = actions, [p.key for p in points]
            else:
                failed |= difference(name + " allocations", ledger, actions)
                failed |= difference(name + " operations", keys,
                                     [p.key for p in points])
            runs.append(points)
    if failed:
        return True
    for series in zip(*runs):
        c, t = [max(group, key=lambda p: p.bytes)
                for group in (series[:3], series[3:])]
        row = (*label, *c.key, c.bytes, t.bytes, c.site, t.site)
        print(*row, file=table)
        if t.bytes > c.bytes:
            print("FAIL", *row)
            failed = True
    print(*label, "points", len(keys), "heap actions", len(ledger))
    return failed


def original(directory, program):
    """Require compare.py to finish normally, including all output checks."""
    for side in ("c", "ts"):
        expected = None
        for gc, run in ((g, r) for g in ("ordinary", "forced")
                        for r in "123"):
            stem = f"{side}-{program}-{gc}-{run}"
            watch = read(directory / (stem + ".watch"))
            if expected is None:
                expected = watch
            assert watch == expected and watch[0][1] == dispatch
            symbols = {name for pc, name in watch if int(pc, 16)}
            assert len(symbols) == len(watch)
            for d, name, size, extra in read(directory / (stem + ".rows")):
                assert name == "peak" or name in symbols
                assert int(size) >= 0 and int(extra) > 0
    result = subprocess.run([sys.executable, compare, directory, program],
                            capture_output=True, text=True)
    lines = result.stdout.splitlines()
    failures = [s for s in lines if s.startswith("FAIL ")]
    assert not result.stderr and result.returncode == int(bool(failures)), (
        result.stderr, result.returncode)
    assert lines[-1] == f"failures {len(failures)}"
    failed = False
    for line in failures:
        if directory.name == "clang" or line.split()[3] != "peak-stack":
            print(directory.name, program, line)
            failed = True
    peaks = Counter()
    for gc, d, key, c, t in read(directory / (program + ".tsv"))[1:]:
        if key == "peak-stack":
            peaks[gc, (int(t) > int(c)) - (int(t) < int(c))] += 1
    for gc in ("ordinary", "forced"):
        print(directory.name, program, gc, "whole above equal below",
              *(peaks[gc, k] for k in (1, 0, -1)))
    return failed


def score(base):
    failed = False
    with (base / "boundary.txt").open("w") as table:
        for build in ("optimized", "checked", "clang"):
            for program in ("math", "mixed"):
                directory = base / build
                failed |= original(directory, program)
                if build != "clang":
                    for gc in ("ordinary", "forced"):
                        failed |= boundary(directory, program, gc, table)
    return int(failed)


if __name__ == "__main__":
    try:
        sys.exit(score(Path(sys.argv[1])))
    except (AssertionError, OSError, ValueError, IndexError, KeyError,
            StopIteration):
        import traceback
        traceback.print_exc()
        print("UNRESOLVED")
        sys.exit(2)
