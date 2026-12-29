/* Native driver for the completion contract of FFI rollout unit F4-09. */
#if defined(__linux__)
#define _GNU_SOURCE
#elif defined(__APPLE__)
#define _DARWIN_C_SOURCE
#endif

#include "runtime_internal.h"
#include "runtime_private_operation.h"
#include "runtime_private_realm.h"
#include "deterministic-completion.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#if defined(__linux__)
#include <fcntl.h>
#include <unistd.h>
#endif

/*
 * Every scenario runs through one of three paths. The native path calls
 * the bridge and a C mapping directly, so the same scenarios can be
 * compiled with ThreadSanitizer and no generated code. The entry path
 * starts and cancels through a compiled TypeScript entry and its generated
 * adapters, and settles through a second compiled entry. In both, C glue
 * creates the promise and prepares the operation around it. The wrapper
 * path has no such glue: a compiled wrapper creates the promise, offers
 * the operation, and starts it in one binding call that claims the offer.
 */
typedef struct {
    const char *name;
    /*
     * Leaves the start's status and token in `started`. The glue calls it
     * between preparing the operation and abandoning an unpublished one.
     * A path that begins on its own has none.
     */
    OseoResult (*start)(OseoContext *context, int tag);
    /* Replaces the glue: leaves the promise in `live[PROMISE]` as well. */
    OseoResult (*begin)(OseoContext *context, int tag);
    bool (*cancel)(OseoContext *context, uint64_t token);
    OseoCompletionSettle settle;
} Path;

#ifndef COMPLETION_NATIVE_ONLY
OseoResult oseo_private_entry_ffi_completion_bridge(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_completion_settle(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_completion_wrapper(
    OseoContext *, OseoValue, size_t, const OseoValue *);
#endif

/* Functions the driver's dispatcher implements. */
enum {
    FULFILLED_A = 1,
    REJECTED_A,
    FULFILLED_B,
    REJECTED_B,
    TIMER_A,
    TIMER_B,
    THEN_GETTER,
    THENABLE_THEN,
    SET_TIMER,
    TIMER_START,
    SWAP_TIMER,
};

/* Milliseconds between the deadlines of the swapped-descriptor check. */
enum { SWAP_DEADLINE = 150 };

/* Rooted values. */
enum {
    PROMISE = 0,
    FALLBACK,
    REASON,
    SNAPSHOT,
    ARGUMENT_0,
    ARGUMENT_1,
    ARGUMENT_2,
    ARGUMENT_3,
    ARGUMENT_4,
    ARGUMENT_5,
    SCRATCH,
    SCRATCH_KEY,
    THEN_FUNCTION,
    FIRST_PROMISE,
    EVENT_BASE,
    EVENT_LIMIT = EVENT_BASE + 16,
    LIVE_COUNT = EVENT_LIMIT,
};

typedef struct {
    OseoContext context;
    DeterministicClock clock;
    OseoRootFrame frame;
} World;

static OseoValue live[LIVE_COUNT];
static const Path *path;
/* Whether the worlds of the current pass collect at every safepoint. */
static bool collecting;
static int event_codes[EVENT_LIMIT - EVENT_BASE];
static size_t event_count;
static size_t then_reads;
static bool then_is_callable;
/* Whether a read of `then` first queues an ordinary promise job. */
static bool then_queues_job;
static struct {
    int status;
    uint64_t token;
} started;

static OseoValue require_normal(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

/* The scheduler clock when the last reaction of a completion ran. */
static uint64_t settled_at;
/* Set by the producer of the swapped-descriptor check after its post. */
static atomic_bool swap_posted;
static size_t swap_timers;

static void record(int code, OseoValue value) {
    assert(event_count < (size_t)(EVENT_LIMIT - EVENT_BASE));
    event_codes[event_count] = code;
    live[EVENT_BASE + event_count] = value;
    event_count += 1u;
}

static OseoValue ascii(OseoContext *context, const char *text) {
    return require_normal(oseo_internal_ascii_string(context, text));
}

static OseoValue function(OseoContext *context, size_t code_id) {
    live[SCRATCH] = require_normal(oseo_environment_create(context, 0u));
    return require_normal(oseo_function_create(context, code_id, live[SCRATCH],
        NULL, 0u, 0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(),
        oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

static OseoResult start_in_timer(OseoContext *context);

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments, OseoValue new_target
) {
    (void)receiver;
    (void)new_target;
    OseoResult result = {OSEO_STATUS_NORMAL, oseo_undefined()};
    const size_t code = function_object(callee)->code_id;
    switch (code) {
    case FULFILLED_A:
    case REJECTED_A:
    case FULFILLED_B:
    case REJECTED_B:
        settled_at = context->clock_milliseconds;
        record((int)code, argument_count == 0u ? oseo_undefined() :
            arguments[0]);
        return result;
    case TIMER_A:
    case TIMER_B:
        record((int)code, oseo_undefined());
        return result;
    case SET_TIMER: {
        /* A reaction of a delivered completion schedules a timer. */
        OseoValue timer[2] = {function(context, TIMER_A), oseo_number(5.0)};
        OseoRootFrame frame = {NULL, timer, 2u};
        oseo_roots_push(context, &frame);
        result = oseo_set_timeout(context, 2u, timer);
        oseo_roots_pop(context, &frame);
        record(SET_TIMER, oseo_undefined());
        return result;
    }
    case TIMER_START:
        record(TIMER_START, oseo_undefined());
        return start_in_timer(context);
    case SWAP_TIMER: {
        /*
         * A post whose wakeup failed is delivered at the next deadline, so
         * the loop keeps one until the producer has posted. A producer
         * that the host delays past a deadline cannot leave the owner in a
         * wait that nothing ends.
         */
        swap_timers += 1u;
        if (atomic_load(&swap_posted)) return result;
        OseoValue timer[2] = {
            function(context, SWAP_TIMER),
            oseo_number((double)SWAP_DEADLINE),
        };
        OseoRootFrame frame = {NULL, timer, 2u};
        oseo_roots_push(context, &frame);
        result = oseo_set_timeout(context, 2u, timer);
        oseo_roots_pop(context, &frame);
        return (OseoResult){result.status, oseo_undefined()};
    }
    case THEN_GETTER:
        then_reads += 1u;
        if (then_queues_job) {
            OseoValue job[2] = {oseo_undefined(), oseo_undefined()};
            OseoRootFrame frame = {NULL, job, 2u};
            oseo_roots_push(context, &frame);
            job[0] =
                require_normal(oseo_private_realm_create_promise(context));
            require_normal(oseo_private_realm_resolve_promise(context,
                job[0], oseo_undefined()));
            job[1] = function(context, TIMER_B);
            require_normal(oseo_promise_then(context, job[0], job[1],
                oseo_undefined()));
            oseo_roots_pop(context, &frame);
        }
        if (then_is_callable) result.value = live[THEN_FUNCTION];
        return result;
    case THENABLE_THEN: {
        /* Settles three times; only the first may count. */
        const OseoValue first = oseo_number(42.0);
        const OseoValue second = oseo_number(43.0);
        require_normal(oseo_call_function(context, arguments[0],
            oseo_undefined(), 1u, &first, oseo_undefined()));
        require_normal(oseo_call_function(context, arguments[0],
            oseo_undefined(), 1u, &second, oseo_undefined()));
        return oseo_call_function(context, arguments[1], oseo_undefined(),
            1u, &second, oseo_undefined());
    }
    default:
        return oseo_unknown_function(context, code);
    }
}

/* The C mapping of the native path, which mirrors settle.js. */
static OseoResult native_settle(
    OseoContext *context, OseoValue receiver, size_t argument_count,
    const OseoValue *arguments
) {
    (void)receiver;
    assert(argument_count == 5u);
    const int status = (int)number_value(arguments[0]);
    if (status == OSEO_COMPLETION_OK) {
        return (OseoResult){OSEO_STATUS_NORMAL, arguments[1]};
    }
    if (status == OSEO_COMPLETION_CANCELLED &&
        arguments[3] == oseo_boolean(true)) {
        oseo_context_clear_language_error(context);
        return (OseoResult){OSEO_STATUS_THROW, arguments[4]};
    }
    char failed[64];
    (void)snprintf(failed, sizeof(failed), "The native operation failed: %d.",
        (int)number_value(arguments[2]));
    return oseo_internal_throw_error(context,
        status == OSEO_COMPLETION_INVALID ? OSEO_ERROR_RANGE : OSEO_ERROR_ERROR,
        status == OSEO_COMPLETION_INVALID
            ? "The native result has a bad length."
            : status == OSEO_COMPLETION_CANCELLED
                ? "The backend cancelled the operation."
                : failed);
}

static OseoResult native_start(OseoContext *context, int tag) {
    (void)context;
    const OseoArrayBuffer *snapshot = array_buffer_object(live[SNAPSHOT]);
    started.token = 0u;
    started.status = completion_reserve(tag, snapshot->data,
        snapshot->byte_length, &started.token);
    if (started.status == 0) completion_publish(started.token);
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static bool native_cancel(OseoContext *context, uint64_t token) {
    (void)context;
    return completion_cancel(token) != 0;
}

static const Path native_path = {
    "native", native_start, NULL, native_cancel, native_settle,
};

#ifndef COMPLETION_NATIVE_ONLY
static OseoValue element(OseoContext *context, OseoValue array, const char *i) {
    live[SCRATCH_KEY] = ascii(context, i);
    return require_normal(oseo_object_get(context, array, live[SCRATCH_KEY]));
}

static OseoResult entry_start(OseoContext *context, int tag) {
    live[ARGUMENT_0] = oseo_number(0.0);
    live[ARGUMENT_1] = oseo_number((double)tag);
    live[ARGUMENT_2] = live[SNAPSHOT];
    live[ARGUMENT_3] = oseo_number(
        (double)array_buffer_object(live[SNAPSHOT])->byte_length);
    started.status = -1;
    started.token = 0u;
    OseoResult result = oseo_private_entry_ffi_completion_bridge(context,
        oseo_undefined(), 4u, &live[ARGUMENT_0]);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    /* The `Started` value: one status, or zero and the token. */
    live[ARGUMENT_4] = result.value;
    assert(is_array(result.value));
    started.status =
        (int)number_value(element(context, live[ARGUMENT_4], "0"));
    const size_t length = ordinary_object(live[ARGUMENT_4])->array_length;
    assert(length == (started.status == 0 ? 2u : 1u));
    if (length == 2u) {
        started.token = (uint64_t)number_value(
            element(context, live[ARGUMENT_4], "1"));
    }
    assert(completion_last_tag() == tag);
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static bool entry_cancel(OseoContext *context, uint64_t token) {
    live[ARGUMENT_0] = oseo_number(1.0);
    live[ARGUMENT_1] = oseo_number((double)token);
    live[ARGUMENT_2] = oseo_undefined();
    live[ARGUMENT_3] = oseo_undefined();
    return number_value(require_normal(
        oseo_private_entry_ffi_completion_bridge(context, oseo_undefined(),
            4u, &live[ARGUMENT_0]))) != 0.0;
}

static const Path entry_path = {
    "entry", entry_start, NULL, entry_cancel,
    oseo_private_entry_ffi_completion_settle,
};

/* The wrapper returns the promise; the source reports what it started. */
static OseoResult wrapper_begin(OseoContext *context, int tag) {
    live[ARGUMENT_0] = oseo_number(0.0);
    live[ARGUMENT_1] = oseo_number((double)tag);
    live[ARGUMENT_2] = live[SNAPSHOT];
    live[ARGUMENT_3] = oseo_number(
        (double)array_buffer_object(live[SNAPSHOT])->byte_length);
    live[ARGUMENT_4] = live[FALLBACK];
    live[ARGUMENT_5] = live[REASON];
    started.status = -1;
    started.token = 0u;
    OseoResult result = oseo_private_entry_ffi_completion_wrapper(context,
        oseo_undefined(), 6u, &live[ARGUMENT_0]);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    assert(is_promise(result.value));
    live[PROMISE] = result.value;
    /* Only the operation may keep the wrapper's arguments alive. */
    for (size_t i = ARGUMENT_2; i <= ARGUMENT_5; ++i) {
        live[i] = oseo_undefined();
    }
    started.status = deterministic_completion_started(&started.token);
    assert(completion_last_tag() == tag);
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static bool wrapper_cancel(OseoContext *context, uint64_t token) {
    live[ARGUMENT_0] = oseo_number(1.0);
    live[ARGUMENT_1] = oseo_number((double)token);
    for (size_t i = ARGUMENT_2; i <= ARGUMENT_5; ++i) {
        live[i] = oseo_undefined();
    }
    const OseoValue accepted = require_normal(
        oseo_private_entry_ffi_completion_wrapper(context, oseo_undefined(),
            6u, &live[ARGUMENT_0]));
    assert(accepted == oseo_boolean(true) || accepted == oseo_boolean(false));
    return accepted == oseo_boolean(true);
}

static const Path wrapper_path = {
    "wrapper", NULL, wrapper_begin, wrapper_cancel,
    oseo_private_entry_ffi_completion_settle,
};
#endif

/* A NULL adapter leaves the context its platform clock. */
static void world_open_with(
    World *world, const OseoClockAdapter *adapter, bool collect
) {
    OseoContext *context = &world->context;
    oseo_context_init(context, "completion.c", 12u);
    oseo_context_set_function_dispatcher(context, dispatch);
    context->collect_every_safepoint = collect;
    if (adapter != NULL) {
        deterministic_clock_init(&world->clock, 0u, 0.0, NULL, 0u, NULL);
        oseo_context_set_clock(context, adapter, &world->clock);
    }
    for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
    world->frame = (OseoRootFrame){NULL, live, LIVE_COUNT};
    oseo_roots_push(context, &world->frame);
    event_count = 0u;
    then_reads = 0u;
    then_is_callable = false;
    then_queues_job = false;
    live[FALLBACK] = require_normal(oseo_object_create(context, oseo_null()));
    live[REASON] = require_normal(oseo_object_create(context, oseo_null()));
    live[SNAPSHOT] = require_normal(
        oseo_internal_array_buffer_create(context, 8.0, 0.0, false));
    for (size_t i = 0; i < 8u; ++i) {
        array_buffer_object(live[SNAPSHOT])->data[i] = (uint8_t)(i + 1u);
    }
    deterministic_completion_set_settle(path->settle);
    assert(deterministic_completion_open(context));
}

static void world_open(World *world, bool deterministic, bool collect) {
    world_open_with(world,
        deterministic ? &deterministic_completion_adapter : NULL, collect);
}

/* Ends the context first, then the producers, then the queue. */
static void world_close(World *world) {
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    oseo_roots_pop(&world->context, &world->frame);
    oseo_context_destroy(&world->context);
    assert(oseo_ffi_completion_live_queues() == 1u);
    deterministic_completion_close();
    assert(oseo_ffi_completion_live_queues() == 0u);
    deterministic_completion_counts(&after);
    assert(after.jobs_live == 0u);
    assert(after.finished == after.reserved);
    assert(after.accepted + after.refused >= before.accepted);
    assert(after.storage_allocated ==
        after.storage_released + after.storage_returned);
}

static DeterministicCompletionPlan plan_of(
    DeterministicCompletionMode mode, OseoCompletionStatus status
) {
    return (DeterministicCompletionPlan){mode, status, 0, 8u, 8u, 0, false,
        false, 0};
}

/*
 * The start glue a public built-in would own. It prepares the operation
 * around the promise, lets the path reserve and publish, and releases
 * every reservation when the start did not publish. A start the bridge
 * refuses rejects the promise through the same mapping as a failure.
 */
static OseoResult start_operation(
    OseoContext *context, const DeterministicCompletionPlan *plan, int tag
) {
    if (path->begin != NULL) {
        /* The wrapper is that glue, and the offer it makes is the claim's. */
        deterministic_completion_bind(NULL, plan);
        const OseoResult begun = path->begin(context, tag);
        (void)deterministic_completion_unbind();
        return begun;
    }
    OseoResult result = oseo_private_realm_create_promise(context);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    live[PROMISE] = result.value;
    const OseoValue roots[3] = {live[PROMISE], live[FALLBACK], live[REASON]};
    OseoOperation *operation = NULL;
    result = oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 3u, &operation);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    deterministic_completion_bind(operation, plan);
    result = path->start(context, tag);
    if (deterministic_completion_unbind()) return result;
    oseo_internal_ffi_operation_abandon(context, operation);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    live[ARGUMENT_0] = oseo_number((double)OSEO_COMPLETION_FAILED);
    live[ARGUMENT_1] = oseo_undefined();
    live[ARGUMENT_2] = oseo_number((double)started.status);
    live[ARGUMENT_3] = oseo_boolean(false);
    live[ARGUMENT_4] = live[REASON];
    result = path->settle(context, oseo_undefined(), 5u, &live[ARGUMENT_0]);
    if (result.status != OSEO_STATUS_THROW || context->has_diagnostic) {
        return result;
    }
    live[ARGUMENT_1] = result.value;
    oseo_context_clear_language_error(context);
    return oseo_private_realm_reject_promise(context, live[PROMISE],
        live[ARGUMENT_1]);
}

static void start(World *world, const DeterministicCompletionPlan *plan) {
    static int tag;
    tag += 1;
    require_normal(start_operation(&world->context, plan, tag));
}

/* Attaches the reaction pair `first` (A) or the pair after it (B). */
static void react(OseoContext *context, bool first) {
    live[ARGUMENT_0] = function(context, first ? FULFILLED_A : FULFILLED_B);
    live[ARGUMENT_1] = function(context, first ? REJECTED_A : REJECTED_B);
    require_normal(oseo_promise_then(context, live[PROMISE], live[ARGUMENT_0],
        live[ARGUMENT_1]));
}

/* A timer callback starts an operation that is posted at once. */
static OseoResult start_in_timer(OseoContext *context) {
    static const DeterministicCompletionPlan plan = {
        DETERMINISTIC_COMPLETION_INLINE, OSEO_COMPLETION_OK, 0, 8u, 8u, 0,
        false, false, 0,
    };
    const OseoResult result = start_operation(context, &plan, 1000);
    if (result.status == OSEO_STATUS_NORMAL) react(context, false);
    return (OseoResult){result.status, oseo_undefined()};
}

static void run_loop(World *world) {
    require_normal(oseo_event_loop_run(&world->context, oseo_undefined()));
}

static void expect_counts(
    const World *world, size_t prepared, size_t in_flight
) {
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&world->context, &counts);
    assert(counts.prepared == prepared && counts.in_flight == in_flight);
}

/* The result holds the snapshot the start saw, inverted. */
static void expect_bytes(OseoValue value, size_t count) {
    assert(is_array_buffer(value));
    const OseoArrayBuffer *buffer = array_buffer_object(value);
    assert(buffer->byte_length == count && !buffer->resizable);
    for (size_t i = 0; i < count; ++i) {
        assert(buffer->data[i] == (uint8_t)~(uint8_t)(i % 8u + 1u));
    }
}

static void expect_error(
    OseoContext *context, OseoValue error, OseoIntrinsic prototype,
    const char *message
) {
    assert(is_object(error) && ordinary_object(error)->error_data);
    assert(require_normal(oseo_internal_get_prototype(context, error)) ==
        require_normal(oseo_internal_intrinsic(context, prototype)));
    live[SCRATCH_KEY] = ascii(context, "message");
    const OseoValue text =
        require_normal(oseo_object_get(context, error, live[SCRATCH_KEY]));
    assert(is_string(text));
    assert(oseo_internal_string_is_ascii(text, message));
}

static void expect_events(int first, int second) {
    assert(event_count == 2u);
    assert(event_codes[0] == first && event_codes[1] == second);
    assert(live[EVENT_BASE] == live[EVENT_BASE + 1]);
}

/* Tags an object so a later value can be recognized without a root. */
static void mark(OseoContext *context, OseoValue object, double value) {
    live[SCRATCH_KEY] = ascii(context, "mark");
    require_normal(oseo_object_set(context, object, live[SCRATCH_KEY],
        oseo_number(value), true));
}

static bool marked(OseoContext *context, OseoValue object, double value) {
    if (!is_object(object)) return false;
    live[SCRATCH_KEY] = ascii(context, "mark");
    const OseoValue found =
        require_normal(oseo_object_get(context, object, live[SCRATCH_KEY]));
    return is_number(found) && number_value(found) == value;
}

/* Counts reads of `then` on every result buffer of the realm. */
static void observe_then(OseoContext *context, bool callable) {
    then_is_callable = callable;
    live[THEN_FUNCTION] = function(context, THENABLE_THEN);
    live[ARGUMENT_0] = require_normal(oseo_internal_intrinsic(context,
        OSEO_INTRINSIC_ARRAY_BUFFER_PROTOTYPE));
    live[ARGUMENT_1] = function(context, THEN_GETTER);
    live[SCRATCH_KEY] = ascii(context, "then");
    require_normal(oseo_object_define_accessor(context, live[ARGUMENT_0],
        live[SCRATCH_KEY], live[ARGUMENT_1], oseo_undefined(), true, false,
        (OseoPropertyAttributes){true, false, false, true}));
}

/*
 * Success through the scheduler's own wait. The only reference to the
 * promise is the operation's root while the collector runs, the caller
 * overwrites its buffer after the start, and `then` is read once.
 */
static void check_success(bool collect) {
    World world;
    world_open(&world, true, collect);
    OseoContext *context = &world.context;
    observe_then(context, false);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    start(&world, &plan);
    assert(started.status == 0 && started.token == 1u);
    expect_counts(&world, 0u, 1u);
    memset(array_buffer_object(live[SNAPSHOT])->data, 0, 8u);
    react(context, true);
    react(context, false);
    live[PROMISE] = oseo_undefined();
    oseo_collect(context);
    assert(event_count == 0u && then_reads == 0u);
    run_loop(&world);
    expect_events(FULFILLED_A, FULFILLED_B);
    expect_bytes(live[EVENT_BASE], 8u);
    assert(then_reads == 1u);
    expect_counts(&world, 0u, 0u);
    assert(!path->cancel(context, started.token));
    world_close(&world);
}

/*
 * A thenable result settles the promise once, although its `then` calls
 * both resolving functions more than once.
 */
static void check_thenable(void) {
    World world;
    world_open(&world, true, collecting);
    observe_then(&world.context, true);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(&world.context, true);
    react(&world.context, false);
    run_loop(&world);
    assert(then_reads == 1u);
    expect_events(FULFILLED_A, FULFILLED_B);
    assert(number_value(live[EVENT_BASE]) == 42.0);
    world_close(&world);
}

/*
 * A completion that is posted before the start returns, from this thread
 * or another, waits for the scheduler.
 */
static void check_early(DeterministicCompletionMode mode, bool collect) {
    World world;
    world_open(&world, mode == DETERMINISTIC_COMPLETION_INLINE, collect);
    OseoContext *context = &world.context;
    DeterministicCompletionPlan plan = plan_of(mode, OSEO_COMPLETION_OK);
    start(&world, &plan);
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_PENDING);
    assert(oseo_internal_ffi_completions_ready(context));
    expect_counts(&world, 0u, 1u);
    react(context, true);
    react(context, false);
    require_normal(oseo_jobs_drain(context));
    assert(event_count == 0u);
    run_loop(&world);
    expect_events(FULFILLED_A, FULFILLED_B);
    expect_bytes(live[EVENT_BASE], 8u);
    world_close(&world);
}

static void *open_gate_later(void *argument) {
    (void)argument;
    const struct timespec pause = {0, 2000000};
    (void)nanosleep(&pause, NULL);
    deterministic_completion_open_gate();
    return NULL;
}

/*
 * Another thread posts while the scheduler blocks in the platform wait,
 * or just before it does.
 */
static void check_blocking(bool gate_first) {
    World world;
    world_open(&world, false, collecting);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_THREAD_GATED, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(&world.context, true);
    react(&world.context, false);
    pthread_t opener;
    if (gate_first) {
        deterministic_completion_open_gate();
    } else {
        assert(pthread_create(&opener, NULL, open_gate_later, NULL) == 0);
    }
    run_loop(&world);
    if (!gate_first) (void)pthread_join(opener, NULL);
    expect_events(FULFILLED_A, FULFILLED_B);
    world_close(&world);
}

/* The four failures a delivery maps, each with one storage release. */
static void check_failures(bool collect) {
    static const struct {
        DeterministicCompletionMode mode;
        OseoCompletionStatus status;
        size_t count;
        size_t capacity;
        OseoIntrinsic prototype;
        const char *message;
    } cases[] = {
        /* Submission fails after publication. */
        {DETERMINISTIC_COMPLETION_SUBMIT_FAILS, OSEO_COMPLETION_OK, 8u, 8u,
            OSEO_INTRINSIC_ERROR_PROTOTYPE, "The native operation failed: 5."},
        /* The backend cancels without a request. */
        {DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_CANCELLED, 8u, 8u,
            OSEO_INTRINSIC_ERROR_PROTOTYPE,
            "The backend cancelled the operation."},
        /* A count above the class's bound, inside its storage. */
        {DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK, 17u, 32u,
            OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE,
            "The native result has a bad length."},
        /* A count the storage does not back. */
        {DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK, 8u, 7u,
            OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE,
            "The native result has a bad length."},
        /* A count below the class's bound. */
        {DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK, 0u, 8u,
            OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE,
            "The native result has a bad length."},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        World world;
        world_open(&world, true, collect);
        DeterministicCompletionCounts before, after;
        deterministic_completion_counts(&before);
        DeterministicCompletionPlan plan =
            plan_of(cases[i].mode, cases[i].status);
        plan.count = cases[i].count;
        plan.capacity = cases[i].capacity;
        plan.detail = 5;
        start(&world, &plan);
        react(&world.context, true);
        react(&world.context, false);
        run_loop(&world);
        expect_events(REJECTED_A, REJECTED_B);
        expect_error(&world.context, live[EVENT_BASE], cases[i].prototype,
            cases[i].message);
        deterministic_completion_counts(&after);
        const size_t storage = cases[i].status == OSEO_COMPLETION_OK &&
            cases[i].mode == DETERMINISTIC_COMPLETION_ON_WAIT ? 1u : 0u;
        assert(after.storage_allocated - before.storage_allocated == storage);
        assert(after.storage_released - before.storage_released == storage);
        assert(after.finished - before.finished == 1u);
        world_close(&world);
    }
}

/*
 * A start the bridge refuses publishes nothing and rejects once. With
 * `claimed`, the one-call start refuses after it claimed the offer, so the
 * wrapper's withdrawal is what frees the job, through `finish`.
 */
static void check_refused_start(bool claimed) {
    World world;
    world_open(&world, true, collecting);
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    if (claimed) {
        plan.claim_status = 9;
    } else {
        plan.reserve_status = 9;
    }
    start(&world, &plan);
    assert(started.status == 9 && started.token == 0u);
    expect_counts(&world, 0u, 0u);
    deterministic_completion_counts(&after);
    assert(after.reserved - before.reserved == (claimed ? 1u : 0u));
    assert(after.finished - before.finished == (claimed ? 1u : 0u));
    assert(after.published == before.published);
    assert(after.jobs_live == before.jobs_live);
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_REJECTED);
    react(&world.context, true);
    react(&world.context, false);
    run_loop(&world);
    expect_events(REJECTED_A, REJECTED_B);
    expect_error(&world.context, live[EVENT_BASE],
        OSEO_INTRINSIC_ERROR_PROTOTYPE, "The native operation failed: 9.");
    world_close(&world);
}

static void expect_diagnostic(OseoContext *context, OseoResult result);

/* A request, then whichever terminal state the producer commits. */
static void check_cancellation(bool cancel_wins) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_HELD, OSEO_COMPLETION_OK);
    plan.honor_cancel = cancel_wins;
    start(&world, &plan);
    react(context, true);
    react(context, false);
    assert(!path->cancel(context, started.token + 1u));
    assert(path->cancel(context, started.token));
    assert(!path->cancel(context, started.token));
    deterministic_completion_counts(&after);
    assert(after.cancel_requests - before.cancel_requests == 1u);
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_PENDING);
    assert(deterministic_completion_post_held(started.token));
    /* A request after the producer committed cannot replace the outcome. */
    assert(!path->cancel(context, started.token));
    run_loop(&world);
    if (cancel_wins) {
        expect_events(REJECTED_A, REJECTED_B);
        assert(live[EVENT_BASE] == live[REASON]);
    } else {
        expect_events(FULFILLED_A, FULFILLED_B);
        expect_bytes(live[EVENT_BASE], 8u);
    }
    assert(!path->cancel(context, started.token));
    world_close(&world);
}

static void *cancel_gate(void *argument) {
    (void)argument;
    deterministic_completion_open_gate();
    return NULL;
}

/* The request and the producer's post race; exactly one outcome lands. */
static size_t check_cancellation_race(size_t rounds) {
    size_t cancelled = 0u;
    for (size_t round = 0u; round < rounds; ++round) {
        World world;
        world_open(&world, false, collecting);
        OseoContext *context = &world.context;
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_THREAD_GATED, OSEO_COMPLETION_OK);
        plan.honor_cancel = true;
        start(&world, &plan);
        react(context, true);
        react(context, false);
        pthread_t opener;
        assert(pthread_create(&opener, NULL, cancel_gate, NULL) == 0);
        if (round % 2u == 0u) (void)sched_yield();
        (void)path->cancel(context, started.token);
        run_loop(&world);
        (void)pthread_join(opener, NULL);
        assert(event_count == 2u && event_codes[0] + 2 == event_codes[1]);
        if (event_codes[0] == REJECTED_A) {
            assert(live[EVENT_BASE] == live[REASON]);
            cancelled += 1u;
        } else {
            assert(event_codes[0] == FULFILLED_A);
            expect_bytes(live[EVENT_BASE], 8u);
        }
        world_close(&world);
    }
    return cancelled;
}

/* A second post, a stale one, an unknown one, and one after teardown. */
static void check_refused_posts(void) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    OseoCompletionQueue *queue = NULL;
    require_normal(oseo_internal_ffi_completion_queue_acquire(context, &queue));
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_INLINE, OSEO_COMPLETION_OK);
    plan.duplicate = true;
    start(&world, &plan);
    const uint64_t token = started.token;
    deterministic_completion_counts(&after);
    assert(after.accepted - before.accepted == 1u);
    assert(after.refused - before.refused == 1u);
    assert(after.storage_returned - before.storage_returned == 1u);
    react(context, true);
    react(context, false);
    /* A status that only a delivery reports, and a token never issued. */
    assert(!oseo_ffi_completion_post(queue, token + 1u,
        OSEO_COMPLETION_INVALID, 0, NULL, 0u, 0u));
    assert(!oseo_ffi_completion_post(queue, token + 99u, OSEO_COMPLETION_OK,
        0, NULL, 0u, 0u));
    run_loop(&world);
    expect_events(FULFILLED_A, FULFILLED_B);
    /* The delivered token is gone for good. */
    assert(!oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_FAILED, 0,
        NULL, 0u, 0u));
    /* A prepared operation that was never published has no slot. */
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(context));
    const OseoValue roots[2] = {live[PROMISE], live[FALLBACK]};
    OseoOperation *operation = NULL;
    require_normal(oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    const uint64_t unpublished = oseo_internal_ffi_operation_token(operation);
    assert(unpublished == token + 1u);
    assert(!oseo_ffi_completion_post(queue, unpublished, OSEO_COMPLETION_OK,
        0, NULL, 0u, 0u));
    expect_counts(&world, 1u, 0u);
    oseo_internal_ffi_operation_abandon(context, operation);
    expect_counts(&world, 0u, 0u);
    /* Its owner may prepare another operation around the same promise. */
    event_count = 0u;
    assert(promise_object(live[PROMISE])->native_settlement ==
        OSEO_PROMISE_NATIVE_NONE);
    require_normal(oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    expect_counts(&world, 1u, 0u);
    /* A reaction attached meanwhile reserved its job, and stays so. */
    react(context, true);
    oseo_internal_ffi_operation_abandon(context, operation);
    expect_counts(&world, 0u, 0u);
    assert(promise_object(live[PROMISE])->native_settlement ==
        OSEO_PROMISE_NATIVE_RELEASED);
    expect_diagnostic(context, oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    assert(operation == NULL);
    /* The abandoned promise is free for its owner to settle. */
    require_normal(oseo_private_realm_reject_promise(context, live[PROMISE],
        live[REASON]));
    require_normal(oseo_jobs_drain(context));
    assert(event_count == 1u && event_codes[0] == REJECTED_A);
    event_count = 0u;
    oseo_roots_pop(context, &world.frame);
    oseo_context_destroy(context);
    assert(!oseo_ffi_completion_post(queue, token + 3u, OSEO_COMPLETION_OK, 0,
        NULL, 0u, 0u));
    deterministic_completion_close();
    assert(oseo_ffi_completion_live_queues() == 1u);
    oseo_ffi_completion_queue_release(queue);
    assert(oseo_ffi_completion_live_queues() == 0u);
}

/*
 * Teardown with one completion posted and undelivered, one job nobody
 * posts, and one thread that posts after the context is gone.
 */
static void check_teardown(void) {
    World world;
    world_open(&world, false, collecting);
    OseoContext *context = &world.context;
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    static const DeterministicCompletionMode modes[] = {
        DETERMINISTIC_COMPLETION_INLINE,
        DETERMINISTIC_COMPLETION_HELD,
        DETERMINISTIC_COMPLETION_THREAD_GATED,
    };
    for (size_t i = 0; i < 3u; ++i) {
        DeterministicCompletionPlan plan =
            plan_of(modes[i], OSEO_COMPLETION_OK);
        start(&world, &plan);
        react(context, true);
    }
    expect_counts(&world, 0u, 3u);
    oseo_roots_pop(context, &world.frame);
    oseo_context_destroy(context);
    deterministic_completion_counts(&after);
    assert(event_count == 0u);
    assert(after.cancel_requests - before.cancel_requests == 3u);
    assert(after.finished - before.finished == 3u);
    assert(after.storage_released - before.storage_released == 1u);
    /* The source and the gated thread still need the queue. */
    assert(oseo_ffi_completion_live_queues() == 1u);
    assert(after.jobs_live == 3u);
    deterministic_completion_open_gate();
    deterministic_completion_join();
    deterministic_completion_counts(&after);
    assert(after.refused - before.refused == 1u);
    assert(after.storage_returned - before.storage_returned == 1u);
    assert(oseo_ffi_completion_live_queues() == 1u);
    deterministic_completion_close();
    assert(oseo_ffi_completion_live_queues() == 0u);
    deterministic_completion_counts(&after);
    assert(after.jobs_live == 0u);
    assert(after.storage_allocated ==
        after.storage_released + after.storage_returned);
}

/*
 * Completions are delivered in post order, one task each, and alternate
 * with due timers. A timer that a reaction schedules is measured from the
 * time of its own task.
 */
static void check_order(void) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_INLINE, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(context, true);
    start(&world, &plan);
    react(context, false);
    for (int code = TIMER_A; code <= TIMER_B; ++code) {
        live[ARGUMENT_0] = function(context, (size_t)code);
        live[ARGUMENT_1] = oseo_number(0.0);
        require_normal(oseo_set_timeout(context, 2u, &live[ARGUMENT_0]));
    }
    run_loop(&world);
    assert(event_count == 4u);
    assert(event_codes[0] == FULFILLED_A && event_codes[1] == TIMER_A);
    assert(event_codes[2] == FULFILLED_B && event_codes[3] == TIMER_B);
    event_count = 0u;

    /* The clock runs on 50 ms while only an operation is in flight. */
    plan.mode = DETERMINISTIC_COMPLETION_ON_WAIT;
    start(&world, &plan);
    live[ARGUMENT_0] = function(context, SET_TIMER);
    live[ARGUMENT_1] = function(context, REJECTED_A);
    require_normal(oseo_promise_then(context, live[PROMISE], live[ARGUMENT_0],
        live[ARGUMENT_1]));
    deterministic_clock_advance(&world.clock, UINT64_C(50000000));
    assert(context->clock_milliseconds == 0u);
    run_loop(&world);
    assert(event_count == 2u);
    assert(event_codes[0] == SET_TIMER && event_codes[1] == TIMER_A);
    assert(context->clock_milliseconds == 55u);
    event_count = 0u;

    /*
     * A timer that runs while no operation is in flight is still the last
     * task. The completion of the operation its callback starts comes
     * before the other due timer.
     */
    plan.mode = DETERMINISTIC_COMPLETION_INLINE;
    start(&world, &plan);
    react(context, true);
    static const int timers[2] = {TIMER_START, TIMER_B};
    for (size_t i = 0; i < 2u; ++i) {
        live[ARGUMENT_0] = function(context, (size_t)timers[i]);
        live[ARGUMENT_1] = oseo_number(0.0);
        require_normal(oseo_set_timeout(context, 2u, &live[ARGUMENT_0]));
    }
    run_loop(&world);
    assert(event_count == 4u);
    assert(event_codes[0] == FULFILLED_A && event_codes[1] == TIMER_START);
    assert(event_codes[2] == FULFILLED_B && event_codes[3] == TIMER_B);
    world_close(&world);
}

/* Misuse is a host diagnostic that reserves nothing. */
static void expect_diagnostic(OseoContext *context, OseoResult result) {
    assert(result.status == OSEO_STATUS_THROW && context->has_diagnostic);
    assert(strcmp(context->error_code, "OSEO2001") == 0);
    context->has_diagnostic = false;
}

static void check_misuse(void) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    OseoOperation *operation = NULL;
    OseoValue roots[2] = {live[REASON], live[FALLBACK]};
    expect_diagnostic(context, oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(context));
    roots[0] = live[PROMISE];
    expect_diagnostic(context, oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 1u, &operation));
    react(context, true);
    expect_diagnostic(context, oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    assert(operation == NULL);
    expect_counts(&world, 0u, 0u);

    /* Only the delivery settles the promise of an operation in flight. */
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    start(&world, &plan);
    expect_diagnostic(context, oseo_private_realm_resolve_promise(context,
        live[PROMISE], live[REASON]));
    expect_diagnostic(context, oseo_private_realm_reject_promise(context,
        live[PROMISE], live[REASON]));
    roots[0] = live[PROMISE];
    expect_diagnostic(context, oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 2u, &operation));
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_PENDING);
    react(context, true);
    react(context, false);
    event_count = 0u;
    run_loop(&world);
    expect_events(FULFILLED_A, FULFILLED_B);
    world_close(&world);
}

/*
 * The result buffer cannot be allocated after native success, with two
 * reactions attached. Nothing allocates from that failure through the
 * settlement and the queueing of both reactions.
 */
static void check_result_allocation(size_t attempt, bool collect) {
    World world;
    world_open(&world, true, collect);
    OseoContext *context = &world.context;
    /* The realm's ArrayBuffer intrinsics exist already. */
    DeterministicCompletionCounts before, after;
    deterministic_completion_counts(&before);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_INLINE, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(context, true);
    react(context, false);
    /* From here only the operation keeps the fallback value alive. */
    mark(context, live[FALLBACK], 42.0);
    live[FALLBACK] = oseo_undefined();
    oseo_collect(context);
    oseo_context_fail_allocation_at(context, attempt);
    bool delivered = false;
    require_normal(oseo_internal_ffi_completions_deliver(context, &delivered));
    assert(delivered && context->allocation_attempts == attempt);
    oseo_context_fail_allocation_at(context, 0u);
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(context, &counts);
    assert(counts.fallbacks == 1u);
    assert(counts.fallback_allocation_attempts == 0u);
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_REJECTED);
    deterministic_completion_counts(&after);
    assert(after.storage_released - before.storage_released == 1u);
    assert(event_count == 0u);
    require_normal(oseo_jobs_drain(context));
    expect_events(REJECTED_A, REJECTED_B);
    assert(marked(context, live[EVENT_BASE], 42.0));
    world_close(&world);
}

/*
 * Fails each allocation of one delivery in turn. A failed result buffer
 * takes the fallback. A failure inside the mapping is a host diagnostic
 * of the delivery task, which leaves the promise pending. Either way the
 * operation ends and its storage is released once.
 */
static size_t sweep_delivery(
    bool collect, OseoCompletionStatus status, size_t count
) {
    const bool stored = status == OSEO_COMPLETION_OK;
    const bool succeeds = stored && count <= 16u;
    for (size_t attempt = 1u;; ++attempt) {
        World world;
        world_open(&world, true, collect);
        OseoContext *context = &world.context;
        DeterministicCompletionCounts before, after;
        deterministic_completion_counts(&before);
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_INLINE, status);
        plan.count = count;
        plan.capacity = count;
        start(&world, &plan);
        react(context, true);
        react(context, false);
        oseo_context_fail_allocation_at(context, attempt);
        bool delivered = false;
        OseoResult result =
            oseo_internal_ffi_completions_deliver(context, &delivered);
        const bool failed = context->allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(context, 0u);
        assert(delivered);
        deterministic_completion_counts(&after);
        assert(after.storage_released - before.storage_released ==
            (stored ? 1u : 0u));
        assert(after.finished - before.finished == 1u);
        expect_counts(&world, 0u, 0u);
        OseoOperationCounts counts;
        oseo_internal_ffi_operation_counts(context, &counts);
        if (result.status != OSEO_STATUS_NORMAL) {
            /* Past the result buffer, only the mapping allocates. */
            assert(failed && counts.fallbacks == 0u);
            assert(!succeeds || attempt > 2u);
            expect_diagnostic(context, result);
            assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_PENDING);
        } else {
            require_normal(oseo_jobs_drain(context));
            assert(counts.fallbacks == (failed ? 1u : 0u));
            assert(counts.fallback_allocation_attempts == 0u);
            if (failed || !succeeds) {
                expect_events(REJECTED_A, REJECTED_B);
            } else {
                expect_events(FULFILLED_A, FULFILLED_B);
            }
        }
        world_close(&world);
        if (!failed) return attempt - 1u;
    }
}

/*
 * Fails each allocation of one start in turn. A failed start publishes
 * nothing, releases every reservation, and attempts no allocation after
 * the failure, so a failure that persisted would end the same way. A cold
 * start is the realm's first promise and builds its intrinsics as well.
 */
static size_t sweep_start(bool collect, bool cold, size_t *quiet) {
    *quiet = 0u;
    for (size_t attempt = 1u;; ++attempt) {
        World world;
        world_open(&world, true, collect);
        OseoContext *context = &world.context;
        if (!cold) {
            DeterministicCompletionPlan first = plan_of(
                DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
            start(&world, &first);
            run_loop(&world);
        }
        DeterministicCompletionCounts before, after;
        deterministic_completion_counts(&before);
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
        oseo_context_fail_allocation_at(context, attempt);
        OseoResult result = start_operation(context, &plan, 77);
        const size_t attempts = context->allocation_attempts;
        const bool failed = attempts >= attempt;
        oseo_context_fail_allocation_at(context, 0u);
        deterministic_completion_counts(&after);
        if (failed) {
            expect_diagnostic(context, result);
            assert(after.published == before.published);
            /* The bridge's own reservation is gone before the return. */
            assert(after.jobs_live == before.jobs_live);
            assert(after.finished - before.finished ==
                after.reserved - before.reserved);
            expect_counts(&world, 0u, 0u);
            if (attempts == attempt) *quiet += 1u;
            /* The same context starts and finishes another operation. */
            start(&world, &plan);
        } else {
            require_normal(result);
        }
        react(context, true);
        react(context, false);
        run_loop(&world);
        expect_events(FULFILLED_A, FULFILLED_B);
        world_close(&world);
        if (!failed) return attempt - 1u;
    }
}

/*
 * Fails the reservation of each reaction's job in turn. The failed
 * attachment adds nothing, and the others keep their order.
 */
static void check_reservation_failure(void) {
    for (size_t attempt = 1u;; ++attempt) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
        start(&world, &plan);
        react(context, true);
        live[ARGUMENT_0] = function(context, FULFILLED_B);
        live[ARGUMENT_1] = function(context, REJECTED_B);
        oseo_context_fail_allocation_at(context, attempt);
        OseoResult result = oseo_promise_then(context, live[PROMISE],
            live[ARGUMENT_0], live[ARGUMENT_1]);
        const bool failed = context->allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(context, 0u);
        if (failed) {
            expect_diagnostic(context, result);
            react(context, false);
        } else {
            require_normal(result);
        }
        run_loop(&world);
        expect_events(FULFILLED_A, FULFILLED_B);
        world_close(&world);
        if (!failed) break;
    }
}

/*
 * Fails each allocation of the only attachment in turn, then delivers a
 * failure. A reaction that was not attached handles nothing, so the
 * rejection checkpoint of the delivery task finds the promise unhandled.
 */
static void check_unhandled_attachment(void) {
    for (size_t attempt = 1u;; ++attempt) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        context->unhandled_rejection_policy = OSEO_UNHANDLED_REJECTION_OBSERVE;
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_FAILED);
        start(&world, &plan);
        live[ARGUMENT_0] = function(context, FULFILLED_A);
        live[ARGUMENT_1] = function(context, REJECTED_A);
        oseo_context_fail_allocation_at(context, attempt);
        OseoResult result = oseo_promise_then(context, live[PROMISE],
            live[ARGUMENT_0], live[ARGUMENT_1]);
        const bool failed = context->allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(context, 0u);
        if (failed) {
            expect_diagnostic(context, result);
        } else {
            require_normal(result);
        }
        run_loop(&world);
        assert(context->unhandled_rejection_count == (failed ? 1u : 0u));
        assert(event_count == (failed ? 0u : 1u));
        assert(failed || event_codes[0] == REJECTED_A);
        world_close(&world);
        if (!failed) break;
    }
}

static size_t released_resources;

static void release_probe(void *address) {
    (void)address;
    released_resources += 1u;
}

static const OseoNativeResourceType probe_resource = {release_probe};

/*
 * The end of a delivery task releases the resource of a handle that a
 * collection found unreachable (unit F4-07), before teardown would.
 */
static void check_handle_drain(void) {
    static int resource;
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(context, true);
    react(context, false);
    /* Nothing roots the handle, so the collection queues its resource. */
    oseo_internal_ffi_handle_adopt(require_normal(
        oseo_internal_ffi_handle_prepare(context, &probe_resource)),
        &resource);
    released_resources = 0u;
    oseo_collect(context);
    assert(released_resources == 0u);
    run_loop(&world);
    assert(released_resources == 1u);
    expect_events(FULFILLED_A, FULFILLED_B);
    world_close(&world);
    assert(released_resources == 1u);
}

/*
 * The operation alone keeps its roots alive. The caller drops the
 * promise, the fallback, and the reason, a collection runs, and the
 * delivery still rejects both reactions with the reason object.
 */
static void check_operation_roots(void) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    mark(context, live[REASON], 41.0);
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_HELD, OSEO_COMPLETION_OK);
    plan.honor_cancel = true;
    start(&world, &plan);
    react(context, true);
    react(context, false);
    assert(path->cancel(context, started.token));
    live[PROMISE] = oseo_undefined();
    live[FALLBACK] = oseo_undefined();
    live[REASON] = oseo_undefined();
    for (size_t i = ARGUMENT_0; i <= ARGUMENT_5; ++i) {
        live[i] = oseo_undefined();
    }
    oseo_collect(context);
    assert(deterministic_completion_post_held(started.token));
    run_loop(&world);
    expect_events(REJECTED_A, REJECTED_B);
    assert(marked(context, live[EVENT_BASE], 41.0));
    world_close(&world);
}

/*
 * Fails each allocation of a context's first use of the model: the table
 * and the queue. A failure leaves no table and no queue behind, and the
 * same context succeeds afterwards.
 */
static void check_table_allocation(void) {
    for (size_t attempt = 1u;; ++attempt) {
        OseoContext context;
        oseo_context_init(&context, "completion.c", 12u);
        context.collect_every_safepoint = collecting;
        OseoCompletionQueue *queue = NULL;
        oseo_context_fail_allocation_at(&context, attempt);
        OseoResult result =
            oseo_internal_ffi_completion_queue_acquire(&context, &queue);
        const bool failed = context.allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(&context, 0u);
        if (failed) {
            expect_diagnostic(&context, result);
            assert(queue == NULL && context.ffi_operations == NULL);
            assert(oseo_ffi_completion_live_queues() == 0u);
            require_normal(
                oseo_internal_ffi_completion_queue_acquire(&context, &queue));
        } else {
            require_normal(result);
        }
        assert(queue != NULL && oseo_ffi_completion_live_queues() == 1u);
        oseo_context_destroy(&context);
        assert(oseo_ffi_completion_live_queues() == 1u);
        oseo_ffi_completion_queue_release(queue);
        assert(oseo_ffi_completion_live_queues() == 0u);
        if (!failed) {
            assert(attempt == 3u);
            break;
        }
    }
}

static size_t class_releases;

static void count_release(void *storage, size_t capacity) {
    (void)storage;
    (void)capacity;
    class_releases += 1u;
}

/*
 * Two classes the bridge does not have. One has no release function, so
 * a post that carries storage is refused and the storage stays with the
 * producer. The other admits any count and frees nothing itself. For it,
 * a count above the runtime's ArrayBuffer limit and a count without
 * storage are invalid before any copy, and a failed or cancelled post
 * may carry storage too. Storage the queue accepted is released exactly
 * once, and the default mapping rejects with the fallback value.
 */
static void check_class_limits(void) {
    static const OseoOperationClass bare = {0u, 0u, NULL, NULL, NULL, NULL};
    static const OseoOperationClass wide = {
        0u, SIZE_MAX, count_release, NULL, NULL, NULL,
    };
    static unsigned char byte;
    const size_t over = (size_t)(UINT64_C(8589934592) + 1u);
    enum { BARE, OVER_LIMIT, FAILED_STORED, CANCELLED_STORED, NO_STORAGE,
        CASES };
    for (int kind = 0; kind < CASES; ++kind) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        OseoCompletionQueue *queue = NULL;
        require_normal(
            oseo_internal_ffi_completion_queue_acquire(context, &queue));
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(context));
        const OseoValue roots[2] = {live[PROMISE], live[FALLBACK]};
        OseoOperation *operation = NULL;
        require_normal(oseo_internal_ffi_operation_prepare(context,
            kind == BARE ? &bare : &wide, roots, 2u, &operation));
        const uint64_t token =
            oseo_internal_ffi_operation_publish(context, operation);
        class_releases = 0u;
        size_t releases = 1u;
        switch (kind) {
        case BARE:
            /* A status only a delivery reports leaves the slot open. */
            assert(!oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_INVALID, 0, NULL, 0u, 0u));
            assert(!oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_OK, 0, &byte, 0u, 1u));
            assert(oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_OK,
                0, NULL, 0u, 0u));
            releases = 0u;
            break;
        case OVER_LIMIT:
            assert(oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_OK,
                0, &byte, over, over));
            break;
        case FAILED_STORED:
            assert(oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_FAILED, 7, &byte, 0u, 1u));
            break;
        case CANCELLED_STORED:
            assert(oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_CANCELLED, 0, &byte, 0u, 1u));
            break;
        default:
            assert(oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_OK,
                0, NULL, 1u, 1u));
            releases = 0u;
            break;
        }
        react(context, true);
        react(context, false);
        run_loop(&world);
        if (kind == BARE) {
            expect_events(FULFILLED_A, FULFILLED_B);
            expect_bytes(live[EVENT_BASE], 0u);
        } else {
            expect_events(REJECTED_A, REJECTED_B);
            assert(live[EVENT_BASE] == live[FALLBACK]);
        }
        assert(class_releases == releases);
        oseo_ffi_completion_queue_release(queue);
        world_close(&world);
    }
}

static size_t hook_cancels;
static size_t hook_finishes;

static void count_cancel(void *request) {
    assert(request == NULL);
    hook_cancels += 1u;
}

static void count_finish(void *request) {
    assert(request == NULL);
    hook_finishes += 1u;
}

/*
 * Binding enables the hooks, whatever the request is. A bridge with
 * static state binds NULL and still receives one `cancel` and one
 * `finish`, at delivery or at teardown. An operation that was never
 * bound runs neither.
 */
static void check_null_request(void) {
    static const OseoOperationClass hooked = {
        0u, 0u, NULL, count_cancel, count_finish, NULL,
    };
    enum { DELIVERED, TORN_DOWN, UNBOUND, CASES };
    for (int kind = 0; kind < CASES; ++kind) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        OseoCompletionQueue *queue = NULL;
        require_normal(
            oseo_internal_ffi_completion_queue_acquire(context, &queue));
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(context));
        const OseoValue roots[2] = {live[PROMISE], live[FALLBACK]};
        OseoOperation *operation = NULL;
        require_normal(oseo_internal_ffi_operation_prepare(context, &hooked,
            roots, 2u, &operation));
        hook_cancels = 0u;
        hook_finishes = 0u;
        if (kind == UNBOUND) {
            oseo_internal_ffi_operation_abandon(context, operation);
            assert(hook_cancels == 0u && hook_finishes == 0u);
        } else {
            oseo_internal_ffi_operation_bind(operation, NULL);
            const uint64_t token =
                oseo_internal_ffi_operation_publish(context, operation);
            if (kind == DELIVERED) {
                assert(oseo_internal_ffi_operation_request_cancel(context,
                    token));
                assert(hook_cancels == 1u && hook_finishes == 0u);
                assert(oseo_ffi_completion_post(queue, token,
                    OSEO_COMPLETION_CANCELLED, 0, NULL, 0u, 0u));
                react(context, true);
                react(context, false);
                run_loop(&world);
                expect_events(REJECTED_A, REJECTED_B);
                assert(hook_cancels == 1u && hook_finishes == 1u);
            }
        }
        oseo_ffi_completion_queue_release(queue);
        world_close(&world);
        if (kind == TORN_DOWN) {
            assert(hook_cancels == 1u && hook_finishes == 1u);
        }
    }
}

/*
 * A completion settles in the realm of its promise, whichever realm is
 * running when the task is taken. The result buffer of a promise made
 * in a second realm has that realm's prototype, and the realm that ran
 * the loop is the running realm again afterwards.
 */
static void check_promise_realm(void) {
    static const OseoOperationClass wide = {
        0u, SIZE_MAX, count_release, NULL, NULL, NULL,
    };
    static unsigned char bytes[4];
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    OseoRealm *const home = context->realm;
    OseoCompletionQueue *queue = NULL;
    require_normal(
        oseo_internal_ffi_completion_queue_acquire(context, &queue));
    live[SCRATCH] = require_normal(oseo_internal_realm_create(context));
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, live[SCRATCH]);
    assert(context->realm != home);
    live[PROMISE] = require_normal(oseo_private_realm_create_promise(context));
    live[THEN_FUNCTION] = require_normal(oseo_internal_intrinsic(context,
        OSEO_INTRINSIC_ARRAY_BUFFER_PROTOTYPE));
    oseo_internal_realm_leave(context, &scope);
    assert(context->realm == home);
    assert(live[THEN_FUNCTION] != require_normal(oseo_internal_intrinsic(
        context, OSEO_INTRINSIC_ARRAY_BUFFER_PROTOTYPE)));
    const OseoValue roots[2] = {live[PROMISE], live[FALLBACK]};
    OseoOperation *operation = NULL;
    require_normal(oseo_internal_ffi_operation_prepare(context, &wide, roots,
        2u, &operation));
    const uint64_t token =
        oseo_internal_ffi_operation_publish(context, operation);
    class_releases = 0u;
    assert(oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_OK, 0,
        bytes, 4u, 4u));
    react(context, true);
    react(context, false);
    run_loop(&world);
    expect_events(FULFILLED_A, FULFILLED_B);
    assert(is_array_buffer(live[EVENT_BASE]));
    assert(require_normal(oseo_internal_get_prototype(context,
        live[EVENT_BASE])) == live[THEN_FUNCTION]);
    assert(context->realm == home && class_releases == 1u);
    oseo_ffi_completion_queue_release(queue);
    world_close(&world);
}

/*
 * A read of `then` on the result queues an ordinary job before the
 * promise settles. The reserved reactions join the queue behind that
 * job, which is neither lost nor overtaken.
 */
static void check_job_order(void) {
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    observe_then(context, false);
    then_queues_job = true;
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_ON_WAIT, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(context, true);
    react(context, false);
    run_loop(&world);
    assert(then_reads == 1u && event_count == 3u);
    assert(event_codes[0] == TIMER_B && event_codes[1] == FULFILLED_A &&
        event_codes[2] == FULFILLED_B);
    expect_bytes(live[EVENT_BASE + 1], 8u);
    assert(live[EVENT_BASE + 1] == live[EVENT_BASE + 2]);
    world_close(&world);
}

/*
 * A root after the first two can be replaced before publication, and
 * the operation then keeps the replacement alive and hands it to the
 * mapping. The promise and the fallback cannot be replaced: a failure
 * under the default mapping still rejects with the original fallback.
 */
static void check_replaced_root(void) {
    static const OseoOperationClass mapped = {
        0u, 0u, NULL, NULL, NULL, native_settle,
    };
    static const OseoOperationClass plain = {
        0u, 0u, NULL, NULL, NULL, NULL,
    };
    for (int keeps_fallback = 0; keeps_fallback < 2; ++keeps_fallback) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        OseoCompletionQueue *queue = NULL;
        require_normal(
            oseo_internal_ffi_completion_queue_acquire(context, &queue));
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(context));
        mark(context, live[REASON], 41.0);
        live[ARGUMENT_2] =
            require_normal(oseo_object_create(context, oseo_null()));
        mark(context, live[ARGUMENT_2], 43.0);
        const OseoValue roots[3] = {
            live[PROMISE], live[FALLBACK], live[REASON],
        };
        OseoOperation *operation = NULL;
        require_normal(oseo_internal_ffi_operation_prepare(context,
            keeps_fallback ? &plain : &mapped, roots, 3u, &operation));
        oseo_internal_ffi_operation_set_root(operation,
            OSEO_OPERATION_ROOT_PROMISE, live[ARGUMENT_2]);
        oseo_internal_ffi_operation_set_root(operation,
            OSEO_OPERATION_ROOT_FALLBACK, live[ARGUMENT_2]);
        oseo_internal_ffi_operation_set_root(operation, 3u, live[ARGUMENT_2]);
        oseo_internal_ffi_operation_set_root(operation, 2u, live[ARGUMENT_2]);
        const uint64_t token =
            oseo_internal_ffi_operation_publish(context, operation);
        if (keeps_fallback) {
            assert(oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_FAILED, 7, NULL, 0u, 0u));
        } else {
            assert(oseo_internal_ffi_operation_request_cancel(context,
                token));
            assert(oseo_ffi_completion_post(queue, token,
                OSEO_COMPLETION_CANCELLED, 0, NULL, 0u, 0u));
        }
        react(context, true);
        react(context, false);
        live[PROMISE] = oseo_undefined();
        live[REASON] = oseo_undefined();
        live[ARGUMENT_2] = oseo_undefined();
        oseo_collect(context);
        run_loop(&world);
        expect_events(REJECTED_A, REJECTED_B);
        if (keeps_fallback) {
            assert(live[EVENT_BASE] == live[FALLBACK]);
        } else {
            assert(marked(context, live[EVENT_BASE], 43.0));
        }
        oseo_ffi_completion_queue_release(queue);
        world_close(&world);
    }
}

/*
 * A realm that belongs to an agent cluster cannot own an operation: the
 * cluster's wait is not the one a completion wakes. Preparing is a host
 * diagnostic that reserves nothing.
 */
static void check_cluster_agent(void) {
    OseoContext context;
    oseo_context_init(&context, "completion.c", 12u);
    context.collect_every_safepoint = collecting;
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(&context, &frame);
    require_normal(oseo_test262_host_install(&context, NULL, 0u));
    slots[0] = require_normal(oseo_private_realm_create_promise(&context));
    slots[1] = require_normal(oseo_object_create(&context, oseo_null()));
    OseoOperation *operation = NULL;
    expect_diagnostic(&context, oseo_internal_ffi_operation_prepare(&context,
        &deterministic_completion_class, slots, 2u, &operation));
    assert(operation == NULL);
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&context, &counts);
    assert(counts.prepared == 0u && counts.in_flight == 0u);
    require_normal(oseo_private_realm_reject_promise(&context, slots[0],
        slots[1]));
    assert(oseo_promise_state(slots[0]) == OSEO_PROMISE_REJECTED);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    assert(oseo_ffi_completion_live_queues() == 0u);
}

/*
 * A start needs a clock that another thread can wake. With both wakeup
 * facilities of the platform adapter unavailable, preparing an operation
 * is a host diagnostic that reserves nothing, and the promise stays its
 * owner's to settle.
 */
static void check_wakeup_required(void) {
    OseoContext context;
    oseo_context_init(&context, "completion.c", 12u);
    context.collect_every_safepoint = collecting;
    oseo_context_restrict_clock(&context,
        OSEO_CLOCK_RESTRICT_PRIMARY_WAKEUP | OSEO_CLOCK_RESTRICT_PIPE_WAKEUP);
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(&context, &frame);
    slots[0] = require_normal(oseo_private_realm_create_promise(&context));
    slots[1] = require_normal(oseo_object_create(&context, oseo_null()));
    OseoOperation *operation = NULL;
    expect_diagnostic(&context, oseo_internal_ffi_operation_prepare(&context,
        &deterministic_completion_class, slots, 2u, &operation));
    assert(operation == NULL);
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&context, &counts);
    assert(counts.prepared == 0u && counts.in_flight == 0u);
    require_normal(oseo_private_realm_reject_promise(&context, slots[0],
        slots[1]));
    assert(oseo_promise_state(slots[0]) == OSEO_PROMISE_REJECTED);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    assert(oseo_ffi_completion_live_queues() == 0u);
}

/*
 * A clock whose wakeup facility fails after the start accepted it, which
 * is all a producer's post can meet: the wait posts the held completion
 * as another thread would while the owner blocks, and `wake` refuses.
 */
static struct {
    uint64_t token;
    size_t wakes;
    bool refuse;
} deaf;

static OseoClockWaitResult deaf_wait(
    void *state, bool has_deadline, uint64_t deadline
) {
    if (deaf.token != 0u) {
        assert(deterministic_completion_post_held(deaf.token));
        deaf.token = 0u;
    }
    return deterministic_clock_adapter.wait(state, has_deadline, deadline);
}

static bool deaf_wake(void *state) {
    deaf.wakes += 1u;
    return !deaf.refuse && deterministic_clock_adapter.wake(state);
}

/*
 * The post is accepted and counted, and the completion is delivered when
 * the wait returns for another reason. With a timer pending that is its
 * deadline, so the delivery is late by the time left to it. With none the
 * deterministic clock reports a wait that nothing can end, where a
 * platform adapter would block; the completion is still there for the
 * next run of the loop. A wakeup that works delivers at once.
 */
static void check_failed_wakeup(bool refuse, bool timer) {
    World world;
    OseoClockAdapter adapter = deterministic_clock_adapter;
    adapter.wait = deaf_wait;
    adapter.wake = deaf_wake;
    world_open_with(&world, &adapter, collecting);
    OseoContext *context = &world.context;
    DeterministicCompletionPlan plan = plan_of(
        DETERMINISTIC_COMPLETION_HELD, OSEO_COMPLETION_OK);
    start(&world, &plan);
    react(context, true);
    react(context, false);
    if (timer) {
        live[ARGUMENT_0] = function(context, TIMER_A);
        live[ARGUMENT_1] = oseo_number(40.0);
        require_normal(oseo_set_timeout(context, 2u, &live[ARGUMENT_0]));
    }
    deaf.token = started.token;
    deaf.wakes = 0u;
    deaf.refuse = refuse;
    OseoResult result = oseo_event_loop_run(context, oseo_undefined());
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(context, &counts);
    assert(deaf.token == 0u && deaf.wakes == 1u);
    assert(counts.failed_wakeups == (refuse ? 1u : 0u));
    /* The refused wakeup leaves one wait, which runs to the deadline. */
    assert(!timer || world.clock.waits == (refuse ? 1u : 2u));
    assert(!timer || settled_at == (refuse ? 40u : 0u));
    if (refuse && !timer) {
        expect_diagnostic(context, result);
        oseo_context_clear_language_error(context);
        assert(event_count == 0u && counts.in_flight == 1u);
        assert(oseo_internal_ffi_completions_ready(context));
        run_loop(&world);
        expect_events(FULFILLED_A, FULFILLED_B);
    } else {
        require_normal(result);
        assert(event_count == (timer ? 3u : 2u));
        /* A completion and a timer due together run in that order. */
        assert(event_codes[0] == FULFILLED_A && event_codes[1] == FULFILLED_B);
        assert(!timer || event_codes[2] == TIMER_A);
        assert(live[EVENT_BASE] == live[EVENT_BASE + 1]);
    }
    expect_bytes(live[EVENT_BASE], 8u);
    oseo_internal_ffi_operation_counts(context, &counts);
    assert(counts.in_flight == 0u && counts.delivered == 1u);
    assert(counts.failed_wakeups == (refuse ? 1u : 0u));
    world_close(&world);
}

#if defined(__linux__)
/*
 * The same failure with the platform clock, which on Linux can refuse a
 * wakeup only after its descriptor stopped being its own. Another thread
 * puts a read-only descriptor in the eventfd's place while the owner
 * blocks, so the write of the wakeup fails, and then posts. The owner
 * still blocks on the eventfd itself and returns at a timer's deadline.
 * The timer sets itself again until the producer has posted, because a
 * producer that ran after the only deadline would leave nothing to end the
 * owner's wait.
 *
 * The outcome depends on whether the owner blocked before the swap, which
 * no test can arrange, so this reports what it saw and asserts only what
 * holds either way: one delivery, and at least one timer.
 */
enum { SWAP_ROUNDS = 6, DESCRIPTOR_LIMIT = 1024 };

typedef struct {
    int descriptor;
    uint64_t token;
    bool posted;
} Swap;

static bool is_eventfd(int descriptor) {
    char path[64];
    char target[64];
    (void)snprintf(path, sizeof(path), "/proc/self/fd/%d", descriptor);
    const ssize_t length = readlink(path, target, sizeof(target) - 1u);
    if (length < 0) return false;
    target[length] = '\0';
    return strstr(target, "[eventfd") != NULL;
}

static void *swap_then_post(void *argument) {
    Swap *swap = argument;
    const struct timespec pause = {0, 50000000};
    (void)nanosleep(&pause, NULL);
    const int null = open("/dev/null", O_RDONLY | O_CLOEXEC);
    assert(null >= 0);
    assert(dup3(null, swap->descriptor, O_CLOEXEC) == swap->descriptor);
    (void)close(null);
    swap->posted = deterministic_completion_post_held(swap->token);
    atomic_store(&swap_posted, true);
    return NULL;
}

static void check_swapped_wakeup(void) {
    size_t failed = 0u;
    size_t late = 0u;
    for (size_t round = 0u; round < SWAP_ROUNDS; ++round) {
        bool before[DESCRIPTOR_LIMIT];
        for (int i = 0; i < DESCRIPTOR_LIMIT; ++i) before[i] = is_eventfd(i);
        World world;
        world_open(&world, false, false);
        OseoContext *context = &world.context;
        DeterministicCompletionPlan plan = plan_of(
            DETERMINISTIC_COMPLETION_HELD, OSEO_COMPLETION_OK);
        start(&world, &plan);
        react(context, true);
        react(context, false);
        Swap swap = {-1, started.token, false};
        for (int i = 0; i < DESCRIPTOR_LIMIT; ++i) {
            if (before[i] || !is_eventfd(i)) continue;
            /* Two new eventfds would not say which is the clock's. */
            swap.descriptor = swap.descriptor < 0 ? i : DESCRIPTOR_LIMIT;
        }
        if (swap.descriptor < 0 || swap.descriptor == DESCRIPTOR_LIMIT) {
            assert(deterministic_completion_post_held(started.token));
            run_loop(&world);
            world_close(&world);
            puts("swapped wakeup descriptor: no eventfd of the clock found");
            return;
        }
        live[ARGUMENT_0] = function(context, SWAP_TIMER);
        live[ARGUMENT_1] = oseo_number((double)SWAP_DEADLINE);
        require_normal(oseo_set_timeout(context, 2u, &live[ARGUMENT_0]));
        atomic_store(&swap_posted, false);
        swap_timers = 0u;
        pthread_t thread;
        assert(pthread_create(&thread, NULL, swap_then_post, &swap) == 0);
        run_loop(&world);
        assert(pthread_join(thread, NULL) == 0);
        OseoOperationCounts counts;
        oseo_internal_ffi_operation_counts(context, &counts);
        assert(swap.posted && counts.delivered == 1u && event_count == 2u);
        assert(swap_timers >= 1u);
        assert(counts.failed_wakeups <= 1u);
        failed += (size_t)counts.failed_wakeups;
        if (settled_at >= (uint64_t)SWAP_DEADLINE) late += 1u;
        world_close(&world);
    }
    printf("swapped wakeup descriptor: %zu of %d posts failed to wake, "
        "%zu of %d deliveries waited for a %d ms timer\n", failed,
        SWAP_ROUNDS, late, SWAP_ROUNDS, SWAP_DEADLINE);
}
#endif

/*
 * The offer that runtime_private_operation.h gives a trusted entry, driven
 * from C as the entry's generated code drives it. An offer nobody claims
 * and a claimed one nobody publishes are both abandoned when the offer is
 * withdrawn or released, and only the claimed one runs `finish`. Offers
 * nest: a claim takes the innermost one, and publishing it uncovers the
 * one outside. The operation tells its bridge the context and the queue.
 */
static void check_offers(void) {
    static const OseoOperationClass hooked = {
        0u, 0u, NULL, count_cancel, count_finish, NULL,
    };
    World world;
    world_open(&world, true, collecting);
    OseoContext *context = &world.context;
    OseoCompletionQueue *queue = NULL;
    require_normal(
        oseo_internal_ffi_completion_queue_acquire(context, &queue));
    hook_cancels = 0u;
    hook_finishes = 0u;

    /* Nothing is offered yet, and an offer needs a pending promise. */
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
    OseoPrivateOperation outer = {0};
    expect_diagnostic(context, oseo_private_operation_offer(context, &outer,
        live[REASON], live[FALLBACK], oseo_undefined()));
    assert(outer.operation == NULL);
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
    oseo_private_operation_release(&outer);

    /* Unclaimed, then withdrawn: no hook, and the promise is free. */
    live[PROMISE] = require_normal(oseo_private_realm_create_promise(context));
    const OseoValue first = require_normal(oseo_private_operation_offer(
        context, &outer, live[PROMISE], live[FALLBACK], live[REASON]));
    assert(is_number(first) && number_value(first) >= 1.0);
    expect_counts(&world, 1u, 0u);
    expect_diagnostic(context, oseo_private_realm_reject_promise(context,
        live[PROMISE], live[REASON]));
    /* An activation offers one operation at a time. */
    live[FIRST_PROMISE] =
        require_normal(oseo_private_realm_create_promise(context));
    expect_diagnostic(context, oseo_private_operation_offer(context, &outer,
        live[FIRST_PROMISE], live[FALLBACK], live[REASON]));
    expect_counts(&world, 1u, 0u);
    /* An offer is not published, so its token names nothing to cancel. */
    assert(require_normal(oseo_private_operation_cancel(context, first)) ==
        oseo_boolean(false));
    assert(require_normal(oseo_private_operation_withdraw(context, &outer)) ==
        oseo_undefined());
    assert(outer.operation == NULL && outer.owner == NULL);
    expect_counts(&world, 0u, 0u);
    assert(hook_finishes == 0u);
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
    /* The same promise can be offered again after a withdrawal. */
    require_normal(oseo_private_operation_offer(context, &outer,
        live[PROMISE], live[FALLBACK], live[REASON]));
    expect_counts(&world, 1u, 0u);
    require_normal(oseo_private_operation_withdraw(context, &outer));
    expect_counts(&world, 0u, 0u);
    require_normal(oseo_private_realm_reject_promise(context, live[PROMISE],
        live[REASON]));
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_REJECTED);
    react(context, true);
    require_normal(oseo_jobs_drain(context));
    assert(event_count == 1u && event_codes[0] == REJECTED_A);
    event_count = 0u;
    /* A second withdrawal and the common exit have nothing left to do. */
    require_normal(oseo_private_operation_withdraw(context, &outer));
    oseo_private_operation_release(&outer);

    /* Claimed, then released without publication: `finish` runs once. */
    live[PROMISE] = require_normal(oseo_private_realm_create_promise(context));
    require_normal(oseo_private_operation_offer(context, &outer,
        live[PROMISE], live[FALLBACK], live[REASON]));
    OseoOperation *claimed = oseo_internal_ffi_operation_claim(&hooked, NULL);
    assert(claimed != NULL && claimed == outer.operation);
    assert(oseo_internal_ffi_operation_context(claimed) == context);
    OseoCompletionQueue *same = oseo_internal_ffi_operation_queue(claimed);
    assert(same == queue);
    oseo_ffi_completion_queue_release(same);
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
    oseo_private_operation_release(&outer);
    assert(hook_finishes == 1u && hook_cancels == 0u);
    expect_counts(&world, 0u, 0u);

    /* Nested offers: the claim is the inner one's until it is published. */
    live[FIRST_PROMISE] =
        require_normal(oseo_private_realm_create_promise(context));
    live[PROMISE] = require_normal(oseo_private_realm_create_promise(context));
    OseoPrivateOperation inner = {0};
    const OseoValue outer_token = require_normal(oseo_private_operation_offer(
        context, &outer, live[FIRST_PROMISE], live[FALLBACK], live[REASON]));
    const OseoValue inner_token = require_normal(oseo_private_operation_offer(
        context, &inner, live[PROMISE], live[FALLBACK], live[REASON]));
    assert(number_value(inner_token) == number_value(outer_token) + 1.0);
    expect_counts(&world, 2u, 0u);
    claimed = oseo_internal_ffi_operation_claim(&hooked, NULL);
    assert(claimed == inner.operation);
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
    const uint64_t token =
        oseo_internal_ffi_operation_publish(context, claimed);
    assert((double)token == number_value(inner_token));
    assert(inner.operation == NULL && inner.owner == NULL);
    /* The exit of the inner entry leaves a published operation alone. */
    oseo_private_operation_release(&inner);
    expect_counts(&world, 1u, 1u);
    claimed = oseo_internal_ffi_operation_claim(&hooked, NULL);
    assert(claimed == outer.operation);
    oseo_private_operation_release(&outer);
    assert(hook_finishes == 2u);
    expect_counts(&world, 0u, 1u);

    /* Only a published token cancels, once, and only as a whole number. */
    static const double refused[] = {
        0.0, -1.0, 1.5, 9007199254740992.0, 1e300,
    };
    for (size_t i = 0; i < sizeof(refused) / sizeof(*refused); ++i) {
        assert(require_normal(oseo_private_operation_cancel(context,
            oseo_number(refused[i]))) == oseo_boolean(false));
    }
    assert(require_normal(oseo_private_operation_cancel(context,
        oseo_number(NAN))) == oseo_boolean(false));
    assert(require_normal(oseo_private_operation_cancel(context,
        live[REASON])) == oseo_boolean(false));
    assert(require_normal(oseo_private_operation_cancel(context,
        outer_token)) == oseo_boolean(false));
    assert(hook_cancels == 0u);
    assert(require_normal(oseo_private_operation_cancel(context,
        inner_token)) == oseo_boolean(true));
    assert(require_normal(oseo_private_operation_cancel(context,
        inner_token)) == oseo_boolean(false));
    assert(hook_cancels == 1u);
    assert(oseo_ffi_completion_post(queue, token, OSEO_COMPLETION_CANCELLED,
        0, NULL, 0u, 0u));
    react(context, true);
    react(context, false);
    run_loop(&world);
    expect_events(REJECTED_A, REJECTED_B);
    assert(live[EVENT_BASE] == live[FALLBACK]);
    assert(hook_finishes == 3u);

    /* An offer still open at teardown is discarded with its context. */
    live[PROMISE] = require_normal(oseo_private_realm_create_promise(context));
    require_normal(oseo_private_operation_offer(context, &outer,
        live[PROMISE], live[FALLBACK], live[REASON]));
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) != NULL);
    oseo_ffi_completion_queue_release(queue);
    world_close(&world);
    assert(hook_finishes == 4u);
    assert(outer.operation == NULL);
    assert(oseo_internal_ffi_operation_claim(&hooked, NULL) == NULL);
}

/*
 * Fails each allocation of one offer in turn. A failed offer is a host
 * diagnostic that leaves nothing offered, and the same activation offers
 * again afterwards.
 */
static size_t sweep_offer(void) {
    for (size_t attempt = 1u;; ++attempt) {
        World world;
        world_open(&world, true, collecting);
        OseoContext *context = &world.context;
        live[PROMISE] =
            require_normal(oseo_private_realm_create_promise(context));
        OseoPrivateOperation offer = {0};
        oseo_context_fail_allocation_at(context, attempt);
        OseoResult result = oseo_private_operation_offer(context, &offer,
            live[PROMISE], live[FALLBACK], live[REASON]);
        const bool failed = context->allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(context, 0u);
        if (failed) {
            expect_diagnostic(context, result);
            assert(offer.operation == NULL);
            assert(oseo_internal_ffi_operation_claim(
                &deterministic_completion_class, NULL) == NULL);
            expect_counts(&world, 0u, 0u);
            require_normal(oseo_private_operation_offer(context, &offer,
                live[PROMISE], live[FALLBACK], live[REASON]));
        } else {
            require_normal(result);
        }
        expect_counts(&world, 1u, 0u);
        oseo_private_operation_release(&offer);
        expect_counts(&world, 0u, 0u);
        world_close(&world);
        if (!failed) return attempt - 1u;
    }
}

/* Every scenario runs without and then with forced collection. */
static void check_path(const Path *selected) {
    path = selected;
    for (int collect = 0; collect < 2; ++collect) {
        collecting = collect != 0;
        const char *suffix = collecting ? " while collecting" : "";
        check_success(collecting);
        check_early(DETERMINISTIC_COMPLETION_INLINE, collecting);
        check_early(DETERMINISTIC_COMPLETION_THREAD_EARLY, collecting);
        check_failures(collecting);
        check_result_allocation(1u, collecting);
        check_result_allocation(2u, collecting);
        check_thenable();
        check_refused_start(false);
        /* Only the one-call start claims before it can refuse. */
        if (path->begin != NULL) check_refused_start(true);
        check_cancellation(true);
        check_cancellation(false);
        check_refused_posts();
        check_teardown();
        check_order();
        check_misuse();
        check_reservation_failure();
        check_unhandled_attachment();
        check_handle_drain();
        check_class_limits();
        check_operation_roots();
        check_table_allocation();
        check_wakeup_required();
        check_failed_wakeup(false, false);
        check_failed_wakeup(false, true);
        check_failed_wakeup(true, true);
        check_failed_wakeup(true, false);
        check_null_request();
        check_promise_realm();
        check_job_order();
        check_replaced_root();
        check_cluster_agent();
        check_offers();
        const size_t offered = sweep_offer();
        for (size_t i = 0; i < 20u; ++i) check_blocking(i % 2u == 0u);
        const size_t cancelled = check_cancellation_race(40u);
        printf("%s: %zu of 40 raced cancellations won%s\n", path->name,
            cancelled, suffix);
        size_t quiet = 0u;
        size_t warm_quiet = 0u;
        const size_t cold = sweep_start(collecting, true, &quiet);
        const size_t warm = sweep_start(collecting, false, &warm_quiet);
        assert(quiet == cold && warm_quiet == warm);
        printf("%s: allocations%s: %zu offer, %zu cold start, %zu warm start, "
            "%zu ok delivery, %zu failed delivery, %zu invalid delivery\n",
            path->name, suffix, offered, cold, warm,
            sweep_delivery(collecting, OSEO_COMPLETION_OK, 8u),
            sweep_delivery(collecting, OSEO_COMPLETION_FAILED, 8u),
            sweep_delivery(collecting, OSEO_COMPLETION_OK, 17u));
    }
}

int main(void) {
    check_path(&native_path);
#if defined(__linux__)
    check_swapped_wakeup();
#endif
#ifndef COMPLETION_NATIVE_ONLY
    check_path(&entry_path);
    check_path(&wrapper_path);
#endif
    puts("ffi completion ok");
    return 0;
}
