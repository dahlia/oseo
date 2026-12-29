/* A stack observer for Linux x86-64, after ../../scalar-entry/peaks.c. It
 * breaks on each site's first instruction, then single-steps until the site
 * returns. PROBE_SITES names the two sites, and PROBE_MARKS up to six
 * functions, whose first arrival it also records. All addresses are hex. */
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

enum { capacity = 128, marks = 6, trace_flag = 0x100 };
static unsigned char stack[256 * 1024];
_Static_assert(ATOMIC_INT_LOCK_FREE == 2 && ATOMIC_LONG_LOCK_FREE == 2,
    "Linux x86-64 lock-free counters required");
static _Atomic int count;
static _Atomic int peaks[capacity];
static _Atomic int arrivals[capacity][marks];
static _Atomic unsigned long sites[2], marked[marks], base;

/* Observe saved registers only, without a sanitizer hook. */
__attribute__((no_sanitize("address", "undefined")))
static void sample(int sig, siginfo_t *info, void *context) {
    greg_t *regs = ((ucontext_t *)context)->uc_mcontext.gregs;
    uintptr_t sp = (uintptr_t)regs[REG_RSP];
    uintptr_t ip = (uintptr_t)regs[REG_RIP];
    if (!base) {
        if ((ip != sites[0] && ip != sites[1]) || count >= capacity ||
            sig != SIGTRAP || info->si_code == TRAP_TRACE) _exit(100);
        base = sp;
        regs[REG_EFL] |= trace_flag;
        return;
    }
    if (info->si_code != TRAP_TRACE) _exit(101);
    if (sp > base) {
        regs[REG_EFL] &= ~trace_flag;
        ++count;
        base = 0;
        return;
    }
    if (base - sp > INT32_MAX) _exit(102);
    int depth = (int)(base - sp);
    if (depth > peaks[count]) peaks[count] = depth;
    for (int i = 0; i < marks; ++i) {
        if (marked[i] && ip == marked[i] && !arrivals[count][i]) {
            arrivals[count][i] = depth;
        }
    }
}

static void parse(const char *text, _Atomic unsigned long *out, int limit) {
    for (int i = 0; text && *text && i < limit; ++i) {
        char *end;
        out[i] = strtoul(text, &end, 16);
        text = *end == ',' ? end + 1 : end;
    }
}

__attribute__((constructor))
static void observe(void) {
    if (!getenv("PROBE_SITES")) return;
    parse(getenv("PROBE_SITES"), sites, 2);
    parse(getenv("PROBE_MARKS"), marked, marks);
    stack_t alt = {.ss_sp = stack, .ss_size = sizeof stack};
    struct sigaction action = {
        .sa_sigaction = sample, .sa_flags = SA_SIGINFO | SA_ONSTACK
    };
    sigemptyset(&action.sa_mask);
    if (sigaltstack(&alt, NULL) || sigaction(SIGTRAP, &action, NULL)) abort();
    for (int i = 0; i < 2; ++i) {
        struct perf_event_attr attr = {
            .size = sizeof attr, .type = PERF_TYPE_BREAKPOINT,
            .bp_type = HW_BREAKPOINT_X, .bp_addr = sites[i],
            .bp_len = sizeof(long), .sample_period = 1, .exclude_kernel = 1,
            .exclude_hv = 1, .sigtrap = 1, .remove_on_exec = 1,
        };
        if (syscall(SYS_perf_event_open, &attr, 0, -1, -1, 0) < 0) {
            perror("perf_event_open");
            abort();
        }
    }
}

__attribute__((destructor))
static void report(void) {
    if (!sites[0]) return;
    if (base || !count) abort();
    for (int i = 0; i < count; ++i) {
        fprintf(stderr, "%d", peaks[i]);
        for (int j = 0; j < marks; ++j)
            fprintf(stderr, "\t%d", arrivals[i][j]);
        fputc('\n', stderr);
    }
}
