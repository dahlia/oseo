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

#include "runtime_unicode_table_views.h"

#include <stdio.h>
#include <stdlib.h>

#define REQUIRE(condition) do { \
    if (!(condition)) { \
        fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #condition); \
        abort(); \
    } \
} while (0)

extern OseoResult oseo_private_entry_ffi_unicode_uppercase(
    OseoContext *, OseoValue, size_t, const OseoValue *
);

static OseoResult lookup(
    OseoContext *context, uint32_t code_point, int component
) {
    OseoValue args[] = {oseo_number(code_point), oseo_number(component)};
    return oseo_private_entry_ffi_unicode_uppercase(
        context, oseo_undefined(), 2u, args
    );
}

static bool equal(
    OseoContext *context, uint32_t code_point, int component, int value
) {
    OseoResult result = lookup(context, code_point, component);
    if (result.status == OSEO_STATUS_NORMAL &&
        result.value == oseo_number(value)) return true;
    fprintf(stderr, "Unicode mismatch at U+%06X, component %d (expected %d)\n",
        (unsigned)code_point, component, value);
    return false;
}

static bool compare(
    OseoContext *context, uint32_t code_point, const uint32_t *values
) {
    const OseoUnicodeMapping *mapping =
        oseo_private_unicode_uppercase_find(code_point);
    if (mapping == NULL) return equal(context, code_point, 0, (int)code_point);
    if (!equal(context, code_point, -1, mapping->length)) return false;
    for (int i = 0; i < mapping->length; i++) {
        if (!equal(context, code_point, i, (int)values[mapping->offset + i])) {
            return false;
        }
    }
    return true;
}

int main(void) {
    size_t count, value_count;
    const OseoUnicodeMapping *rows = oseo_private_table_oseo_unicode_uppercase(
        &count
    );
    const uint32_t *values = oseo_private_table_oseo_unicode_mapping_values(
        &value_count
    );
    REQUIRE(count > 0u && value_count > 0u);
    for (size_t i = 0; i < count; i++) {
        // The native lookup must return a pointer into the same array.
        REQUIRE(oseo_private_unicode_uppercase_find(rows[i].code_point) ==
            &rows[i]);
        REQUIRE(rows[i].offset < value_count);
        REQUIRE(rows[i].length <= value_count - rows[i].offset);
    }

    // Bound retention even when the runtime does not collect automatically.
    OseoContext context;
    oseo_context_init(&context, "uppercase", 9u);
    for (uint32_t cp = 0; cp <= UINT32_C(0x10ffff); cp++) {
        if (!compare(&context, cp, values)) return 1;
        if ((cp & UINT32_C(0x3ff)) == UINT32_C(0x3ff)) oseo_collect(&context);
    }

    context.collect_every_safepoint = true;
    uint32_t edges[] = {
        0u, 0x41u, 0x61u, 0xdfu, 0xd800u, 0x10428u, 0x10ffffu,
    };
    for (size_t i = 0; i < sizeof(edges) / sizeof(edges[0]); i++) {
        if (!compare(&context, edges[i], values)) return 1;
    }
    REQUIRE(equal(&context, UINT32_C(0x110000), 0, -2));
    REQUIRE(equal(&context, UINT32_C(0xdf), 2, -2));
    oseo_context_destroy(&context);

    oseo_context_init(&context, "uppercase", 9u);
    REQUIRE(lookup(&context, 0u, -2).status == OSEO_STATUS_THROW);
    oseo_context_destroy(&context);
    puts("Compared 1114112 Unicode code points");
    return 0;
}
