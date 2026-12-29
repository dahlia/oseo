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
#include <math.h>
#include <stdlib.h>

/*
 * Rooted value records. A native site lends a bounded list of managed
 * values to the entry that its hook calls. The slots stay in a root frame
 * that the runtime owns, and the entry names them by a token and an index.
 */

static OseoResult invalid_record(OseoContext *context) {
    return oseo_internal_throw_error(
        context, OSEO_ERROR_TYPE, "Invalid value record or argument.");
}

/*
 * The record's own charge. The base covers this structure in the site's
 * frame and the helper frame that a call or an answer runs under.
 */
static size_t record_cost(const OseoPrivateRecord *record) {
    return OSEO_CALLABLE_FRAME_COST(
        OSEO_CALLABLE_FRAME_BASE_SLOTS + record->frame.slot_count);
}

static bool admits(OseoRecordSlot slot, OseoValue value) {
    switch (slot) {
        case OSEO_RECORD_KEY:
            return is_string(value) || is_symbol(value) ||
                is_private_name(value);
        case OSEO_RECORD_VALUE:
            /* The heap also holds environments, private names, and other
             * kinds that are not language values. */
            return tag_of(value) == OSEO_TAG_HEAP
                ? is_object(value) || is_string(value) || is_symbol(value) ||
                    is_bigint(value)
                : tag_of(value) != OSEO_TAG_UNINITIALIZED;
        case OSEO_RECORD_CALLABLE:
            return is_callable(value) || tag_of(value) == OSEO_TAG_UNDEFINED;
        default:
            return false;
    }
}

static bool fits(
    const OseoPrivateRecord *record, const OseoRecordLayout *layout,
    const OseoValue *values, size_t count
) {
    if (record->owner != NULL || count == 0u || count > layout->count ||
        layout->count > OSEO_FFI_RECORD_SLOTS) return false;
    for (size_t i = 0; i < count; ++i) {
        if (!admits(layout->slots[i], values[i])) return false;
    }
    return true;
}

bool oseo_internal_ffi_record_lend(
    OseoContext *context, OseoPrivateRecord *record,
    const OseoRecordLayout *layout, const OseoValue *values, size_t count,
    OseoRecordAnswer answer, OseoValue *token, OseoHookResult *refused
) {
    *refused = (OseoHookResult){
        .status = OSEO_HOOK_REFUSED, .value = oseo_undefined()
    };
    /* As in a hook, nothing else in the context is safe to touch there. */
    if (context->ffi_thread != oseo_internal_ffi_hook_thread() ||
        context->ffi_collecting) return false;
    refused->status = OSEO_HOOK_THROW;
    if (!fits(record, layout, values, count)) {
        (void)failure(context, "OSEO3001",
            "A native value record breaks its registered layout.");
        return false;
    }
    /* The token and the realm follow the declared slots. */
    record->frame = (OseoRootFrame){NULL, NULL, count + 2u};
    if (oseo_frame_enter(context, record_cost(record)).status !=
        OSEO_STATUS_NORMAL) return false;
    /* This allocation never collects, so `values` may still be unrooted. */
    OseoValue *slots = oseo_internal_allocate_work_bytes(
        context, record->frame.slot_count * sizeof(*slots));
    if (slots == NULL) {
        oseo_frame_leave(context, record_cost(record));
        (void)failure(
            context, "OSEO2001", "Value record allocation failed.");
        return false;
    }
    memcpy(slots, values, count * sizeof(*slots));
    slots[count] = oseo_undefined();
    slots[count + 1u] = context->realm_record;
    record->frame.slots = slots;
    oseo_roots_push(context, &record->frame);
    OseoResult created = oseo_internal_symbol_create(
        context, oseo_undefined());
    if (created.status != OSEO_STATUS_NORMAL) {
        oseo_roots_pop(context, &record->frame);
        free(slots);
        oseo_frame_leave(context, record_cost(record));
        refused->value = created.value;
        return false;
    }
    slots[count] = created.value;
    record->owner = context;
    record->outer = context->ffi_record;
    record->layout = layout;
    record->count = count;
    record->answer = answer;
    record->adopted = false;
    record->view = NULL;
    context->ffi_record = record;
    *token = created.value;
    return true;
}

OseoValue oseo_internal_ffi_record_slot(
    const OseoPrivateRecord *record, size_t index
) {
    return record->frame.slots[index];
}

void oseo_internal_ffi_record_reclaim(OseoPrivateRecord *record) {
    OseoContext *context = record->owner;
    if (context == NULL) return;
    if (record->view != NULL) record->view->record = NULL;
    /* A site may reclaim its records in any order, and may have rooted its
     * result above this one by now. */
    OseoPrivateRecord **lent = &context->ffi_record;
    while (*lent != NULL && *lent != record) lent = &(*lent)->outer;
    if (*lent != NULL) *lent = record->outer;
    OseoRootFrame **link = &context->roots;
    while (*link != NULL && *link != &record->frame) link = &(*link)->previous;
    if (*link != NULL) *link = record->frame.previous;
    free(record->frame.slots);
    oseo_frame_leave(context, record_cost(record));
    *record = (OseoPrivateRecord){0};
}

/*
 * Whether the running body belongs to the entry that the hook called with
 * this record on top of the roots. Its body, wrapper, and adapter frames then
 * lie directly on the record's. An entry that is reached from there has more
 * frames in between. A lease that the body opened first sits above them.
 */
static bool entered_with(
    const OseoContext *context, const OseoPrivateRecord *record
) {
    const OseoRootFrame *frame = context->roots;
    if (context->ffi_lease != NULL && frame == &context->ffi_lease->frame) {
        frame = frame->previous;
    }
    for (int i = 0; i < 3 && frame != NULL; ++i) frame = frame->previous;
    return frame == &record->frame;
}

/* The scope checks. None of them reads a declared slot. */
static bool in_scope(
    const OseoContext *context, const OseoPrivateRecord *record,
    OseoValue token
) {
    return record != NULL && context->ffi_record == record &&
        record->owner == context &&
        record->frame.slots[record->count] == token &&
        record->frame.slots[record->count + 1u] == context->realm_record;
}

OseoResult oseo_private_record_adopt(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    const OseoRecordLayout *const *granted, size_t count
) {
    OseoPrivateRecord *record = context->ffi_record;
    if (view->record != NULL || !in_scope(context, record, token) ||
        record->adopted || !entered_with(context, record)) {
        return invalid_record(context);
    }
    for (size_t i = 0; i < count; ++i) {
        if (granted[i] != record->layout) continue;
        record->adopted = true;
        record->view = view;
        view->record = record;
        return normal(token);
    }
    return invalid_record(context);
}

void oseo_private_record_release(OseoPrivateRecordView *view) {
    if (view->record == NULL) return;
    /* The record stays adopted, so the token cannot open it again. */
    view->record->view = NULL;
    view->record = NULL;
}

/* Find one slot of the declared kind. NULL leaves a thrown error behind. */
static const OseoValue *slot_at(
    OseoContext *context, const OseoPrivateRecordView *view, OseoValue token,
    OseoValue index, OseoRecordSlot kind, OseoResult *thrown
) {
    const OseoPrivateRecord *record = view->record;
    if (!in_scope(context, record, token) || !is_number(index)) {
        *thrown = invalid_record(context);
        return NULL;
    }
    double n = number_value(index);
    if (!(n >= 0 && n < (double)record->count) || trunc(n) != n) {
        *thrown = oseo_internal_throw_error(
            context, OSEO_ERROR_RANGE, "Value record index exceeded.");
        return NULL;
    }
    if (record->layout->slots[(size_t)n] != kind) {
        *thrown = invalid_record(context);
        return NULL;
    }
    return &record->frame.slots[(size_t)n];
}

OseoResult oseo_private_record_length(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token
) {
    if (!in_scope(context, view->record, token)) return invalid_record(context);
    return normal(oseo_number((double)view->record->count));
}

OseoResult oseo_private_record_key(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    OseoValue index
) {
    OseoResult thrown;
    const OseoValue *slot = slot_at(
        context, view, token, index, OSEO_RECORD_KEY, &thrown);
    if (slot == NULL) return thrown;
    /* A private name is not a language value. It can only be answered. */
    return is_private_name(*slot) ? invalid_record(context) : normal(*slot);
}

OseoResult oseo_private_record_value(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    OseoValue index
) {
    OseoResult thrown;
    const OseoValue *slot = slot_at(
        context, view, token, index, OSEO_RECORD_VALUE, &thrown);
    return slot == NULL ? thrown : normal(*slot);
}

OseoResult oseo_private_record_has_callable(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    OseoValue index
) {
    OseoResult thrown;
    const OseoValue *slot = slot_at(
        context, view, token, index, OSEO_RECORD_CALLABLE, &thrown);
    return slot == NULL ? thrown : normal(oseo_boolean(is_callable(*slot)));
}

OseoResult oseo_private_record_call(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    OseoValue index, OseoValue receiver
) {
    OseoResult thrown;
    const OseoValue *slot = slot_at(
        context, view, token, index, OSEO_RECORD_CALLABLE, &thrown);
    if (slot == NULL) return thrown;
    /* An empty slot throws there, as any call of undefined does. */
    return oseo_call_function(
        context, *slot, receiver, 0u, NULL, oseo_undefined());
}

OseoResult oseo_private_record_answer(
    OseoContext *context, OseoPrivateRecordView *view, OseoValue token,
    OseoValue index, OseoValue value
) {
    OseoResult thrown;
    const OseoValue *slot = slot_at(
        context, view, token, index, OSEO_RECORD_KEY, &thrown);
    if (slot == NULL) return thrown;
    const OseoPrivateRecord *record = view->record;
    if (record->answer == NULL) return invalid_record(context);
    OseoResult answered = record->answer(
        context, record, (size_t)number_value(index), value);
    return answered.status == OSEO_STATUS_NORMAL
        ? normal(oseo_undefined()) : answered;
}
