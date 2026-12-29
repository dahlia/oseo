#include "runtime_internal.h"
#include "cstring_probe.h"
#undef NDEBUG
#include <assert.h>
#include <locale.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

OseoResult oseo_private_entry_ffi_cstring_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static void check(int mode, double n, int byte, int capacity,
    unsigned calls, double expected) {
    OseoContext ctx;
    oseo_context_init(&ctx, "cstring", 7);
    ctx.observe_specialization = true;
    OseoResult ctor = oseo_intrinsic(&ctx, OSEO_INTRINSIC_UINT8_ARRAY);
    assert(ctor.status == OSEO_STATUS_NORMAL);
    OseoValue args[] = {
        oseo_number(mode), oseo_number(n), oseo_number(byte),
        ctor.value, oseo_number(capacity)
    };
    OseoRootFrame frame = {NULL, args, 5};
    oseo_roots_push(&ctx, &frame);
    unsigned before = scan_calls;
    size_t collections = ctx.collections;
    OseoResult r = oseo_private_entry_ffi_cstring_probe(
        &ctx, oseo_undefined(), 5, args);
    assert(ctx.roots == &frame && !ctx.ffi_lease);
    assert(scan_calls - before == calls);
    if (ctx.collect_every_safepoint) assert(ctx.collections > collections);
    if (expected == -2) {
        assert(r.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
        assert(!strcmp(ctx.error_code, "OSEO2001"));
        assert(strstr(ctx.error_message, "end pointer"));
    } else if (expected == -1) {
        assert(r.status == OSEO_STATUS_THROW && !ctx.has_diagnostic);
        OseoResult proto = oseo_internal_get_prototype(&ctx, r.value);
        assert(proto.status == OSEO_STATUS_NORMAL);
        assert(proto.value == oseo_intrinsic(
            &ctx, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE).value);
    } else {
        assert(r.status == OSEO_STATUS_NORMAL && is_number(r.value));
        assert(number_value(r.value) == expected);
        assert(!!signbit(number_value(r.value)) == !!signbit(expected));
    }
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
}

int main(void) {
    assert(getenv("LC_ALL") && !strcmp(getenv("LC_ALL"), "de_DE.UTF-8"));
    assert(!strcmp(localeconv()->decimal_point, "."));
    check(0, 4, 0, 4, 0, 1.5);
    check(0, 3, '-', 3, 0, -0.0);
    check(0, 3, '+', 3, 0, 0.0);
    check(1, 5, 'x', 5, 0, 3);
    check(2, 4, 0, 4, 1, 3);
    check(2, 3, 0, 4, 0, -1);
    check(2, 0, 0, 0, 0, -1);
    check(2, 5, 0, 5, 0, -1);
    check(2, 5, 128, 5, 0, -1);
    check(2, 6, 0, 6, 0, -1);
    check(2, 3.5, 0, 4, 0, -1);
    check(3, 3, '0', 5, 0, -1);
    check(3, 4, '0', 4, 0, -1);
    check(3, 4, '0', 5, 1, 4);
    check(3, 4, 255, 5, 0, -1);
    check(4, 4, '0', 5, 0, 4);
    check(3, 0, 0, 1, 1, 0);
    check(4, 0, 0, 1, 0, 0);
    check(5, 2, '7', 0, 0, 7);
    check(6, 3, '7', 0, 0, -1);
    check(6, 2, '<', 0, 1, -2);
    check(6, 2, '>', 0, 1, -2);
    check(6, 2, '?', 0, 1, -2);
    puts("cstring ok");
}
