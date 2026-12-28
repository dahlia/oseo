#include "runtime_internal.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(condition) do { \
    if (!(condition)) { \
        fprintf(stderr, "resource.c:%d: %s\n", __LINE__, #condition); \
        exit(EXIT_FAILURE); \
    } \
} while (0)

static OseoValue value(OseoResult result) {
    CHECK(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

/* Look up the realm's public property before setting the caller's limits. */
static void observe(
    const char *name, OseoValue operand, size_t depth, size_t used
) {
    OseoContext context;
    oseo_context_init(&context, "resource.c", sizeof("resource.c") - 1u);
    OseoValue roots[3] = {oseo_undefined(), oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, roots, 3u};
    oseo_roots_push(&context, &frame);
    roots[0] = value(oseo_intrinsic(&context, OSEO_INTRINSIC_NUMBER));
    uint16_t units[16];
    size_t length = strlen(name);
    CHECK(length <= sizeof(units) / sizeof(units[0]));
    for (size_t i = 0u; i < length; ++i) units[i] = (uint16_t)name[i];
    roots[1] = value(oseo_string_from_units(&context, units, length));
    roots[2] = value(oseo_object_get(&context, roots[0], roots[1]));

    context.call_depth = depth;
    context.active_frame_slots = used;
    size_t allocation_attempts = context.allocation_attempts;
    OseoActivation *activation = context.activation;
    OseoValue realm = context.realm_record;
    OseoConstructorScope *scope = context.constructor_scope;
    OseoResult result = oseo_call_function(
        &context, roots[2], roots[0], 1u, &operand, oseo_undefined()
    );
    CHECK(context.call_depth == depth);
    CHECK(context.active_frame_slots == used);
    CHECK(context.roots == &frame);
    CHECK(context.activation == activation);
    CHECK(context.realm_record == realm);
    CHECK(context.constructor_scope == scope);
    printf("%s %zu %zu %zu ", name, depth, used,
        context.allocation_attempts - allocation_attempts);
    if (result.status == OSEO_STATUS_NORMAL) {
        CHECK(result.value == oseo_boolean(true));
        CHECK(!context.has_diagnostic);
        puts("true");
    } else {
        CHECK(result.status == OSEO_STATUS_THROW);
        CHECK(result.value == oseo_undefined());
        CHECK(context.has_diagnostic);
        CHECK(context.error_code != NULL && context.error_message != NULL);
        printf("%s: %s\n", context.error_code, context.error_message);
    }
    context.call_depth = 0u;
    context.active_frame_slots = 0u;
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
}

int main(void) {
    const char *names[] = {"isFinite", "isInteger", "isSafeInteger", "isNaN"};
    const double operands[] = {0.5, -0.0, 9007199254740991.0, NAN};
    const size_t depths[] = {0u, OSEO_MAX_CALL_DEPTH - 1u,
        OSEO_MAX_CALL_DEPTH};
    const size_t used[] = {0u, OSEO_MAX_ACTIVE_FRAME_SLOTS - 1u,
        OSEO_MAX_ACTIVE_FRAME_SLOTS};
    for (size_t p = 0u; p < sizeof(names) / sizeof(names[0]); ++p) {
        for (size_t d = 0u; d < sizeof(depths) / sizeof(depths[0]); ++d) {
            for (size_t s = 0u; s < sizeof(used) / sizeof(used[0]); ++s) {
                observe(names[p], oseo_number(operands[p]), depths[d], used[s]);
            }
        }
    }
    return EXIT_SUCCESS;
}
