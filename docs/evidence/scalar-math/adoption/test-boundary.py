"""Prove the scorer with six control runs per case and edited copies."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE.")

source = Path(sys.argv[1])
scorer = Path(__file__).with_name("boundary.py")


def check(case, status, match):
    run = subprocess.run([sys.executable, scorer, base],
                         capture_output=True, text=True)
    if run.returncode != status or match not in run.stdout:
        sys.exit(f"{case}\n{run.stdout}\n{run.stderr}")
    if not status:
        print(run.stdout, end="")
    print(case, "OK", status, match)


def copy_controls():
    for build in ("optimized", "checked", "clang"):
        target = base / build
        target.mkdir()
        extensions = ["rows", "watch", "out"]
        if build != "clang":
            extensions += ["watch.paths", "watch.heap"]
        for program in ("math", "mixed"):
            for gc in ("ordinary", "forced"):
                for n in range(6):
                    label = f"{program}-{gc}"
                    side = "c" if n < 3 else "ts"
                    for ext in extensions:
                        file = f"c-{label}-{n + 1}.{ext}"
                        dest = f"{side}-{label}-{n % 3 + 1}.{ext}"
                        shutil.copyfile(source / build / file, target / dest)


def read(file):
    return [line.split() for line in file.read_text().splitlines()]


def write(file, rows):
    file.write_text("".join(" ".join(row) + "\n" for row in rows))


def add(row, index, n):
    row[index] = str(int(row[index]) + n)


def first(rows, tag):
    return next(i for i, row in enumerate(rows) if row[0] == tag)


with tempfile.TemporaryDirectory() as work:
    base = Path(work)
    copy_controls()
    check("C against C", 0, "whole above equal below")
    prefix = base / "optimized/ts-math-ordinary-1.watch"
    paths, heap = Path(str(prefix) + ".paths"), Path(str(prefix) + ".heap")
    x, h = read(paths), read(heap)
    original_x, original_h = paths.read_text(), heap.read_text()
    edge = first(x, "exit")
    a = first(h, "1")
    assert h[a][1] == "calloc" and h[a + 1][1] == "free"
    assert x[edge][-2:] == ["3", "8"]
    add(x[0], 3, 16)
    write(paths, x)
    check("bigger executable frame", 1, "ordinary 1 local")
    add(x[0], 3, -16)
    add(x[edge], 2, 16)
    write(paths, x)
    check("bigger frame only at the first exit", 1, "ordinary 1 1 ")
    add(x[edge], 2, -16)
    for arg in (0, 1):
        add(h[a], 2 + arg, 1)
        add(x[edge], 9 + arg, 1)
        write(heap, h)
        write(paths, x)
        check(f"changed calloc operand {arg}", 1, "allocations")
        add(h[a], 2 + arg, -1)
        add(x[edge], 9 + arg, -1)
    write(paths, x)

    site = first(h, "site")
    for callee, field, value, status in (
        ("malloc", 3, "oseo_internal_allocate_heap_bytes+dead", 1),
        ("acos", 3, "other+0", 2),
        ("ldexp", 4, "999", 1),
    ):
        i = next(i for i, r in enumerate(x[edge:]) if r[8] == callee + "+0")
        old = h[site + i][field]
        h[site + i][field] = value
        write(heap, h)
        check("changed " + callee, status,
              "operations" if status == 1 else "UNRESOLVED")
        h[site + i][field] = old
    heap.write_text(original_h)
    acos = next(row for row in x[edge:] if row[8] == "acos+0")
    acos[8] = "unknown+0"
    write(paths, x)
    check("unmapped operation", 2, "UNRESOLVED")
    acos[8] = "acos+0"

    for build in ("optimized", "clang"):
        rows = base / build / "ts-math-ordinary-1.rows"
        original = rows.read_text()
        data = read(rows)
        add(next(row for row in data if row[1] == "peak"), 2, 1024)
        write(rows, data)
        if build == "optimized":
            add(x[0], 2, 1024)
            write(paths, x)
            check("diagnostic whole peak", 0, "whole above equal below")
            add(x[0], 2, -1024)
            write(paths, x)
        else:
            check("deciding whole peak", 1, "ordinary 1 peak-stack")
        rows.write_text(original)

    # Two consecutive, non-null frees at the same dispatch.
    i, j = first(h, "11"), first(h, "12")
    assert h[i][1] == h[j][1] == "free" and j == i + 1
    assert h[i][2] != h[j][2] and "0" not in (h[i][2], h[j][2])
    h[i][2], h[j][2] = h[j][2], h[i][2]
    write(heap, h)
    check("reversed free identities", 1, "allocations")
    h = [line.split() for line in original_h.splitlines()]

    # Duplicate the entire first calloc/free pair, preserving consistency
    # across both files. Reuse the address only after the first free.
    x[edge:edge] = x[edge:edge + 2]
    site = first(h, "site")
    h[site:site] = [r.copy() for r in h[site:site + 2]]
    for row in h[site + 2:-1]:
        add(row, 1, 2)
    h[a:a] = [r.copy() for r in h[a:a + 2]]
    for row in h[a + 2:first(h, "local")]:
        if row[0] != "0":
            add(row, 0, 2)
    add(h[-1], 1, 2)
    add(h[-1], 2, 2)
    write(paths, x)
    write(heap, h)
    check("extra allocation", 1, "operations")
    heap.write_text(original_h)
    paths.unlink()
    check("missing trace", 2, "UNRESOLVED")
    paths.write_text(original_x.rsplit("\n", 2)[0] + "\n")
    check("truncated trace", 2, "UNRESOLVED")
