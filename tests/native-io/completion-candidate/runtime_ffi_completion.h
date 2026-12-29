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

#ifndef OSEO_RUNTIME_FFI_COMPLETION_H
#define OSEO_RUNTIME_FFI_COMPLETION_H

#include "oseo_runtime.h"

/*
 * The completion contract of FFI rollout unit F4-09: operations that a
 * trusted bridge starts on the owning agent and finishes from any thread.
 *
 * This is a candidate. No default runtime asset includes it, and the
 * completion model it implements is the proposed ADR 0039, not an accepted
 * decision. Only the fixture runtime of tests/runtime-ffi-completion.test.ts
 * composes it.
 *
 * An operation is prepared, then either abandoned or published. Preparing
 * reserves everything the rest of its life needs: its token, its roots, its
 * completion slot, and the jobs of the reactions its promise receives. After
 * publication one post from the bridge makes it terminal. The scheduler then
 * delivers it as a task of its own on the owning agent, never inside the call
 * that published it, and the delivery settles the promise once.
 */

typedef struct OseoOperation OseoOperation;
typedef struct OseoCompletionQueue OseoCompletionQueue;

typedef enum {
    OSEO_COMPLETION_OK = 0,
    OSEO_COMPLETION_FAILED = 1,
    OSEO_COMPLETION_CANCELLED = 2,
    /*
     * Never posted. A delivery reports it for an OK post whose count is
     * above its capacity or outside the bounds of its class.
     */
    OSEO_COMPLETION_INVALID = 3,
} OseoCompletionStatus;

/*
 * Maps one terminal completion to the settlement of the operation's
 * promise, in that promise's realm. It has the shape of a private runtime
 * entry so a compiled TypeScript function can be the mapping. The
 * arguments are the status as a Number, a fresh ArrayBuffer for an OK
 * completion and undefined otherwise, the bridge's detail as a Number,
 * whether cancellation was requested as a Boolean, and then the operation's
 * roots after the first two. A normal return resolves the promise with the
 * returned value. A thrown value rejects it. A host diagnostic leaves the
 * promise pending and ends the task with that diagnostic.
 */
typedef OseoResult (*OseoCompletionSettle)(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
);

/*
 * What every operation of one kind shares. A class is static storage that
 * outlives every context that prepares an operation of it.
 */
typedef struct {
    /*
     * Bounds on the count of an OK completion, checked before any copy. A
     * count above the runtime's ArrayBuffer data limit is invalid whatever
     * the maximum says.
     */
    size_t minimum_count;
    size_t maximum_count;
    /*
     * Frees result storage a post handed over. It runs exactly once for
     * each accepted post with storage, on the owning thread. A class
     * without it carries no results: a post with storage is refused.
     */
    void (*release)(void *storage, size_t capacity);
    /*
     * Asks the producer to stop. It runs on the owning thread, at most
     * once per operation, with no runtime lock held, and only between
     * publication and `finish`. The completion may already be posted.
     * Like `finish`, it runs only for an operation the bridge bound.
     */
    void (*cancel)(void *request);
    /*
     * The operation left the table: it was abandoned, delivered, or
     * discarded at teardown. It runs exactly once for a bound operation,
     * on the owning thread, and the runtime never passes `request` again.
     * An operation abandoned before it was bound runs no hook.
     */
    void (*finish)(void *request);
    /* NULL resolves with the bytes and rejects with the fallback value. */
    OseoCompletionSettle settle;
} OseoOperationClass;

/* The promise the delivery settles. It must be pending and unobserved. */
#define OSEO_OPERATION_ROOT_PROMISE ((size_t)0u)
/* The reason used when the result buffer cannot be allocated. */
#define OSEO_OPERATION_ROOT_FALLBACK ((size_t)1u)
#define OSEO_OPERATION_ROOT_LIMIT ((size_t)8u)

/*
 * Owning thread. Reserves the token, the roots, the completion slot, and
 * the queue, and marks the promise so each reaction reserves its job when
 * it attaches. It fails with a host diagnostic and reserves nothing when
 * an allocation fails, when the host clock has no cross-thread wakeup, or
 * when the context is an agent of a cluster.
 */
OseoResult oseo_internal_ffi_operation_prepare(
    OseoContext *context,
    const OseoOperationClass *operation_class,
    const OseoValue *roots,
    size_t root_count,
    OseoOperation **operation
);

/*
 * Owning thread, before publication. The bridge's state for the hooks.
 * Binding is what enables them, so a bridge whose state is static may
 * bind NULL and still receive `cancel` and `finish`.
 */
void oseo_internal_ffi_operation_bind(OseoOperation *operation, void *request);

/* Owning thread. Replaces a root after the first two without allocating. */
void oseo_internal_ffi_operation_set_root(
    OseoOperation *operation,
    size_t index,
    OseoValue value
);

/* The token, which no other operation of this context ever receives. */
uint64_t oseo_internal_ffi_operation_token(const OseoOperation *operation);

/* Owning thread, before publication only. Releases every reservation. */
void oseo_internal_ffi_operation_abandon(
    OseoContext *context,
    OseoOperation *operation
);

/* Owning thread. Allocation-free and infallible. Returns the token. */
uint64_t oseo_internal_ffi_operation_publish(
    OseoContext *context,
    OseoOperation *operation
);

/*
 * Owning thread. Records the request and runs the class's `cancel` hook.
 * It returns false and does nothing for a token that is unknown, already
 * delivered, or already asked. The terminal state still comes from the
 * producer's post.
 */
bool oseo_internal_ffi_operation_request_cancel(
    OseoContext *context,
    uint64_t token
);

/*
 * Owning thread. Returns the context's queue with one reference for the
 * caller, who releases it once its last producer has stopped. The queue
 * outlives the context for as long as a reference remains.
 */
OseoResult oseo_internal_ffi_completion_queue_acquire(
    OseoContext *context,
    OseoCompletionQueue **queue
);

/*
 * Any thread. Makes the operation terminal. An accepted post hands
 * `storage` to the queue and returns true. A refused post returns false
 * and leaves `storage` with the caller: the token is unknown or already
 * delivered, it already has a post, the context is gone, or the post
 * carries storage for a class that has no `release`.
 */
bool oseo_ffi_completion_post(
    OseoCompletionQueue *queue,
    uint64_t token,
    OseoCompletionStatus status,
    int32_t detail,
    void *storage,
    size_t count,
    size_t capacity
);

/* Any thread. Drops one reference from `queue_acquire`. */
void oseo_ffi_completion_queue_release(OseoCompletionQueue *queue);

/* Queues that some reference still keeps alive, in the whole process. */
size_t oseo_ffi_completion_live_queues(void);

/* Counts for one context. Every field is zero before the first prepare. */
typedef struct {
    /* Prepared and neither abandoned nor published. */
    size_t prepared;
    /* Published and not yet delivered or discarded. */
    size_t in_flight;
    uint64_t delivered;
    /* Deliveries that used the fallback reason. */
    uint64_t fallbacks;
    /*
     * Allocation attempts of the last fallback delivery, from the failed
     * result allocation through settlement and reaction enqueueing.
     */
    size_t fallback_allocation_attempts;
} OseoOperationCounts;

void oseo_internal_ffi_operation_counts(
    const OseoContext *context,
    OseoOperationCounts *counts
);

/*
 * The scheduler's side. The event loop, the collector, and context
 * teardown call these; a bridge does not.
 */

/* True while a published operation still awaits its delivery. */
bool oseo_internal_ffi_operations_referenced(const OseoContext *context);

/* True when a posted completion awaits its delivery task. */
bool oseo_internal_ffi_completions_ready(OseoContext *context);

/*
 * Delivers the oldest posted completion and settles its promise. The
 * caller runs it as a task of its own and drains promise jobs afterwards.
 */
OseoResult oseo_internal_ffi_completions_deliver(
    OseoContext *context,
    bool *delivered
);

/*
 * Blocks until a completion is posted or the deadline in scheduler
 * milliseconds passes. It returns at once when one is already posted.
 */
OseoResult oseo_internal_ffi_completions_wait(
    OseoContext *context,
    bool has_deadline,
    uint64_t deadline
);

/* Visits every root of every operation the context still holds. */
void oseo_internal_ffi_operations_trace(
    const OseoContext *context,
    void (*visit)(OseoValue value, void *state),
    void *state
);

/*
 * Ends every operation without settling a promise: it asks each one in
 * flight to cancel, releases posted storage, closes the queue so later
 * posts are refused, and drops the context's reference.
 */
void oseo_internal_ffi_operations_destroy(OseoContext *context);

#endif
