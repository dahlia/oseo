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

#ifndef OSEO_RUNTIME_PRIVATE_REALM_H
#define OSEO_RUNTIME_PRIVATE_REALM_H

#include "oseo_runtime.h"

/*
 * Realm services for trusted generated entries. An entry runs in the realm
 * of the built-in that called it, and every helper uses that realm's
 * intrinsics, so a replaced global never changes the result. Arguments must
 * be rooted by the caller. Misuse by an entry is a host diagnostic, which
 * the entry's own `catch` does not see.
 */

/*
 * Each returns a throw completion that holds a new error. The message must
 * be a String. Creating the error can allocate and collect.
 */
OseoResult oseo_private_realm_throw_error(
    OseoContext *context, OseoValue message
);
OseoResult oseo_private_realm_throw_range_error(
    OseoContext *context, OseoValue message
);
OseoResult oseo_private_realm_throw_syntax_error(
    OseoContext *context, OseoValue message
);
OseoResult oseo_private_realm_throw_type_error(
    OseoContext *context, OseoValue message
);
OseoResult oseo_private_realm_throw_uri_error(
    OseoContext *context, OseoValue message
);

/* Creates a pending promise. Can allocate and collect. */
OseoResult oseo_private_realm_create_promise(OseoContext *context);

/*
 * Settles a promise that oseo_private_realm_create_promise() returned. An
 * entry settles each promise once: a promise has no record that it already
 * follows a thenable, and settling one that is no longer pending does
 * nothing.
 *
 * Resolving runs the steps of a promise resolve function (27.2.1.3.2). An
 * object value therefore has its `then` read once, which can run user code.
 * Any other value fulfills the promise directly. Neither helper reads
 * `then` from the promise being settled.
 */
OseoResult oseo_private_realm_resolve_promise(
    OseoContext *context, OseoValue promise, OseoValue value
);
OseoResult oseo_private_realm_reject_promise(
    OseoContext *context, OseoValue promise, OseoValue reason
);

#endif
