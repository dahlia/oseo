#include "runtime_internal.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define CHECK(condition) do { \
    if (!(condition)) { \
        fprintf(stderr, "resource.c:%d: %s\n", __LINE__, #condition); \
        exit(EXIT_FAILURE); \
    } \
} while (0)

typedef struct {
    size_t depth;
    size_t used;
    OseoRootFrame *roots;
    OseoActivation *activation;
    OseoValue realm_record;
    OseoConstructorScope *constructor_scope;
} CallerState;

static CallerState caller_state(const OseoContext *context) {
    return (CallerState){context->call_depth, context->active_frame_slots,
        context->roots, context->activation, context->realm_record,
        context->constructor_scope};
}

static void report(OseoContext *context, CallerState before,
    OseoResult result) {
    CHECK(context->call_depth == before.depth);
    CHECK(context->active_frame_slots == before.used);
    CHECK(context->roots == before.roots);
    CHECK(context->activation == before.activation);
    CHECK(context->realm_record == before.realm_record);
    CHECK(context->constructor_scope == before.constructor_scope);
    if (result.status == OSEO_STATUS_NORMAL) {
        CHECK(!context->has_diagnostic);
        CHECK(is_number(result.value));
        CHECK(result.value == oseo_number(0.0) ||
            isnan(number_value(result.value)));
        puts(result.value == oseo_number(0.0) ? "normal +0" : "normal NaN");
    } else {
        CHECK(result.status == OSEO_STATUS_THROW);
        CHECK(result.value == oseo_undefined());
        CHECK(context->has_diagnostic);
        CHECK(context->error_code != NULL && context->error_message != NULL);
        printf("throw undefined %s: %s\n", context->error_code,
            context->error_message);
    }
}

static OseoValue value(OseoResult result) {
    CHECK(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

enum { MATH, ATAN2, Y, X, KEY, TEMP, ROOT_COUNT };
enum { Y_HOOK = 200, X_HOOK };

static void public_function(OseoContext *context, OseoValue *roots) {
    const uint16_t name[] = {'a', 't', 'a', 'n', '2'};
    roots[MATH] = value(oseo_intrinsic(context, OSEO_INTRINSIC_MATH));
    roots[KEY] = value(oseo_string_from_units(context, name, 5u));
    roots[ATAN2] = value(oseo_object_get(context, roots[MATH], roots[KEY]));
}

static bool forced_gc;
static OseoValue *native_roots;

static OseoResult native_hook(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t count, const OseoValue *arguments,
    OseoValue new_target) {
    (void)count;
    (void)arguments;
    (void)new_target;
    size_t code;
    value(oseo_function_code_id(context, callee, &code));
    if (code == X_HOOK) {
        CHECK(receiver == native_roots[X]);
        fputs("x ", stdout);
        return normal(oseo_number(1.0));
    }
    CHECK(code == Y_HOOK && receiver == native_roots[Y]);
    fputs("y ", stdout);
    oseo_collect(context);
    value(oseo_object_create(context, oseo_null()));
    const OseoValue args[] = {oseo_number(0.0), oseo_number(1.0)};
    OseoResult nested = oseo_call_function(context, native_roots[ATAN2],
        native_roots[MATH], 2u, args, oseo_undefined());
    if (nested.status == OSEO_STATUS_NORMAL) {
        CHECK(nested.value == oseo_number(0.0));
        fputs("nested +0 ", stdout);
    }
    return nested;
}

static void make_operand(OseoContext *context, OseoValue *roots,
    size_t slot, size_t code) {
    const uint16_t key[] = {'v', 'a', 'l', 'u', 'e', 'O', 'f'};
    roots[slot] = value(oseo_object_create(context, oseo_null()));
    roots[KEY] = value(oseo_string_from_units(context, key, 7u));
    roots[TEMP] = value(oseo_environment_create(context, 0u));
    roots[TEMP] = value(oseo_function_create(context, code, roots[TEMP],
        key, 7u, 0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE));
    value(oseo_object_set(context, roots[slot], roots[KEY], roots[TEMP], true));
}

typedef enum { PRIMITIVE, NATIVE, MISSING, ONE, EXCESS, NULL_VECTOR } Trial;

static void native_trial(Trial trial, size_t depth, size_t used) {
    OseoContext context;
    oseo_context_init(&context, "resource.c", sizeof("resource.c") - 1u);
    CHECK(context.collect_every_safepoint == forced_gc);
    OseoValue roots[ROOT_COUNT];
    for (size_t i = 0u; i < ROOT_COUNT; ++i) roots[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, roots, ROOT_COUNT};
    oseo_roots_push(&context, &frame);
    public_function(&context, roots);
    if (trial == NATIVE || trial == EXCESS) {
        make_operand(&context, roots, Y, Y_HOOK);
        make_operand(&context, roots, X, X_HOOK);
        native_roots = roots;
        oseo_context_set_function_dispatcher(&context, native_hook);
    }
    const OseoValue args[] = {
        trial == NATIVE ? roots[Y] : oseo_number(0.0),
        trial == NATIVE ? roots[X] : oseo_number(1.0), roots[Y],
    };
    const char *labels[] = {"primitive", "native", "missing", "one", "excess",
        "null vector"};
    printf("%s %zu %zu ", labels[trial], depth, used);
    context.call_depth = depth;
    context.active_frame_slots = used;
    CallerState before = caller_state(&context);
    OseoResult result;
    if (trial == NULL_VECTOR) {
        /* The public call path expects a valid argv when argc is positive. */
        size_t code;
        value(oseo_function_code_id(&context, roots[ATAN2], &code));
        result = oseo_internal_math_builtin_dispatch(&context, code,
            roots[ATAN2], roots[MATH], 2u, NULL, oseo_undefined());
    } else {
        const size_t counts[] = {2u, 2u, 0u, 1u, 3u};
        result = oseo_call_function(&context, roots[ATAN2], roots[MATH],
            counts[trial], trial == MISSING ? NULL : args, oseo_undefined());
    }
    report(&context, before, result);
    context.active_frame_slots = 0u;
    context.call_depth = 0u;
    native_roots = NULL;
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
}

static size_t compiled_free;

/* The generated main calls this after the script has installed the hook. */
static OseoResult observe_compiled(OseoContext *context,
    OseoValue script_value) {
    const uint16_t key[] = {'a', 't', 'a', 'n', '2', 'O', 'p', 'e', 'r', 'a',
        'n', 'd'};
    CHECK(context->collect_every_safepoint == forced_gc);
    OseoValue roots[ROOT_COUNT];
    for (size_t i = 0u; i < ROOT_COUNT; ++i) roots[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, roots, ROOT_COUNT};
    oseo_roots_push(context, &frame);
    public_function(context, roots);
    roots[KEY] = value(oseo_string_from_units(context, key, 12u));
    roots[Y] = value(oseo_object_get(context, context->realm->global_this,
        roots[KEY]));
    CHECK(oseo_value_is_object(roots[Y]));
    const OseoValue args[] = {roots[Y], oseo_number(1.0)};
    const size_t saved = context->active_frame_slots;
    context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - compiled_free;
    CallerState before = caller_state(context);
    OseoResult result = oseo_call_function(context, roots[ATAN2], roots[MATH],
        2u, args, oseo_undefined());
    report(context, before, result);
    context->active_frame_slots = saved;
    oseo_context_clear_language_error(context);
    oseo_roots_pop(context, &frame);
    return oseo_event_loop_run(context, script_value);
}

int compiled_hook_main(int argc, char **argv);

int main(int argc, char **argv) {
    CHECK(argc == 2);
    forced_gc = strcmp(argv[1], "forced") == 0;
    CHECK(forced_gc || strcmp(argv[1], "ordinary") == 0);
    puts(forced_gc ? "forced" : "ordinary");

    const size_t hook_charge = COMPILED_HOOK_COST;
    CHECK(hook_charge > 1u);
    CHECK(hook_charge < OSEO_MAX_ACTIVE_FRAME_SLOTS);

    const size_t depth = OSEO_MAX_CALL_DEPTH;
    const size_t slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    const size_t primitive_depths[] = {0u, depth - 1u, depth};
    const size_t primitive_used[] = {0u, slots - 1u, slots};
    const size_t native_depths[] = {0u, depth - 2u, depth - 1u};
    for (size_t i = 0u; i < 3u; ++i) {
        for (size_t j = 0u; j < 3u; ++j) {
            native_trial(PRIMITIVE, primitive_depths[i], primitive_used[j]);
            native_trial(NATIVE, native_depths[i], primitive_used[j]);
        }
    }
    native_trial(MISSING, 0u, 0u);
    native_trial(ONE, 0u, 0u);
    native_trial(EXCESS, 0u, 0u);
    native_trial(NULL_VECTOR, 0u, slots);

    for (compiled_free = hook_charge - 1u; compiled_free <= hook_charge + 1u;
        ++compiled_free) {
        printf("compiled free %zu hook %zu\n", compiled_free, hook_charge);
        fflush(stdout);
        CHECK(compiled_hook_main(1, argv) == 0);
    }
    return EXIT_SUCCESS;
}

/* Redirect the emitted main's post-script call into the fixture. */
#define main compiled_hook_main
#define oseo_event_loop_run observe_compiled
