"""Observe one executable of the math program and check it for gaps.

    python3 measure.py EXECUTABLE ordinary|forced RUN

EXECUTABLE ends in -math or -mixed, which selects the expected counts. It
writes EXECUTABLE-GC-RUN.rows and EXECUTABLE-GC-RUN.out.
"""
import os
import re
import subprocess
import sys

if not __debug__:
    sys.exit("Run without PYTHONOPTIMIZE, which drops the checks.")

path, gc, run = sys.argv[1:]
dispatcher = "oseo_internal_math_builtin_dispatch"
provider = "oseo_internal_number_to_uint32"
# The program after the last hyphen selects what to expect.
if path.rpartition("-")[2] == "mixed":
    # The compiler may inline valueOf() into the first user function.
    callbacks = ["oseo_dispatch_function"]
    peaks, entries, printed = 94, 10, 1
else:
    # Four conversion or iterator callbacks and check(), which no dispatch
    # calls.
    callbacks = [f"generated_c_oseo_function_{i}" for i in range(5)]
    # 37 siblings, 17 primitive calls, and 81 of the 108 limit cases. The
    # other 27 cases stop at the call-depth limit before the dispatcher.
    peaks, entries, printed = 135, 54, 108
# Any function that can hold a numeric body, with GCC's clone suffixes.
body = re.compile(
    r"(math_(call|unary_value|round|sign|clz32|imul)|oseo_scalar_\w+)(\.|$)")

symbols = {}
for line in subprocess.check_output(["nm", path], text=True).splitlines():
    fields = line.split()
    if len(fields) == 3 and fields[1] in "tT":
        name = fields[2]
        if sys.platform == "darwin" and name.startswith("_"):
            name = name[1:]
        symbols[name] = fields[0]
names = [dispatcher, provider, *callbacks]
names += sorted(name for name in symbols if body.match(name))
output = f"{path}-{gc}-{run}"
with open(output + ".watch", "w") as file:
    file.writelines(f"{symbols[name]} {name}\n" for name in names)
environment = {**os.environ, "OBSERVE": output + ".watch"}
if sys.platform == "darwin":
    environment["DYLD_BIND_AT_LAUNCH"] = "1"
elif path.endswith("-mixed"):
    # Otherwise the dynamic linker resolves floor() and sqrt() inside their
    # first dispatch, and its stack varies from run to run.
    environment["LD_BIND_NOW"] = "1"
if gc == "forced":
    environment["OSEO_GC_EVERY_SAFEPOINT"] = "1"
else:
    assert gc == "ordinary"
    environment.pop("OSEO_GC_EVERY_SAFEPOINT", None)
with open(output + ".out", "w") as out, open(output + ".rows", "w") as rows:
    subprocess.run([path], env=environment, stdout=out, stderr=rows,
                   check=True)
with open(output + ".rows") as file:
    lines = [line.split() for line in file]
assert sum(name == "peak" for _, name, *_ in lines) == peaks
assert sum(name in callbacks for _, name, *_ in lines) == entries
with open(output + ".out") as file:
    assert len(file.readlines()) == printed
