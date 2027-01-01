/* macos-aarch64 counterpart of ../observe.c. Only the main thread takes
 * debug exceptions. A second thread reads its registers on a separate stack.
 * Generate exceptions.c from the SDK's exc.defs with mig before compiling. */
#include <mach/mach.h>
#include <mach-o/dyld.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include "exceptions.c"

enum { watches = 32, calls = 4096, events = 8192 };
static mach_port_t port, target;
static uint64_t addresses[watches];
static char names[watches][64];
static int watched;
static struct { uint64_t pc, sp; } stack[calls];
static int depth, dispatch;
static uint64_t peak, steps, previous, previous_sp, previous_lr;
static uint64_t expected_pc;
static int branch;
static uint32_t op;
static struct event {
    int dispatch, watch;
    uint64_t bytes, extra;
} logbook[events];
static atomic_int count;

static void check(kern_return_t result) {
    if (result != KERN_SUCCESS) {
        fprintf(stderr, "Mach: %s\n", mach_error_string(result));
        _exit(100);
    }
}

/* Set exactly one of the entry breakpoint and hardware single-step.
 * BCR: all four instruction bytes, user mode, enabled. */
static void arm(int stepping) {
    arm_debug_state64_t state = {0};
    if (stepping) {
        /* Switching directly to SS can lose the step after the first
         * instruction on M1. Clear the hardware breakpoint first. */
        if (!steps)
            check(thread_set_state(target, ARM_DEBUG_STATE64,
                (thread_state_t)&state, ARM_DEBUG_STATE64_COUNT));
        state.__mdscr_el1 = 1;
    } else {
        state.__bvr[0] = addresses[0];
        state.__bcr[0] = (15 << 5) | (2 << 1) | 1;
    }
    check(thread_set_state(target, ARM_DEBUG_STATE64, (thread_state_t)&state,
        ARM_DEBUG_STATE64_COUNT));
}

static int links(uint32_t op) {
    return (op & 0xfc000000) == 0x94000000 ||  /* BL */
        (op & 0xfffffc1f) == 0xd63f0000 ||     /* BLR */
        (op & 0xfffff81f) == 0xd63f081f ||     /* BLRAAZ, BLRABZ */
        (op & 0xfffff800) == 0xd73f0800;       /* BLRAA, BLRAB */
}

/* Decode the signed word offset with unsigned arithmetic. */
static uint64_t destination(uint32_t field, int bits) {
    uint64_t sign = 1ULL << (bits - 1);
    uint64_t offset = field & (2 * sign - 1);
    return previous + ((offset ^ sign) - sign) * 4;
}

static uint64_t reg_value(const arm_thread_state64_t *state, unsigned reg) {
    if (reg < 29) return state->__x[reg];
    if (reg == 29) return arm_thread_state64_get_fp(*state);
    if (reg == 30) return arm_thread_state64_get_lr(*state);
    return 0; /* XZR */
}

static int condition(unsigned code, unsigned flags) {
    int n = (flags >> 31) & 1, z = (flags >> 30) & 1;
    int c = (flags >> 29) & 1, v = (flags >> 28) & 1;
    int tests[] = {z, c, n, v, c && !z, n == v, n == v && !z};
    return code >= 14 || (tests[code >> 1] ^ (code & 1));
}

/* Require the exact successor. Accepting either side of a conditional
 * branch could conceal an omitted call through its return. */
static uint64_t successor(const arm_thread_state64_t *state) {
    branch = 1;
    if ((op & 0x7c000000) == 0x14000000) /* B, BL */
        return destination(op, 26);
    if ((op & 0xfe000000) == 0xd6000000) {
        unsigned reg = (op >> 5) & 31;
        /* RETAA and RETAB encode 31 and take the link register. */
        uint64_t addr = reg_value(state, reg == 31 ? 30 : reg);
        /* Strip the signature from our copy of the code address. */
        __asm__("xpaci %0" : "+r"(addr));
        return addr;
    }
    int nonzero = (op >> 24) & 1;
    if ((op & 0xff000000) == 0x54000000) { /* B.cond */
        if (condition(op & 15, state->__cpsr))
            return destination(op >> 5, 19);
    } else if ((op & 0x7e000000) == 0x34000000) { /* CBZ, CBNZ */
        uint64_t value = reg_value(state, op & 31);
        if (!(op >> 31)) value = (uint32_t)value;
        if ((value != 0) == nonzero) return destination(op >> 5, 19);
    } else if ((op & 0x7e000000) == 0x36000000) { /* TBZ, TBNZ */
        unsigned bit = ((op >> 26) & 32) | ((op >> 19) & 31);
        if (((reg_value(state, op & 31) >> bit) & 1) == nonzero)
            return destination(op >> 5, 14);
    } else branch = 0;
    return previous + 4;
}

static void record(int watch, uint64_t bytes, uint64_t extra) {
    int i = count;
    if (i >= events) _exit(101);
    logbook[i] = (struct event){dispatch, watch, bytes, extra};
    count = i + 1;
}

static void sample(uint64_t pc, uint64_t sp, uint64_t lr,
    const arm_thread_state64_t *state) {
    /* A step can trap again at the same instruction, including just
     * after the last return. Do not consume a call or return twice. */
    if (pc == previous) {
        if (sp != previous_sp || lr != previous_lr) _exit(110);
        arm(depth != 0);
        return;
    }
    if (!depth) {
        if (pc != addresses[0]) _exit(102);
        ++dispatch;
        peak = steps = 0;
        stack[0].sp = sp;
        stack[0].pc = lr;
        depth = 1;
    } else {
        ++steps;
        if (pc != expected_pc || (branch && sp != previous_sp)) _exit(114);
        if (links(op)) {
            if (lr != previous + 4 || depth >= calls) _exit(103);
            stack[depth].sp = sp;
            stack[depth++].pc = lr;
        } else {
            /* RET, RETAA and RETAB must reach the saved continuation.
             * Apple ASan calls outlined epilogues that restore the
             * caller's SP before returning. Only the outer dispatch
             * must always restore its own entry SP. */
            int ret = (op & 0xfffffc1f) == 0xd65f0000 ||
                op == 0xd65f0bff || op == 0xd65f0fff;
            if (pc == stack[depth - 1].pc &&
                (ret || sp == stack[depth - 1].sp)) {
                if (--depth == 0) {
                    if (sp != stack[0].sp) _exit(112);
                    record(0, peak, steps);
                }
            } else if (ret) _exit(104);
        }
    }
    if (depth && steps) {
        if (sp > stack[0].sp || pc == addresses[0]) _exit(105);
        uint64_t bytes = stack[0].sp - sp;
        if (bytes > peak) peak = bytes;
        for (int i = 1; i < watched; ++i)
            if (pc == addresses[i]) record(i, bytes, depth);
    }
    previous_sp = sp;
    previous_lr = lr;
    previous = pc;
    if (depth) {
        memcpy(&op, (void *)pc, sizeof op);
        expected_pc = successor(state);
    }
    arm(depth != 0);
}

kern_return_t catch_exception_raise_state(mach_port_t receiver,
    exception_type_t type, exception_data_t code, mach_msg_type_number_t n,
    int *flavor, thread_state_t old, mach_msg_type_number_t size,
    thread_state_t next, mach_msg_type_number_t *out) {
    if (receiver != port || type != EXC_BREAKPOINT || n != 2 ||
        code[0] != EXC_ARM_BREAKPOINT || *flavor != ARM_THREAD_STATE64 ||
        size != ARM_THREAD_STATE64_COUNT) _exit(106);
    arm_thread_state64_t state;
    memcpy(&state, old, sizeof state);
    uint64_t pc = arm_thread_state64_get_pc(state);
    /* exc.defs carries the low 32 bits of the breakpoint address.
     * A step has subcode zero. Either trap may repeat at entry. */
    if (code[1] != 0) {
        if (pc != addresses[0] || (uint32_t)code[1] != (uint32_t)pc)
            _exit(111);
    } else if (!depth && pc != previous) _exit(113);
    sample(pc, arm_thread_state64_get_sp(state),
        arm_thread_state64_get_lr(state), &state);
    memcpy(next, old, sizeof state);
    *out = size;
    return KERN_SUCCESS;
}

/* The generated server also declares these unused exception behaviors. */
kern_return_t catch_exception_raise(mach_port_t p, mach_port_t t,
    mach_port_t task, exception_type_t type, exception_data_t code,
    mach_msg_type_number_t n) {
    _exit(107);
}

kern_return_t catch_exception_raise_state_identity(mach_port_t p,
    mach_port_t t, mach_port_t task, exception_type_t type,
    exception_data_t code, mach_msg_type_number_t n, int *flavor,
    thread_state_t old, mach_msg_type_number_t size, thread_state_t next,
    mach_msg_type_number_t *out) {
    _exit(108);
}

static void *serve(void *unused) {
    check(mach_msg_server(exc_server, 4096, port, 0));
    _exit(109);
}

__attribute__((constructor))
static void observe(void) {
    const char *path = getenv("OBSERVE");
    if (!path) return;
    FILE *file = fopen(path, "r");
    if (!file) abort();
    while (watched < watches &&
        fscanf(file, "%llx %63s", &addresses[watched], names[watched]) == 2) {
        addresses[watched++] += _dyld_get_image_vmaddr_slide(0);
    }
    if (!watched || !feof(file) || fclose(file)) abort();
    target = mach_thread_self();
    check(mach_port_allocate(mach_task_self(), MACH_PORT_RIGHT_RECEIVE,
        &port));
    check(mach_port_insert_right(mach_task_self(), port, port,
        MACH_MSG_TYPE_MAKE_SEND));
    pthread_t server;
    if (pthread_create(&server, NULL, serve, NULL)) abort();
    check(thread_set_exception_ports(target, EXC_MASK_BREAKPOINT, port,
        EXCEPTION_STATE, ARM_THREAD_STATE64));
    arm(0);
}

__attribute__((destructor))
static void report(void) {
    for (int i = 0; i < count; ++i) {
        struct event e = logbook[i];
        fprintf(stderr, "%d %s %llu %llu\n", e.dispatch,
            e.watch ? names[e.watch] : "peak", e.bytes, e.extra);
    }
}
