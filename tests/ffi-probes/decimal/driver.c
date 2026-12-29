#include "runtime_internal.h"

#undef NDEBUG
#include <assert.h>
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

enum { CAPACITY = 64 };
static OseoContext context;
static OseoPrivateLease lease;
static size_t callbacks;

OseoHookResult decimal_parse(
    OseoContext *, OseoPrivateLease *, size_t
);
OseoHookResult decimal_format(
    OseoContext *, OseoPrivateLease *, OseoValue, size_t, int
);

static OseoValue checked(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static double from_bits(uint64_t bits) {
    double value;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static bool same_number(double a, double b) {
    return (isnan(a) && isnan(b)) || memcmp(&a, &b, sizeof(a)) == 0;
}

/* The public conversion dispatches a String directly to string_number(). */
static double parse_c(const char *text, size_t length) {
    uint16_t units[CAPACITY];
    assert(length < CAPACITY);
    for (size_t i = 0; i < length; i++) units[i] = (unsigned char)text[i];
    OseoValue value = checked(oseo_string_from_units(&context, units, length));
    return number_value(checked(oseo_to_number(&context, value)));
}

static void fill(const char *text, size_t length) {
    char *bytes = oseo_internal_ffi_lease_borrow(
        &lease, OSEO_LEASE_OUT, length + 1u);
    assert(bytes != NULL);
    memcpy(bytes, text, length);
    bytes[length] = 0;
    assert(oseo_internal_ffi_lease_finish(&lease, length + 1u));
}

static void restored(
    OseoRootFrame *roots, OseoActivation *activation, OseoValue realm,
    size_t depth, size_t slots
) {
    assert(context.roots == roots && context.activation == activation);
    assert(context.realm_record == realm && context.call_depth == depth);
    assert(context.active_frame_slots == slots);
    assert(context.ffi_lease == &lease && lease.hook == NULL);
    assert(lease.grant == OSEO_LEASE_IDLE && lease.access == OSEO_LEASE_IDLE);
}

#define CALL_HOOK(result, call) do { \
    OseoRootFrame *roots = context.roots; \
    OseoActivation *activation = context.activation; \
    OseoValue realm = context.realm_record; \
    size_t depth = context.call_depth, slots = context.active_frame_slots; \
    (result) = (call); \
    restored(roots, activation, realm, depth, slots); \
} while (0)

static OseoHookResult parse_hook(size_t length) {
    OseoHookResult result;
    CALL_HOOK(result, decimal_parse(&context, &lease, length));
    assert(lease.written == length + 1u);
    return result;
}

static OseoHookResult format_hook(OseoValue value, size_t capacity, int p) {
    OseoHookResult result;
    CALL_HOOK(result, decimal_format(&context, &lease, value, capacity, p));
    if (lease.written != result.length) {
        fprintf(stderr, "format status %d wrote %zu, length %zu, error %s\n",
            result.status, lease.written, result.length, context.error_code);
        abort();
    }
    return result;
}

static void expect_text(OseoHookResult result, const char *expected) {
    assert(result.status == OSEO_HOOK_NORMAL);
    assert(result.length == strlen(expected));
    const char *bytes = oseo_internal_ffi_lease_borrow(
        &lease, OSEO_LEASE_IN, result.length);
    assert(bytes != NULL && memcmp(bytes, expected, result.length) == 0);
    assert(oseo_internal_ffi_lease_finish(&lease, 0u));
}

static void expect_parsed(const char *input, size_t length, double control) {
    OseoHookResult result = parse_hook(length);
    assert(result.status == OSEO_HOOK_NORMAL);
    if (!same_number(number_value(result.value), control)) {
        fprintf(stderr, "parse %.*s: hook %.17g, C %.17g\n",
            (int)length, input, number_value(result.value), control);
        abort();
    }
}

static void compare_parse(const char *input, size_t length, double expected) {
    double control = parse_c(input, length);
    assert(same_number(control, expected));
    fill(input, length);
    expect_parsed(input, length, control);
}

static void compare(
    double number, const char *formatted, const char *input,
    size_t input_length, double parsed
) {
    char control[CAPACITY];
    size_t length = oseo_internal_number_text(number, control, sizeof(control));
    assert(length == strlen(formatted) && strcmp(control, formatted) == 0);
    OseoHookResult result = format_hook(oseo_number(number), CAPACITY, 0);
    if (result.status != OSEO_HOOK_NORMAL ||
        result.length != length ||
        result.length == 0u) {
        fprintf(stderr, "format %.17g: hook status %d, length %zu, C %s\n",
            number, result.status, result.length, control);
        abort();
    }
    expect_text(result, control);
    /* Append the terminator to the formatted lease before lending it
     * directly to the parse hook. Number spells either zero sign as "0". */
    checked(oseo_private_lease_write(&context, &lease, lease.token,
        oseo_number((double)length), oseo_number(0)));
    double round_trip = parse_c(control, length);
    assert(same_number(round_trip, number == 0.0 ? 0.0 : number));
    expect_parsed(control, length, round_trip);
    compare_parse(input, input_length, parsed);
}

static OseoResult dispatch(
    OseoContext *ctx, OseoValue callee, OseoValue receiver, size_t argc,
    const OseoValue *argv, OseoValue new_target
) {
    (void)callee;
    (void)receiver;
    (void)argv;
    (void)new_target;
    assert(argc == 0u && ++callbacks == 1u);
    assert(lease.hook != NULL && ctx->ffi_lease != &lease);

    OseoHookResult inner = decimal_format(
        ctx, &lease, oseo_number(3), CAPACITY, 0);
    assert(inner.status == OSEO_HOOK_THROW);
    assert(ctx->has_diagnostic && strcmp(ctx->error_code, "OSEO3001") == 0);
    oseo_context_clear_language_error(ctx);
    size_t collections = ctx->collections;
    oseo_collect(ctx);
    assert(ctx->collections == collections + 1u);
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(0.1)};
}

static void recursive_conversion(void) {
    static const uint16_t key[] = {'v','a','l','u','e','O','f'};
    OseoValue roots[4] = {oseo_undefined(), oseo_undefined(),
        oseo_undefined(), oseo_undefined()};
    OseoRootFrame frame = {NULL, roots, 4u};
    oseo_roots_push(&context, &frame);
    roots[0] = checked(oseo_environment_create(&context, 0u));
    roots[1] = checked(oseo_function_create(
        &context, 1u, roots[0], key, 7u, 0u, OSEO_FUNCTION_ORDINARY,
        oseo_undefined(), oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
    roots[2] = checked(oseo_object_create(&context, oseo_null()));
    roots[3] = checked(oseo_string_from_units(&context, key, 7u));
    checked(oseo_object_define(&context, roots[2], roots[3], roots[1],
        (OseoPropertyAttributes){.writable = true, .configurable = true}));
    oseo_context_set_function_dispatcher(&context, dispatch);
    expect_text(format_hook(roots[2], CAPACITY, 0), "0.1");
    assert(callbacks == 1u && !context.has_diagnostic);
    oseo_roots_pop(&context, &frame);
}

static void fixed_checks(void) {
    static const char *ties[] = {
        "2", "1.2", "1.12", "1.062", "1.0312", "1.01562", "1.007812",
        "1.0039062", "1.00195312", "1.000976562", "1.0004882812",
        "1.00024414062", "1.000122070312", "1.0000610351562",
        "1.00003051757812", "1.000015258789062", "1.0000076293945312"
    };
    for (int p = 1; p <= 17; p++) {
        double value = 1 + ldexp(1, -p);
        char negative[CAPACITY];
        (void)snprintf(negative, sizeof(negative), "-%s", ties[p - 1]);
        expect_text(format_hook(oseo_number(value), CAPACITY, p), ties[p - 1]);
        expect_text(format_hook(oseo_number(-value), CAPACITY, p), negative);
    }
    expect_text(format_hook(oseo_number(-0.0), CAPACITY, 17), "-0");

    const char nul[] = {'1', 0, '2'};
    assert(isnan(parse_c(nul, sizeof(nul))));
    fill(nul, sizeof(nul));
    OseoHookResult result = parse_hook(sizeof(nul));
    assert(result.status == OSEO_HOOK_THROW && !context.has_diagnostic);
    assert(is_object(result.value));
    OseoRootFrame thrown = {NULL, &result.value, 1u};
    oseo_roots_push(&context, &thrown);
    OseoValue prototype = checked(oseo_intrinsic(
        &context, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
    assert(checked(oseo_internal_get_prototype(&context, result.value)) ==
        prototype);
    oseo_roots_pop(&context, &thrown);
    compare_parse("1e2e", 4u, NAN);
    compare_parse("12junk", 6u, NAN);
    result = format_hook(oseo_number(12), 2u, 2);
    assert(result.status == OSEO_HOOK_DECLINED && result.failure == 2u);
    assert(lease.written == 0u);
    assert(!oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_IN, 1u));
    recursive_conversion();
}

static bool fits(bool formatting, size_t slots) {
    if (formatting) {
        assert(oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 0u));
        assert(oseo_internal_ffi_lease_finish(&lease, 0u));
    }
    context.active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - slots;
    OseoHookResult result = formatting
        ? format_hook(oseo_number(0.1), CAPACITY, 0)
        : parse_hook(3u);
    context.active_frame_slots = 0u;
    if (result.status == OSEO_HOOK_NORMAL) return true;
    assert(result.status == OSEO_HOOK_THROW && context.has_diagnostic);
    assert(strcmp(context.error_code, "OSEO2001") == 0);
    oseo_context_clear_language_error(&context);
    return false;
}

static void cost(bool formatting) {
    if (!formatting) fill("0.1", 3u);
    size_t before = context.allocation_attempts;
    assert(fits(formatting, OSEO_MAX_ACTIVE_FRAME_SLOTS));
    size_t allocations = context.allocation_attempts - before;
    size_t low = 0u, high = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    assert(!fits(formatting, 0u) && !fits(formatting, 1u));
    while (low + 1u < high) {
        size_t middle = low + (high - low) / 2u;
        if (fits(formatting, middle)) high = middle;
        else low = middle;
    }
    context.active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    if (formatting) {
        char control[CAPACITY];
        assert(oseo_internal_number_text(0.1, control, sizeof(control)) == 3u);
    } else {
        assert(same_number(parse_c("0.1", 3u), 0.1));
    }
    context.active_frame_slots = 0u;
    printf("%s slots %zu allocations %zu\n",
        formatting ? "format" : "parse", high, allocations);
}

int main(int argc, char **argv) {
    oseo_context_init(&context, "decimal", 7u);
    context.observe_specialization = true;
    checked(oseo_internal_ffi_lease_acquire(&context, &lease, 8u, CAPACITY));
    if (argc > 1) {
        assert(argc == 2);
        bool forced = strcmp(argv[1], "forced") == 0;
        assert(context.collect_every_safepoint == forced);
        fixed_checks();
        cost(false);
        cost(true);
    }

    uint64_t value_bits, parsed_bits;
    char formatted[CAPACITY], hex[2u * CAPACITY];
    size_t rows = 0u;
    int fields;
    while ((fields = scanf("%" SCNx64 " %63s %" SCNx64 " %127s",
            &value_bits, formatted, &parsed_bits, hex)) == 4) {
        char input[CAPACITY];
        size_t length = strcmp(hex, "-") == 0 ? 0u : strlen(hex) / 2u;
        assert(length < CAPACITY);
        for (size_t i = 0; i < length; i++) {
            unsigned byte;
            assert(sscanf(hex + 2u * i, "%2x", &byte) == 1);
            input[i] = (char)byte;
        }
        compare(from_bits(value_bits), formatted, input, length,
            from_bits(parsed_bits));
        rows++;
    }
    assert(fields == EOF && rows > 0u);
    if (context.collect_every_safepoint) assert(context.collections > 0u);
    oseo_private_lease_release(&lease);
    oseo_context_destroy(&context);
    printf("decimal rows %zu\n", rows);
}
