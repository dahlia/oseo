/* Run after the compiled script has installed its valueOf operand. */
#include "runtime_internal.h"
#include <stdio.h>
#include <stdlib.h>

static OseoValue require_normal(OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) abort();
    return result.value;
}

static void compare(OseoContext *context, const char *name,
    int binary, const double expected[]) {
    OseoValue roots[4] = {oseo_undefined(), oseo_undefined(),
        oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, roots, 4u};
    oseo_roots_push(context, &frame);
    roots[0] = require_normal(oseo_intrinsic(context, OSEO_INTRINSIC_MATH));
    roots[1] = require_normal(oseo_internal_ascii_string(context, name));
    roots[2] = require_normal(oseo_object_get(context, roots[0], roots[1]));
    roots[1] = require_normal(oseo_internal_ascii_string(context, "operand"));
    roots[3] = require_normal(oseo_object_get(context,
        context->realm->global_this, roots[1]));
    if (!oseo_value_is_object(roots[3])) abort();

    const size_t saved_depth = context->call_depth;
    const size_t saved_slots = context->active_frame_slots;
    const size_t depths[] = {0, 254, 255, 256};
    const size_t slots[] = {0, 65535, 65536};
    for (size_t i = 0; i < 4; i++) {
        for (size_t j = 0; j < 3; j++) {
            for (int hook = 0; hook < (binary ? 3 : 2); hook++) {
                const OseoValue args[] = {
                    hook == 1 ? roots[3] : oseo_number(2.5),
                    hook == 2 ? roots[3] : oseo_number(3)
                };
                context->call_depth = depths[i];
                context->active_frame_slots = slots[j];
                OseoActivation *activation = context->activation;
                OseoConstructorScope *scope = context->constructor_scope;
                OseoValue realm = context->realm_record;
                size_t allocations = context->allocation_attempts;
                size_t collections = context->collections;
                OseoResult result = oseo_call_function(context, roots[2],
                    roots[0], 2u, args, oseo_undefined());
                if (context->call_depth != depths[i] ||
                    context->active_frame_slots != slots[j] ||
                    context->roots != &frame ||
                    context->activation != activation ||
                    context->constructor_scope != scope ||
                    context->realm_record != realm) abort();
                printf("%s %zu %zu %d %zu %zu ", name, depths[i], slots[j],
                    hook, context->allocation_attempts - allocations,
                    context->collections - collections);
                if (result.status == OSEO_STATUS_NORMAL) {
                    if (context->has_diagnostic ||
                        result.value != oseo_number(expected[hook])) {
                        abort();
                    }
                    printf("%g\n", expected[hook]);
                } else {
                    if (result.status != OSEO_STATUS_THROW ||
                        result.value != oseo_undefined() ||
                        !context->has_diagnostic) abort();
                    printf("%s %s\n", context->error_code,
                        context->error_message);
                }
                context->call_depth = saved_depth;
                context->active_frame_slots = saved_slots;
                oseo_context_clear_language_error(context);
            }
        }
    }
    oseo_roots_pop(context, &frame);
}

static OseoResult limits(OseoContext *context, OseoValue script) {
    compare(context, "round", 0, (double[]){3, -1});
    compare(context, "sign", 0, (double[]){1, -1});
    compare(context, "clz32", 0, (double[]){30, 0});
    compare(context, "imul", 1, (double[]){6, -3, -2});
    return oseo_event_loop_run(context, script);
}

#define oseo_event_loop_run limits
