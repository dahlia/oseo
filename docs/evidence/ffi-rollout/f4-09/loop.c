/*
 * What a program that starts no native operation pays for the completion
 * contract of FFI rollout unit F4-09. The driver uses only interfaces that
 * the runtime had before the contract landed, so the same text builds
 * against the base revision and against the landed one, and
 * landing-cost.ts compares the two outputs.
 *
 * It counts user-mode instructions for three loops and reports the native
 * stack and the frame accounting at the two callback edges of the event
 * loop. The clock is the deterministic adapter, so no wait reaches the
 * kernel and the counts do not depend on the load of the host.
 */
#if defined(__linux__)
#define _GNU_SOURCE
#endif

#include "runtime_internal.h"
#include "runtime_private_realm.h"
#include "deterministic-clock.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

#if defined(__linux__)
#include <linux/perf_event.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <unistd.h>
#endif

enum { ON_TIMER = 1, ON_BARE_TIMER, ON_FULFILLED, ON_REJECTED };
enum { TIMER, FULFILLED, REJECTED, PROMISE, SCRATCH, LIVE_COUNT };

#define TURNS 2000u
#define PROMISES 2000u
#define COLLECTIONS 200u

static OseoValue live[LIVE_COUNT];
static const char *stack_base;
static size_t remaining;
static struct {
    size_t stack;
    size_t slots;
    size_t depth;
    size_t calls;
} edges[2];

static OseoValue require_normal(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoValue function(OseoContext *context, size_t code_id) {
    live[SCRATCH] = require_normal(oseo_environment_create(context, 0u));
    return require_normal(oseo_function_create(context, code_id, live[SCRATCH],
        NULL, 0u, 0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(),
        oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

/* The first call at each edge records where the callback runs. */
static void edge(const OseoContext *context, size_t index) {
    if (edges[index].calls++ != 0u) return;
    edges[index].stack =
        (size_t)(stack_base - (const char *)__builtin_frame_address(0));
    edges[index].slots = context->active_frame_slots;
    edges[index].depth = context->call_depth;
}

static void arm(OseoContext *context) {
    OseoValue timer[2] = {live[TIMER], oseo_number((double)(remaining % 3u))};
    require_normal(oseo_set_timeout(context, 2u, timer));
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments, OseoValue new_target
) {
    (void)receiver;
    (void)argument_count;
    (void)arguments;
    (void)new_target;
    const size_t code = function_object(callee)->code_id;
    switch (code) {
    case ON_TIMER:
        /* One timer task that leaves one promise job behind. */
        edge(context, 0u);
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(context));
        require_normal(oseo_promise_then(context, live[PROMISE],
            live[FULFILLED], live[REJECTED]));
        require_normal(oseo_private_realm_resolve_promise(context,
            live[PROMISE], oseo_number(1.0)));
        /* fall through */
    case ON_BARE_TIMER:
        remaining -= 1u;
        if (remaining != 0u) arm(context);
        break;
    case ON_FULFILLED:
        edge(context, 1u);
        break;
    default:
        assert(code == ON_REJECTED);
        break;
    }
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

#if defined(__linux__)
static int counter = -1;

static void counter_open(void) {
    struct perf_event_attr attributes;
    memset(&attributes, 0, sizeof(attributes));
    attributes.type = PERF_TYPE_HARDWARE;
    attributes.size = sizeof(attributes);
    attributes.config = PERF_COUNT_HW_INSTRUCTIONS;
    attributes.disabled = 1;
    attributes.exclude_kernel = 1;
    attributes.exclude_hv = 1;
    counter = (int)syscall(SYS_perf_event_open, &attributes, 0, -1, -1, 0);
}

static void counter_start(void) {
    if (counter < 0) return;
    (void)ioctl(counter, PERF_EVENT_IOC_RESET, 0);
    (void)ioctl(counter, PERF_EVENT_IOC_ENABLE, 0);
}

static uint64_t counter_stop(void) {
    uint64_t value = 0u;
    if (counter < 0) return 0u;
    (void)ioctl(counter, PERF_EVENT_IOC_DISABLE, 0);
    if (read(counter, &value, sizeof(value)) != (ssize_t)sizeof(value)) {
        return 0u;
    }
    return value;
}
#else
static void counter_open(void) {}
static void counter_start(void) {}
static uint64_t counter_stop(void) { return 0u; }
#endif

static uint64_t run_turns(OseoContext *context, size_t code) {
    live[TIMER] = function(context, code);
    remaining = TURNS;
    arm(context);
    counter_start();
    require_normal(oseo_event_loop_run(context, oseo_undefined()));
    const uint64_t counted = counter_stop();
    assert(remaining == 0u);
    return counted;
}

int main(void) {
    stack_base = __builtin_frame_address(0);
    counter_open();
    OseoContext context;
    DeterministicClock clock;
    oseo_context_init(&context, "loop.c", 6u);
    oseo_context_set_function_dispatcher(&context, dispatch);
    deterministic_clock_init(&clock, 0u, 0.0, NULL, 0u, NULL);
    oseo_context_set_clock(&context, &deterministic_clock_adapter, &clock);
    for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, live, LIVE_COUNT};
    oseo_roots_push(&context, &frame);
    live[FULFILLED] = function(&context, ON_FULFILLED);
    live[REJECTED] = function(&context, ON_REJECTED);

    /* Warm the realm's promise intrinsics outside every measurement. */
    (void)run_turns(&context, ON_TIMER);
    const size_t attempts = context.allocation_attempts;
    const uint64_t bare = run_turns(&context, ON_BARE_TIMER);
    const uint64_t full = run_turns(&context, ON_TIMER);

    counter_start();
    for (size_t i = 0; i < PROMISES; ++i) {
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(&context));
        require_normal(oseo_promise_then(&context, live[PROMISE],
            live[FULFILLED], live[REJECTED]));
        require_normal(oseo_private_realm_resolve_promise(&context,
            live[PROMISE], oseo_number(1.0)));
        require_normal(oseo_jobs_drain(&context));
    }
    const uint64_t promises = counter_stop();
    const size_t allocated = context.allocation_attempts - attempts;

    counter_start();
    for (size_t i = 0; i < COLLECTIONS; ++i) oseo_collect(&context);
    const uint64_t collections = counter_stop();

    printf("context bytes %zu\n", sizeof(OseoContext));
    printf("promise bytes %zu\n", sizeof(OseoPromise));
    printf("allocation attempts %zu\n", allocated);
    printf("timer edge stack %zu slots %zu depth %zu\n", edges[0].stack,
        edges[0].slots, edges[0].depth);
    printf("job edge stack %zu slots %zu depth %zu\n", edges[1].stack,
        edges[1].slots, edges[1].depth);
    printf("instructions bare timer turns %llu\n", (unsigned long long)bare);
    printf("instructions timer turns with a promise job %llu\n",
        (unsigned long long)full);
    printf("instructions promise rounds %llu\n",
        (unsigned long long)promises);
    printf("instructions collections %llu\n",
        (unsigned long long)collections);
    printf("loops %u %u %u\n", TURNS, PROMISES, COLLECTIONS);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return 0;
}
