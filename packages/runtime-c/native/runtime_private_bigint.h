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


#ifndef OSEO_RUNTIME_PRIVATE_BIGINT_H
#define OSEO_RUNTIME_PRIVATE_BIGINT_H

#include "oseo_runtime.h"

#define OSEO_BIGINT_VIEW_COUNT 2u

/*
 * Each active view roots an immutable BigInt and a fresh Symbol token.
 * Zero-initialize this record at a stable address for the entry's lifetime.
 * Limbs are little-endian base-2^30 digits. Zero exposes one zero digit.
 */
typedef struct {
    OseoContext *owner;
    OseoRootFrame frame;
    OseoValue slots[2u * OSEO_BIGINT_VIEW_COUNT];
    size_t count;
} OseoPrivateBigIntViews;

OseoResult oseo_private_bigint_open(
    OseoContext *, OseoPrivateBigIntViews *, OseoValue integer);
OseoResult oseo_private_bigint_limb_count(
    OseoContext *, OseoPrivateBigIntViews *, OseoValue view);
OseoResult oseo_private_bigint_limb_at(
    OseoContext *, OseoPrivateBigIntViews *, OseoValue view, OseoValue index);
OseoResult oseo_private_bigint_is_negative(
    OseoContext *, OseoPrivateBigIntViews *, OseoValue view);
/* Accepts the current entry's u32 scratch token and consumes both leases. */
OseoResult oseo_private_bigint_publish(
    OseoContext *, OseoPrivateBigIntViews *, OseoValue scratch,
    OseoValue count, OseoValue negative);
void oseo_private_bigint_release(OseoPrivateBigIntViews *);

#endif
