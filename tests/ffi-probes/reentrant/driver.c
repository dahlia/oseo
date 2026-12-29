/*
 * Precedes the compiled program and runs after its script. REENTRANT is
 * defined when the runtime's field loop goes through the helper. Both builds
 * must print the same lines, except the ones that start with "cost".
 */
#include "runtime_internal.h"

#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { MAKE, REFUSE, FAIL, REASON, REALM, RESULT, KEY, OBJECT, TOKENS };

static OseoValue live[TOKENS];

#ifdef REENTRANT
extern size_t reentrant_calls, reentrant_live, reentrant_peak;
extern OseoValue reentrant_token;
OseoResult reentrant_replay(OseoContext *);
#endif

static OseoValue checked_at(OseoResult result, int line) {
    if (result.status != OSEO_STATUS_NORMAL) {
        fprintf(stderr, "line %d: unexpected completion\n", line);
        abort();
    }
    return result.value;
}
#define checked(result) checked_at(result, __LINE__)

static OseoValue get(OseoContext *context, OseoValue object, const char *key) {
    live[OBJECT] = object;
    live[KEY] = checked(oseo_internal_ascii_string(context, key));
    return checked(oseo_object_get(context, live[OBJECT], live[KEY]));
}

static OseoValue prototype(OseoContext *context, OseoValue object) {
    return checked(oseo_internal_get_prototype(context, object));
}

/* Every outcome leaves the context as the call found it. */
static OseoResult call(OseoContext *context, int function) {
    const OseoRootFrame *roots = context->roots;
    const OseoActivation *activation = context->activation;
    const OseoValue realm = context->realm_record;
    const size_t depth = context->call_depth;
    const size_t slots = context->active_frame_slots;
    OseoResult result = oseo_call_function(context, live[function],
        oseo_undefined(), 0u, NULL, oseo_undefined());
    assert(context->roots == roots && context->activation == activation);
    assert(context->realm_record == realm && context->call_depth == depth);
    assert(context->active_frame_slots == slots);
    assert(context->ffi_record == NULL);
#ifdef REENTRANT
    assert(reentrant_live == 0u);
#endif
    live[RESULT] = result.value;
    return result;
}

/* Initializers and native insertion run in the realm of the class. */
static void realms(OseoContext *context) {
    OseoRealmScope scope;
    live[REALM] = checked(oseo_internal_realm_create(context));
    const OseoValue array = checked(
        oseo_intrinsic(context, OSEO_INTRINSIC_ARRAY_PROTOTYPE));
    const OseoValue error = checked(
        oseo_intrinsic(context, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE));
    oseo_internal_realm_enter(context, &scope, live[REALM]);
    checked(call(context, MAKE));
    printf("array of the class realm: %d\n",
        prototype(context, get(context, live[RESULT], "list")) == array);
    assert(call(context, REFUSE).status == OSEO_STATUS_THROW);
    assert(!context->has_diagnostic);
    printf("error of the class realm: %d\n",
        prototype(context, live[RESULT]) == error);
    assert(call(context, FAIL).status == OSEO_STATUS_THROW);
    printf("thrown value: %d\n", live[RESULT] == live[REASON]);
    oseo_internal_realm_leave(context, &scope);
}

/* Fail each allocation of one construction in turn. */
static void sweep(OseoContext *context) {
    size_t attempts = 0u, unprepared = 0u;
    checked(call(context, MAKE));
    for (size_t i = 0; i <= attempts; ++i) {
        oseo_context_fail_allocation_at(context, i);
        OseoResult result = call(context, MAKE);
        if (i == 0u) {
            checked(result);
            attempts = context->allocation_attempts;
        } else {
            assert(result.status == OSEO_STATUS_THROW);
            assert(context->has_diagnostic);
            assert(strcmp(context->error_code, "OSEO2001") == 0);
            if (strcmp(context->error_message,
                    "Value record allocation failed.") == 0) ++unprepared;
        }
        oseo_context_clear_language_error(context);
        oseo_context_fail_allocation_at(context, 0u);
        checked(call(context, MAKE));
    }
    printf("cost allocations %zu\n", attempts);
#ifdef REENTRANT
    /* `make` has three fields, which fit in one record. */
    assert(unprepared == 1u);
#else
    assert(unprepared == 0u);
#endif
}

static void limits(OseoContext *context) {
    const size_t depth = context->call_depth;
    const size_t slots = context->active_frame_slots;
    for (size_t at = OSEO_MAX_CALL_DEPTH - 4u; at <= OSEO_MAX_CALL_DEPTH;
         ++at) {
        context->call_depth = at;
        const OseoResult result = call(context, MAKE);
        printf("depth %zu: %s\n", at, result.status == OSEO_STATUS_NORMAL
            ? "made" : context->error_message);
        oseo_context_clear_language_error(context);
    }
    context->call_depth = depth;
    for (size_t free_slots = 0u;; ++free_slots) {
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - free_slots;
        const OseoResult result = call(context, MAKE);
        if (result.status == OSEO_STATUS_NORMAL) {
            printf("cost slots %zu\n", free_slots);
            break;
        }
        assert(strcmp(context->error_message,
            "Maximum active native frame budget exceeded.") == 0);
        oseo_context_clear_language_error(context);
    }
    context->active_frame_slots = slots;
}

static OseoResult probe(OseoContext *context, OseoValue script) {
    static const char *const names[] = {"make", "refuse", "fail", "reason"};
    OseoRootFrame frame = {NULL, live, TOKENS};
    const OseoValue global = context->realm->global_this;
    for (size_t i = 0; i < TOKENS; ++i) live[i] = oseo_undefined();
    oseo_roots_push(context, &frame);
    for (int i = MAKE; i <= REASON; ++i) {
        live[i] = get(context, global, names[i]);
    }
#ifdef REENTRANT
    /* The program reentered the helper while a record was lent. */
    assert(reentrant_calls > 0u && reentrant_peak >= 20u);
    /* The program's last token has been unrooted since its call. */
    reentrant_token = oseo_undefined();
    OseoRootFrame token = {NULL, &reentrant_token, 1u};
    oseo_roots_push(context, &token);
    const size_t calls = reentrant_calls;
#endif
    realms(context);
#ifdef REENTRANT
    /* One record for each class that has fields. */
    assert(reentrant_calls == calls + 3u);
    const OseoResult replayed = reentrant_replay(context);
    assert(replayed.status == OSEO_STATUS_THROW && !context->has_diagnostic);
    assert(prototype(context, replayed.value) == checked(
        oseo_intrinsic(context, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE)));
#endif
    sweep(context);
    limits(context);
#ifdef REENTRANT
    oseo_roots_pop(context, &token);
#endif
    oseo_roots_pop(context, &frame);
    return oseo_event_loop_run(context, script);
}

#define oseo_event_loop_run probe

