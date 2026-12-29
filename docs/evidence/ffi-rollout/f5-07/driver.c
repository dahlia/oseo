/* Runs after the compiled script has installed its operand. Each row calls
 * one site once; observe.c counts the same calls in the same order. */
#include "runtime_internal.h"
#include <malloc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

OseoResult probe_convert(OseoContext *, OseoValue, OseoPrivateLease *);
OseoResult probe_digits(OseoContext *, OseoValue, OseoPrivateLease *);

static OseoValue normal_value(OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) abort();
    return result.value;
}

/* Zero under a sanitizer, which replaces the allocator. */
static size_t heap_bytes(void) {
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
    return (size_t)(unsigned)mallinfo().uordblks;
#pragma GCC diagnostic pop
}

static void rows(OseoContext *context, const char *name,
    OseoResult (*site)(OseoContext *, OseoValue, OseoPrivateLease *),
    double expected) {
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    OseoPrivateLease lease = {0};
    oseo_roots_push(context, &frame);
    slots[1] = normal_value(oseo_internal_ascii_string(context, "operand"));
    slots[0] = normal_value(oseo_object_get(
        context, context->realm->global_this, slots[1]));
    normal_value(oseo_internal_ffi_lease_acquire(context, &lease, 8u, 10u));
    const size_t saved_depth = context->call_depth;
    const size_t saved_slots = context->active_frame_slots;
    const size_t depths[] = {0, 254, 255, 256};
    const size_t active[] = {0, 65535, 65536};
    for (int object = 0; object < 2; ++object) {
        for (size_t d = 0; d < 4u; ++d) {
            for (size_t s = 0; s < 3u; ++s) {
                context->call_depth = depths[d];
                context->active_frame_slots = active[s];
                OseoActivation *activation = context->activation;
                OseoRootFrame *roots = context->roots;
                OseoValue realm = context->realm_record;
                size_t attempts = context->allocation_attempts;
                size_t heap = heap_bytes();
                OseoResult r = site(
                    context, object ? slots[0] : oseo_number(12), &lease);
                heap = heap_bytes() - heap;
                attempts = context->allocation_attempts - attempts;
                if (context->call_depth != depths[d] ||
                    context->active_frame_slots != active[s] ||
                    context->activation != activation ||
                    context->roots != roots ||
                    context->realm_record != realm ||
                    context->ffi_lease != &lease || lease.hook ||
                    lease.access != OSEO_LEASE_IDLE) abort();
                printf("%s %s %zu %zu ", name, object ? "object" : "number",
                    depths[d], active[s]);
                if (r.status == OSEO_STATUS_NORMAL) {
                    if (r.value != oseo_number(expected) ||
                        (site == probe_digits &&
                            (lease.written != 2u ||
                                memcmp(lease.data, "12", 2u) != 0))) abort();
                    printf("%g", expected);
                } else {
                    if (!context->has_diagnostic) abort();
                    printf("%s:%s", context->error_code,
                        context->error_message);
                }
                printf("\t%zu\t%zu\n", attempts, heap);
                context->call_depth = saved_depth;
                context->active_frame_slots = saved_slots;
                oseo_context_clear_language_error(context);
            }
        }
    }
    oseo_private_lease_release(&lease);
    oseo_roots_pop(context, &frame);
}

/* The fewest free slots at which each site completes for a Number. */
static void smallest(OseoContext *context, const char *name,
    OseoResult (*site)(OseoContext *, OseoValue, OseoPrivateLease *)) {
    OseoPrivateLease lease = {0};
    normal_value(oseo_internal_ffi_lease_acquire(context, &lease, 8u, 10u));
    size_t saved = context->active_frame_slots;
    for (size_t free_slots = 0u;; ++free_slots) {
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - free_slots;
        OseoResult r = site(context, oseo_number(12), &lease);
        oseo_context_clear_language_error(context);
        if (r.status == OSEO_STATUS_NORMAL) {
            printf("%s slots %zu\n", name, free_slots);
            break;
        }
    }
    context->active_frame_slots = saved;
    oseo_private_lease_release(&lease);
}

static OseoResult limits(OseoContext *context, OseoValue script) {
    rows(context, "convert", probe_convert, 25);
    rows(context, "digits", probe_digits, 2);
    if (getenv("PROBE_SITES") == NULL) {
        smallest(context, "convert", probe_convert);
        smallest(context, "digits", probe_digits);
    }
    return oseo_event_loop_run(context, script);
}

#define oseo_event_loop_run limits
