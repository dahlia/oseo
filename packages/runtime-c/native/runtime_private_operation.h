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

#ifndef OSEO_RUNTIME_PRIVATE_OPERATION_H
#define OSEO_RUNTIME_PRIVATE_OPERATION_H

#include "oseo_runtime.h"

/*
 * Native operations for trusted generated entries (ADR 0039). A wrapper
 * that returns a promise offers the operation that will settle it, then
 * calls its start binding. The bridge behind that binding claims the offer
 * with oseo_internal_ffi_operation_claim() from runtime_ffi_completion.h,
 * which is how a provider that a generated adapter calls with C scalars
 * learns its operation and its context. Arguments must be rooted by the
 * caller. Misuse by an entry is a host diagnostic, which the entry's own
 * `catch` does not see.
 */

struct OseoOperation;

/*
 * Zero-initialize once per activation. It holds no managed value: the
 * operation's own record roots the promise, the fallback, and the state.
 * `operation` is set from the offer until the operation is published or
 * abandoned, and the activation is on its thread's offer list for exactly
 * that time.
 */
typedef struct OseoPrivateOperation {
    OseoContext *owner;
    struct OseoPrivateOperation *outer;
    struct OseoOperation *operation;
    bool claimed;
} OseoPrivateOperation;

/*
 * Prepares an operation that owns `promise` and makes it the innermost
 * offer of the calling thread. The promise must be pending, without
 * reactions, and owned by no other operation. `fallback` rejects the
 * promise when the result buffer cannot be allocated, and the mapping of
 * the bridge's class receives `state` as its fifth argument. Returns the
 * token as a Number. Every reservation is made here, so a start binding
 * that follows needs none of its own: it can publish and return a scalar
 * without allocating. An activation offers one operation at a time, and a
 * context that is a cluster agent cannot offer one.
 */
OseoResult oseo_private_operation_offer(
    OseoContext *context, OseoPrivateOperation *offer, OseoValue promise,
    OseoValue fallback, OseoValue state
);

/*
 * Abandons the offered operation if no bridge published it, which releases
 * every reservation and runs the claiming class's `finish`. The promise is
 * then the entry's to settle. Does nothing after publication.
 */
OseoResult oseo_private_operation_withdraw(
    OseoContext *context, OseoPrivateOperation *offer
);

/*
 * Asks the operation with this token to stop and returns whether the
 * request was accepted, as a Boolean. A value that is no token of a
 * published, undelivered, unasked operation returns false.
 */
OseoResult oseo_private_operation_cancel(
    OseoContext *context, OseoValue token
);

/* The entry's common exit: withdraws what the activation still offers. */
void oseo_private_operation_release(OseoPrivateOperation *offer);

#endif
