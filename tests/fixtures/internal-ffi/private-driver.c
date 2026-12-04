#include "runtime_internal.h"
#include "probe.h"
#include <stdio.h>
#include <stdlib.h>

OseoResult oseo_private_entry_probe(OseoContext *, OseoValue, size_t,
    const OseoValue *);
OseoResult oseo_private_entry_compare(OseoContext *, OseoValue, size_t,
    const OseoValue *);

static int mode;
static int observed_args;

static OseoResult buffer(OseoContext *context, int length, unsigned char tag) {
    OseoResult r = oseo_internal_array_buffer_create(context, length,
        length, false);
    if (length && r.status == OSEO_STATUS_NORMAL)
        array_buffer_object(r.value)->data[0] = tag;
    return r;
}

/* The driver holds no root for a buffer after dispatch returns. */
static OseoResult dispatch(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t argc, const OseoValue *args,
    OseoValue new_target) {
    (void)callee; (void)receiver; (void)new_target;
    if (argc != 1 || !is_number(args[0])) abort();
    int index = (int)number_value(args[0]);
    if (index != observed_args++) abort();
    if ((mode == 1 && index == 5) || (mode == 2 && index == 1)) {
        OseoResult marker = {OSEO_STATUS_THROW, oseo_number(123)};
        return marker;
    }
    switch (index) {
        case 0: return normal(oseo_number(mode == 1 ? 3.5 : 7));
        case 1: return buffer(context, mode == 3 ? 0 : 1, 7);
        case 2: return normal(oseo_number(1));
        case 3: return buffer(context, mode == 4 ? 0 : 1, 7);
        default: return normal(oseo_number(42));
    }
}

static void check(bool condition, int line) {
    if (!condition) {
        fprintf(stderr, "private FFI driver failed at %d\n", line);
        exit(1);
    }
}
#define CHECK(cond) check((cond), __LINE__)

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "private", 7);
    context.collect_every_safepoint = true;
    oseo_context_set_function_dispatcher(&context, dispatch);
    OseoValue args[4] = {
        oseo_undefined(), oseo_undefined(), oseo_undefined(), oseo_undefined()
    };
    OseoRootFrame frame = {NULL, args, 4};
    oseo_roots_push(&context, &frame);
    OseoResult r = oseo_environment_create(&context, 0u);
    CHECK(r.status == OSEO_STATUS_NORMAL);
    args[3] = r.value;
    r = oseo_function_create(&context, 0, args[3],
        NULL, 0, 1, OSEO_FUNCTION_ORDINARY, oseo_undefined(),
        oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE);
    CHECK(r.status == OSEO_STATUS_NORMAL);
    args[1] = r.value;
    args[3] = r.value;
    args[0] = oseo_number(0);
    for (mode = 0; mode < 5; ++mode) {
        observed_args = 0;
        r = oseo_private_entry_probe(&context, oseo_undefined(), 2, args);
        CHECK(observed_args == (mode == 2 ? 2 : 6));
        CHECK(result() == 1);
        if (mode == 0) {
            CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value)==42);
        } else {
            CHECK(r.status == OSEO_STATUS_THROW);
            if (mode < 3) CHECK(number_value(r.value) == 123);
        }
    }
    args[0] = oseo_number(1);
    r = oseo_private_entry_probe(&context, oseo_undefined(), 1, args);
    CHECK(r.status == OSEO_STATUS_THROW && result() == 1);

    args[0] = buffer(&context, 1, 1).value;
    args[1] = buffer(&context, 1, 2).value;
    args[2] = oseo_number(1);
    r = oseo_private_entry_compare(&context, oseo_undefined(), 3, args);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) < 0);
    args[0] = buffer(&context, 0, 0).value;
    args[1] = args[0];
    args[2] = oseo_number(0);
    r = oseo_private_entry_compare(&context, oseo_undefined(), 3, args);
    CHECK(r.status == OSEO_STATUS_NORMAL && number_value(r.value) == 0);

    context.call_depth = OSEO_MAX_CALL_DEPTH;
    r = oseo_call_function(&context, args[3], oseo_undefined(),
        0u, NULL, oseo_undefined());
    CHECK(r.status == OSEO_STATUS_THROW && result() == 1);
    CHECK(strcmp(context.error_code, "OSEO2001") == 0);
    args[0] = oseo_number(2);
    r = oseo_private_entry_probe(&context, oseo_undefined(), 2, args);
    CHECK(r.status == OSEO_STATUS_NORMAL && result() == 2);
    CHECK(context.call_depth == OSEO_MAX_CALL_DEPTH);
    context.call_depth = 0;
    context.active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    r = oseo_private_entry_probe(&context, oseo_undefined(), 2, args);
    CHECK(r.status == OSEO_STATUS_THROW && result() == 2);
    CHECK(strcmp(context.error_code, "OSEO2001") == 0);
    CHECK(context.active_frame_slots == OSEO_MAX_ACTIVE_FRAME_SLOTS);
    CHECK(context.call_depth == 0);
    context.active_frame_slots = 0;
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    puts("private FFI ok");
    return 0;
}
