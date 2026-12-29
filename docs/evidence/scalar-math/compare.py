"""Apply the resource limits of PROTOCOL.md to one build.

    python3 compare.py DIRECTORY

DIRECTORY holds three runs of c-math and ts-math in each collection mode.
The exit status is 1 if any criterion fails. `rows.tsv` gets every figure.
"""
import os
import re
import sys

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE, which drops the checks.")

directory = sys.argv[1]
provider = "oseo_internal_number_to_uint32"
# Dispatches that reach each body the compiler keeps as a function.
bodies = {"math_unary_value": 75, "math_imul": 18, "oseo_scalar_product": 18}
failures = 0
table = open(os.path.join(directory, "rows.tsv"), "w")
print("gc dispatch point C candidate", file=table)


def load(selection, gc):
    """Take the largest figure of three runs, and require equal events."""
    runs = []
    for run in "123":
        rows = {}
        name = f"{selection}-math-{gc}-{run}"
        with open(os.path.join(directory, name + ".rows")) as file:
            for line in file:
                dispatch, point, figure, extra = line.split()
                points = rows.setdefault(int(dispatch), [])
                nest = 0 if point == "peak" else int(extra)
                points.append((point, int(figure), nest))
        assert set(rows) == set(range(1, 136)), name
        points = [p for row in rows.values() for p, _, _ in row]
        assert sum(p.startswith("generated_c_") for p in points) == 54, name
        assert points.count("peak") == 135, name
        assert points.count(provider) == 52, name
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
    callbacks = [f for p, f, _ in points if p.startswith("generated_c_")]
    body = [n for p, _, n in points if re.match("math_|oseo_scalar_", p)]
    bound = [n for p, _, n in points if p == provider]
    peak, = [f for p, f, _ in points if p == "peak"]
    return callbacks, peak, max(body, default=1), bound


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
            name = f"{selection}-math-{gc}-{run}.out"
            with open(os.path.join(directory, name)) as file:
                texts.append(file.read())
            assert len(texts[-1].splitlines()) == 108, name
        if texts[0] != texts[1]:
            failures += 1
            print("FAIL", gc, run, "slot-ceiling or depth-ceiling")
table.close()
print("failures", failures)
sys.exit(failures > 0)
