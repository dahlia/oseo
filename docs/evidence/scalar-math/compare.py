"""Apply the resource limits of PROTOCOL.md to one build.

    python3 compare.py DIRECTORY [math|mixed]

DIRECTORY holds three runs of both selections of the program in each
collection mode. The exit status is 1 if any criterion fails. PROGRAM.tsv
gets every figure.
"""
import os
import re
import sys

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE, which drops the checks.")

directory = sys.argv[1]
program = sys.argv[2] if len(sys.argv) > 2 else "math"
provider = "oseo_internal_number_to_uint32"
# Dispatches, callbacks, provider entries, output lines, and the dispatches
# that reach a unary body and a product, if it is a separate function.
dispatches, callbacks, providers, printed, unary, products = {
    "math": (135, 54, 52, 108, 75, 18),
    "mixed": (94, 10, 92, 1, 42, 42),
}[program]
callback = ("generated_c_", "oseo_dispatch_function")
bodies = {"math_unary_value": unary, "math_imul": products,
          "oseo_scalar_product": products}
failures = 0
table = open(os.path.join(directory, f"{program}.tsv"), "w")
print("gc dispatch point C candidate", file=table)


def load(selection, gc):
    """Take the largest figure of three runs, and require equal events."""
    runs = []
    for run in "123":
        rows = {}
        name = f"{selection}-{program}-{gc}-{run}"
        with open(os.path.join(directory, name + ".rows")) as file:
            for line in file:
                dispatch, point, figure, extra = line.split()
                points = rows.setdefault(int(dispatch), [])
                nest = 0 if point == "peak" else int(extra)
                points.append((point, int(figure), nest))
        assert set(rows) == set(range(1, dispatches + 1)), name
        points = [p for row in rows.values() for p, _, _ in row]
        assert sum(p.startswith(callback) for p in points) == callbacks
        assert points.count("peak") == dispatches, name
        assert points.count(provider) == providers, name
        # A body counts as merged only if the executable has no symbol for it.
        with open(os.path.join(directory, name + ".watch")) as file:
            watched = {line.split()[1] for line in file}
        for body in watched:
            if re.match("math_|oseo_scalar_", body):
                assert points.count(body) == bodies[body], (name, body)
        runs.append(rows)
    merged = {}
    for dispatch, points in runs[0].items():
        same = [r[dispatch] for r in runs]
        assert len({tuple((p, n) for p, _, n in s) for s in same}) == 1
        merged[dispatch] = [
            (p, max(s[i][1] for s in same), n)
            for i, (p, _, n) in enumerate(points)]
        spread = {tuple(f for _, f, _ in s) for s in same}
        if len(spread) > 1:
            print("varies", selection, gc, dispatch, *spread)
    return merged


def summary(points):
    entered = [f for p, f, _ in points if p.startswith(callback)]
    body = [n for p, _, n in points if re.match("math_|oseo_scalar_", p)]
    bound = [n for p, _, n in points if p == provider]
    peak, = [f for p, f, _ in points if p == "peak"]
    return entered, peak, max(body, default=1), bound


def check(gc, dispatch, criterion, control, candidate):
    global failures
    print(gc, dispatch, criterion, control, candidate, file=table)
    if candidate > control:
        failures += 1
        print("FAIL", gc, dispatch, criterion, control, candidate)


for gc in ("ordinary", "forced"):
    control, candidate = load("c", gc), load("ts", gc)
    assert control.keys() == candidate.keys()
    for dispatch in sorted(control):
        c, t = summary(control[dispatch]), summary(candidate[dispatch])
        assert len(c[0]) == len(t[0])
        assert len(c[3]) == len(t[3])
        for i, pair in enumerate(zip(c[0], t[0])):
            check(gc, dispatch, f"callback-stack:{i}", *pair)
        check(gc, dispatch, "peak-stack", c[1], t[1])
        check(gc, dispatch, "frame-account:body", c[2], t[2])
        for i, pair in enumerate(zip(c[3], t[3])):
            check(gc, dispatch, f"frame-account:provider:{i}", *pair)
    for run in "123":
        texts = []
        for selection in ("c", "ts"):
            name = f"{selection}-{program}-{gc}-{run}.out"
            with open(os.path.join(directory, name)) as file:
                texts.append(file.read())
            assert len(texts[-1].splitlines()) == printed, name
        if texts[0] != texts[1]:
            failures += 1
            print("FAIL", gc, run, "slot-ceiling or depth-ceiling")
table.close()
print("failures", failures)
sys.exit(failures > 0)
