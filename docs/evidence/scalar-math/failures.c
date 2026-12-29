/* Fail each allocation attempt of each hooked call, then call again. */
#include "runtime_internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static OseoValue require_normal(OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) abort();
    return result.value;
}

static void inject(OseoContext *context, const char *name, int hooks,
    const double expected[]) {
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
    for (int hook = 1; hook <= hooks; hook++) {
        const OseoValue args[] = {
            hook == 1 ? roots[3] : oseo_number(2.5),
            hook == 2 ? roots[3] : oseo_number(3)
        };
        for (size_t attempt = 1; ; attempt++) {
            /* This also restarts the count of attempts from zero. */
            oseo_context_fail_allocation_at(context, attempt);
            OseoResult result = oseo_call_function(context, roots[2],
                roots[0], 2u, args, oseo_undefined());
            const bool reached = context->allocation_attempts >= attempt;
            oseo_context_fail_allocation_at(context, 0);
            if (context->roots != &frame) abort();
            if (result.status == OSEO_STATUS_NORMAL) {
                if (context->has_diagnostic ||
                    result.value != oseo_number(expected[hook - 1])) abort();
                /* Every hooked call allocates, so the first one must fail. */
                if (reached || attempt == 1) abort();
                printf("%s %d %zu not reached\n", name, hook, attempt);
                break;
            }
            if (!reached || result.status != OSEO_STATUS_THROW ||
                !context->has_diagnostic ||
                strcmp(context->error_code, "OSEO2001") != 0) abort();
            printf("%s %d %zu %s %s\n", name, hook, attempt,
                context->error_code, context->error_message);
            oseo_context_clear_language_error(context);
            const OseoValue again = require_normal(oseo_call_function(context,
                roots[2], roots[0], 2u, args, oseo_undefined()));
            if (again != oseo_number(expected[hook - 1])) abort();
        }
    }
    oseo_roots_pop(context, &frame);
}

static OseoResult failures(OseoContext *context, OseoValue script) {
    inject(context, "round", 1, (double[]){-1});
    inject(context, "sign", 1, (double[]){-1});
    inject(context, "clz32", 1, (double[]){0});
    inject(context, "imul", 2, (double[]){-3, -2});
    return oseo_event_loop_run(context, script);
}

#define oseo_event_loop_run failures
