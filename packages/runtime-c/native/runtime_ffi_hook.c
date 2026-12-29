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
#include <stdatomic.h>

/*
 * Reverse entries: the checks a generated adapter runs around a call from
 * one registered native site into a private entry.
 */

/*
 * Threads are numbered on first use and a number is never reused, so a
 * thread that starts after a context's thread ended cannot pass for it.
 */
static _Atomic uint64_t next_thread;
static _Thread_local uint64_t this_thread;

uint64_t oseo_internal_ffi_hook_thread(void) {
    if (this_thread == 0u) {
        this_thread = 1u + atomic_fetch_add_explicit(
            &next_thread, UINT64_C(1), memory_order_relaxed);
    }
    return this_thread;
}

static OseoHookResult thrown(OseoResult result) {
    return (OseoHookResult){
        .status = OSEO_HOOK_THROW, .value = result.value
    };
}

/*
 * The adapter's own charge. The base covers its native frame and the rest
 * covers the roots in it. The entry's wrapper charges itself separately.
 */
static size_t adapter_cost(const OseoHookCall *call) {
    return OSEO_CALLABLE_FRAME_COST(
        OSEO_CALLABLE_FRAME_BASE_SLOTS + call->frame.slot_count);
}

bool oseo_internal_ffi_hook_enter(
    OseoContext *context, const OseoHookContract *contract,
    OseoHookCall *call, OseoValue *roots, const OseoValue *values,
    size_t count, OseoPrivateLease *lease, OseoHookResult *refused
) {
    *refused = (OseoHookResult){
        .status = OSEO_HOOK_REFUSED, .value = oseo_undefined()
    };
    /* `ffi_thread` never changes after initialization, so another thread
     * may read it. Nothing else in the context is safe to touch there. */
    if (context->ffi_thread != oseo_internal_ffi_hook_thread() ||
        context->ffi_collecting) return false;
    if (count != contract->values ||
        (lease != NULL) != (contract->access != OSEO_LEASE_IDLE) ||
        (lease != NULL &&
            !oseo_internal_ffi_lease_lendable(context, lease, contract->width))
    ) {
        *refused = thrown(failure(context, "OSEO3001",
            "A native hook call breaks its registered contract."));
        return false;
    }
    size_t rooted = count + (lease != NULL ? 1u : 0u);
    call->frame = (OseoRootFrame){NULL, roots, rooted};
    call->lease = lease;
    OseoResult charged = oseo_frame_enter(context, adapter_cost(call));
    if (charged.status != OSEO_STATUS_NORMAL) {
        *refused = thrown(charged);
        return false;
    }
    for (size_t i = 0; i < count; ++i) roots[i] = values[i];
    if (lease != NULL) {
        roots[count] = oseo_internal_ffi_lease_lend(
            lease, &call->frame, contract->access);
    }
    oseo_roots_push(context, &call->frame);
    return true;
}

/* Judge a normal completion. False means that the contract does not list it. */
static bool settle(
    const OseoHookContract *contract, size_t written, OseoHookResult *result
) {
    if (contract->result == OSEO_HOOK_VALUE) return true;
    if (!is_number(result->value)) return false;
    if (contract->result == OSEO_HOOK_NUMBER) return true;
    double reported = number_value(result->value);
    result->value = oseo_undefined();
    if (trunc(reported) != reported) return false;
    if (reported < 0) {
        if (-reported > (double)contract->failures) return false;
        result->status = OSEO_HOOK_DECLINED;
        result->failure = (unsigned)-reported;
        return true;
    }
    if (reported > (double)written) return false;
    result->length = (size_t)reported;
    return true;
}

OseoHookResult oseo_internal_ffi_hook_leave(
    OseoContext *context, const OseoHookContract *contract,
    OseoHookCall *call, OseoResult completion
) {
    OseoHookResult result = {
        .status = OSEO_HOOK_NORMAL, .value = completion.value
    };
    bool writable = contract->access == OSEO_LEASE_OUT ||
        contract->access == OSEO_LEASE_INOUT;
    if (completion.status != OSEO_STATUS_NORMAL) {
        result.status = OSEO_HOOK_THROW;
    } else if (!settle(
        contract, writable ? call->lease->written : 0u, &result)) {
        result = thrown(failure(context, "OSEO3001",
            "A private entry returned a result its hook does not declare."));
    }
    oseo_roots_pop(context, &call->frame);
    if (call->lease != NULL) {
        /* Only a declared success leaves a readable output prefix. */
        oseo_internal_ffi_lease_reclaim(
            call->lease, contract->access, result.length);
    }
    oseo_frame_leave(context, adapter_cost(call));
    return result;
}
