#include "runtime_internal.h"

#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

OseoResult oseo_private_entry_ffi_bigint_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static OseoValue checked(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoValue parse(OseoContext *ctx, const char *text) {
    bool negative = text[0] == '-';
    OseoValue magnitude = checked(
        oseo_bigint_literal(ctx, text + negative, 16));
    return negative ? checked(oseo_negate(ctx, magnitude)) : magnitude;
}

static OseoResult run_probe(OseoContext *ctx, const OseoValue *args) {
    OseoRootFrame *roots = ctx->roots;
    OseoPrivateLease *lease = ctx->ffi_lease;
    OseoResult result = oseo_private_entry_ffi_bigint_probe(
        ctx, oseo_undefined(), 3u, args);
    assert(ctx->roots == roots && ctx->ffi_lease == lease);
    return result;
}

static void row(
    unsigned multiply, const char *left, const char *right, const char *answer
) {
    OseoContext ctx;
    oseo_context_init(&ctx, "arithmetic", 10u);
    OseoValue args[] = {oseo_boolean(multiply != 0), 0, 0, 0, 0, 0};
    OseoRootFrame frame = {NULL, args, sizeof(args) / sizeof(args[0])};
    oseo_roots_push(&ctx, &frame);
    args[1] = parse(&ctx, left);
    args[2] = parse(&ctx, right);
    OseoResult control = oseo_internal_bigint_binary(
        &ctx, args[1], args[2],
        multiply ? OSEO_BIGINT_MULTIPLY : OSEO_BIGINT_ADD);
    args[3] = control.value;
    OseoResult probe = run_probe(&ctx, args);
    args[4] = probe.value;

    assert(!ctx.has_diagnostic);
    if (strcmp(answer, "limit") == 0) {
        assert(control.status == OSEO_STATUS_THROW);
        assert(probe.status == OSEO_STATUS_THROW);
        OseoValue range = checked(oseo_intrinsic(
            &ctx, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
        assert(checked(oseo_internal_get_prototype(&ctx, args[3])) == range);
        assert(checked(oseo_internal_get_prototype(&ctx, args[4])) == range);
        const uint16_t message[] = {'m', 'e', 's', 's', 'a', 'g', 'e'};
        args[5] = checked(oseo_string_from_units(&ctx, message, 7u));
        OseoResult control_message = oseo_object_get(&ctx, args[3], args[5]);
        assert(control_message.status == OSEO_STATUS_NORMAL);
        args[3] = control_message.value;
        OseoResult probe_message = oseo_object_get(&ctx, args[4], args[5]);
        assert(probe_message.status == OSEO_STATUS_NORMAL);
        assert(checked(oseo_strict_equal(&ctx, args[3], probe_message.value)) ==
            oseo_boolean(true));
    } else {
        args[5] = parse(&ctx, answer);
        assert(control.status == OSEO_STATUS_NORMAL);
        assert(probe.status == OSEO_STATUS_NORMAL);
        assert(oseo_internal_bigint_equal(args[3], args[5]));
        assert(oseo_internal_bigint_equal(args[4], args[5]));
    }
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
    puts("ok");
}

static void sweep(bool multiply) {
    bool reached_publication = false;
    size_t attempts = 0u;
    for (size_t i = 0; i <= attempts; i++) {
        OseoContext ctx;
        oseo_context_init(&ctx, "sweep", 5u);
        OseoValue args[] = {oseo_boolean(multiply), 0, 0, 0};
        OseoRootFrame frame = {NULL, args, 4u};
        oseo_roots_push(&ctx, &frame);
        args[1] = parse(&ctx, "40000001");
        args[2] = parse(&ctx, "3fffffff");
        args[3] = checked(oseo_internal_bigint_binary(
            &ctx, args[1], args[2],
            multiply ? OSEO_BIGINT_MULTIPLY : OSEO_BIGINT_ADD));
        oseo_context_fail_allocation_at(&ctx, i);
        OseoResult result = run_probe(&ctx, args);
        if (i == 0u) {
            assert(oseo_internal_bigint_equal(checked(result), args[3]));
            attempts = ctx.allocation_attempts;
        } else {
            assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
            assert(strcmp(ctx.error_code, "OSEO2001") == 0);
            if (strcmp(ctx.error_message, "BigInt allocation failed.") == 0) {
                reached_publication = true;
                assert(i == attempts);
            }
            oseo_context_clear_language_error(&ctx);
            oseo_context_fail_allocation_at(&ctx, 0);
            assert(oseo_internal_bigint_equal(
                checked(run_probe(&ctx, args)), args[3]));
        }
        oseo_roots_pop(&ctx, &frame);
        oseo_context_destroy(&ctx);
    }
    assert(reached_publication);
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "allocation-sweep") == 0) {
        sweep(false);
        sweep(true);
        puts("allocation sweep ok");
    } else {
        assert(argc == 1);
    }
    unsigned multiply;
    char left[16386], right[16386], answer[16386];
    while (scanf("%u%16385s%16385s%16385s",
        &multiply, left, right, answer) == 4) {
        row(multiply, left, right, answer);
    }
    return feof(stdin) ? 0 : 1;
}
