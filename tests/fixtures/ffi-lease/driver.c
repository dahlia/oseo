#include "runtime_internal.h"
#include "runtime_private_lease.h"
#include "lease_probe.h"
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <stdio.h>

OseoResult oseo_private_entry_ffi_lease_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static OseoValue checked(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoResult probe(
    OseoContext *context, int op, double capacity, double n, int report,
    double index, OseoValue value, size_t calls
) {
    OseoValue args[] = {
        oseo_number(op), oseo_number(capacity), oseo_number(n),
        oseo_number(report), oseo_number(index), value
    };
    OseoRootFrame *roots = context->roots;
    OseoPrivateLease *outer = context->ffi_lease;
    size_t before = lease_calls;
    OseoResult result = oseo_private_entry_ffi_lease_probe(
        context, oseo_undefined(), 6u, args);
    assert(context->ffi_lease == outer && context->roots == roots);
    assert(lease_calls - before == calls);
    return result;
}

static void rejected(OseoContext *context, OseoResult result, OseoValue proto) {
    assert(result.status == OSEO_STATUS_THROW && !context->has_diagnostic);
    OseoResult actual = oseo_internal_get_prototype(context, result.value);
    assert(checked(actual) == proto);
}

static void sweep(void) {
    size_t attempts = 0;
    bool failed_storage = false;
    for (size_t i = 0; i <= attempts; ++i) {
        OseoContext ctx;
        oseo_context_init(&ctx, "sweep", 5u);
        oseo_context_fail_allocation_at(&ctx, i);
        OseoResult result = probe(&ctx, 0, 3, 3, 2, 1, oseo_null(), i == 0);
        if (i == 0) {
            assert(checked(result) == oseo_number(2));
            attempts = ctx.allocation_attempts;
            assert(attempts >= 2u);
        } else {
            assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
            assert(strcmp(ctx.error_code, "OSEO2001") == 0);
            failed_storage |= strcmp(ctx.error_message,
                "Scratch lease allocation failed.") == 0;
            oseo_context_clear_language_error(&ctx);
            oseo_context_fail_allocation_at(&ctx, 0);
            assert(checked(probe(&ctx, 0, 1, 1, 1, 0, oseo_null(), 1)) ==
                oseo_number(1));
        }
        oseo_context_destroy(&ctx);
    }
    assert(failed_storage);
}

static void native_checks(void) {
    OseoContext a, b;
    oseo_context_init(&a, "a", 1u);
    oseo_context_init(&b, "b", 1u);
    OseoPrivateLease lease = {0}, nested = {0};
    OseoValue range = checked(oseo_intrinsic(
        &a, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
    rejected(&a, oseo_internal_ffi_lease_acquire(&a, &lease, 24, 1), range);
    rejected(&a, oseo_internal_ffi_lease_acquire(
        &a, &lease, 64, SIZE_MAX / 8u + 1u), range);
    assert(a.ffi_lease == NULL);
    OseoValue token = checked(oseo_internal_ffi_lease_acquire(
        &a, &lease, 64, 2));
    assert(oseo_internal_ffi_lease_acquire(
        &a, &nested, 8, 0).status == OSEO_STATUS_THROW);
    assert(oseo_internal_ffi_lease_lookup(&b, token, 64) == NULL);
    checked(oseo_internal_ffi_lease_acquire(&b, &nested, 8, 0));
    assert(oseo_internal_ffi_lease_lookup(&b, token, 8) == NULL);
    oseo_context_destroy(&b);
    assert(nested.owner == NULL);
    assert(!oseo_internal_ffi_lease_finish(&lease, 1));
    assert(!oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 3));
    uint64_t *data = oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 1);
    assert(data && (uintptr_t)data % _Alignof(uint64_t) == 0);
    assert(!oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 1));
    assert(!oseo_internal_ffi_lease_lookup(&a, token, 64));
    data[0] = UINT64_MAX;
    assert(oseo_internal_ffi_lease_finish(&lease, 1));
    rejected(&a, oseo_private_lease_read(&a, &lease, token, oseo_number(0)),
        range);
    assert(oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_INOUT, 1));
    assert(!oseo_internal_ffi_lease_finish(&lease, 2));
    assert(!oseo_internal_ffi_lease_fits(&lease, OSEO_LEASE_IN, 1));
    checked(oseo_private_lease_close(&a, &lease, token));
    assert(!oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 0));
    oseo_context_destroy(&a);
}

int main(void) {
    native_checks();
    OseoContext ctx;
    oseo_context_init(&ctx, "lease", 5u);
    OseoValue type = checked(oseo_intrinsic(
        &ctx, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE));
    OseoValue range = checked(oseo_intrinsic(
        &ctx, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE));
    OseoValue zero = oseo_number(0);
    OseoPrivateLease outer = {0};
    OseoValue token = checked(oseo_private_lease_u8(
        &ctx, &outer, oseo_number(1)));
    checked(oseo_private_lease_write(&ctx, &outer, token, zero, zero));
    rejected(&ctx, probe(&ctx, 14, 0, 1, 1, 0, token, 0), type);
    assert(checked(oseo_private_lease_read(&ctx, &outer, token, zero)) == zero);
    checked(oseo_private_lease_close(&ctx, &outer, token));
    assert(checked(probe(&ctx, 0, 0, 0, 0, -1, zero, 1)) == zero);
    assert(checked(probe(&ctx, 0, 4, 3, 2, 1, zero, 1)) == oseo_number(2));
    rejected(&ctx, probe(&ctx, 0, 4, 3, 2, 2, zero, 1), range);
    rejected(&ctx, probe(&ctx, 0, 4, 3, 4, -1, zero, 1), range);
    rejected(&ctx, probe(&ctx, 0, 4, 3, -1, -1, zero, 1), range);
    rejected(&ctx, probe(&ctx, 0, 3, 4, 2, 0, zero, 0), range);
    rejected(&ctx, probe(&ctx, 1, 0, 0, 0, 0, zero, 0), type);
    rejected(&ctx, probe(&ctx, 2, 2, 2, 0, 0, zero, 0), range);
    OseoResult thrown = probe(&ctx, 3, 2, 0, 0, 0, type, 0);
    assert(thrown.status == OSEO_STATUS_THROW && thrown.value == type);
    OseoValue number = checked(oseo_intrinsic(&ctx, OSEO_INTRINSIC_NUMBER));
    assert(checked(probe(&ctx, 4, 2, 0, 0, 0, number, 0)) == oseo_number(1));
    rejected(&ctx, probe(&ctx, 5, 1, 0, 0, 0, zero, 0), type);
    rejected(&ctx, probe(&ctx, 6, 1, 0, 0, 0, type, 0), type);
    rejected(&ctx, probe(&ctx, 6, 1, 0, 0, 0, oseo_number(256), 0), range);
    rejected(&ctx, probe(&ctx, 6, 2, 0, 0, 1, zero, 0), range);
    rejected(&ctx, probe(&ctx, 7, 1, 0, 0, 0, zero, 0), range);
    rejected(&ctx, probe(&ctx, 8, 1, 1, 0, 0, zero, 0), type);
    rejected(&ctx, probe(&ctx, 9, 1, 1, 0, 0, zero, 0), range);
    rejected(&ctx, probe(&ctx, 13, 1, 0, 0, 0, zero, 0), type);
    size_t max = OSEO_FFI_LEASE_BYTES / sizeof(uint32_t);
    assert(checked(probe(&ctx, 10, max, max, 0, max - 1u, zero, 2)) ==
        oseo_number(79 + (double)max));
    rejected(&ctx, probe(&ctx, 10, max + 1u, 0, 0, 0, zero, 0), range);
    rejected(&ctx, probe(&ctx, 10, 4, 3, 0, 3, zero, 2), range);
    OseoValue large = oseo_number(9007199254740991.0);
    assert(checked(probe(&ctx, 11, 1, 0, 0, 0, large, 0)) == large);
    rejected(&ctx, probe(&ctx, 11, 1, 0, 0, 0, oseo_number(0x1p53), 0), range);
    OseoValue unit = oseo_number(65535);
    assert(checked(probe(&ctx, 12, 1, 0, 0, 0, unit, 0)) == unit);
    const double invalid[] = {-1, NAN, INFINITY, 0.5, 0x1p61, 0x1p64};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        rejected(&ctx, probe(&ctx, 11, invalid[i], 0, 0, 0, zero, 0), range);
        rejected(&ctx, probe(&ctx, 6, 1, 0, 0, invalid[i], zero, 0), range);
    }
    oseo_context_destroy(&ctx);
    sweep();
    puts("lease ok");
}
