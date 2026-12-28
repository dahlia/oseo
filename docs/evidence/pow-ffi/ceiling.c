/* Check reachability at the ceiling separately from the paired probe. */
#include "runtime_internal.h"
#include <stdio.h>
#include <stdlib.h>

static OseoValue checked(OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) abort();
    return result.value;
}

int main(void) {
    const char *names[] = {
        "abs", "acos", "acosh", "asin", "asinh", "atan", "atanh", "atan2",
        "cbrt", "ceil", "clz32", "cos", "cosh", "exp", "expm1", "f16round",
        "floor", "fround", "hypot", "imul", "log", "log1p", "log10", "log2",
        "max", "min", "pow", "random", "round", "sign", "sin", "sinh",
        "sqrt", "tan", "tanh", "trunc", "sumPrecise"
    };
    OseoContext context;
    oseo_context_init(&context, "ceiling.c", 9u);
    OseoValue roots[4] = {oseo_undefined(), oseo_undefined(),
        oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, roots, 4u};
    oseo_roots_push(&context, &frame);
    roots[0] = checked(oseo_intrinsic(&context, OSEO_INTRINSIC_MATH));
    roots[1] = checked(oseo_array_create(&context, 0u));
    checked(oseo_array_append(&context, roots[1], oseo_number(0.75)));
    const size_t count = sizeof(names) / sizeof(names[0]);
    for (size_t i = 0; i < count; i++) {
        roots[2] = checked(oseo_internal_ascii_string(&context, names[i]));
        roots[3] = checked(oseo_object_get(&context, roots[0], roots[2]));
        const bool sum = strcmp(names[i], "sumPrecise") == 0;
        const OseoValue args[] = {
            sum ? roots[1] : oseo_number(0.75), oseo_number(3)
        };
        context.active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
        const OseoResult result = oseo_call_function(&context, roots[3],
            roots[0], sum ? 1u : 2u, args, oseo_undefined());
        if (context.active_frame_slots != OSEO_MAX_ACTIVE_FRAME_SLOTS ||
            context.call_depth != 0u || context.roots != &frame) abort();
        context.active_frame_slots = 0u;
        if (result.status != OSEO_STATUS_NORMAL || context.has_diagnostic ||
            !is_number(result.value)) {
            fprintf(stderr, "failed %s\n", names[i]);
            return EXIT_FAILURE;
        }
        puts(names[i]);
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return EXIT_SUCCESS;
}
