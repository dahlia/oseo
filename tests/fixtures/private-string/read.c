/* Native driver for the test composer's private string entries. */
#include "runtime_private_string.h"

/* Keep the same checks in optimized native builds. */
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

typedef OseoResult (*Entry)(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_read_enabled(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_read_disabled(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static void expect_unit(OseoResult result, uint16_t unit) {
    assert(result.status == OSEO_STATUS_NORMAL);
    assert(oseo_value_is_smi(result.value));
    assert(oseo_value_unbox_smi(result.value) == unit);
}

static void expect_failure(
    OseoContext *context, OseoResult result, const char *message
) {
    assert(result.status == OSEO_STATUS_THROW);
    assert(context->has_diagnostic);
    assert(strcmp(context->error_code, "OSEO2001") == 0);
    assert(strcmp(context->error_message, message) == 0);
    context->has_diagnostic = false;
}

static OseoValue string(
    OseoContext *context, const uint16_t *units, size_t length
) {
    OseoResult value = oseo_string_from_units(context, units, length);
    assert(value.status == OSEO_STATUS_NORMAL);
    return value.value;
}

static void replace_methods(OseoContext *context, OseoValue *roots) {
    OseoResult prototype = oseo_intrinsic(
        context, OSEO_INTRINSIC_STRING_PROTOTYPE);
    assert(prototype.status == OSEO_STATUS_NORMAL);
    roots[0] = prototype.value;
    const uint16_t names[][11] = {
        {'c', 'h', 'a', 'r', 'C', 'o', 'd', 'e', 'A', 't'},
        {'c', 'o', 'd', 'e', 'P', 'o', 'i', 'n', 't', 'A', 't'},
    };
    const size_t lengths[] = {10u, 11u};
    for (size_t i = 0; i < 2u; ++i) {
        roots[1] = string(context, names[i], lengths[i]);
        OseoResult result = oseo_object_define(
            context, roots[0], roots[1], oseo_undefined(),
            (OseoPropertyAttributes){true, false, true, false});
        assert(result.status == OSEO_STATUS_NORMAL);
    }
}

static void check_entry(Entry entry, bool force_collection) {
    const uint16_t units[] = {0xd800, 0x61, 0xd83d, 0xde00, 0xffff, 0xdc00};
    OseoContext context;
    oseo_context_init(&context, "read.c", 6u);
    context.collect_every_safepoint = force_collection;
    OseoValue slots[2] = {oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, slots, 2u};
    oseo_roots_push(&context, &frame);
    replace_methods(&context, slots);
    slots[0] = string(&context, units, 6u);

    for (size_t i = 0; i < 6u; ++i) {
        slots[1] = oseo_number((double)i);
        expect_unit(entry(&context, oseo_undefined(), 2u, slots), units[i]);
    }
    slots[1] = oseo_number(-0.0);
    expect_unit(entry(&context, oseo_undefined(), 2u, slots), units[0]);
    /* The bits of the double 2.0, without oseo_number's SMI folding. */
    slots[1] = UINT64_C(0x4000000000000000);
    assert(!oseo_value_is_smi(slots[1]));
    expect_unit(entry(&context, oseo_undefined(), 2u, slots), units[2]);

    size_t attempts = context.allocation_attempts;
    size_t collections = context.collections;
    expect_unit(
        oseo_private_string_code_unit(&context, slots[0], slots[1]), units[2]);
    assert(context.allocation_attempts == attempts);
    assert(context.collections == collections);

    const uint16_t reversed_ends[] = {0xdc00, 0x61, 0xd800};
    slots[0] = string(&context, reversed_ends, 3u);
    slots[1] = oseo_number(0);
    expect_unit(entry(&context, oseo_undefined(), 2u, slots), 0xdc00);
    slots[1] = oseo_number(2);
    expect_unit(entry(&context, oseo_undefined(), 2u, slots), 0xd800);
    slots[0] = string(&context, units, 6u);

    const OseoValue bad_indices[] = {
        oseo_boolean(false), oseo_number(0.5), oseo_number(NAN),
        oseo_number(INFINITY),
    };
    for (size_t i = 0; i < sizeof(bad_indices) / sizeof(*bad_indices); ++i) {
        slots[1] = bad_indices[i];
        expect_failure(&context, entry(&context, oseo_undefined(), 2u, slots),
            "codeUnitAt index must be an integral Number.");
    }
    const double out_of_range[] = {-1.0, 6.0, 0x1p64};
    for (size_t i = 0; i < sizeof(out_of_range) / sizeof(*out_of_range); ++i) {
        slots[1] = oseo_number(out_of_range[i]);
        expect_failure(&context, entry(&context, oseo_undefined(), 2u, slots),
            "codeUnitAt index is outside the String.");
    }
    slots[1] = oseo_number(0);
    slots[0] = string(&context, NULL, 0u);
    expect_failure(&context, entry(&context, oseo_undefined(), 2u, slots),
        "codeUnitAt index is outside the String.");
    slots[0] = oseo_number(42);
    expect_failure(&context, entry(&context, oseo_undefined(), 2u, slots),
        "codeUnitAt input must be a String.");

    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
}

int main(void) {
    check_entry(oseo_private_entry_read_enabled, false);
    check_entry(oseo_private_entry_read_enabled, true);
    check_entry(oseo_private_entry_read_disabled, false);
    check_entry(oseo_private_entry_read_disabled, true);
    puts("private string reads ok");
    return 0;
}
