"""Run inside GDB on a linked Linux x86-64 resource executable."""
import gdb

gdb.execute("set pagination off")
gdb.execute("set debuginfod enabled off")
gdb.execute("set env LSAN_OPTIONS detect_leaks=0")
gdb.execute("set disable-randomization off")
gdb.execute("starti", to_string=True)


def register(name):
    return int(gdb.parse_and_eval("$" + name))


dispatch = "oseo_internal_math_builtin_dispatch"
provider = "oseo_internal_number_exponentiate"
entry = "oseo_private_entry_power"
adapter = "oseo_ffi_m5_161_m0_b0"
charge = "oseo_frame_enter"
number = 0
base = 0
events = []


class Edge(gdb.Breakpoint):
    def __init__(self, name):
        super().__init__("*" + name, internal=True)
        self.name = name

    def stop(self):
        global number, base
        sp = register("rsp")
        if self.name == dispatch:
            number += 1
            base = sp
        elif number and self.name == charge:
            if events and events[-1][1] == entry:
                events.append((number, "slots", register("rsi")))
        elif number:
            events.append((number, self.name, base - sp))
        return number == 38 and self.name == terminal


Edge(dispatch)
for n in range(4):
    Edge("generated_c_oseo_function_" + str(n))
Edge(provider)
try:
    gdb.parse_and_eval("&" + adapter)
except gdb.error:
    selected = False
else:
    selected = True
    Edge(entry)
    Edge(charge)
    Edge(adapter)

terminal = adapter if selected else provider
gdb.execute("continue", to_string=True)
assert number == 38 and events[-1][:2] == (38, terminal)
assert sum("generated_c_" in name for _, name, _ in events) == 44
assert sum(name == adapter for _, name, _ in events) == 2 * int(selected)

# Single-step the terminal call, including a forced collection in the
# adapter. Watch for a tail jump through the provider into libm.
incoming = register("rsp")
peak = base - incoming
provider_sp = None
provider_peak = 0
steps = 0
address = int(gdb.parse_and_eval("&" + provider))
while register("rsp") <= incoming:
    sp = register("rsp")
    if register("pc") == address:
        provider_sp = sp
        prefix = base - sp
    if provider_sp is not None:
        if sp <= provider_sp:
            provider_peak = max(provider_peak, base - sp)
        else:
            provider_sp = None
    peak = max(peak, base - sp)
    gdb.execute("stepi", to_string=True)
    steps += 1
    assert steps < 10000000

assert provider_peak > 0
observations = events.copy()
gdb.execute("continue", to_string=True)
assert int(gdb.parse_and_eval("$_exitcode")) == 0

for event in observations:
    print("edge", *event)
print("provider entry", prefix)
print("provider peak", provider_peak, "terminal peak", peak, "steps", steps)
