/* Native driver for the test composer's private realm entries. */
#include "runtime_internal.h"
#include "runtime_private_realm.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef OseoResult (*Entry)(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_realm_enabled(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_realm_disabled(
    OseoContext *, OseoValue, size_t, const OseoValue *);

/* Entry paths, in the order of the fixture's `mode` tests. */
enum {
    THROW_FIRST = 0,
    THROW_TYPE = 3,
    THROW_LAST = 4,
    REJECT_AND_THROW,
    RESOLVE,
    REJECT,
    THROW_INPUT,
    CALL_THEN_THROW,
    SETTLE_TWICE,
    CREATE,
    RESOLVE_INTO,
    REJECT_INTO,
    PASS,
};

/* Functions the driver's dispatcher implements. */
enum {
    BUILTIN = 1,
    READ_REPLACED,
    RECORD_REALM,
    THROW_REASON,
    RECORD_SETTLEMENT,
    READ_THEN,
    THEN,
};

/* Rooted values. Each test may overwrite the slots after KEPT. */
enum {
    REALM_A = 0,
    REALM_B,
    BUILTIN_A,
    BUILTIN_B,
    REASON,
    THEN_FUNCTION,
    SETTLED_VALUE,
    KEPT,
    MODE = KEPT,
    INPUT,
    STATE,
    RESULT,
    SCRATCH,
    SCRATCH_KEY,
    LIVE_COUNT,
};

static OseoValue live[LIVE_COUNT];
static Entry current_entry;
static size_t replaced_reads;
static size_t then_reads;
static size_t settlements;
static OseoValue observed_realm;

/* Indexed by the entry path that throws the error. */
static const OseoIntrinsic prototypes[] = {
    OSEO_INTRINSIC_ERROR_PROTOTYPE, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE,
    OSEO_INTRINSIC_SYNTAX_ERROR_PROTOTYPE, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE,
    OSEO_INTRINSIC_URI_ERROR_PROTOTYPE,
};

static OseoValue require_normal(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments, OseoValue new_target
) {
    (void)new_target;
    OseoResult result = {OSEO_STATUS_NORMAL, oseo_undefined()};
    switch (function_object(callee)->code_id) {
    case BUILTIN:
        return current_entry(context, receiver, argument_count, arguments);
    case READ_REPLACED:
        replaced_reads += 1u;
        return result;
    case RECORD_REALM:
        observed_realm = context->realm_record;
        return result;
    case THROW_REASON:
        oseo_context_clear_language_error(context);
        return (OseoResult){OSEO_STATUS_THROW, live[REASON]};
    case RECORD_SETTLEMENT:
        settlements += 1u;
        live[SETTLED_VALUE] = arguments[0];
        return result;
    case READ_THEN:
        then_reads += 1u;
        result.value = live[THEN_FUNCTION];
        return result;
    case THEN:
        return oseo_call_function(context, arguments[0], oseo_undefined(), 1u,
            &live[REASON], oseo_undefined());
    default:
        return oseo_unknown_function(context, function_object(callee)->code_id);
    }
}

static OseoValue ascii(OseoContext *context, const char *text) {
    return require_normal(oseo_internal_ascii_string(context, text));
}

/* Creates a function of the running realm. */
static OseoValue function(OseoContext *context, size_t code_id) {
    live[SCRATCH] = require_normal(oseo_environment_create(context, 0u));
    return require_normal(oseo_function_create(context, code_id, live[SCRATCH],
        NULL, 0u, 0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(),
        oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

static OseoValue get(OseoContext *context, OseoValue object, const char *name) {
    live[SCRATCH_KEY] = ascii(context, name);
    return require_normal(
        oseo_object_get(context, object, live[SCRATCH_KEY]));
}

static OseoValue prototype_of(OseoContext *context, OseoValue object) {
    return require_normal(oseo_internal_get_prototype(context, object));
}

static OseoValue realm_value(
    OseoContext *context, OseoValue realm, OseoIntrinsic intrinsic
) {
    return require_normal(
        oseo_internal_realm_intrinsic(context, realm, intrinsic));
}

/* Replaces one property with an accessor that counts reads and writes. */
static void replace(
    OseoContext *context, OseoValue object, const char *name
) {
    live[INPUT] = object;
    live[STATE] = function(context, READ_REPLACED);
    live[SCRATCH_KEY] = ascii(context, name);
    require_normal(oseo_object_define_accessor(context, live[INPUT],
        live[SCRATCH_KEY], live[STATE], live[STATE], true, true,
        (OseoPropertyAttributes){false, false, true, true}));
    /* The counter must see an ordinary read for a zero to mean anything. */
    const size_t reads = replaced_reads;
    require_normal(oseo_object_get(context, live[INPUT], live[SCRATCH_KEY]));
    assert(replaced_reads == reads + 1u);
}

static void replace_public_names(OseoContext *context, OseoValue realm) {
    static const char *const globals[] = {
        "Promise", "Error", "RangeError", "SyntaxError", "TypeError",
        "URIError",
    };
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, realm);
    for (size_t i = 0; i < sizeof(globals) / sizeof(*globals); ++i) {
        replace(context, require_normal(
            oseo_internal_realm_global(context, realm)), globals[i]);
    }
    const OseoValue promise =
        realm_value(context, realm, OSEO_INTRINSIC_PROMISE_PROTOTYPE);
    replace(context, promise, "then");
    replace(context, promise, "constructor");
    for (size_t i = 0; i < sizeof(prototypes) / sizeof(*prototypes); ++i) {
        replace(context,
            realm_value(context, realm, prototypes[i]), "message");
    }
    oseo_internal_realm_leave(context, &scope);
}

/* Fails if a call leaves any frame, depth, root, or realm behind. */
static OseoResult call(
    OseoContext *context, OseoValue builtin, int mode, OseoValue input,
    OseoValue state
) {
    live[MODE] = oseo_number(mode);
    live[INPUT] = input;
    live[STATE] = state;
    const size_t depth = context->call_depth;
    const size_t slots = context->active_frame_slots;
    const OseoRootFrame *roots = context->roots;
    const OseoValue realm = context->realm_record;
    OseoResult result = tag_of(builtin) == OSEO_TAG_UNDEFINED
        ? current_entry(context, oseo_undefined(), 3u, &live[MODE])
        : oseo_call_function(context, builtin, oseo_undefined(), 3u,
            &live[MODE], oseo_undefined());
    live[RESULT] = result.value;
    assert(context->call_depth == depth);
    assert(context->active_frame_slots == slots);
    assert(context->roots == roots);
    assert(context->realm_record == realm);
    return result;
}

static OseoValue thrown(OseoContext *context, OseoResult result) {
    assert(result.status == OSEO_STATUS_THROW);
    assert(!context->has_diagnostic);
    assert(result.value == live[RESULT]);
    return result.value;
}

static void expect_failure(
    OseoContext *context, OseoResult result, const char *message
) {
    assert(result.status == OSEO_STATUS_THROW);
    assert(context->has_diagnostic);
    assert(strcmp(context->error_code, "OSEO2001") == 0);
    if (message != NULL) assert(strcmp(context->error_message, message) == 0);
    context->has_diagnostic = false;
}

/* An error object of `realm` with one hidden own data property. */
static void expect_error(
    OseoContext *context, OseoValue error, OseoValue realm, size_t kind,
    const char *message
) {
    assert(is_object(error) && ordinary_object(error)->error_data);
    assert(prototype_of(context, error) ==
        realm_value(context, realm, prototypes[kind]));
    assert(ordinary_object(error)->property_count == 1u);
    OseoValue value, getter, setter;
    OseoPropertyAttributes attributes;
    assert(oseo_internal_own_property_descriptor(context, error,
        ascii(context, "message"), &value, &attributes, &getter, &setter));
    assert(attributes.writable && attributes.configurable);
    assert(!attributes.enumerable && !attributes.accessor);
    assert(is_string(value) && oseo_internal_string_is_ascii(value, message));
}

static void expect_promise(
    OseoContext *context, OseoValue promise, OseoValue realm,
    OseoPromiseState state
) {
    assert(is_promise(promise));
    assert(promise_object(promise)->realm == realm);
    assert(prototype_of(context, promise) ==
        realm_value(context, realm, OSEO_INTRINSIC_PROMISE_PROTOTYPE));
    assert(ordinary_object(promise)->property_count == 0u);
    assert(oseo_promise_state(promise) == state);
}

static OseoValue new_state(OseoContext *context) {
    return live[STATE] =
        require_normal(oseo_object_create(context, oseo_null()));
}

/* Runs every path of one built-in while `caller` is the running realm. */
static void check_realm(
    OseoContext *context, OseoValue caller, OseoValue builtin,
    OseoValue realm, OseoValue other
) {
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, caller);
    replaced_reads = 0u;
    for (int mode = THROW_FIRST; mode <= THROW_LAST; ++mode) {
        OseoValue error = thrown(context, call(context, builtin, mode,
            ascii(context, "a message"), oseo_undefined()));
        expect_error(context, error, realm, (size_t)mode, "a message");
        assert(prototype_of(context, error) !=
            realm_value(context, other, prototypes[mode]));
    }

    /* One call rejects a promise and throws the same error. */
    OseoValue state = new_state(context);
    live[INPUT] = ascii(context, "rejected");
    OseoValue error = thrown(context,
        call(context, builtin, REJECT_AND_THROW, live[INPUT], state));
    expect_error(context, error, realm, THROW_TYPE, "rejected");
    assert(get(context, live[STATE], "caught") == live[RESULT]);
    OseoValue promise = get(context, live[STATE], "promise");
    expect_promise(context, promise, realm, OSEO_PROMISE_REJECTED);
    assert(require_normal(oseo_promise_result(context, promise)) ==
        live[RESULT]);

    /* A pending promise, then primitive and plain object settlements. */
    promise = require_normal(call(context, builtin, CREATE, oseo_undefined(),
        oseo_undefined()));
    expect_promise(context, promise, realm, OSEO_PROMISE_PENDING);
    const OseoValue values[] = {oseo_number(7), live[REASON]};
    for (size_t i = 0; i < 2u; ++i) {
        promise = require_normal(call(
            context, builtin, RESOLVE, values[i], oseo_undefined()));
        expect_promise(context, promise, realm, OSEO_PROMISE_FULFILLED);
        assert(promise_object(promise)->result == values[i]);
        promise = require_normal(call(
            context, builtin, REJECT, values[i], oseo_undefined()));
        expect_promise(context, promise, realm, OSEO_PROMISE_REJECTED);
        assert(promise_object(promise)->result == values[i]);
        /* The entry's own `throw` preserves the value too. */
        assert(thrown(context, call(context, builtin, THROW_INPUT, values[i],
            oseo_undefined())) == values[i]);
    }
    promise = require_normal(call(context, builtin, SETTLE_TWICE,
        oseo_number(1), oseo_number(2)));
    expect_promise(context, promise, realm, OSEO_PROMISE_FULFILLED);
    assert(promise_object(promise)->result == oseo_number(1));

    /* A callback of the other realm does not change the entry's realm. */
    OseoRealmScope inner;
    oseo_internal_realm_enter(context, &inner, other);
    live[RESULT] = function(context, RECORD_REALM);
    oseo_internal_realm_leave(context, &inner);
    observed_realm = realm;
    error = thrown(context, call(context, builtin, CALL_THEN_THROW,
        live[RESULT], oseo_undefined()));
    assert(observed_realm == other);
    expect_error(context, error, realm, THROW_TYPE, "after the call");

    /* A throwing callback reaches the caller unchanged. */
    live[RESULT] = function(context, THROW_REASON);
    assert(thrown(context, call(context, builtin, CALL_THEN_THROW,
        live[RESULT], oseo_undefined())) == live[REASON]);

    /* No replaced global, `then`, `constructor`, or `message` was used. */
    assert(replaced_reads == 0u);
    oseo_internal_realm_leave(context, &scope);
}

static void define_then_getter(OseoContext *context, size_t code_id) {
    live[RESULT] = require_normal(oseo_object_create(context, oseo_null()));
    live[STATE] = function(context, code_id);
    live[SCRATCH_KEY] = ascii(context, "then");
    require_normal(oseo_object_define_accessor(context, live[RESULT],
        live[SCRATCH_KEY], live[STATE], oseo_undefined(), true, false,
        (OseoPropertyAttributes){false, false, true, true}));
}

/* An object value has its own `then` read once, as the language requires. */
static void check_thenables(OseoContext *context, OseoValue builtin) {
    then_reads = 0u;
    replaced_reads = 0u;
    live[THEN_FUNCTION] = function(context, THEN);
    define_then_getter(context, READ_THEN);
    OseoValue promise = require_normal(call(context, builtin, RESOLVE,
        live[RESULT], oseo_undefined()));
    assert(then_reads == 1u);
    assert(oseo_promise_state(promise) == OSEO_PROMISE_PENDING);
    require_normal(oseo_jobs_drain(context));
    assert(then_reads == 1u);
    assert(oseo_promise_state(live[RESULT]) == OSEO_PROMISE_FULFILLED);
    assert(promise_object(live[RESULT])->result == live[REASON]);

    define_then_getter(context, THROW_REASON);
    promise = require_normal(call(context, builtin, RESOLVE, live[RESULT],
        oseo_undefined()));
    assert(oseo_promise_state(promise) == OSEO_PROMISE_REJECTED);
    assert(promise_object(promise)->result == live[REASON]);

    /* A promise used as the value is the one case that reads the
     * replaceable prototype method. The replacement returns undefined, so
     * the outer promise is fulfilled with the inner one. */
    assert(replaced_reads == 0u);
    live[RESULT] = require_normal(call(context, builtin, CREATE,
        oseo_undefined(), oseo_undefined()));
    promise = require_normal(call(context, builtin, RESOLVE, live[RESULT],
        oseo_undefined()));
    assert(replaced_reads == 1u);
    assert(promise_object(promise)->result == live[INPUT]);

    /* A self-resolution rejects with the running realm's TypeError. */
    promise = require_normal(call(context, builtin, CREATE, oseo_undefined(),
        oseo_undefined()));
    require_normal(call(context, builtin, RESOLVE_INTO, promise, promise));
    assert(oseo_promise_state(live[INPUT]) == OSEO_PROMISE_REJECTED);
    assert(prototype_of(context, promise_object(live[INPUT])->result) ==
        realm_value(context, function_object(builtin)->realm,
            OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE));
}

/* Settling a returned promise runs its reactions with the same value. */
static void check_reactions(OseoContext *context, OseoValue builtin) {
    for (int mode = RESOLVE_INTO; mode <= REJECT_INTO; ++mode) {
        settlements = 0u;
        live[SETTLED_VALUE] = oseo_undefined();
        live[INPUT] = require_normal(call(context, builtin, CREATE,
            oseo_undefined(), oseo_undefined()));
        live[RESULT] = function(context, RECORD_SETTLEMENT);
        OseoValue on_fulfilled =
            mode == RESOLVE_INTO ? live[RESULT] : oseo_undefined();
        OseoValue on_rejected =
            mode == REJECT_INTO ? live[RESULT] : oseo_undefined();
        for (size_t i = 0; i < 2u; ++i) {
            require_normal(oseo_promise_then(
                context, live[INPUT], on_fulfilled, on_rejected));
        }
        require_normal(call(context, builtin, mode, live[INPUT],
            live[REASON]));
        assert(settlements == 0u);
        require_normal(oseo_jobs_drain(context));
        assert(settlements == 2u && live[SETTLED_VALUE] == live[REASON]);
    }
}

/* Misuse by an entry is a host diagnostic with no language error. */
static void check_misuse(OseoContext *context, OseoValue builtin) {
    const OseoValue values[] = {
        oseo_undefined(), oseo_null(), oseo_number(1), oseo_boolean(true),
        live[REASON],
    };
    for (size_t i = 0; i < sizeof(values) / sizeof(*values); ++i) {
        for (int mode = THROW_FIRST; mode <= THROW_LAST; ++mode) {
            expect_failure(context,
                call(context, builtin, mode, values[i], oseo_undefined()),
                "Private error message must be a String.");
        }
        expect_failure(context, call(context, builtin, RESOLVE_INTO,
            values[i], oseo_undefined()),
            "resolvePromise target must be a promise.");
        expect_failure(context, call(context, builtin, REJECT_INTO,
            values[i], oseo_undefined()),
            "rejectPromise target must be a promise.");
    }
    /* The entry's own `catch` does not see the diagnostic. */
    OseoValue state = new_state(context);
    expect_failure(context,
        call(context, builtin, REJECT_AND_THROW, oseo_number(1), state),
        "Private error message must be a String.");
    assert(get(context, live[STATE], "caught") == oseo_undefined());
    assert(oseo_promise_state(get(context, live[STATE], "promise")) ==
        OSEO_PROMISE_PENDING);
}

static OseoResult direct_call(OseoContext *context, int mode) {
    OseoValue state = mode == REJECT_AND_THROW
        ? new_state(context) : oseo_undefined();
    live[INPUT] = ascii(context, "at the limit");
    return call(context, oseo_undefined(), mode, live[INPUT], state);
}

static bool is_frame_failure(OseoContext *context, OseoResult result) {
    return result.status == OSEO_STATUS_THROW && context->has_diagnostic;
}

/* The C control and the entry at the active frame and call-depth limits.
 * Returns the free slots the entry needs. */
static size_t check_limits(OseoContext *context) {
    const char *frame_message = "Maximum active native frame budget exceeded.";
    /* The helpers need no free slot and no call depth, as in C. */
    context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    context->call_depth = OSEO_MAX_CALL_DEPTH;
    live[INPUT] = ascii(context, "at the limit");
    OseoResult control = oseo_internal_throw_error(
        context, OSEO_ERROR_TYPE, "at the limit");
    assert(control.status == OSEO_STATUS_THROW && !context->has_diagnostic);
    OseoResult result =
        oseo_private_realm_throw_type_error(context, live[INPUT]);
    live[RESULT] = result.value;
    expect_error(context, thrown(context, result), context->realm_record,
        THROW_TYPE, "at the limit");
    live[RESULT] =
        require_normal(oseo_private_realm_create_promise(context));
    require_normal(oseo_private_realm_resolve_promise(
        context, live[RESULT], live[REASON]));
    assert(oseo_promise_state(live[RESULT]) == OSEO_PROMISE_FULFILLED);
    live[RESULT] =
        require_normal(oseo_private_realm_create_promise(context));
    require_normal(oseo_private_realm_reject_promise(
        context, live[RESULT], live[REASON]));
    assert(oseo_promise_state(live[RESULT]) == OSEO_PROMISE_REJECTED);
    context->active_frame_slots = 0u;
    context->call_depth = 0u;

    /* Find the free slots that a path without any helper needs. */
    size_t needed = 0u;
    while (true) {
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - needed;
        result = direct_call(context, PASS);
        if (!is_frame_failure(context, result)) break;
        expect_failure(context, result, frame_message);
        needed += 1u;
        assert(needed <= OSEO_MAX_ACTIVE_FRAME_SLOTS);
    }
    assert(needed > 0u);
    /* Every helper path has the same boundary. */
    for (int mode = THROW_FIRST; mode <= CREATE; ++mode) {
        if (mode == CALL_THEN_THROW) continue;
        context->active_frame_slots =
            OSEO_MAX_ACTIVE_FRAME_SLOTS - needed + 1u;
        expect_failure(context, direct_call(context, mode), frame_message);
        if (mode == REJECT_AND_THROW) {
            assert(get(context, live[STATE], "promise") == oseo_undefined());
        }
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - needed;
        /* A private entry and its helpers create no virtual activation. */
        context->call_depth = OSEO_MAX_CALL_DEPTH;
        result = direct_call(context, mode);
        if (mode <= REJECT_AND_THROW || mode == THROW_INPUT) {
            (void)thrown(context, result);
        } else {
            assert(is_promise(require_normal(result)));
        }
        context->call_depth = 0u;
    }
    context->active_frame_slots = 0u;

    /* A callback at the depth limit fails before the entry's own throw. */
    live[RESULT] = function(context, RECORD_REALM);
    context->call_depth = OSEO_MAX_CALL_DEPTH;
    expect_failure(context, call(context, oseo_undefined(), CALL_THEN_THROW,
        live[RESULT], oseo_undefined()), "Maximum call depth exceeded.");
    context->call_depth = OSEO_MAX_CALL_DEPTH - 1u;
    (void)thrown(context, call(context, oseo_undefined(), CALL_THEN_THROW,
        live[INPUT], oseo_undefined()));
    context->call_depth = 0u;
    return needed;
}

/* Fails each allocation of one call in turn, from a realm with no
 * intrinsics when `cold`, then repeats the call in the same context. */
static size_t check_allocation(int mode, bool cold, bool force) {
    for (size_t attempt = 1u;; ++attempt) {
        OseoContext context;
        oseo_context_init(&context, "realm.c", 7u);
        oseo_context_set_function_dispatcher(&context, dispatch);
        context.collect_every_safepoint = force;
        for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
        OseoRootFrame frame = {NULL, live, LIVE_COUNT};
        oseo_roots_push(&context, &frame);
        live[REASON] =
            require_normal(oseo_object_create(&context, oseo_null()));
        if (!cold) (void)direct_call(&context, REJECT_AND_THROW);
        OseoValue state = new_state(&context);
        live[INPUT] = mode == RESOLVE
            ? live[REASON] : ascii(&context, "a failed allocation");
        oseo_context_fail_allocation_at(&context, attempt);
        OseoResult result =
            call(&context, oseo_undefined(), mode, live[INPUT], state);
        const bool failed = context.allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(&context, 0u);
        if (failed) {
            expect_failure(&context, result, NULL);
            if (mode == REJECT_AND_THROW) {
                /* The failure is neither caught nor used as a reason. */
                live[RESULT] = get(&context, live[STATE], "promise");
                assert(live[RESULT] == oseo_undefined() ||
                    oseo_promise_state(live[RESULT]) == OSEO_PROMISE_PENDING ||
                    get(&context, live[STATE], "caught") != oseo_undefined());
            }
            state = new_state(&context);
            result = call(&context, oseo_undefined(), mode,
                mode == RESOLVE ? live[REASON] :
                    ascii(&context, "a failed allocation"), live[STATE]);
        }
        if (mode == RESOLVE) {
            expect_promise(&context, require_normal(result), oseo_undefined(),
                OSEO_PROMISE_FULFILLED);
        } else {
            expect_error(&context, thrown(&context, result), oseo_undefined(),
                THROW_TYPE, "a failed allocation");
            if (mode == REJECT_AND_THROW) {
                const OseoValue promise =
                    get(&context, live[STATE], "promise");
                expect_promise(&context, promise, oseo_undefined(),
                    OSEO_PROMISE_REJECTED);
                assert(require_normal(oseo_promise_result(&context, promise)) ==
                    live[RESULT]);
            }
        }
        oseo_roots_pop(&context, &frame);
        oseo_context_destroy(&context);
        if (!failed) return attempt - 1u;
    }
}

static void check_entry(Entry entry, bool force) {
    current_entry = entry;
    OseoContext context;
    oseo_context_init(&context, "realm.c", 7u);
    oseo_context_set_function_dispatcher(&context, dispatch);
    context.collect_every_safepoint = force;
    context.observe_specialization = true;
    for (size_t i = 0; i < LIVE_COUNT; ++i) live[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, live, LIVE_COUNT};
    oseo_roots_push(&context, &frame);
    /* The initial realm's record is undefined. */
    live[REALM_A] = context.realm_record;
    require_normal(oseo_internal_realm_global(&context, live[REALM_A]));
    live[REALM_B] = require_normal(oseo_internal_realm_create(&context));
    live[REASON] = require_normal(oseo_object_create(&context, oseo_null()));
    for (size_t i = REALM_A; i <= REALM_B; ++i) {
        OseoRealmScope scope;
        oseo_internal_realm_enter(&context, &scope, live[i]);
        live[BUILTIN_A + i] = function(&context, BUILTIN);
        oseo_internal_realm_leave(&context, &scope);
    }
    check_reactions(&context, live[BUILTIN_A]);
    check_reactions(&context, live[BUILTIN_B]);
    replace_public_names(&context, live[REALM_A]);
    replace_public_names(&context, live[REALM_B]);

    const size_t collections = context.collections;
    for (size_t caller = REALM_A; caller <= REALM_B; ++caller) {
        check_realm(&context, live[caller], live[BUILTIN_A], live[REALM_A],
            live[REALM_B]);
        check_realm(&context, live[caller], live[BUILTIN_B], live[REALM_B],
            live[REALM_A]);
    }
    assert((context.collections > collections) == force);
    for (size_t i = BUILTIN_A; i <= BUILTIN_B; ++i) {
        check_thenables(&context, live[i]);
        check_misuse(&context, live[i]);
    }
    const size_t needed = check_limits(&context);
    if (!force) printf("the entry needs %zu free slots\n", needed);

    /* An uncaught error renders like one that `throw` raised. */
    if (force && entry == oseo_private_entry_ffi_realm_enabled) {
        OseoResult result = call(&context, live[BUILTIN_B], THROW_TYPE,
            ascii(&context, "uncaught"), oseo_undefined());
        oseo_context_print_thrown(&context, thrown(&context, result));
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
}

int main(void) {
    const Entry entries[] = {
        oseo_private_entry_ffi_realm_enabled,
        oseo_private_entry_ffi_realm_disabled,
    };
    for (size_t i = 0; i < 2u; ++i) {
        check_entry(entries[i], false);
        check_entry(entries[i], true);
    }
    current_entry = entries[0];
    const int modes[] = {THROW_TYPE, REJECT_AND_THROW, RESOLVE};
    for (size_t i = 0; i < 6u; ++i) {
        const int mode = modes[i / 2u];
        const bool force = i % 2u != 0u;
        const size_t cold = check_allocation(mode, true, force);
        const size_t warm = check_allocation(mode, false, force);
        assert(warm > 0u && cold > warm);
        printf("path %d: %zu cold and %zu warm allocations%s\n", mode, cold,
            warm, force ? ", collecting" : "");
    }
    puts("private realm services ok");
    return 0;
}
