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
#include <limits.h>
#include <math.h>
#include <stdlib.h>

_Static_assert(CHAR_BIT == 8, "scratch widths require octets");

static OseoResult invalid_lease(OseoContext *context) {
    return oseo_internal_throw_error(
        context, OSEO_ERROR_TYPE, "Invalid scratch lease or argument.");
}

static OseoResult invalid_range(OseoContext *context) {
    return oseo_internal_throw_error(
        context, OSEO_ERROR_RANGE, "Scratch lease range exceeded.");
}

static size_t alignment(unsigned width) {
    switch (width) {
        case 8: return _Alignof(uint8_t);
        case 16: return _Alignof(uint16_t);
        case 32: return _Alignof(uint32_t);
        case 64: return _Alignof(uint64_t);
        default: return 0;
    }
}

OseoResult oseo_internal_ffi_lease_acquire(
    OseoContext *context, OseoPrivateLease *lease, unsigned width,
    size_t capacity
) {
    if (context->ffi_lease != NULL || lease->owner != NULL) {
        return invalid_lease(context);
    }
    size_t align = alignment(width);
    size_t stride = width / CHAR_BIT;
    if (!align || capacity > SIZE_MAX / stride ||
        capacity * stride > OSEO_FFI_LEASE_BYTES) {
        return invalid_range(context);
    }
    /* Even an empty borrow has a distinct, naturally aligned address. */
    void *data = oseo_internal_allocate_work_bytes(
        context, capacity ? capacity * stride : stride);
    if (data == NULL || (uintptr_t)data % align != 0) {
        free(data);
        return failure(context, "OSEO2001", "Scratch lease allocation failed.");
    }
    OseoResult token = oseo_internal_symbol_create(context, oseo_undefined());
    if (token.status != OSEO_STATUS_NORMAL) {
        free(data);
        return token;
    }
    *lease = (OseoPrivateLease){
        .owner = context, .token = token.value, .data = data,
        .capacity = capacity, .width = width
    };
    lease->frame = (OseoRootFrame){NULL, &lease->token, 1u};
    oseo_roots_push(context, &lease->frame);
    context->ffi_lease = lease;
    return token;
}

static bool in_range(double value, double maximum) {
    return value >= 0 && value <= maximum && trunc(value) == value;
}

static OseoResult acquire(
    OseoContext *context, OseoPrivateLease *lease, OseoValue count,
    unsigned width
) {
    if (!is_number(count)) return invalid_lease(context);
    double n = number_value(count);
    if (!in_range(n, OSEO_FFI_LEASE_BYTES)) return invalid_range(context);
    return oseo_internal_ffi_lease_acquire(context, lease, width, (size_t)n);
}

OseoResult oseo_private_lease_u8(
    OseoContext *context, OseoPrivateLease *lease, OseoValue count
) {
    return acquire(context, lease, count, 8);
}

OseoResult oseo_private_lease_u16(
    OseoContext *context, OseoPrivateLease *lease, OseoValue count
) {
    return acquire(context, lease, count, 16);
}

OseoResult oseo_private_lease_u32(
    OseoContext *context, OseoPrivateLease *lease, OseoValue count
) {
    return acquire(context, lease, count, 32);
}

OseoResult oseo_private_lease_u64(
    OseoContext *context, OseoPrivateLease *lease, OseoValue count
) {
    return acquire(context, lease, count, 64);
}

static bool owns(
    OseoContext *context, OseoPrivateLease *lease, OseoValue token
) {
    return lease != NULL && context->ffi_lease == lease &&
        lease->owner == context && lease->access == OSEO_LEASE_IDLE &&
        lease->hook == NULL && lease->token == token;
}

/*
 * Moves a lent lease into this activation, which then holds the agent's one
 * lease. Only the entry that the hook entered may do so: its body and
 * wrapper frames lie directly on the adapter's roots. A nested entry that
 * is handed the token has more frames above them.
 */
OseoResult oseo_private_lease_open(
    OseoContext *context, OseoPrivateLease *lease, OseoValue token
) {
    OseoPrivateLease *lender = context->ffi_lease;
    const OseoRootFrame *body = context->roots;
    if (lease->owner != NULL || lender == NULL || lender->hook == NULL ||
        lender->grant == OSEO_LEASE_IDLE || lender->token != token ||
        body == NULL || body->previous == NULL ||
        body->previous->previous != lender->hook) {
        return invalid_lease(context);
    }
    *lease = (OseoPrivateLease){
        .owner = context, .token = token, .data = lender->data,
        .capacity = lender->capacity, .written = lender->written,
        .width = lender->width, .lender = lender, .grant = lender->grant
    };
    lease->frame = (OseoRootFrame){NULL, &lease->token, 1u};
    oseo_roots_push(context, &lease->frame);
    context->ffi_lease = lease;
    return normal(token);
}

OseoResult oseo_private_lease_read(
    OseoContext *context, OseoPrivateLease *lease, OseoValue token,
    OseoValue index
) {
    if (!owns(context, lease, token) || !is_number(index)) {
        return invalid_lease(context);
    }
    double n = number_value(index);
    if (!in_range(n, (double)lease->written) || (size_t)n == lease->written) {
        return invalid_range(context);
    }
    size_t i = (size_t)n;
    uint64_t value;
    switch (lease->width) {
        case 8: value = ((uint8_t *)lease->data)[i]; break;
        case 16: value = ((uint16_t *)lease->data)[i]; break;
        case 32: value = ((uint32_t *)lease->data)[i]; break;
        case 64: value = ((uint64_t *)lease->data)[i]; break;
        default: return invalid_lease(context);
    }
    if (value > UINT64_C(9007199254740991)) return invalid_range(context);
    return normal(oseo_number((double)value));
}

OseoResult oseo_private_lease_write(
    OseoContext *context, OseoPrivateLease *lease, OseoValue token,
    OseoValue index, OseoValue value
) {
    if (!owns(context, lease, token) || !is_number(index) ||
        !is_number(value)) {
        return invalid_lease(context);
    }
    double n = number_value(index);
    double v = number_value(value);
    if (lease->grant == OSEO_LEASE_IN) return invalid_lease(context);
    if (!in_range(n, (double)lease->written) || (size_t)n >= lease->capacity ||
        !in_range(v, OSEO_INDEX_LIMIT)) {
        return invalid_range(context);
    }
    size_t i = (size_t)n;
    switch (lease->width) {
        case 8:
            if (v > UINT8_MAX) return invalid_range(context);
            ((uint8_t *)lease->data)[i] = (uint8_t)v;
            break;
        case 16:
            if (v > UINT16_MAX) return invalid_range(context);
            ((uint16_t *)lease->data)[i] = (uint16_t)v;
            break;
        case 32:
            if (v > UINT32_MAX) return invalid_range(context);
            ((uint32_t *)lease->data)[i] = (uint32_t)v;
            break;
        case 64:
            ((uint64_t *)lease->data)[i] = (uint64_t)v;
            break;
        default: return invalid_lease(context);
    }
    if (i == lease->written) ++lease->written;
    return normal(oseo_undefined());
}

void oseo_private_lease_release(OseoPrivateLease *lease) {
    OseoContext *context = lease->owner;
    /* The storage of a lease that is out is in use by its borrower. */
    if (context == NULL || lease->hook != NULL) return;
    OseoPrivateLease *lender = lease->lender;
    context->ffi_lease = lender;
    oseo_roots_pop(context, &lease->frame);
    if (lender != NULL) {
        /* Without a grant the storage cannot be adopted a second time. */
        lender->written = lease->written;
        lender->grant = OSEO_LEASE_IDLE;
    } else {
        free(lease->data);
    }
    *lease = (OseoPrivateLease){0};
}

OseoResult oseo_private_lease_close(
    OseoContext *context, OseoPrivateLease *lease, OseoValue token
) {
    if (!owns(context, lease, token)) return invalid_lease(context);
    oseo_private_lease_release(lease);
    return normal(oseo_undefined());
}

OseoPrivateLease *oseo_internal_ffi_lease_lookup(
    OseoContext *context, OseoValue token, unsigned width
) {
    OseoPrivateLease *lease = context->ffi_lease;
    return owns(context, lease, token) && lease->width == width ? lease : NULL;
}

bool oseo_internal_ffi_lease_fits(
    const OseoPrivateLease *lease, OseoLeaseAccess access, size_t count
) {
    if (lease == NULL || !lease->owner || lease->access != OSEO_LEASE_IDLE ||
        lease->owner->ffi_lease != lease || lease->hook != NULL ||
        (lease->grant == OSEO_LEASE_IN && access != OSEO_LEASE_IN)) {
        return false;
    }
    switch (access) {
        case OSEO_LEASE_OUT: return count <= lease->capacity;
        case OSEO_LEASE_IN:
        case OSEO_LEASE_INOUT: return count <= lease->written;
        default: return false;
    }
}

void *oseo_internal_ffi_lease_borrow(
    OseoPrivateLease *lease, OseoLeaseAccess access, size_t count
) {
    if (!oseo_internal_ffi_lease_fits(lease, access, count)) return NULL;
    lease->access = access;
    lease->bound = count;
    if (access == OSEO_LEASE_OUT) {
        /* Even a provider that underwrites cannot expose stale storage. */
        memset(lease->data, 0, count * (lease->width / CHAR_BIT));
    }
    return lease->data;
}

bool oseo_internal_ffi_lease_finish(
    OseoPrivateLease *lease, double reported
) {
    if (lease->access == OSEO_LEASE_IDLE) return false;
    OseoLeaseAccess access = lease->access;
    size_t count = lease->bound;
    lease->access = OSEO_LEASE_IDLE;
    lease->bound = 0;
    if (access == OSEO_LEASE_IN) return true;
    lease->written = 0;
    if (!in_range(reported, (double)count)) return false;
    lease->written = (size_t)reported;
    return true;
}

/* A live borrow or a lease that is itself borrowed cannot be lent. */
bool oseo_internal_ffi_lease_lendable(
    const OseoContext *context, const OseoPrivateLease *lease, unsigned width
) {
    return context->ffi_lease == lease && lease->owner == context &&
        lease->access == OSEO_LEASE_IDLE && lease->hook == NULL &&
        lease->lender == NULL && lease->width == width;
}

OseoValue oseo_internal_ffi_lease_lend(
    OseoPrivateLease *lease, const OseoRootFrame *hook, OseoLeaseAccess access
) {
    lease->hook = hook;
    lease->grant = access;
    if (access == OSEO_LEASE_OUT) lease->written = 0;
    return lease->token;
}

void oseo_internal_ffi_lease_reclaim(
    OseoPrivateLease *lease, OseoLeaseAccess access, size_t length
) {
    lease->hook = NULL;
    lease->grant = OSEO_LEASE_IDLE;
    if (access != OSEO_LEASE_IN) lease->written = length;
}
