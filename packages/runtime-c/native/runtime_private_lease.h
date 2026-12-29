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

#ifndef OSEO_RUNTIME_PRIVATE_LEASE_H
#define OSEO_RUNTIME_PRIVATE_LEASE_H

#include "oseo_runtime.h"

#define OSEO_FFI_LEASE_BYTES 65536u

typedef enum {
    OSEO_LEASE_IDLE, OSEO_LEASE_IN, OSEO_LEASE_OUT, OSEO_LEASE_INOUT
} OseoLeaseAccess;

/* Zero-initialize once per activation. Only the token is a managed value.
 * The frame roots it until explicit release or the entry's common exit.
 * All counts are elements. Only [0, written) may be read.
 */
typedef struct OseoPrivateLease {
    OseoContext *owner;
    OseoRootFrame frame;
    OseoValue token;
    void *data;
    size_t capacity;
    size_t written;
    unsigned width;
    OseoLeaseAccess access;
    size_t bound;
    /* A lease that a hook lends is out while `hook` names the adapter's
     * roots. `grant` is the declared access until the storage comes back.
     * The entry's own record names its `lender` and never frees. */
    const OseoRootFrame *hook;
    struct OseoPrivateLease *lender;
    OseoLeaseAccess grant;
} OseoPrivateLease;

OseoResult oseo_private_lease_u8(
    OseoContext *, OseoPrivateLease *, OseoValue capacity);
OseoResult oseo_private_lease_u16(
    OseoContext *, OseoPrivateLease *, OseoValue capacity);
OseoResult oseo_private_lease_u32(
    OseoContext *, OseoPrivateLease *, OseoValue capacity);
OseoResult oseo_private_lease_u64(
    OseoContext *, OseoPrivateLease *, OseoValue capacity);
/* Adopts the lease lent to the entry that a hook entered directly. */
OseoResult oseo_private_lease_open(
    OseoContext *, OseoPrivateLease *, OseoValue token);
OseoResult oseo_private_lease_read(
    OseoContext *, OseoPrivateLease *, OseoValue token, OseoValue index);
OseoResult oseo_private_lease_write(
    OseoContext *, OseoPrivateLease *, OseoValue token, OseoValue index,
    OseoValue value);
OseoResult oseo_private_lease_close(
    OseoContext *, OseoPrivateLease *, OseoValue token);
void oseo_private_lease_release(OseoPrivateLease *);

#endif
