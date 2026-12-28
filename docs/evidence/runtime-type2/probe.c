/*
 * The structural probe's driver. probe.ts puts the C functions, cut from the
 * runtime sources by their inventory ranges, and the table of rows before
 * this text. Each row pairs one of those functions with its private entry.
 */

#undef NDEBUG
#include <assert.h>
#include <malloc.h>
#include <stdio.h>
#include <string.h>

static const double real_pool[] = {
    1.0, 0.0, -0.0, 0.5, -0.5, 0.49999999999999994, 0.9999999999999999,
    -0.9999999999999999, -1.0, 1.5, -1.5, 2.5, 3.5, 12.0, -13.0, 99.0, 100.0,
    127.0, 128.0, 254.5, 255.0, 255.5, 256.0, 300.0, -300.0, 1970.0, 2024.0,
    65535.0, 65536.0, 65601.0, -65537.0, 2147483647.0, 2147483648.0,
    -2147483649.0, 4294967295.0, 4294967296.0, 4294967299.5, -4294967297.0,
    8589934592.0, 8589934593.0, 86399999.0, 86400000.0, -86400001.0,
    1704067200000.0, 8.64e15, -8.64e15, 8640000000000001.0,
    9007199254740991.0, -9007199254740992.0, 1e21, 1e300, -1e300, 5e-324,
    INFINITY, -INFINITY, NAN
};
static const double divisor_pool[] = {
    12.0, 1.0, 7.0, 60.0, 1000.0, 3600000.0, 86400000.0, -12.0
};
static const double integer_pool[] = {
    1.0, 0.0, -1.0, 2.0, -3.0, 10.0, -65537.0, 4294967296.0,
    9007199254740991.0, -9007199254740991.0, 1e300, INFINITY, -INFINITY
};
static const double length_pool[] = {
    3.0, 0.0, 1.0, 10.0, 255.0, 65536.0, 4294967295.0, 9007199254740991.0
};
static const double field_pool[] = {
    1.0, 0.0, -0.0, 0.5, -0.5, 12.0, -13.0, 59.9, 366.0, 1e15, INFINITY, NAN
};
static const double year_pool[] = {
    2024.0, 1970.0, 1900.0, 2000.0, 0.0, -1.0, -400.0, -401.0, -271821.0,
    275760.0, 1e9, -1e9
};
static const double month_pool[] = {
    1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0
};
static const double day_pool[] = {1.0, 15.0, 28.0, 31.0};
static const double bytes_pool[] = {1.0, 2.0, 4.0};
static const double width_pool[] = {8.0, 16.0, 32.0};
static const double bits_pool[] = {
    1.0, 0.0, 127.0, 128.0, 255.0, 32767.0, 32768.0, 65535.0, 2147483647.0,
    2147483648.0, 4294967295.0
};
static const double index_pool[] = {
    1.0, 0.0, 9.0, 10.0, 12345.0, 4294967294.0, 4294967295.0
};

/* Language values for the identity and key rows, filled per context. */
#define VALUE_COUNT 20u
#define ROOT_COUNT (VALUE_COUNT + 6u)

typedef struct {
    OseoContext context;
    OseoRootFrame frame;
    OseoValue slots[ROOT_COUNT];
} Fixture;

static OseoValue take(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static void fixture_open(Fixture *fixture) {
    OseoContext *context = &fixture->context;
    oseo_context_init(context, "probe.c", 7u);
    for (size_t i = 0u; i < ROOT_COUNT; i += 1u) {
        fixture->slots[i] = oseo_undefined();
    }
    fixture->frame = (OseoRootFrame){NULL, fixture->slots, ROOT_COUNT};
    oseo_roots_push(context, &fixture->frame);
    OseoValue *v = fixture->slots;
    v[0] = oseo_number(1.0);
    v[1] = oseo_number(0.0);
    v[2] = oseo_number(-0.0);
    v[3] = oseo_number(NAN);
    v[4] = oseo_number(1.5);
    v[5] = oseo_null();
    v[6] = oseo_boolean(true);
    v[7] = oseo_boolean(false);
    v[8] = oseo_undefined();
    v[9] = take(oseo_internal_ascii_string(context, ""));
    v[10] = take(oseo_internal_ascii_string(context, "abcdefghijklmnop"));
    v[11] = take(oseo_internal_ascii_string(context, "abcdefghijklmnop"));
    v[12] = take(oseo_internal_ascii_string(context, "1"));
    v[13] = take(oseo_bigint_literal(context, "0", 10u));
    v[14] = take(oseo_bigint_literal(context, "1", 10u));
    v[15] = take(oseo_bigint_literal(context, "1", 10u));
    v[16] = take(oseo_object_create(context, oseo_null()));
    v[17] = take(oseo_object_create(context, oseo_null()));
    v[18] = take(oseo_array_create(context, 0u));
    v[19] = oseo_number(INFINITY);
}

static void fixture_close(Fixture *fixture) {
    oseo_roots_pop(&fixture->context, &fixture->frame);
    oseo_context_destroy(&fixture->context);
}

#define COUNT(pool) (sizeof(pool) / sizeof(*(pool)))

static size_t pool_count(Pool pool) {
    switch (pool) {
        case POOL_UNIT: return 65536u;
        case POOL_POINT: return 70000u;
        case POOL_NIBBLE: return 16u;
        case POOL_VALUE: return VALUE_COUNT;
        case POOL_REAL: return COUNT(real_pool);
        case POOL_DIVISOR: return COUNT(divisor_pool);
        case POOL_INTEGER: return COUNT(integer_pool);
        case POOL_LENGTH: return COUNT(length_pool);
        case POOL_FIELD: return COUNT(field_pool);
        case POOL_YEAR: return COUNT(year_pool);
        case POOL_MONTH: return COUNT(month_pool);
        case POOL_DAY: return COUNT(day_pool);
        case POOL_BYTES: return COUNT(bytes_pool);
        case POOL_WIDTH: return COUNT(width_pool);
        case POOL_BITS: return COUNT(bits_pool);
        case POOL_INDEX: return COUNT(index_pool);
        case POOL_NONE: return 1u;
    }
    return 0u;
}

static OseoValue pool_value(const Fixture *fixture, Pool pool, size_t i) {
    switch (pool) {
        case POOL_UNIT:
        case POOL_POINT:
        case POOL_NIBBLE: return oseo_number((double)i);
        case POOL_VALUE: return fixture->slots[i];
        case POOL_REAL: return oseo_number(real_pool[i]);
        case POOL_DIVISOR: return oseo_number(divisor_pool[i]);
        case POOL_INTEGER: return oseo_number(integer_pool[i]);
        case POOL_LENGTH: return oseo_number(length_pool[i]);
        case POOL_FIELD: return oseo_number(field_pool[i]);
        case POOL_YEAR: return oseo_number(year_pool[i]);
        case POOL_MONTH: return oseo_number(month_pool[i]);
        case POOL_DAY: return oseo_number(day_pool[i]);
        case POOL_BYTES: return oseo_number(bytes_pool[i]);
        case POOL_WIDTH: return oseo_number(width_pool[i]);
        case POOL_BITS: return oseo_number(bits_pool[i]);
        case POOL_INDEX: return oseo_number(index_pool[i]);
        case POOL_NONE: break;
    }
    return oseo_undefined();
}

static bool ceiling_error(const OseoContext *context, OseoResult result) {
    return result.status == OSEO_STATUS_THROW &&
        context->error_code != NULL && context->error_message != NULL &&
        strcmp(context->error_code, "OSEO2001") == 0 &&
        strcmp(context->error_message,
               "Maximum active native frame budget exceeded.") == 0;
}

/* Call one side with `used` slots active and restore the real count. */
static OseoResult call_at(
    Entry entry, OseoContext *context, size_t used, size_t argc,
    const OseoValue *a
) {
    const size_t real = context->active_frame_slots;
    const size_t depth = context->call_depth;
    context->active_frame_slots = used;
    OseoResult result = entry(context, oseo_undefined(), argc, a);
    assert(context->active_frame_slots == used);
    assert(context->call_depth == depth);
    context->active_frame_slots = real;
    return result;
}

static size_t heap_in_use(void) {
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
    return (size_t)(unsigned)mallinfo().uordblks;
#pragma GCC diagnostic pop
}

/* The value comparison over the whole operand domain. */
static size_t compare(const Row *row, bool forced, size_t *calls) {
    Fixture fixture;
    fixture_open(&fixture);
    OseoContext *context = &fixture.context;
    context->collect_every_safepoint = forced;
    OseoValue *a = &fixture.slots[VALUE_COUNT];
    OseoValue *control = &fixture.slots[VALUE_COUNT + 4u];
    OseoValue *actual = &fixture.slots[VALUE_COUNT + 5u];
    size_t total = 1u;
    for (size_t p = 0u; p < 4u; p += 1u) total *= pool_count(row->pools[p]);
    /* Forced collection marks the whole heap at each safepoint, so that
     * pass strides over the domain instead of covering it. */
    const size_t step = forced && total > 512u ? total / 509u : 1u;
    size_t mismatches = 0u;
    for (size_t n = 0u; n < total; n += step) {
        size_t rest = n;
        for (size_t p = 0u; p < 4u; p += 1u) {
            const size_t count = pool_count(row->pools[p]);
            a[p] = pool_value(&fixture, row->pools[p], rest % count);
            rest /= count;
        }
        OseoResult c = row->control(context, oseo_undefined(), row->argc, a);
        *control = c.value;
        OseoResult t = row->entry(context, oseo_undefined(), row->argc, a);
        *actual = t.value;
        *calls += 1u;
        if (c.status != t.status ||
            !oseo_internal_same_value(*control, *actual)) {
            if (mismatches == 0u) {
                fprintf(stderr, "%s: first mismatch at %zu\n", row->name, n);
            }
            mismatches += 1u;
        }
        if (!forced && n % 256u == 255u) oseo_collect(context);
    }
    context->collect_every_safepoint = false;
    fixture_close(&fixture);
    return mismatches;
}

static void measure(const Row *row) {
    size_t calls = 0u;
    size_t mismatches = compare(row, false, &calls);
    mismatches += compare(row, true, &calls);

    Fixture fixture;
    fixture_open(&fixture);
    OseoContext *context = &fixture.context;
    context->collect_every_safepoint = false;
    OseoValue *a = &fixture.slots[VALUE_COUNT];
    for (size_t p = 0u; p < 4u; p += 1u) {
        a[p] = pool_value(&fixture, row->pools[p], 0u);
    }
    /* Realm intrinsics the first call materializes are not per-call cost. */
    take(row->control(context, oseo_undefined(), row->argc, a));
    take(row->entry(context, oseo_undefined(), row->argc, a));

    size_t before = context->allocation_attempts;
    take(row->control(context, oseo_undefined(), row->argc, a));
    const size_t c_attempts = context->allocation_attempts - before;
    before = context->allocation_attempts;
    size_t heap = heap_in_use();
    take(row->entry(context, oseo_undefined(), row->argc, a));
    const size_t retained = heap_in_use() - heap;
    const size_t attempts = context->allocation_attempts - before;

    context->observe_specialization = true;
    context->collect_every_safepoint = true;
    const size_t collected = context->collections;
    take(row->entry(context, oseo_undefined(), row->argc, a));
    const size_t collections = context->collections - collected;
    context->collect_every_safepoint = false;
    context->observe_specialization = false;

    size_t room = 0u;
    while (room < 4096u &&
           call_at(row->entry, context, OSEO_MAX_ACTIVE_FRAME_SLOTS - room,
                   row->argc, a).status != OSEO_STATUS_NORMAL) {
        room += 1u;
    }
    const char *outcomes[2][2];
    for (size_t i = 0u; i < 2u; i += 1u) {
        const size_t used = OSEO_MAX_ACTIVE_FRAME_SLOTS - 1u + i;
        OseoResult c = call_at(row->control, context, used, row->argc, a);
        outcomes[i][0] = c.status == OSEO_STATUS_NORMAL ? "normal" : "throw";
        OseoResult t = call_at(row->entry, context, used, row->argc, a);
        outcomes[i][1] = t.status == OSEO_STATUS_NORMAL ? "normal"
            : ceiling_error(context, t) ? "OSEO2001" : "other";
    }
    fixture_close(&fixture);
    printf(
        "{\"unit\":\"%s\",\"symbol\":\"%s\",\"calls\":%zu,"
        "\"mismatches\":%zu,\"cAt65535\":\"%s\",\"entryAt65535\":\"%s\","
        "\"cAt65536\":\"%s\",\"entryAt65536\":\"%s\",\"slotsNeeded\":%zu,"
        "\"cAllocationAttempts\":%zu,\"entryAllocationAttempts\":%zu,"
        "\"entryForcedCollections\":%zu,\"entryRetainedBytes\":%zu}\n",
        row->unit, row->name, calls, mismatches, outcomes[0][0],
        outcomes[0][1], outcomes[1][0], outcomes[1][1], room, c_attempts,
        attempts, collections, retained
    );
}

int main(void) {
    for (size_t i = 0u; i < sizeof(rows) / sizeof(*rows); i += 1u) {
        measure(&rows[i]);
    }
    return 0;
}
