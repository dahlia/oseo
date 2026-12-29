/* One hook with and without a lent record around it. observe.c counts the
 * calls of the two sites in the order that main() makes them. */
#include "runtime_internal.h"
#include <stdio.h>
#include <stdlib.h>

OSEO_FFI_RECORD(fields);
OSEO_FFI_HOOK_SITE(visit);

/* The operations of visit.ts, as in tests/fixtures/ffi-record/driver.c. */
enum { IGNORE = 1, VALUE = 6, CALL = 8, ANSWER = 9 };

__attribute__((noinline))
OseoHookResult probe_bare(
    OseoContext *context, const OseoValue *slots, double op, double index
) {
    (void)slots;
    const OseoValue values[] = {
        oseo_number(op), oseo_undefined(), oseo_number(index)};
    return oseo_ffi_site_visit(context, values, 3u, NULL);
}

__attribute__((noinline))
OseoResult probe_answer(OseoContext *context, const OseoPrivateRecord *record,
    size_t index, OseoValue value) {
    (void)context;
    (void)record;
    (void)index;
    (void)value;
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

__attribute__((noinline))
OseoHookResult probe_lent(
    OseoContext *context, const OseoValue *slots, double op, double index
) {
    OseoPrivateRecord record = {0};
    OseoHookResult result;
    OseoValue token;
    if (!oseo_internal_ffi_record_lend(context, &record,
            &oseo_ffi_record_fields, slots, 3u, probe_answer, &token,
            &result)) return result;
    const OseoValue values[] = {oseo_number(op), token, oseo_number(index)};
    result = oseo_ffi_site_visit(context, values, 3u, NULL);
    oseo_internal_ffi_record_reclaim(&record);
    return result;
}

static OseoValue checked(OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) abort();
    return result.value;
}

static OseoResult dispatch(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t count, const OseoValue *arguments,
    OseoValue new_target) {
    (void)context;
    (void)callee;
    (void)count;
    (void)arguments;
    (void)new_target;
    return (OseoResult){OSEO_STATUS_NORMAL, receiver};
}

int main(void) {
    static OseoContext context;
    OseoValue slots[4];
    OseoRootFrame frame = {NULL, slots, 4u};
    oseo_context_init(&context, "probe", 5u);
    oseo_context_set_function_dispatcher(&context, dispatch);
    for (size_t i = 0; i < 4u; ++i) slots[i] = oseo_undefined();
    oseo_roots_push(&context, &frame);
    slots[0] = checked(oseo_internal_ascii_string(&context, "field"));
    slots[1] = checked(oseo_object_create(&context, oseo_null()));
    slots[3] = checked(oseo_environment_create(&context, 0u));
    slots[2] = checked(oseo_function_create(&context, 1u, slots[3], NULL, 0u,
        0u, OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE));
    const struct { const char *name; double op, index; } rows[] = {
        {"ignore", IGNORE, 0}, {"value", VALUE, 1},
        {"call", CALL, 2}, {"answer", ANSWER, 0},
    };
    /* The first call also creates strings that later ones share. */
    for (int i = 0; i < 2; ++i) {
        if (probe_bare(&context, slots, IGNORE, 0).status != OSEO_HOOK_NORMAL)
            abort();
        puts(i == 0 ? "bare, first call" : "bare");
    }
    for (size_t i = 0; i < 4u; ++i) {
        if (probe_lent(&context, slots, rows[i].op, rows[i].index).status !=
            OSEO_HOOK_NORMAL) abort();
        puts(rows[i].name);
    }
    printf("%zu\n", 8u * (size_t)OSEO_CALLABLE_FRAME_COST(
        OSEO_CALLABLE_FRAME_BASE_SLOTS + 5u));
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return 0;
}
