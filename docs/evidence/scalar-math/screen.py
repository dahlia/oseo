"""Print the C control's stack for each call in screen.js.

    python3 screen.py DIRECTORY

DIRECTORY holds checked/, optimized/, and gcc/, each with c-screen from
build.ts. Each cell is the peak stack-pointer displacement in bytes from the
dispatcher's first instruction. A second figure is the displacement at the
first instruction of the compiled conversion.
"""
import os
import subprocess
import sys

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE, which drops the checks.")

calls = {
    "number": "isSafeInteger, parseInt, parseInt*",
    "object": "is, keys",
    "map": "Map, set",
    "date": "UTC, UTC*",
    "array": "at, at*",
    "string": "slice, slice*, fromCharCode, fromCharCode*, isWellFormed, "
    "isWellFormed*, replace, replace*",
    "data_view": "DataView, setInt8, setInt8*",
    "array_buffer": "ArrayBuffer, ArrayBuffer, ArrayBuffer*",
    "json": "parse, parse*",
    "regexp": "RegExp, RegExp*, escape",
    "typed_array": "Uint8Array, fromHex",
    "uri": "escape, escape*, decodeURIComponent",
    "math": "fround, fround*, f16round, atan2, atan2*, pow, pow*, sqrt, "
    "hypot, max, random, sumPrecise, round, round*, sign, sign*, clz32, "
    "clz32*, imul, imul*",
}
builds = ("checked", "optimized", "gcc")


def symbols(path):
    lines = subprocess.check_output(["nm", path], text=True).splitlines()
    return {f[2]: f[0] for f in map(str.split, lines) if len(f) == 3}


def observe(path, family):
    table = symbols(path)
    names = [f"oseo_internal_{family}_builtin_dispatch"]
    names += [f"generated_c_oseo_function_{i}" for i in range(3)]
    watch = path + ".watch"
    with open(watch, "w") as file:
        file.writelines(f"{table[n]} {n}\n" for n in names)
    run = subprocess.run(
        [path], env={**os.environ, "OBSERVE": watch}, text=True,
        capture_output=True, check=True)
    assert run.stdout == "done\n"
    rows = {}
    for line in run.stderr.splitlines():
        number, name, figure, _ = line.split()
        rows.setdefault(int(number), {}).setdefault(name[:4], int(figure))
    return [rows[i + 1] for i in range(len(rows))]


for family, text in calls.items():
    names = text.split(", ")
    columns = [observe(os.path.join(sys.argv[1], b, "c-screen"), family)
               for b in builds]
    assert all(len(c) == len(names) for c in columns), (
        family, [len(c) for c in columns])
    for i, name in enumerate(names):
        cells = []
        for column in columns:
            row = column[i]
            assert ("gene" in row) == name.endswith("*"), (family, name, row)
            cells.append("/".join(str(row[k]) for k in ("peak", "gene")
                                  if k in row))
        print(family, name, *cells)
