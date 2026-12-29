/* Linux x86-64 observer. It single-steps each dispatch from its first
 * instruction until it returns, and writes one line per dispatch or watched
 * function. The measured program never calls it. Any gap ends the process.
 *
 * OBSERVE names a file with one "ADDRESS NAME" pair in each line. The first
 * pair is the dispatcher. The others are functions to watch. NEST counts the
 * calls that are live, with the dispatcher as 1. A tail jump adds none.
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

enum {
    dispatches = 1024, events = 8192, watches = 32, calls = 4096,
    trace_flag = 0x100
};
_Static_assert(ATOMIC_INT_LOCK_FREE == 2 && ATOMIC_LONG_LOCK_FREE == 2,
    "Linux x86-64 lock-free counters required");

static unsigned char stack[256 * 1024];
static char names[watches][64];
static unsigned long addresses[watches];
static int watched;
static _Atomic unsigned long base, previous_sp, previous_pc;
static _Atomic int count, event_count, nest;
static _Atomic int peaks[dispatches], steps[dispatches];
static _Atomic int event_dispatch[events], event_watch[events];
static _Atomic int event_prefix[events], event_nest[events];
static _Atomic unsigned long entries[calls];

/* A call instruction, with the prefixes these compilers emit. */
__attribute__((no_sanitize("address", "undefined")))
static int is_call(uintptr_t pc) {
    const unsigned char *code = (const unsigned char *)pc;
    while (*code == 0x3e || *code == 0xf2 || *code == 0x66 ||
        *code == 0x67) ++code;
    if (*code == 0xe8) return 1;
    if ((*code & 0xf0) == 0x40) ++code;
    return *code == 0xff && (code[1] & 0x38) == 0x10;
}

__attribute__((no_sanitize("address", "undefined")))
static void sample(int sig, siginfo_t *info, void *context) {
    greg_t *regs = ((ucontext_t *)context)->uc_mcontext.gregs;
    uintptr_t sp = (uintptr_t)regs[REG_RSP];
    uintptr_t pc = (uintptr_t)regs[REG_RIP];
    if (!base) {
        if (pc != addresses[0] || count >= dispatches || sig != SIGTRAP ||
            info->si_code == TRAP_TRACE) _exit(100);
        base = sp;
        nest = 1;
        entries[0] = sp;
        regs[REG_EFL] |= trace_flag;
    } else {
        if (info->si_code != TRAP_TRACE || steps[count] == INT32_MAX)
            _exit(101);
        ++steps[count];
        if (sp > base) {
            regs[REG_EFL] &= ~trace_flag;
            ++count;
            base = 0;
            return;
        }
        if (base - sp > INT32_MAX) _exit(102);
        if (base - sp > (uintptr_t)peaks[count])
            peaks[count] = (int)(base - sp);
        while (nest > 1 && sp > entries[nest - 1]) --nest;
        if (sp == previous_sp - 8 && is_call(previous_pc)) {
            if (nest >= calls) _exit(103);
            entries[nest] = sp;
            ++nest;
        }
        for (int i = 1; i < watched; ++i) {
            if (pc != addresses[i]) continue;
            int slot = event_count;
            if (slot >= events) _exit(104);
            event_dispatch[slot] = count;
            event_watch[slot] = i;
            event_prefix[slot] = (int)(base - sp);
            event_nest[slot] = nest;
            ++event_count;
        }
    }
    previous_sp = sp;
    previous_pc = pc;
}

__attribute__((constructor))
static void observe(void) {
    const char *path = getenv("OBSERVE");
    if (!path) return;
    FILE *file = fopen(path, "r");
    if (!file) abort();
    while (watched < watches &&
        fscanf(file, "%lx %63s", &addresses[watched], names[watched]) == 2)
        ++watched;
    if (!watched || !feof(file) || fclose(file)) abort();
    stack_t alt = {.ss_sp = stack, .ss_size = sizeof stack};
    struct sigaction action = {
        .sa_sigaction = sample, .sa_flags = SA_SIGINFO | SA_ONSTACK
    };
    sigemptyset(&action.sa_mask);
    if (sigaltstack(&alt, NULL) || sigaction(SIGTRAP, &action, NULL)) abort();
    struct perf_event_attr attr = {
        .size = sizeof attr, .type = PERF_TYPE_BREAKPOINT,
        .bp_type = HW_BREAKPOINT_X, .bp_addr = addresses[0],
        .bp_len = sizeof(long), .sample_period = 1, .exclude_kernel = 1,
        .exclude_hv = 1, .sigtrap = 1, .remove_on_exec = 1,
    };
    if (syscall(SYS_perf_event_open, &attr, 0, -1, -1, 0) < 0) {
        perror("perf_event_open");
        abort();
    }
}

__attribute__((destructor))
static void report(void) {
    if (!watched) return;
    if (base) abort();
    int next = 0;
    for (int i = 0; i < count; ++i) {
        for (; next < event_count && event_dispatch[next] == i; ++next)
            fprintf(stderr, "%d %s %d %d\n", i + 1, names[event_watch[next]],
                event_prefix[next], event_nest[next]);
        fprintf(stderr, "%d peak %d %d\n", i + 1, peaks[i], steps[i]);
    }
}
