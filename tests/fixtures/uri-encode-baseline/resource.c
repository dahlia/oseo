/* Zig's optimized mode defines NDEBUG, but these checks are the test. */
#ifdef NDEBUG
#undef NDEBUG
#endif

#include "runtime_internal.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

_Static_assert(OSEO_MAX_CALL_DEPTH == 256u, "public call-depth ceiling");
_Static_assert(OSEO_MAX_ACTIVE_FRAME_SLOTS == 65536u, "frame-slot ceiling");

typedef struct {
    size_t depth;
    size_t slots;
    OseoRootFrame *roots;
    OseoActivation *activation;
    OseoValue realm;
    OseoConstructorScope *constructor_scope;
} CallerState;

static CallerState caller_state(const OseoContext *context) {
    return (CallerState){
        context->call_depth, context->active_frame_slots, context->roots,
        context->activation, context->realm_record, context->constructor_scope
    };
}

static void assert_restored(
    const OseoContext *context, const CallerState *before
) {
    assert(context->call_depth == before->depth);
    assert(context->active_frame_slots == before->slots);
    assert(context->roots == before->roots);
    assert(context->activation == before->activation);
    assert(context->realm_record == before->realm);
    assert(context->constructor_scope == before->constructor_scope);
}

static const char *const depth_error = "Maximum call depth exceeded.";
static const char *const slots_error =
    "Maximum active native frame budget exceeded.";
static const char *const malformed_error =
    "URI encoding received an unpaired surrogate.";

static void assert_diagnostic(
    const OseoContext *context, OseoResult result, const char *message,
    const char *source, size_t line, size_t column
) {
    assert(result.status == OSEO_STATUS_THROW);
    assert(result.value == oseo_undefined());
    assert(context->has_diagnostic);
    assert(context->error_code != NULL && context->error_message != NULL);
    assert(strcmp(context->error_code, "OSEO2001") == 0);
    assert(strcmp(context->error_message, message) == 0);
    assert(context->source_id_length == strlen(source));
    assert(memcmp(context->source_id, source, context->source_id_length) == 0);
    assert(context->line == line);
    assert(context->column == column);
}

static void assert_string(
    const OseoContext *context, OseoResult result, const char *expected
) {
    assert(result.status == OSEO_STATUS_NORMAL);
    assert(!context->has_diagnostic);
    assert(oseo_internal_string_is_ascii(result.value, expected));
}

static void primitive_case(
    OseoIntrinsic intrinsic, size_t depth, size_t used,
    const uint16_t *units, size_t length, const char *expected
) {
    OseoContext context;
    oseo_context_init(&context, "resource.c", sizeof("resource.c") - 1u);
    OseoValue values[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, values, 2u};
    oseo_roots_push(&context, &frame);
    OseoResult result = oseo_intrinsic(&context, intrinsic);
    assert(result.status == OSEO_STATUS_NORMAL);
    values[0] = result.value;
    result = oseo_string_from_units(&context, units, length);
    assert(result.status == OSEO_STATUS_NORMAL);
    values[1] = result.value;

    oseo_context_location(&context, 1u, 1u);
    const CallerState real = caller_state(&context);
    context.call_depth = depth;
    context.active_frame_slots = used;
    const CallerState before = caller_state(&context);
    result = oseo_call_function(
        &context, values[0], oseo_undefined(), 1u, &values[1], oseo_undefined()
    );
    assert_restored(&context, &before);
    context.call_depth = real.depth;
    context.active_frame_slots = real.slots;

    if (depth == OSEO_MAX_CALL_DEPTH) {
        assert_diagnostic(&context, result, depth_error, "resource.c", 1u, 1u);
    } else if (expected == NULL) {
        assert(result.status == OSEO_STATUS_THROW);
        assert(!context.has_diagnostic);
        assert(context.error_code != NULL && context.error_message != NULL);
        assert(strcmp(context.error_code, "OSEO2001") == 0);
        assert(strcmp(context.error_message, malformed_error) == 0);
        assert(is_object(result.value));
        assert(heap_object(result.value)->kind == OSEO_HEAP_OBJECT);
        const OseoValue prototype =
            context.realm->intrinsics[OSEO_INTRINSIC_URI_ERROR_PROTOTYPE];
        assert(is_object(prototype));
        assert(ordinary_object(result.value)->prototype == prototype);
        values[1] = result.value;
        const OseoResult key = oseo_internal_ascii_string(&context, "message");
        assert(key.status == OSEO_STATUS_NORMAL);
        values[0] = key.value;
        result = oseo_object_get(&context, values[1], values[0]);
        assert_string(&context, result, malformed_error);
    } else {
        assert_string(&context, result, expected);
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
}

static void primitive_cases(void) {
    const OseoIntrinsic encoders[] = {
        OSEO_INTRINSIC_ENCODE_URI, OSEO_INTRINSIC_ENCODE_URI_COMPONENT
    };
    const uint16_t smoke[] = {0x00e9u, ' ', '/'};
    const uint16_t valid[] = {'/', 'a'};
    const uint16_t malformed[] = {'/', 0xd800u};

    for (size_t index = 0u; index < 2u; ++index) {
        const OseoIntrinsic encoder = encoders[index];
        const char *smoke_expected =
            index == 0u ? "%C3%A9%20/" : "%C3%A9%20%2F";
        primitive_case(encoder, 0u, 0u, smoke, 3u, smoke_expected);
        primitive_case(encoder, 0u, 65536u, smoke, 3u, smoke_expected);
        const char *expected = index == 0u ? "/a" : "%2Fa";
        for (size_t depth = 254u; depth <= 256u; ++depth) {
            for (size_t used = 65535u; used <= 65536u; ++used) {
                primitive_case(encoder, depth, used, valid, 2u, expected);
                primitive_case(encoder, depth, used, malformed, 2u, NULL);
            }
        }
    }
    puts("primitive smoke and combined limits passed");
}

typedef enum {
    SUCCESS,
    SLOT_FAILURE,
    NESTED_DEPTH_FAILURE,
    OUTER_DEPTH_FAILURE
} HookOutcome;

typedef struct {
    const char *label;
    size_t depth;
    int room_delta;
    HookOutcome outcome;
} HookCase;

/* A zero depth selects the compiled caller's real incoming depth. */
static const HookCase hook_cases[] = {
    {"roomy", 0u, 0, SUCCESS},
    {"ordinary H-1", 0u, -1, SLOT_FAILURE},
    {"ordinary H", 0u, 0, SUCCESS},
    {"ordinary H+1", 0u, 1, SUCCESS},
    {"253/H", 253u, 0, SUCCESS},
    {"254/H", 254u, 0, NESTED_DEPTH_FAILURE},
    {"255/H-1", 255u, -1, OUTER_DEPTH_FAILURE},
    {"256/H-1", 256u, -1, OUTER_DEPTH_FAILURE}
};

static const HookCase *trial;
static size_t hook_charge;
static size_t charge_attempts;
static size_t outer_calls;
static bool inside_outer_call;

/* The conversion hook is the only generated callable inside encodeURI. */
static OseoResult observe_frame_enter(OseoContext *context, size_t slots) {
    if (inside_outer_call) {
        ++charge_attempts;
        if (trial == &hook_cases[0]) hook_charge = slots;
        assert(slots == hook_charge);
    }
    return oseo_frame_enter(context, slots);
}

/* Match the realm's materialized function without allocating or moving
 * the source position that the generated call site set. */
static OseoResult observe_call(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argc, const OseoValue *argv, OseoValue new_target
) {
    if (callee != context->realm->intrinsics[OSEO_INTRINSIC_ENCODE_URI] ||
        !is_function(callee)) {
        return oseo_call_function(
            context, callee, receiver, argc, argv, new_target
        );
    }
    assert(!inside_outer_call);
    ++outer_calls;
    assert(context->activation != NULL && context->constructor_scope != NULL);
    const CallerState real = caller_state(context);
    if (trial != &hook_cases[0]) {
        const size_t room = (size_t)((int)hook_charge + trial->room_delta);
        if (trial->depth != 0u) context->call_depth = trial->depth;
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - room;
    }
    const CallerState before = caller_state(context);
    inside_outer_call = true;
    const OseoResult result =
        oseo_call_function(context, callee, receiver, argc, argv, new_target);
    inside_outer_call = false;
    assert_restored(context, &before);
    context->call_depth = real.depth;
    context->active_frame_slots = real.slots;

    const size_t attempts = trial->outcome == OUTER_DEPTH_FAILURE ? 0u : 1u;
    assert(charge_attempts == attempts);
    switch (trial->outcome) {
        case SUCCESS:
            assert_string(context, result, "%2520%252F");
            break;
        case SLOT_FAILURE:
            assert_diagnostic(
                context, result, slots_error, "hook.js", 11u, 18u
            );
            break;
        case NESTED_DEPTH_FAILURE:
            assert_diagnostic(context, result, depth_error, "hook.js", 6u, 23u);
            break;
        case OUTER_DEPTH_FAILURE:
            assert_diagnostic(
                context, result, depth_error, "hook.js", 11u, 18u
            );
            break;
    }
    return result;
}

static int hook_main(int argc, char **argv);

int main(int argc, char **argv) {
    primitive_cases();
    for (size_t index = 0u;
         index < sizeof(hook_cases) / sizeof(hook_cases[0]); ++index) {
        trial = &hook_cases[index];
        outer_calls = 0u;
        charge_attempts = 0u;
        puts(trial->label);
        fflush(stdout);
        const int status = hook_main(argc, argv);
        assert(outer_calls == 1u);
        assert(status == (trial->outcome == SUCCESS ? 0 : 1));
        if (index == 0u) {
            assert(hook_charge > 0u);
            assert(hook_charge < OSEO_MAX_ACTIVE_FRAME_SLOTS);
            printf("hook charge %zu\n", hook_charge);
        }
    }
    return 0;
}

/* Only the generated code below sees these aliases. */
#define oseo_call_function observe_call
#define oseo_frame_enter observe_frame_enter
#define main hook_main
