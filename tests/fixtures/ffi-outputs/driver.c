#include "runtime_internal.h"
#include "outputs.h"
#include <stdio.h>
#include <stdlib.h>

extern OseoResult oseo_private_entry_ffi_outputs_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);
extern OseoResult OUTPUT_ADAPTER(OseoContext *, const OseoValue *, size_t);

static void check(bool condition, int line) {
    if (!condition) {
        fprintf(stderr, "output probe failed at %d\n", line);
        exit(1);
    }
}
#define CHECK(condition) check((condition), __LINE__)

/* The direct adapter allocates only after write_probe returns. Sweep a
 * fresh context each time so even lazily created intrinsics are covered. */
static size_t attempt(size_t fail, int mode) {
    OseoContext context;
    oseo_context_init(&context, "outputs", 7);
    context.collect_every_safepoint = true;
    context.observe_specialization = true;
    OseoResult buffer = oseo_internal_array_buffer_create(
        &context, 8.0, 0.0, false);
    CHECK(buffer.status == OSEO_STATUS_NORMAL);
    OseoValue args[] = {buffer.value, oseo_number(3), oseo_number(mode)};
    OseoRootFrame frame = {NULL, args, 3};
    oseo_roots_push(&context, &frame);
    int before = output_calls();
    size_t collections = context.collections;
    oseo_context_fail_allocation_at(&context, fail);
    OseoResult r = OUTPUT_ADAPTER(&context, args, 3);
    size_t attempts = context.allocation_attempts;
    CHECK(output_calls() == before + 1 && context.roots == &frame);
    if (mode != 0 || fail) {
        CHECK(r.status == OSEO_STATUS_THROW && context.has_diagnostic);
        CHECK(r.value == oseo_undefined());
        if (mode != 0) {
            CHECK(attempts == 0);
            CHECK(strstr(context.error_message, "output length") != NULL);
        } else {
            CHECK(attempts >= fail);
            CHECK(array_buffer_object(args[0])->data[2] == 10);
        }
    } else {
        CHECK(r.status == OSEO_STATUS_NORMAL && is_array(r.value));
        CHECK(ordinary_object(r.value)->array_length == 3);
        CHECK(attempts > 2);
        CHECK(context.collections > collections + 2);
    }
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return attempts;
}

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "outputs", 7);
    OseoResult buffer = oseo_internal_array_buffer_create(
        &context, 8.0, 0.0, false);
    CHECK(buffer.status == OSEO_STATUS_NORMAL);
    OseoValue args[] = {oseo_number(6), buffer.value};
    OseoRootFrame frame = {NULL, args, 2};
    oseo_roots_push(&context, &frame);
    OseoResult r = oseo_private_entry_ffi_outputs_probe(
        &context, oseo_undefined(), 2, args);
    CHECK(r.status == OSEO_STATUS_NORMAL && is_number(r.value));
    CHECK(number_value(r.value) == 0.75 && output_calls() == 1);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);

    attempt(0, 3);
    attempt(0, 4);
    size_t count = attempt(0, 0);
    for (size_t i = 1; i <= count; ++i) attempt(i, 0);
    printf("swept %zu allocations\n", count);
    return 0;
}
