/*
 * Ordinary promises and timers for FFI rollout unit F4-09. This driver
 * uses only what the runtime had before the completion contract landed.
 * The test compares its output with what that runtime printed, so a
 * promise no native operation owns allocates as before, and it links the
 * driver to show that a program without a bridge has none of the unit.
 */
#include "runtime_internal.h"
#include "runtime_private_realm.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>

enum { PROMISE, VALUE, FULFILLED, REJECTED, SCRATCH, KEY, LIVE_COUNT };
enum { ON_FULFILLED = 1, ON_REJECTED, THEN, ON_TIMER };

static OseoValue live[LIVE_COUNT];
static char trace[64];
static size_t trace_length;

static OseoValue require_normal(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments, OseoValue new_target
) {
    (void)receiver;
    (void)new_target;
    const size_t code = function_object(callee)->code_id;
    assert(trace_length + 1u < sizeof(trace));
    trace[trace_length++] = "?frtT"[code];
    if (code == THEN) {
        assert(argument_count == 2u);
        const OseoValue seven = oseo_number(7.0);
        return oseo_call_function(context, arguments[0], oseo_undefined(),
            1u, &seven, oseo_undefined());
    }
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static OseoValue function(OseoContext *context, size_t code_id) {
    live[SCRATCH] = require_normal(oseo_environment_create(context, 0u));
    return require_normal(oseo_function_create(context, code_id, live[SCRATCH],
        NULL, 0u, 0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(),
        oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

/* Prints the allocation attempts since the previous step. */
static void step(OseoContext *context, const char *name) {
    static size_t previous;
    printf("%s %zu\n", name, context->allocation_attempts - previous);
    previous = context->allocation_attempts;
}

static void react(OseoContext *context) {
    require_normal(oseo_promise_then(context, live[PROMISE], live[FULFILLED],
        live[REJECTED]));
}

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "ordinary.c", 10u);
    oseo_context_set_function_dispatcher(&context, dispatch);
    for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, live, LIVE_COUNT};
    oseo_roots_push(&context, &frame);
    live[FULFILLED] = function(&context, ON_FULFILLED);
    live[REJECTED] = function(&context, ON_REJECTED);
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(&context));
    step(&context, "first promise");

    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(&context));
    step(&context, "promise");
    react(&context);
    step(&context, "first reaction");
    react(&context);
    step(&context, "second reaction");
    require_normal(oseo_private_realm_resolve_promise(&context, live[PROMISE],
        oseo_number(1.0)));
    step(&context, "fulfill");
    require_normal(oseo_jobs_drain(&context));
    step(&context, "drain");

    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(&context));
    react(&context);
    react(&context);
    step(&context, "pending with two reactions");
    require_normal(oseo_private_realm_reject_promise(&context, live[PROMISE],
        oseo_number(2.0)));
    step(&context, "reject");
    require_normal(oseo_jobs_drain(&context));
    step(&context, "drain");

    /* An object resolution reads `then` and queues one more job. */
    live[VALUE] = require_normal(oseo_object_create(&context, oseo_null()));
    live[KEY] = require_normal(oseo_internal_ascii_string(&context, "then"));
    live[SCRATCH] = function(&context, THEN);
    require_normal(oseo_object_set(&context, live[VALUE], live[KEY],
        live[SCRATCH], true));
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(&context));
    react(&context);
    step(&context, "thenable setup");
    require_normal(oseo_private_realm_resolve_promise(&context, live[PROMISE],
        live[VALUE]));
    step(&context, "resolve with a thenable");
    require_normal(oseo_jobs_drain(&context));
    step(&context, "drain");

    /* A promise settled before its reactions attach. */
    live[PROMISE] =
        require_normal(oseo_private_realm_create_promise(&context));
    require_normal(oseo_private_realm_resolve_promise(&context, live[PROMISE],
        oseo_number(3.0)));
    react(&context);
    step(&context, "reaction on a settled promise");

    OseoValue timer[2] = {function(&context, ON_TIMER), oseo_number(0.0)};
    live[SCRATCH] = timer[0];
    require_normal(oseo_set_timeout(&context, 2u, timer));
    step(&context, "timer");
    require_normal(oseo_event_loop_run(&context, oseo_undefined()));
    step(&context, "event loop");

    printf("order %.*s\n", (int)trace_length, trace);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    puts("ordinary ok");
    return 0;
}
