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

#ifndef OSEO_RUNTIME_PRIVATE_STRING_H
#define OSEO_RUNTIME_PRIVATE_STRING_H

#include "oseo_runtime.h"

/* Activation-owned UTF-16 units in untraced host memory. Initialize to zero. */
typedef struct {
    uint16_t *units;
    size_t length;
    size_t capacity;
} OseoStringBuilder;

typedef enum {
    OSEO_PRIVATE_STRING_OPEN = 0,
    OSEO_PRIVATE_STRING_FINISHED,
    OSEO_PRIVATE_STRING_FAILED,
} OseoPrivateStringState;

typedef struct {
    OseoStringBuilder base;
    uint8_t state;
} OseoPrivateStringBuilder;

/* Reads one raw UTF-16 unit without coercion, allocation, or a safepoint. */
OseoResult oseo_private_string_code_unit(
    OseoContext *context, OseoValue string, OseoValue index
);

/* Reads the primitive String's own UTF-16 count without a safepoint. */
OseoResult oseo_private_string_length(OseoContext *context, OseoValue string);

/* Host growth never collects. A length error can allocate and collect. */
OseoResult oseo_private_string_append_unit(
    OseoContext *context, OseoPrivateStringBuilder *builder, OseoValue unit
);

/* Consumes an open builder and releases its buffer even on heap failure. */
OseoResult oseo_private_string_finish(
    OseoContext *context, OseoPrivateStringBuilder *builder
);

/* The activation exit releases remaining host scratch in every state. */
void oseo_private_string_release(OseoPrivateStringBuilder *builder);

#endif
