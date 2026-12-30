/*
 * Schedule interpreter for the completion property of FFI rollout unit
 * F4-09. Each argument is one step, and every observation is one line of
 * output, so the property test can compare a run with its own model.
 *
 *   s,MODE,STATUS,DETAIL,COUNT,CAPACITY,REACTIONS,HONOR,DUPLICATE,REFUSE
 *       starts the next operation through the compiled entry
 *   c,OPERATION   asks to cancel it
 *   p,OPERATION   posts a held completion
 *   t,DELAY       sets the next timer
 *   g             collects
 *
 * After the last step the event loop runs, unless a held completion was
 * never posted. In that case the context is torn down with work in flight.
 */
#include "runtime_internal.h"
#include "runtime_private_realm.h"
#include "deterministic-completion.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

OseoResult oseo_private_entry_ffi_completion_bridge(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_completion_settle(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_completion_wrapper(
    OseoContext *, OseoValue, size_t, const OseoValue *);

#define OPERATION_LIMIT 8u
#define TIMER_CODE 1000u
#define REACTION_CODE 2000u

enum {
    PROMISE,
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
    KEY,
    LIVE_COUNT,
};

static OseoValue live[LIVE_COUNT];
static struct {
    uint64_t token;
    int detail;
    bool published;
    bool held;
    /* Started and cancelled through the wrapper and its offer. */
    bool offered;
} operations[OPERATION_LIMIT];
static size_t operation_count;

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

static bool has_prototype(
    OseoContext *context, OseoValue value, OseoIntrinsic prototype
) {
    return require_normal(oseo_internal_get_prototype(context, value)) ==
        require_normal(oseo_internal_intrinsic(context, prototype));
}

/* Names one settlement value without printing any heap address. */
static void describe(OseoContext *context, size_t operation, OseoValue value) {
    if (value == live[REASON]) {
        puts("reason");
    } else if (value == live[FALLBACK]) {
        puts("fallback");
    } else if (is_array_buffer(value)) {
        const OseoArrayBuffer *buffer = array_buffer_object(value);
        bool inverted = true;
        for (size_t i = 0; i < buffer->byte_length; ++i) {
            inverted = inverted &&
                buffer->data[i] == (uint8_t)~(uint8_t)(i % 8u + 1u);
        }
        printf("bytes %zu %s\n", buffer->byte_length,
            inverted ? "inverted" : "wrong");
    } else if (is_object(value) && ordinary_object(value)->error_data) {
        live[KEY] = require_normal(oseo_internal_ascii_string(context,
            "message"));
        const OseoValue text =
            require_normal(oseo_object_get(context, value, live[KEY]));
        char failed[64];
        (void)snprintf(failed, sizeof(failed),
            "The native operation failed: %d.", operations[operation].detail);
        const bool range = has_prototype(context, value,
            OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE);
        assert(range || has_prototype(context, value,
            OSEO_INTRINSIC_ERROR_PROTOTYPE));
        printf("%s %s\n", range ? "RangeError" : "Error",
            oseo_internal_string_is_ascii(text,
                "The native result has a bad length.") ? "length" :
            oseo_internal_string_is_ascii(text,
                "The backend cancelled the operation.") ? "backend" :
            oseo_internal_string_is_ascii(text, failed) ? "failed" :
            "unknown");
    } else {
        puts("other");
    }
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments, OseoValue new_target
) {
    (void)receiver;
    (void)new_target;
    const size_t code = function_object(callee)->code_id;
    if (code >= REACTION_CODE) {
        const size_t index = code - REACTION_CODE;
        printf("settle %zu %zu %s ", index / 4u, index / 2u % 2u,
            index % 2u == 0u ? "fulfilled" : "rejected");
        describe(context, index / 4u,
            argument_count == 0u ? oseo_undefined() : arguments[0]);
    } else if (code >= TIMER_CODE) {
        printf("timer %zu\n", code - TIMER_CODE);
    } else {
        return oseo_unknown_function(context, code);
    }
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static OseoValue element(OseoContext *context, OseoValue array, const char *i) {
    live[KEY] = require_normal(oseo_internal_ascii_string(context, i));
    return require_normal(oseo_object_get(context, array, live[KEY]));
}

static OseoValue bridge(OseoContext *context, int mode, double tag) {
    live[ARGUMENT_0] = oseo_number((double)mode);
    live[ARGUMENT_1] = oseo_number(tag);
    live[ARGUMENT_2] = mode == 0 ? live[SNAPSHOT] : oseo_undefined();
    live[ARGUMENT_3] = oseo_number(8.0);
    return require_normal(oseo_private_entry_ffi_completion_bridge(context,
        oseo_undefined(), 4u, &live[ARGUMENT_0]));
}

/* The wrapper entry: mode 0 starts and returns the promise, 1 cancels. */
static OseoValue wrapper(OseoContext *context, int mode, double tag) {
    live[ARGUMENT_0] = oseo_number((double)mode);
    live[ARGUMENT_1] = oseo_number(tag);
    live[ARGUMENT_2] = mode == 0 ? live[SNAPSHOT] : oseo_undefined();
    live[ARGUMENT_3] = oseo_number(8.0);
    live[ARGUMENT_4] = mode == 0 ? live[FALLBACK] : oseo_undefined();
    live[ARGUMENT_5] = mode == 0 ? live[REASON] : oseo_undefined();
    const OseoValue result = require_normal(
        oseo_private_entry_ffi_completion_wrapper(context, oseo_undefined(),
            6u, &live[ARGUMENT_0]));
    for (size_t i = ARGUMENT_2; i <= ARGUMENT_5; ++i) {
        live[i] = oseo_undefined();
    }
    return result;
}

/*
 * One start through the wrapper, which offers the operation and makes one
 * binding call. It rejects the promise of a refused start itself, with the
 * error the mapping gives a failed submission.
 */
static int start_offered(
    OseoContext *context, size_t index,
    const DeterministicCompletionPlan *plan
) {
    deterministic_completion_bind(NULL, plan);
    live[PROMISE] = wrapper(context, 0, (double)index);
    assert(is_promise(live[PROMISE]));
    const int status =
        deterministic_completion_started(&operations[index].token);
    operations[index].published = deterministic_completion_unbind();
    assert(operations[index].published == (status == 0));
    return status;
}

/* Reports the start and attaches the reactions of its promise. */
static void attach(
    OseoContext *context, size_t index, int reactions, int status
) {
    printf("start %zu %d %llu\n", index, status,
        (unsigned long long)operations[index].token);
    for (int reaction = 0; reaction < reactions; ++reaction) {
        const size_t code =
            REACTION_CODE + index * 4u + (size_t)reaction * 2u;
        live[ARGUMENT_0] = function(context, code);
        live[ARGUMENT_1] = function(context, code + 1u);
        require_normal(oseo_promise_then(context, live[PROMISE],
            live[ARGUMENT_0], live[ARGUMENT_1]));
    }
    live[PROMISE] = oseo_undefined();
    require_normal(oseo_jobs_drain(context));
}

static void start(OseoContext *context, const int *field) {
    assert(operation_count < OPERATION_LIMIT);
    const size_t index = operation_count++;
    const DeterministicCompletionPlan plan = {
        (DeterministicCompletionMode)field[0],
        (OseoCompletionStatus)field[1],
        field[2],
        (size_t)field[3],
        (size_t)field[4],
        field[8],
        field[6] != 0,
        field[7] != 0,
        0,
    };
    operations[index].detail = field[8] != 0 ? field[8] : field[2];
    operations[index].held = plan.mode == DETERMINISTIC_COMPLETION_HELD;
    operations[index].offered = field[9] != 0;
    if (operations[index].offered) {
        const int offered = start_offered(context, index, &plan);
        attach(context, index, field[5], offered);
        return;
    }
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(context));
    const OseoValue roots[3] = {live[PROMISE], live[FALLBACK], live[REASON]};
    OseoOperation *operation = NULL;
    require_normal(oseo_internal_ffi_operation_prepare(context,
        &deterministic_completion_class, roots, 3u, &operation));
    deterministic_completion_bind(operation, &plan);
    live[ARGUMENT_4] = bridge(context, 0, (double)index);
    const int status =
        (int)number_value(element(context, live[ARGUMENT_4], "0"));
    operations[index].published = deterministic_completion_unbind();
    assert(operations[index].published == (status == 0));
    if (status == 0) {
        operations[index].token = (uint64_t)number_value(
            element(context, live[ARGUMENT_4], "1"));
    } else {
        /* The start glue rejects through the same mapping. */
        oseo_internal_ffi_operation_abandon(context, operation);
        live[ARGUMENT_0] = oseo_number((double)OSEO_COMPLETION_FAILED);
        live[ARGUMENT_1] = oseo_undefined();
        live[ARGUMENT_2] = oseo_number((double)status);
        live[ARGUMENT_3] = oseo_boolean(false);
        live[ARGUMENT_4] = live[REASON];
        const OseoResult mapped = oseo_private_entry_ffi_completion_settle(
            context, oseo_undefined(), 5u, &live[ARGUMENT_0]);
        assert(mapped.status == OSEO_STATUS_THROW && !context->has_diagnostic);
        live[ARGUMENT_1] = mapped.value;
        oseo_context_clear_language_error(context);
        require_normal(oseo_private_realm_reject_promise(context,
            live[PROMISE], live[ARGUMENT_1]));
    }
    attach(context, index, field[5], status);
}

int main(int argc, char **argv) {
    OseoContext context;
    DeterministicClock clock;
    oseo_context_init(&context, "schedule.c", 10u);
    oseo_context_set_function_dispatcher(&context, dispatch);
    deterministic_clock_init(&clock, 0u, 0.0, NULL, 0u, NULL);
    oseo_context_set_clock(&context, &deterministic_completion_adapter,
        &clock);
    for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, live, LIVE_COUNT};
    oseo_roots_push(&context, &frame);
    live[FALLBACK] = require_normal(oseo_object_create(&context, oseo_null()));
    live[REASON] = require_normal(oseo_object_create(&context, oseo_null()));
    live[SNAPSHOT] = require_normal(
        oseo_internal_array_buffer_create(&context, 8.0, 0.0, false));
    for (size_t i = 0; i < 8u; ++i) {
        array_buffer_object(live[SNAPSHOT])->data[i] = (uint8_t)(i + 1u);
    }
    deterministic_completion_set_settle(
        oseo_private_entry_ffi_completion_settle);
    assert(deterministic_completion_open(&context));

    size_t timers = 0u;
    for (int step = 1; step < argc; ++step) {
        int field[10] = {0};
        size_t fields = 0u;
        for (char *text = argv[step] + 1; *text == ',' && fields < 10u;) {
            field[fields++] = (int)strtol(text + 1, &text, 10);
        }
        switch (argv[step][0]) {
        case 's':
            assert(fields == 10u);
            start(&context, field);
            break;
        case 'c':
            assert(fields == 1u && (size_t)field[0] < operation_count);
            if (operations[field[0]].offered) {
                printf("cancel %d %d\n", field[0], wrapper(&context, 1,
                    (double)operations[field[0]].token) ==
                        oseo_boolean(true) ? 1 : 0);
            } else {
                printf("cancel %d %d\n", field[0], (int)number_value(
                    bridge(&context, 1,
                        (double)operations[field[0]].token)));
            }
            break;
        case 'p':
            assert(fields == 1u && (size_t)field[0] < operation_count);
            operations[field[0]].held = false;
            printf("post %d %d\n", field[0],
                deterministic_completion_post_held(
                    operations[field[0]].token) ? 1 : 0);
            break;
        case 't': {
            assert(fields == 1u);
            OseoValue timer[2] = {
                function(&context, TIMER_CODE + timers++),
                oseo_number((double)field[0]),
            };
            live[SCRATCH] = timer[0];
            require_normal(oseo_set_timeout(&context, 2u, timer));
            break;
        }
        case 'g':
            oseo_collect(&context);
            break;
        default:
            assert(false);
        }
    }

    bool outstanding = false;
    for (size_t i = 0; i < operation_count; ++i) {
        outstanding = outstanding ||
            (operations[i].published && operations[i].held);
    }
    OseoOperationCounts counts;
    if (outstanding) {
        puts("teardown");
        oseo_internal_ffi_operation_counts(&context, &counts);
    } else {
        require_normal(oseo_event_loop_run(&context, oseo_undefined()));
        puts("idle");
        oseo_internal_ffi_operation_counts(&context, &counts);
        assert(counts.in_flight == 0u);
    }
    assert(counts.prepared == 0u && counts.fallbacks == 0u);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    deterministic_completion_close();
    assert(oseo_ffi_completion_live_queues() == 0u);
    DeterministicCompletionCounts source;
    deterministic_completion_counts(&source);
    assert(source.jobs_live == 0u);
    printf("counts %" PRIu64 " %zu %zu %zu %zu %zu %zu %zu %zu %zu\n",
        counts.delivered, source.reserved, source.published, source.accepted,
        source.refused, source.storage_allocated, source.storage_released,
        source.storage_returned, source.cancel_requests, source.finished);
    return 0;
}
