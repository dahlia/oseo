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

#ifndef OSEO_RUNTIME_PRIVATE_ARENA_H
#define OSEO_RUNTIME_PRIVATE_ARENA_H

#include "oseo_runtime.h"
#include <stddef.h>

#define OSEO_ARENA_RECORD(T, bytes, alignment) \
    _Static_assert(sizeof(T) == bytes && _Alignof(T) == alignment, \
        #T " arena layout")
#define OSEO_ARENA_FIELD(T, member, at, type) \
    _Static_assert(offsetof(T, member) == at && \
        _Generic(&((T *)0)->member, type *: 1, default: 0), \
        #T "." #member " arena field")

typedef struct {
    size_t offset;
    unsigned bits;
    bool is_signed;
} OseoArenaField;

typedef struct {
    size_t size;
    size_t count;
    const OseoArenaField *fields;
} OseoArenaLayout;

typedef struct {
    const OseoArenaLayout *layout;
    unsigned char *data;
    size_t bound;
    size_t initial;
    size_t capacity;
    size_t length;
    /* Only complete records are readable. The next is written in order. */
    size_t pending;
} OseoArenaArray;

struct OseoArenaOwner;

/* One zero-initialized activation. No field roots a managed value. */
typedef struct OseoPrivateArena {
    const struct OseoArenaOwner *owner;
    OseoArenaArray arrays[32];
    size_t count;
    bool consumed;
} OseoPrivateArena;

OseoResult oseo_private_arena_array(
    OseoContext *, OseoPrivateArena *, OseoValue index, OseoValue bound,
    OseoValue initial, const struct OseoArenaOwner *,
    const OseoArenaLayout *, size_t count);
OseoResult oseo_private_arena_reserve(
    OseoContext *, OseoPrivateArena *, OseoValue array);
OseoResult oseo_private_arena_write(
    OseoContext *, OseoPrivateArena *, OseoValue array, OseoValue index,
    OseoValue field, OseoValue value);
OseoResult oseo_private_arena_read(
    OseoContext *, OseoPrivateArena *, OseoValue array, OseoValue index,
    OseoValue field);
OseoResult oseo_private_arena_publish(OseoContext *, OseoPrivateArena *);
void *oseo_private_arena_take(OseoPrivateArena *, size_t index);
void oseo_private_arena_release(OseoPrivateArena *);

#endif
