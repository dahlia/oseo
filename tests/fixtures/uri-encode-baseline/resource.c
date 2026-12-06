/*
 * Calls the realm's encodeURI and encodeURIComponent at an empty and a full
 * active native frame budget. A primitive operand runs no user code, so
 * the C functions charge no callable frame and both calls succeed.
 */
#include "runtime_internal.h"
#include <stdio.h>

static int call_at_limits(
    OseoContext *context,
    OseoIntrinsic intrinsic,
    const char *label,
    OseoValue *slots
) {
    OseoResult result = oseo_intrinsic(context, intrinsic);
    if (result.status != OSEO_STATUS_NORMAL) return 1;
    slots[0] = result.value;
    /* "é /" in UTF-16. */
    const uint16_t operand[] = {0x00e9u, 0x0020u, 0x002fu};
    result = oseo_string_from_units(context, operand, 3u);
    if (result.status != OSEO_STATUS_NORMAL) return 2;
    slots[1] = result.value;
    for (int limit = 0; limit <= 1; ++limit) {
        size_t start = limit ? OSEO_MAX_ACTIVE_FRAME_SLOTS : 0u;
        context->active_frame_slots = start;
        result = oseo_call_function(
            context, slots[0], oseo_undefined(), 1u, &slots[1],
            oseo_undefined()
        );
        printf("%s %zu ", label, start);
        if (result.status == OSEO_STATUS_NORMAL) {
            const OseoString *string = string_object(result.value);
            for (size_t index = 0u; index < string->length; ++index) {
                putchar((int)string->units[index]);
            }
            putchar('\n');
        } else {
            if (result.status != OSEO_STATUS_THROW ||
                context->error_code == NULL) return 3;
            printf("%s\n", context->error_code);
        }
        if (context->call_depth != 0u ||
            context->active_frame_slots != start) return 4;
    }
    context->active_frame_slots = 0u;
    return 0;
}

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "resource.c", 10);
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(&context, &frame);
    int status = call_at_limits(
        &context, OSEO_INTRINSIC_ENCODE_URI, "encodeURI", slots
    );
    if (status == 0) {
        status = call_at_limits(
            &context,
            OSEO_INTRINSIC_ENCODE_URI_COMPONENT,
            "encodeURIComponent",
            slots
        );
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return status;
}
