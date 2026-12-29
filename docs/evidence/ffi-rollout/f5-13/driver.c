/* Runs after the compiled script has installed its classes. Each row
 * initializes one new object, and observe.c counts the same calls in the same
 * order. The two sites differ only in the class that they are given. */
#include "runtime_internal.h"
#include <malloc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef OseoResult Site(OseoContext *, OseoValue, OseoValue);

__attribute__((noinline))
OseoResult probe_bare(OseoContext *context, OseoValue type, OseoValue object) {
    OseoResult result = oseo_initialize_instance_elements(
        context, type, object);
    __asm__ volatile("");
    return result;
}

__attribute__((noinline))
OseoResult probe_set(OseoContext *context, OseoValue type, OseoValue object) {
    OseoResult result = oseo_initialize_instance_elements(
        context, type, object);
    __asm__ volatile("# set");
    return result;
}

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

static OseoValue get(OseoContext *context, OseoValue object, const char *key) {
    OseoValue slots[2] = {object, oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    slots[1] = normal_value(oseo_internal_ascii_string(context, key));
    OseoValue value = normal_value(
        oseo_object_get(context, slots[0], slots[1]));
    oseo_roots_pop(context, &frame);
    return value;
}

/* An omitted field and a field of `undefined` read the same. */
static void check_fields(
    OseoContext *context, OseoValue type, OseoValue object, bool set
) {
    if (function_object(type)->element_count != 3u) abort();
    for (size_t i = 0u; i < 3u; ++i) {
        const OseoValue key = function_object(type)->elements[i].key;
        const bool secret = is_private_name(key);
        if (secret != (i == 1u)) abort();
        if (!secret && normal_value(oseo_object_has_own(
                context, object, key)) != oseo_boolean(true)) abort();
        const OseoValue value = normal_value(secret
            ? oseo_private_get(context, object, key)
            : oseo_object_get(context, object, key));
        if (value != (set ? oseo_number((double)i + 1.0)
                : oseo_undefined())) abort();
    }
}

static void rows(OseoContext *context, const char *name, Site *site,
    bool set) {
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    slots[0] = get(context, context->realm->global_this, name);
    const size_t saved_depth = context->call_depth;
    const size_t saved_slots = context->active_frame_slots;
    const size_t depths[] = {0, 254, 255, 256};
    const size_t active[] = {0, 65535, 65536};
    for (size_t d = 0; d < 4u; ++d) {
        for (size_t s = 0; s < 3u; ++s) {
            slots[1] = normal_value(
                oseo_object_create(context, oseo_null()));
            context->call_depth = depths[d];
            context->active_frame_slots = active[s];
            OseoActivation *activation = context->activation;
            OseoRootFrame *roots = context->roots;
            OseoValue realm = context->realm_record;
            size_t attempts = context->allocation_attempts;
            size_t heap = heap_bytes();
            OseoResult r = site(context, slots[0], slots[1]);
            heap = heap_bytes() - heap;
            attempts = context->allocation_attempts - attempts;
            if (context->call_depth != depths[d] ||
                context->active_frame_slots != active[s] ||
                context->activation != activation ||
                context->roots != roots || context->ffi_record != NULL ||
                context->realm_record != realm) abort();
            context->call_depth = saved_depth;
            context->active_frame_slots = saved_slots;
            printf("%s %zu %zu ", name, depths[d], active[s]);
            if (r.status == OSEO_STATUS_NORMAL) {
                if (r.value != slots[1]) abort();
                check_fields(context, slots[0], slots[1], set);
                printf("done");
            } else {
                if (!context->has_diagnostic) abort();
                printf("%s:%s", context->error_code, context->error_message);
                oseo_context_clear_language_error(context);
            }
            printf("\t%zu\t%zu\n", attempts, heap);
        }
    }
    oseo_roots_pop(context, &frame);
}

/* The fewest free slots at which each site completes. */
static void smallest(OseoContext *context, const char *name, Site *site) {
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(context, &frame);
    slots[0] = get(context, context->realm->global_this, name);
    size_t saved = context->active_frame_slots;
    for (size_t free_slots = 0u;; ++free_slots) {
        slots[1] = normal_value(oseo_object_create(context, oseo_null()));
        context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - free_slots;
        OseoResult r = site(context, slots[0], slots[1]);
        context->active_frame_slots = saved;
        oseo_context_clear_language_error(context);
        if (r.status == OSEO_STATUS_NORMAL) {
            printf("%s slots %zu\n", name, free_slots);
            break;
        }
    }
    oseo_roots_pop(context, &frame);
}

static OseoResult limits(OseoContext *context, OseoValue script) {
    rows(context, "bare", probe_bare, false);
    rows(context, "set", probe_set, true);
    if (getenv("PROBE_SITES") == NULL) {
        smallest(context, "bare", probe_bare);
        smallest(context, "set", probe_set);
        /* A record of seven slots, and an adapter with one value. */
        printf("%zu\n", 8u * (size_t)(OSEO_CALLABLE_FRAME_COST(
            OSEO_CALLABLE_FRAME_BASE_SLOTS + 9u) + OSEO_CALLABLE_FRAME_COST(
            OSEO_CALLABLE_FRAME_BASE_SLOTS + 1u)));
    }
    return oseo_event_loop_run(context, script);
}

#define oseo_event_loop_run limits

