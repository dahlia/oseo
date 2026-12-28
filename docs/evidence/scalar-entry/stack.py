"""Run inside GDB on the saved Linux x86-64 probe executable."""
import gdb

gdb.execute("set pagination off")
gdb.execute("set debuginfod enabled off")
gdb.execute("set env LSAN_OPTIONS detect_leaks=0")
gdb.execute("set disable-randomization off")
gdb.execute("starti", to_string=True)

dispatch = "oseo_internal_math_builtin_dispatch"
number = 0
base = 0
events = []


def rsp():
    return int(gdb.parse_and_eval("$rsp"))


class Edge(gdb.Breakpoint):
    def __init__(self, name):
        super().__init__("*" + name, internal=True)
        self.name = name

    def stop(self):
        global number, base
        if self.name == dispatch:
            number += 1
            base = rsp()
            return 38 <= number <= 41
        if number:
            events.append((number, self.name, base - rsp()))
        return False


Edge(dispatch)
for i in range(4):
    Edge("generated_c_oseo_function_" + str(i))
try:
    gdb.parse_and_eval("&scalar_floor")
except gdb.error:
    selected = False
else:
    selected = True
    Edge("scalar_floor")

for index in range(38, 42):
    gdb.execute("continue", to_string=True)
    assert number == index
    peak = 0
    steps = 0
    while rsp() <= base:
        peak = max(peak, base - rsp())
        gdb.execute("stepi", to_string=True)
        steps += 1
        assert steps < 1000000
    events.append((number, "terminal", peak))
gdb.execute("continue", to_string=True)
assert int(gdb.parse_and_eval("$_exitcode")) == 0
assert number == 122
for event in events:
    print("edge", *event)
assert sum("generated_c_" in name for _, name, _ in events) == 54
floor_calls = [i for i, name, _ in events if name == "scalar_floor"]
assert len(floor_calls) == 13 * int(selected)
print("complete")
