/* Separate Linux x86-64 observer. No calls from the measured program.
 * Trigger on the dispatcher's first instruction, then single-step until
 * return. Signal frames live on a separate stack. Fail closed on any gap.
 */
#define _GNU_SOURCE
#include <linux/hw_breakpoint.h>
#include <linux/perf_event.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <ucontext.h>
#include <unistd.h>

enum { capacity = 256, trace_flag = 0x100 };
static unsigned char stack[256 * 1024];
/* Every object shared with the signal handler must be lock-free. */
_Static_assert(ATOMIC_INT_LOCK_FREE == 2 && ATOMIC_LONG_LOCK_FREE == 2,
    "Linux x86-64 lock-free counters required");
static _Atomic int count;
static _Atomic int peaks[capacity];
static _Atomic int steps[capacity];
static _Atomic unsigned long entry, base;

/* Observe saved registers only. A sanitizer hook here could re-enter
 * intercepted library routines in the middle of an instruction trace. */
__attribute__((no_sanitize("address", "undefined")))
static void sample(int sig, siginfo_t *info, void *context) {
    greg_t *regs = ((ucontext_t *)context)->uc_mcontext.gregs;
    uintptr_t sp = regs[REG_RSP];
    if (!base) {
        if ((uintptr_t)regs[REG_RIP] != entry || count >= capacity ||
            sig != SIGTRAP || info->si_code == TRAP_TRACE) _exit(100);
        base = sp;
        regs[REG_EFL] |= trace_flag;
    } else {
        if (info->si_code != TRAP_TRACE || steps[count] == INT32_MAX)
            _exit(101);
        ++steps[count];
        if (sp > base) {
            regs[REG_EFL] &= ~trace_flag;
            ++count;
            base = 0;
        } else {
            if (base - sp > INT32_MAX) _exit(102);
            if (base - sp > (uintptr_t)peaks[count])
                peaks[count] = (int)(base - sp);
        }
    }
}

__attribute__((constructor))
static void observe(void) {
    const char *address = getenv("SCALAR_DISPATCH");
    if (!address) return;
    entry = strtoul(address, NULL, 16);
    stack_t alt = {.ss_sp = stack, .ss_size = sizeof stack};
    struct sigaction action = {
        .sa_sigaction = sample, .sa_flags = SA_SIGINFO | SA_ONSTACK
    };
    sigemptyset(&action.sa_mask);
    if (sigaltstack(&alt, NULL) || sigaction(SIGTRAP, &action, NULL)) abort();
    struct perf_event_attr attr = {
        .size = sizeof attr, .type = PERF_TYPE_BREAKPOINT,
        .bp_type = HW_BREAKPOINT_X, .bp_addr = entry, .bp_len = sizeof(long),
        .sample_period = 1, .exclude_kernel = 1, .exclude_hv = 1,
        .sigtrap = 1, .remove_on_exec = 1,
    };
    if (syscall(SYS_perf_event_open, &attr, 0, -1, -1, 0) < 0) {
        perror("perf_event_open");
        abort();
    }
}

__attribute__((destructor))
static void report(void) {
    if (!entry) return;
    if (base || !count) abort();
    for (int i = 0; i < count; ++i)
        fprintf(stderr, "edge %d peak %d steps %d\n", i + 1,
            peaks[i], steps[i]);
}
