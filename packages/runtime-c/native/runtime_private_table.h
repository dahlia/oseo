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

#ifndef OSEO_RUNTIME_PRIVATE_TABLE_H
#define OSEO_RUNTIME_PRIVATE_TABLE_H

#include "oseo_runtime.h"

/* Declare the view in a header that carries types but no array storage. */
#define OSEO_PRIVATE_TABLE_DECLARE(name, type) \
    const type *oseo_private_table_data_##name( \
        size_t *oseo_table_count_##name \
    )

/*
 * The owner publishes a typed pointer and its actual element count.
 * Taking the address of the array retains its array type in _Generic.
 * This rejects a pointer, mutable elements, or a different element type.
 * The count parameter derives from the array name so it cannot shadow it.
 */
#define OSEO_PRIVATE_TABLE_DEFINE(name, type) \
    _Static_assert(_Generic(&(name), const type (*)[sizeof(name) / \
        sizeof((name)[0])]: 1, default: 0), #name ": const array type"); \
    OSEO_PRIVATE_TABLE_DECLARE(name, type) { \
        *oseo_table_count_##name = sizeof(name) / sizeof((name)[0]); \
        return name; \
    }

bool oseo_private_table_key(OseoValue value, const char *key);
bool oseo_private_table_index(OseoValue value, size_t limit, size_t *index);
OseoResult oseo_private_table_count(OseoContext *context, size_t count);
OseoResult oseo_private_table_invalid(OseoContext *context);
OseoResult oseo_private_table_bigint(
    OseoContext *context, uint64_t magnitude, bool negative
);

#endif
