#include "runtime_internal.h"
#include "handles.h"
#include <stdio.h>
#include <stdlib.h>

typedef OseoResult Adapter(OseoContext *, const OseoValue *, size_t);
extern Adapter CREATE_ADAPTER, MEASURE_ADAPTER, READ_ADAPTER, OPEN_ADAPTER;
extern OseoResult oseo_private_entry_ffi_handles_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static void check(bool condition, int line) {
    if (!condition) {
        fprintf(stderr, "handle probe failed at %d\n", line);
        exit(1);
    }
}
#define CHECK(condition) check((condition), __LINE__)

static int live(void) { return handles_created() - handles_released(); }

/* One owning call in a fresh context, with one allocation made to fail.
 * Returns the number of attempts, and reports whether the provider ran. */
static size_t attempt(Adapter *adapter, int argument, size_t fail, bool *ran) {
    OseoContext context;
    oseo_context_init(&context, "handles", 7);
    context.collect_every_safepoint = true;
    OseoValue slots[2] = {oseo_number(argument), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2};
    oseo_roots_push(&context, &frame);
    int calls = handle_calls();
    int created = handles_created();
    int released = handles_released();
    oseo_context_fail_allocation_at(&context, fail);
    OseoResult result = adapter(&context, slots, 1);
    size_t attempts = context.allocation_attempts;
    context.fail_allocation_at = 0;
    slots[1] = result.value;
    CHECK(context.roots == &frame);
    *ran = handle_calls() != calls;
    CHECK(handle_calls() == calls + (*ran ? 1 : 0));
    if (fail) {
        /* Whatever the provider handed over is back before the return. */
        CHECK(result.status == OSEO_STATUS_THROW && context.has_diagnostic);
        CHECK(handles_released() - released == handles_created() - created);
        released = handles_released();
        oseo_collect(&context);
        oseo_internal_ffi_handles_drain(&context);
        CHECK(handles_released() == released);
    } else {
        CHECK(result.status == OSEO_STATUS_NORMAL && *ran);
        CHECK(handles_released() == released && live() > 0);
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    CHECK(live() == 0);
    return attempts;
}

static void sweep(
    const char *name, Adapter *adapter, int argument, bool late_failures
) {
    bool ran;
    size_t after = 0;
    size_t count = attempt(adapter, argument, 0, &ran);
    for (size_t i = 1; i <= count; ++i) {
        attempt(adapter, argument, i, &ran);
        if (ran) ++after;
    }
    CHECK((after > 0) == late_failures && after < count);
    printf("%s: %zu of %zu after the provider call\n", name, after, count);
}

static OseoValue create(OseoContext *context, int seed) {
    OseoValue argument = oseo_number(seed);
    OseoResult result = CREATE_ADAPTER(context, &argument, 1);
    CHECK(result.status == OSEO_STATUS_NORMAL);
    CHECK(tag_of(result.value) == OSEO_TAG_HEAP);
    CHECK((int)heap_object(result.value)->kind == 46);
    return result.value;
}

static void collection(void) {
    OseoContext context;
    oseo_context_init(&context, "handles", 7);
    context.collect_every_safepoint = false;
    int released = handles_released();
    OseoValue slots[3] = {
        oseo_undefined(), oseo_undefined(), oseo_undefined()
    };
    OseoRootFrame frame = {NULL, slots, 3};
    oseo_roots_push(&context, &frame);
    slots[0] = create(&context, 11);
    slots[1] = create(&context, 12);
    slots[2] = create(&context, 13);

    /* The collector only queues. */
    slots[1] = oseo_undefined();
    slots[2] = oseo_undefined();
    oseo_collect(&context);
    CHECK(handles_released() == released);
    CHECK(context.native_cleanup_head != NULL);
    oseo_collect(&context);
    CHECK(handles_released() == released);
    oseo_internal_ffi_handles_drain(&context);
    CHECK(handles_released() == released + 2);
    CHECK(context.native_cleanup_head == NULL);
    CHECK(context.native_cleanup_tail == NULL);
    oseo_internal_ffi_handles_drain(&context);
    CHECK(handles_released() == released + 2);

    /* Creation drains what an earlier collection queued. */
    slots[1] = create(&context, 14);
    slots[1] = oseo_undefined();
    oseo_collect(&context);
    CHECK(handles_released() == released + 2);
    slots[1] = create(&context, 15);
    CHECK(handles_released() == released + 3);

    /* So does a close, including one that closes nothing. */
    slots[2] = create(&context, 16);
    slots[2] = oseo_undefined();
    oseo_collect(&context);
    CHECK(oseo_internal_ffi_handle_close(&context, slots[1]));
    CHECK(handles_released() == released + 5);
    slots[2] = create(&context, 17);
    slots[2] = oseo_undefined();
    oseo_collect(&context);
    CHECK(!oseo_internal_ffi_handle_close(&context, slots[1]));
    CHECK(handles_released() == released + 6);

    /* Collection after an explicit close releases nothing more. */
    slots[1] = oseo_undefined();
    oseo_collect(&context);
    CHECK(context.native_cleanup_head == NULL);

    /* Teardown finds one resource in the queue and one still open. */
    slots[2] = create(&context, 18);
    slots[2] = oseo_undefined();
    oseo_collect(&context);
    CHECK(context.native_cleanup_head != NULL && live() == 2);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    CHECK(live() == 0 && handles_released() == released + 8);
}

static OseoContext *hook_context;
static OseoValue hook_handle;
static int hook_runs;

/* The provider contract forbids this reentry. It is the only way to reach a
 * handle while its release function runs. */
static void use_during_release(void) {
    ++hook_runs;
    int calls = handle_calls();
    int released = handles_released();
    OseoResult result = READ_ADAPTER(hook_context, &hook_handle, 1);
    CHECK(result.status == OSEO_STATUS_THROW);
    CHECK(!hook_context->has_diagnostic);
    CHECK(!oseo_internal_ffi_handle_close(hook_context, hook_handle));
    CHECK(handle_calls() == calls && handles_released() == released);
}

static void drain_during_release(void) {
    ++hook_runs;
    oseo_internal_ffi_handles_drain(hook_context);
}

static void release_order(void) {
    OseoContext context;
    oseo_context_init(&context, "handles", 7);
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2};
    oseo_roots_push(&context, &frame);
    hook_context = &context;
    slots[0] = create(&context, 21);
    hook_handle = slots[0];
    handles_on_release(use_during_release);
    CHECK(oseo_internal_ffi_handle_close(&context, slots[0]));
    CHECK(hook_runs == 1 && live() == 0);

    context.collect_every_safepoint = false;
    slots[0] = create(&context, 22);
    slots[1] = create(&context, 23);
    slots[0] = oseo_undefined();
    slots[1] = oseo_undefined();
    oseo_collect(&context);
    CHECK(live() == 2);
    handles_on_release(drain_during_release);
    oseo_internal_ffi_handles_drain(&context);
    CHECK(hook_runs == 2 && live() == 0);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    CHECK(live() == 0);
}

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "handles", 7);
    OseoValue slots[2] = {oseo_number(3), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2};
    oseo_roots_push(&context, &frame);
    OseoResult result = oseo_private_entry_ffi_handles_probe(
        &context, oseo_undefined(), 1, slots);
    CHECK(result.status == OSEO_STATUS_NORMAL);
    CHECK(number_value(result.value) == 45 && live() == 0);

    /* A result outside its range fails after the acquisition. */
    slots[0] = oseo_number(-1);
    int created = handles_created();
    result = MEASURE_ADAPTER(&context, slots, 1);
    slots[1] = result.value;
    CHECK(result.status == OSEO_STATUS_THROW && !context.has_diagnostic);
    CHECK(handles_created() == created + 1 && live() == 0);

    /* One of two resources is missing from a reported success. */
    slots[0] = oseo_number(3);
    created = handles_created();
    result = OPEN_ADAPTER(&context, slots, 1);
    CHECK(result.status == OSEO_STATUS_THROW && context.has_diagnostic);
    CHECK(strstr(context.error_message, "no resource") != NULL);
    CHECK(handles_created() == created + 1 && live() == 0);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    CHECK(live() == 0);

    collection();
    release_order();
    sweep("create", CREATE_ADAPTER, 1, false);
    sweep("measure", MEASURE_ADAPTER, 1, true);
    sweep("open", OPEN_ADAPTER, 0, true);
    return 0;
}
