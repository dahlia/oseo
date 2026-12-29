#include "runtime_internal.h"
#include "format_probe.h"
#undef NDEBUG
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

OseoResult oseo_private_entry_ffi_format_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static OseoContext ctx;
static OseoValue ctor;

static OseoResult probe(int mode, double capacity, double precision,
    double value, int index, unsigned calls) {
    unsigned before = print_calls;
    OseoRootFrame *roots = ctx.roots;
    OseoValue args[] = {
        oseo_number(mode), oseo_number(capacity), oseo_number(precision),
        oseo_number(value), oseo_number(index), ctor
    };
    OseoResult r = oseo_private_entry_ffi_format_probe(
        &ctx, oseo_undefined(), 6, args);
    assert(!ctx.ffi_lease && ctx.roots == roots);
    assert(print_calls - before == calls);
    return r;
}

static void rejected(OseoResult r) {
    assert(r.status == OSEO_STATUS_THROW && !ctx.has_diagnostic);
    OseoResult proto = oseo_internal_get_prototype(&ctx, r.value);
    assert(proto.status == OSEO_STATUS_NORMAL);
    assert(proto.value == oseo_intrinsic(
        &ctx, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE).value);
}

static void count(OseoResult r, int expected) {
    assert(r.status == OSEO_STATUS_NORMAL && is_number(r.value));
    assert(number_value(r.value) == expected);
}

static void text(int mode, int precision, double value,
    const char *expected, bool round_trip) {
    size_t n = strlen(expected);
    OseoResult r = probe(mode, n + 1, precision, value, -1, mode == 4);
    assert(r.status == OSEO_STATUS_NORMAL && is_typed_array(r.value));
    OseoTypedArray *view = typed_array_object(r.value);
    assert(view->array_length == n && n < 64);
    char bytes[64];
    memcpy(bytes, array_buffer_object(view->viewed_buffer)->data, n);
    bytes[n] = 0;
    assert(!strcmp(expected, bytes));
    if (round_trip) {
        char *end;
        double parsed = strtod(bytes, &end);
        assert(end == bytes + n && !memcmp(&parsed, &value, sizeof(value)));
    }
}

int main(void) {
    oseo_context_init(&ctx, "format", 6);
    OseoResult type = oseo_intrinsic(&ctx, OSEO_INTRINSIC_UINT8_ARRAY);
    assert(type.status == OSEO_STATUS_NORMAL);
    ctor = type.value;
    OseoRootFrame frame = {NULL, &ctor, 1};
    oseo_roots_push(&ctx, &frame);
    rejected(probe(4, 65, 2, 7, -1, 0));
    rejected(probe(4, -1, 2, 7, -1, 0));
    rejected(probe(4, 1.5, 2, 7, -1, 0));
    rejected(probe(4, 64, -1, 7, -1, 0));
    rejected(probe(4, 64, 18, 7, -1, 0));
    rejected(probe(4, 64, 0.5, 7, -1, 0));
    rejected(probe(1, 64, 17, 7, -1, 0));
    rejected(probe(3, 64, 0, 310, -1, 0));
    text(4, 0, 7, "7", true);
    rejected(probe(4, 64, 1, 7, 1, 1));
    count(probe(0, 0, 2, 12, -1, 0), 2);
    count(probe(0, 2, 2, 12, -1, 0), 2);
    count(probe(4, 1, 2, 12, -1, 1), 2);
    rejected(probe(4, 2, 2, 12, 0, 1));
    print_mode = 1;
    count(probe(4, 64, 2, 12, -1, 1), -7);
    rejected(probe(4, 64, 2, 12, 0, 1));
    print_mode = 2;
    rejected(probe(4, 64, 2, 12, -1, 1));
    print_mode = 3;
    rejected(probe(4, 64, 2, 12, -1, 1));

    text(3, 0, -324, "e-324", false);
    text(3, 0, 309, "e+309", false);
    text(3, 0, 0, "e+0", false);
    text(0, 17, -0.0, "-0", true);
    text(0, 17, 0.0, "0", true);
    text(0, 17, DBL_TRUE_MIN, "4.9406564584124654e-324", true);
    text(0, 17, DBL_MIN - DBL_TRUE_MIN, "2.2250738585072009e-308", true);
    text(0, 17, DBL_MIN, "2.2250738585072014e-308", true);
    text(0, 17, DBL_MAX, "1.7976931348623157e+308", true);
    text(0, 17, 0.1, "0.10000000000000001", true);
    text(2, 0, 1.0000000000000002, "1.0000000000000002", true);
    text(1, 16, -0.0, "-0.0000000000000000e+00", true);

    /* 1 + 2^-p ends in a 5 at decimal place p. Round to even at p-1. */
    static const char *ties[] = {
        "2", "1.2", "1.12", "1.062", "1.0312", "1.01562", "1.007812",
        "1.0039062", "1.00195312", "1.000976562", "1.0004882812",
        "1.00024414062", "1.000122070312", "1.0000610351562",
        "1.00003051757812", "1.000015258789062", "1.0000076293945312"
    };
    for (int p = 1; p <= 17; ++p) {
        double value = 1 + ldexp(1, -p);
        text(0, p, value, ties[p - 1], false);
        char scientific[64];
        strcpy(scientific, ties[p - 1]);
        strcat(scientific, "e+00");
        text(1, p - 1, value, scientific, false);
    }
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
    puts("format ok");
}
