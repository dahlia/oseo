/* SPDX-License-Identifier: MIT */
/*
 * Oseo C runtime library.
 *
 * MIT License
 *
 * Copyright (c) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

#include "runtime_internal.h"
#include "runtime_private_arena.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

/* The largest matcher stack has 2^22 entries. Limit bytes separately so
 * a wide record cannot multiply that allowance by its entire width.
 */
#define ARENA_ENTRIES ((size_t)0x400000u)
#define ARRAY_BYTES ((size_t)0x4000000u)

static OseoResult invalid(OseoContext *ctx) {
    return oseo_internal_throw_error(
        ctx, OSEO_ERROR_RANGE, "Invalid work arena access.");
}

static bool index_of(OseoValue value, size_t limit, size_t *out) {
    if (!is_number(value)) return false;
    double n = number_value(value);
    if (!(n >= 0 && n < (double)limit && trunc(n) == n)) return false;
    *out = (size_t)n;
    return true;
}

OseoResult oseo_private_arena_array(
    OseoContext *ctx, OseoPrivateArena *arena, OseoValue index,
    OseoValue bound, OseoValue initial, const struct OseoArenaOwner *owner,
    const OseoArenaLayout *layouts, size_t count
) {
    size_t i, limit, first;
    if (arena->consumed || count > 32 ||
        !index_of(index, count, &i) || arena->arrays[i].layout ||
        !index_of(bound, ARENA_ENTRIES + 1, &limit) ||
        !index_of(initial, ARENA_ENTRIES + 1, &first) || !first ||
        limit > ARRAY_BYTES / layouts[i].size) {
        return invalid(ctx);
    }
    arena->count = count;
    arena->owner = owner;
    arena->arrays[i] = (OseoArenaArray){
        .layout = &layouts[i], .bound = limit, .initial = first
    };
    return normal(oseo_undefined());
}

/* Each successful growth consumes exactly one counted realloc. */
static bool grow(OseoContext *ctx, OseoArenaArray *array) {
    if (array->length < array->capacity) return true;
    size_t cap = array->capacity ? 2 * array->capacity : array->initial;
    if (cap > array->bound) cap = array->bound;
    void *data = oseo_internal_reallocate_work_bytes(
        ctx, array->data, cap * array->layout->size);
    if (!data) return false;
    array->data = data;
    array->capacity = cap;
    return true;
}

/* A compiler with a deferred error status may still request another
 * label after a failed reservation. Leave length and storage unchanged.
 */
OseoResult oseo_private_arena_reserve(
    OseoContext *ctx, OseoPrivateArena *arena, OseoValue which
) {
    size_t i;
    if (arena->consumed || !index_of(which, arena->count, &i)) {
        return invalid(ctx);
    }
    OseoArenaArray *array = &arena->arrays[i];
    if (!array->layout || array->length == array->bound) return invalid(ctx);
    return normal(oseo_boolean(grow(ctx, array)));
}

static const OseoArenaField *locate(
    OseoPrivateArena *arena, OseoValue which, OseoValue index,
    OseoValue field, OseoArenaArray **array, size_t *row, size_t *column
) {
    size_t i;
    if (arena->consumed || !index_of(which, arena->count, &i)) return NULL;
    *array = &arena->arrays[i];
    const OseoArenaLayout *layout = (*array)->layout;
    if (!layout || !index_of(index, (*array)->bound, row) ||
        !index_of(field, layout->count, column)) return NULL;
    return &layout->fields[*column];
}

/* Use the native representation, including on big-endian hosts. The only
 * writer accepts exact Number integers, so every read is exact as well.
 */
#define TRANSFER(T) do { \
    T scalar; \
    if (write) { \
        scalar = (T)value; \
        memcpy(address, &scalar, sizeof scalar); \
    } else { \
        memcpy(&scalar, address, sizeof scalar); \
    } \
    return (double)scalar; \
} while (0)

static double transfer(
    OseoArenaArray *array, size_t row, const OseoArenaField *field,
    bool write, double value
) {
    unsigned char *address =
        array->data + row * array->layout->size + field->offset;
    if (field->is_signed) {
        switch (field->bits) {
            case 8: TRANSFER(int8_t);
            case 16: TRANSFER(int16_t);
            case 32: TRANSFER(int32_t);
            default: TRANSFER(int64_t);
        }
    }
    switch (field->bits) {
        case 8: TRANSFER(uint8_t);
        case 16: TRANSFER(uint16_t);
        case 32: TRANSFER(uint32_t);
        default: TRANSFER(uint64_t);
    }
}
#undef TRANSFER

OseoResult oseo_private_arena_write(
    OseoContext *ctx, OseoPrivateArena *arena, OseoValue which,
    OseoValue index, OseoValue field, OseoValue value
) {
    OseoArenaArray *array;
    size_t row, column;
    const OseoArenaField *f = locate(
        arena, which, index, field, &array, &row, &column);
    if (!f || row > array->length || !is_number(value) ||
        (row == array->length && column != array->pending)) {
        return invalid(ctx);
    }
    double n = number_value(value);
    double end = (double)(UINT64_C(1) << (f->bits == 64 ? 53 :
        f->bits - (unsigned)f->is_signed));
    if (!(n >= (f->is_signed ? -end : 0) && n < end && trunc(n) == n) ||
        n == -0x1p53) return invalid(ctx);
    if (row == array->length && !grow(ctx, array)) {
        return failure(ctx, "OSEO2001", "Work arena growth failed.");
    }
    (void)transfer(array, row, f, true, n);
    if (row == array->length && ++array->pending == array->layout->count) {
        array->pending = 0;
        ++array->length;
    }
    return normal(oseo_undefined());
}

OseoResult oseo_private_arena_read(
    OseoContext *ctx, OseoPrivateArena *arena, OseoValue which,
    OseoValue index, OseoValue field
) {
    OseoArenaArray *array;
    size_t row, column;
    const OseoArenaField *f = locate(
        arena, which, index, field, &array, &row, &column);
    if (!f || row >= array->length) return invalid(ctx);
    return normal(oseo_number(transfer(array, row, f, false, 0)));
}

void *oseo_private_arena_take(OseoPrivateArena *arena, size_t index) {
    if (index >= arena->count) return NULL;
    void *data = arena->arrays[index].data;
    arena->arrays[index].data = NULL;
    return data;
}

void oseo_private_arena_release(OseoPrivateArena *arena) {
    for (size_t i = 0; i < arena->count; ++i) free(arena->arrays[i].data);
    *arena = (OseoPrivateArena){.consumed = true};
}

OseoResult oseo_private_arena_publish(
    OseoContext *ctx, OseoPrivateArena *arena
) {
    if (!arena->owner || arena->consumed) {
        oseo_private_arena_release(arena);
        return invalid(ctx);
    }
    for (size_t i = 0; i < arena->count; ++i) {
        if (!arena->arrays[i].layout || arena->arrays[i].pending) {
            oseo_private_arena_release(arena);
            return invalid(ctx);
        }
    }
    arena->consumed = true;
    OseoResult result = oseo_internal_ffi_handle_prepare(
        ctx, &arena->owner->type);
    if (result.status == OSEO_STATUS_NORMAL) {
        void *address = NULL;
        OseoResult built = arena->owner->finish(ctx, arena, &address);
        if (built.status != OSEO_STATUS_NORMAL) {
            result = built;
        } else if (!address) {
            result = failure(ctx, "OSEO2001", "Missing arena artifact.");
        } else {
            oseo_internal_ffi_handle_adopt(result.value, address);
        }
    }
    oseo_private_arena_release(arena);
    return result;
}
