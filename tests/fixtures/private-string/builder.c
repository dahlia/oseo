/* Native driver for generated private String builder entries. */
#include "runtime_internal.h"

#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <stdio.h>

typedef OseoResult (*Entry)(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_builder_small(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_builder_outlined(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_builder_overflow(
    OseoContext *, OseoValue, size_t, const OseoValue *);

/* Unrooted identity for the append error that leaves the wrapper directly. */
static OseoValue overflow_error;

static OseoValue require_normal(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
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

static OseoValue ascii(OseoContext *context, const char *text) {
    return require_normal(oseo_internal_ascii_string(context, text));
}

static void expect_range_error(
    OseoContext *context, OseoValue error, OseoValue prototype
) {
    assert(!context->has_diagnostic);
    assert(require_normal(oseo_internal_get_prototype(context, error)) ==
        prototype);
    OseoValue key = ascii(context, "message");
    OseoValue message = require_normal(oseo_object_get(context, error, key));
    assert(is_string(message));
    assert(oseo_internal_string_is_ascii(message, "Invalid string length."));
}

/* The test's copy of the generated entry uses this at its append call sites. */
static OseoResult overflow_append(
    OseoContext *context, OseoPrivateStringBuilder *builder, OseoValue unit
) {
    if (builder->state == OSEO_PRIVATE_STRING_OPEN &&
        builder->base.length == 1u) {
        /* Keep a real allocation for the generated exit to release. */
        builder->base.length = OSEO_MAX_STRING_LENGTH;
    }
    size_t attempts = context->allocation_attempts;
    size_t collections = context->collections;
    bool already_failed = builder->state == OSEO_PRIVATE_STRING_FAILED;
    OseoResult result = oseo_private_string_append_unit(context, builder, unit);
    if (result.status == OSEO_STATUS_THROW && !context->has_diagnostic) {
        overflow_error = result.value;
    }
    if (already_failed) {
        assert(result.status == OSEO_STATUS_THROW);
        assert(context->allocation_attempts == attempts);
        assert(context->collections == collections);
    }
    return result;
}

static void check_growth(OseoContext *context) {
    OseoPrivateStringBuilder builder = {0};
    oseo_context_fail_allocation_at(context, 0u);
    size_t initial_attempts = context->allocation_attempts;
    size_t initial_collections = context->collections;
    const char *bad_unit =
        "appendUnit requires an integral Number in 0..65535.";
    OseoValue bad_units[] = {
        oseo_boolean(true), oseo_number(-1), oseo_number(0.5),
        oseo_number(65536), oseo_number(NAN), oseo_number(INFINITY),
    };
    for (size_t i = 0; i < sizeof(bad_units) / sizeof(*bad_units); ++i) {
        expect_failure(context, oseo_private_string_append_unit(
            context, &builder, bad_units[i]), bad_unit);
        assert(builder.state == OSEO_PRIVATE_STRING_OPEN);
    }
    assert(context->allocation_attempts == initial_attempts);

    oseo_context_fail_allocation_at(context, 1u);
    expect_failure(context,
        oseo_private_string_append_unit(context, &builder, oseo_number(0)),
        "String allocation failed.");
    assert(builder.state == OSEO_PRIVATE_STRING_FAILED);
    assert(builder.base.units == NULL);
    assert(context->allocation_attempts == 1u);
    oseo_private_string_release(&builder);

    builder = (OseoPrivateStringBuilder){0};
    oseo_context_fail_allocation_at(context, 2u);
    require_normal(oseo_private_string_append_unit(
        context, &builder, oseo_number(-0.0)));
    /* The raw bits of the integral double 2.0 retain the double tag. */
    require_normal(oseo_private_string_append_unit(
        context, &builder, UINT64_C(0x4000000000000000)));
    for (size_t i = 2u; i < 16u; ++i) {
        require_normal(oseo_private_string_append_unit(
            context, &builder, oseo_number(65535)));
    }
    assert(builder.base.length == 16u && builder.base.capacity == 16u);
    assert(builder.base.units[0] == 0u && builder.base.units[1] == 2u);
    assert(builder.base.units[15] == 65535u);
    uint16_t *buffer = builder.base.units;
    assert(context->allocation_attempts == 1u);
    expect_failure(context,
        oseo_private_string_append_unit(context, &builder, oseo_number(65)),
        "String allocation failed.");
    assert(builder.state == OSEO_PRIVATE_STRING_FAILED);
    assert(builder.base.units == buffer && builder.base.length == 16u);
    expect_failure(context, oseo_private_string_finish(context, &builder),
        "String builder is not open.");
    assert(context->allocation_attempts == 2u);
    assert(context->collections == initial_collections);
    oseo_private_string_release(&builder);
    assert(builder.base.units == NULL);
    oseo_context_fail_allocation_at(context, 0u);
}

static void check_finish(OseoContext *context) {
    OseoPrivateStringBuilder builder = {0};
    size_t initial_collections = context->collections;
    for (size_t i = 0; i < 40u; ++i) {
        require_normal(oseo_private_string_append_unit(
            context, &builder, oseo_number(65)));
    }
    assert(context->collections == initial_collections);
    oseo_context_fail_allocation_at(context, 1u);
    expect_failure(context, oseo_private_string_finish(context, &builder),
        "String allocation failed.");
    assert(context->allocation_attempts == 1u);
    assert(context->collections == initial_collections + 1u);
    assert(builder.state == OSEO_PRIVATE_STRING_FINISHED);
    assert(builder.base.units == NULL);
    expect_failure(context, oseo_private_string_finish(context, &builder),
        "String builder is not open.");
    assert(context->allocation_attempts == 1u);
    oseo_private_string_release(&builder);
    oseo_context_fail_allocation_at(context, 0u);
}

static OseoResult call_entry(
    OseoContext *context, Entry entry, OseoValue *slots, double mode
) {
    slots[0] = oseo_number(mode);
    return entry(context, oseo_undefined(), 3u, slots);
}

static void check_entry(OseoContext *context, Entry entry, OseoValue *live) {
    size_t collections = context->collections;
    live[3] = require_normal(call_entry(context, entry, live, 0));
    if (context->collect_every_safepoint) {
        assert(context->collections > collections);
    }
    oseo_collect(context);
    const OseoString *input = string_object(live[1]);
    assert(is_string(live[3]));
    const OseoString *output = string_object(live[3]);
    assert(input != output && output->length == input->length);
    assert(memcmp(input->units, output->units,
        output->length * sizeof(uint16_t)) == 0);
    assert(require_normal(call_entry(context, entry, live, 1)) ==
        oseo_undefined());
    OseoResult thrown = call_entry(context, entry, live, 2);
    assert(thrown.status == OSEO_STATUS_THROW && thrown.value == live[2]);
    OseoValue empty = require_normal(call_entry(context, entry, live, 3));
    assert(is_string(empty) && string_object(empty)->length == 0u);
    expect_failure(context, call_entry(context, entry, live, 4),
        "String builder is not open.");
    expect_failure(context, call_entry(context, entry, live, 5),
        "String builder is not open.");
}

static void check_overflow(OseoContext *context, OseoValue *live) {
    live[4] = require_normal(oseo_intrinsic(
        context, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
    live[5] = require_normal(oseo_internal_realm_create(context));
    OseoRealmScope scope;
    oseo_internal_realm_enter(context, &scope, live[5]);
    live[6] = require_normal(oseo_intrinsic(
        context, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
    assert(live[4] != live[6]);

    OseoPrivateStringBuilder builder = {0};
    builder.base.length = OSEO_MAX_STRING_LENGTH;
    /* The length check must throw while the buffer is still absent. */
    OseoResult result = oseo_private_string_append_unit(
        context, &builder, oseo_number(65));
    assert(result.status == OSEO_STATUS_THROW);
    live[3] = result.value;
    assert(builder.state == OSEO_PRIVATE_STRING_FAILED);
    assert(builder.base.units == NULL);
    expect_range_error(context, live[3], live[6]);
    oseo_private_string_release(&builder);

    result = call_entry(context, oseo_private_entry_builder_overflow, live, 8);
    assert(result.status == OSEO_STATUS_THROW);
    assert(result.value == overflow_error);
    live[3] = result.value;
    oseo_collect(context);
    expect_range_error(context, live[3], live[6]);

    result = call_entry(context, oseo_private_entry_builder_overflow, live, 6);
    assert(result.status == OSEO_STATUS_THROW);
    live[3] = result.value;
    oseo_collect(context);
    OseoValue key = ascii(context, "caught");
    assert(require_normal(oseo_object_get(context, live[2], key)) == live[3]);
    expect_range_error(context, live[3], live[6]);

    expect_failure(context,
        call_entry(context, oseo_private_entry_builder_overflow, live, 7),
        "String builder is not open.");
    key = ascii(context, "caught");
    live[3] = require_normal(oseo_object_get(context, live[2], key));
    expect_range_error(context, live[3], live[6]);
    oseo_internal_realm_leave(context, &scope);
}

static void check_public_encode(OseoContext *context, OseoValue *live) {
    const OseoIntrinsic encoders[] = {
        OSEO_INTRINSIC_ENCODE_URI, OSEO_INTRINSIC_ENCODE_URI_COMPONENT,
    };
    live[1] = ascii(context, "0123456789abcdefz");
    for (size_t i = 0; i < 2u; ++i) {
        live[2] = require_normal(oseo_intrinsic(context, encoders[i]));
        for (size_t growth = 1u; growth <= 2u; ++growth) {
            oseo_context_fail_allocation_at(context, growth);
            expect_failure(context, oseo_call_function(
                context, live[2], oseo_undefined(), 1u, &live[1],
                oseo_undefined()), "String allocation failed.");
            assert(context->allocation_attempts == growth);
        }
        oseo_context_fail_allocation_at(context, 0u);
        OseoValue encoded = require_normal(oseo_call_function(
            context, live[2], oseo_undefined(), 1u, &live[1], oseo_undefined()
        ));
        assert(oseo_internal_string_is_ascii(encoded, "0123456789abcdefz"));
    }
}

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "builder.c", 9u);
    context.observe_specialization = true;
    OseoValue live[7];
    for (size_t i = 0; i < 7u; ++i) live[i] = oseo_undefined();
    OseoRootFrame frame = {NULL, live, 7u};
    oseo_roots_push(&context, &frame);
    uint16_t units[40];
    for (size_t i = 0; i < 40u; ++i) {
        units[i] = i % 2u == 0u ? 0xdc00u : (uint16_t)i;
    }
    live[1] = require_normal(oseo_string_from_units(&context, units, 40u));
    live[2] = require_normal(oseo_object_create(&context, oseo_null()));
    check_entry(&context, oseo_private_entry_builder_outlined, live);
    context.collect_every_safepoint = true;
    OseoValue unit = oseo_number(65);
    OseoValue small = require_normal(oseo_private_entry_builder_small(
        &context, oseo_undefined(), 1u, &unit));
    assert(oseo_internal_string_is_ascii(small, "A"));
    unit = oseo_number(66);
    assert(require_normal(oseo_private_entry_builder_small(
        &context, oseo_undefined(), 1u, &unit)) == oseo_undefined());
    unit = oseo_number(67);
    assert(require_normal(oseo_private_entry_builder_small(
        &context, oseo_undefined(), 1u, &unit)) == unit);
    check_entry(&context, oseo_private_entry_builder_outlined, live);
    live[3] = require_normal(oseo_intrinsic(&context, OSEO_INTRINSIC_NUMBER));
    const OseoValue tail_args[] = {oseo_number(9), live[3], oseo_boolean(true)};
    assert(require_normal(oseo_private_entry_builder_outlined(
        &context, oseo_undefined(), 3u, tail_args)) == oseo_number(1));
    check_growth(&context);
    check_finish(&context);
    check_overflow(&context, live);
    check_public_encode(&context, live);
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    puts("private string builders ok");
    return 0;
}
