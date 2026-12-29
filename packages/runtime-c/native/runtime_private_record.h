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

#ifndef OSEO_RUNTIME_PRIVATE_RECORD_H
#define OSEO_RUNTIME_PRIVATE_RECORD_H

#include "oseo_runtime.h"

/* As many slots as a registration may declare. */
#define OSEO_FFI_RECORD_SLOTS 64u

typedef enum {
    /* A String, a Symbol, or a private name. */
    OSEO_RECORD_KEY,
    OSEO_RECORD_VALUE,
    /* A callable, or undefined when the slot is empty. */
    OSEO_RECORD_CALLABLE
} OseoRecordSlot;

/* One registration. Its address identifies the entry that may open it. */
typedef struct {
    size_t count;
    OseoRecordSlot slots[OSEO_FFI_RECORD_SLOTS];
} OseoRecordLayout;

/* The generated unit of the trusted entry is the only definition. */
#define OSEO_FFI_RECORD(id) extern const OseoRecordLayout oseo_ffi_record_##id

struct OseoPrivateRecord;

/* Zero-initialize once per activation. It roots nothing: the native owner
 * keeps the slots alive until the hook that lent them returns. */
typedef struct {
    struct OseoPrivateRecord *record;
} OseoPrivateRecordView;

/* The generated unit supplies the layouts that the entry was granted. */
OseoResult oseo_private_record_adopt(
    OseoContext *, OseoPrivateRecordView *, OseoValue token,
    const OseoRecordLayout *const *granted, size_t count);
OseoResult oseo_private_record_length(
    OseoContext *, OseoPrivateRecordView *, OseoValue token);
OseoResult oseo_private_record_key(
    OseoContext *, OseoPrivateRecordView *, OseoValue token, OseoValue index);
OseoResult oseo_private_record_value(
    OseoContext *, OseoPrivateRecordView *, OseoValue token, OseoValue index);
OseoResult oseo_private_record_has_callable(
    OseoContext *, OseoPrivateRecordView *, OseoValue token, OseoValue index);
/* Calls the slot's function with this receiver and no arguments. */
OseoResult oseo_private_record_call(
    OseoContext *, OseoPrivateRecordView *, OseoValue token, OseoValue index,
    OseoValue receiver);
/* Hands the native owner its result for one key before returning. */
OseoResult oseo_private_record_answer(
    OseoContext *, OseoPrivateRecordView *, OseoValue token, OseoValue index,
    OseoValue value);
void oseo_private_record_release(OseoPrivateRecordView *);

#endif
