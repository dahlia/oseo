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

/*
 * Feature-test macros must precede every system header, including the
 * ones runtime_internal.h includes. Like runtime_agent.c, this unit asks
 * for POSIX threads, and only for a mutex.
 */
#if defined(__linux__)
#define _GNU_SOURCE
#elif defined(__APPLE__)
#define _DARWIN_C_SOURCE
#endif

#include "runtime_internal.h"
#include "runtime_private_operation.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#if defined(__linux__) || defined(__APPLE__)
#include <pthread.h>
#define OSEO_COMPLETION_THREADS 1
typedef pthread_mutex_t CompletionMutex;
#else
#define OSEO_COMPLETION_THREADS 0
typedef int CompletionMutex;
#endif

/*
 * The largest result a delivery copies. It is the data block limit of
 * runtime_array_buffer.c, which the result buffer does not pass through
 * because its block is requested separately.
 */
#define OPERATION_RESULT_LIMIT UINT64_C(8589934592)

/*
 * The operation table and completion queue of the completion model that
 * ADR 0039 accepts.
 *
 * Two objects with different lifetimes hold the state. The table belongs
 * to the context and to its thread: it lists every operation record, and
 * the collector traces the roots those records hold. The queue is shared
 * with producers. It maps the token of each published operation to its
 * record, keeps the posted completions in arrival order, and knows whether
 * the owner is waiting. A producer names an operation by queue and token,
 * never by record address, so a post that arrives after its operation was
 * delivered, twice, or after the context is gone finds nothing and is
 * refused without touching freed memory.
 *
 * One mutex guards everything a producer can reach. The owner frees a
 * record only after removing its token under that mutex. The queue is
 * reference counted and outlives the context until the last producer lets
 * go of it.
 */

typedef enum {
    OPERATION_PREPARED = 0,
    OPERATION_PUBLISHED = 1,
    OPERATION_DELIVERING = 2,
} OperationState;

struct OseoOperation {
    /* The table's list of every record. Owning thread only. */
    OseoOperation *previous;
    OseoOperation *next;
    /* The queue's arrival order. Guarded by the queue mutex. */
    OseoOperation *next_posted;
    /* The owner, so a bridge that holds the record needs nothing else. */
    OseoContext *context;
    /*
     * The offer this record was prepared for, until the record is
     * published or abandoned. Owning thread only.
     */
    OseoPrivateOperation *offer;
    const OseoOperationClass *operation_class;
    void *request;
    /* Whether the bridge bound a request, which may itself be NULL. */
    bool bound;
    uint64_t token;
    size_t root_count;
    OperationState state;
    bool cancel_requested;
    /*
     * The completion slot. A producer writes it once under the queue
     * mutex; the owner reads it after taking the record off the queue.
     */
    bool posted;
    OseoCompletionStatus status;
    int32_t detail;
    void *storage;
    size_t count;
    size_t capacity;
    OseoValue roots[];
};

struct OseoCompletionQueue {
    CompletionMutex mutex;
    /* The context holds one reference until it is destroyed. */
    size_t references;
    bool closed;
    /* Published records by token: open addressing, linear probing. */
    OseoOperation **slots;
    size_t slot_capacity;
    size_t slot_count;
    OseoOperation *posted_head;
    OseoOperation *posted_tail;
    /* Set only while the owner is inside, or about to enter, a wait. */
    const OseoClockAdapter *armed_adapter;
    void *armed_state;
    /* Accepted posts whose wakeup the armed adapter refused. */
    uint64_t failed_wakeups;
};

typedef struct {
    /* First, because the scheduler's wrappers read it through the context. */
    const OseoOperationHooks *hooks;
    OseoCompletionQueue *queue;
    OseoOperation *head;
    size_t record_count;
    uint64_t next_token;
    OseoOperationCounts counts;
} OperationTable;

static atomic_size_t live_queues;

/*
 * The offers of the calling thread, innermost first. An offer is on this
 * list exactly while it holds a prepared record, and both ends of that
 * link are touched only by the thread that owns the record's context.
 */
static _Thread_local OseoPrivateOperation *offers;

/* What an offered operation has until a bridge claims it: no result. */
static const OseoOperationClass unclaimed_class = {
    0u, 0u, NULL, NULL, NULL, NULL,
};

#if OSEO_COMPLETION_THREADS
static bool queue_mutex_init(CompletionMutex *mutex) {
    return pthread_mutex_init(mutex, NULL) == 0;
}

static void queue_mutex_destroy(CompletionMutex *mutex) {
    (void)pthread_mutex_destroy(mutex);
}

static void queue_lock(OseoCompletionQueue *queue) {
    (void)pthread_mutex_lock(&queue->mutex);
}

static void queue_unlock(OseoCompletionQueue *queue) {
    (void)pthread_mutex_unlock(&queue->mutex);
}
#else
/* A target without threads has no second thread to exclude. */
static bool queue_mutex_init(CompletionMutex *mutex) {
    *mutex = 0;
    return true;
}

static void queue_mutex_destroy(CompletionMutex *mutex) {
    (void)mutex;
}

static void queue_lock(OseoCompletionQueue *queue) {
    (void)queue;
}

static void queue_unlock(OseoCompletionQueue *queue) {
    (void)queue;
}
#endif

static OperationTable *table_of(const OseoContext *context) {
    return context->ffi_operations;
}

static const OseoOperationHooks operation_hooks;

static size_t slot_home(uint64_t token, size_t capacity) {
    uint64_t mixed = token * UINT64_C(0x9e3779b97f4a7c15);
    return (size_t)(mixed >> 32u) & (capacity - 1u);
}

static void slots_insert(OseoCompletionQueue *queue, OseoOperation *operation) {
    size_t mask = queue->slot_capacity - 1u;
    size_t index = slot_home(operation->token, queue->slot_capacity);
    while (queue->slots[index] != NULL) index = (index + 1u) & mask;
    queue->slots[index] = operation;
    queue->slot_count += 1u;
}

static OseoOperation *slots_find(
    const OseoCompletionQueue *queue,
    uint64_t token
) {
    if (queue->slot_capacity == 0u) return NULL;
    size_t mask = queue->slot_capacity - 1u;
    size_t index = slot_home(token, queue->slot_capacity);
    while (queue->slots[index] != NULL) {
        if (queue->slots[index]->token == token) return queue->slots[index];
        index = (index + 1u) & mask;
    }
    return NULL;
}

/* Removes one present record and closes the gap its probe chain needs. */
static void slots_remove(
    OseoCompletionQueue *queue,
    const OseoOperation *operation
) {
    size_t mask = queue->slot_capacity - 1u;
    size_t hole = slot_home(operation->token, queue->slot_capacity);
    while (queue->slots[hole] != operation) hole = (hole + 1u) & mask;
    for (size_t next = (hole + 1u) & mask;
         queue->slots[next] != NULL;
         next = (next + 1u) & mask) {
        size_t home = slot_home(
            queue->slots[next]->token,
            queue->slot_capacity
        );
        if (((next - home) & mask) >= ((next - hole) & mask)) {
            queue->slots[hole] = queue->slots[next];
            hole = next;
        }
    }
    queue->slots[hole] = NULL;
    queue->slot_count -= 1u;
}

/*
 * Makes room for one more record at half load, so a later publication
 * inserts without allocating. The new array is swapped in under the mutex
 * because a producer may be probing the old one.
 */
static OseoResult slots_reserve(OseoContext *context, OperationTable *table) {
    OseoCompletionQueue *queue = table->queue;
    size_t needed = (table->record_count + 1u) * 2u;
    if (queue->slot_capacity >= needed) return normal(oseo_undefined());
    size_t capacity = queue->slot_capacity == 0u ? 8u : queue->slot_capacity;
    while (capacity < needed) capacity *= 2u;
    OseoOperation **slots = oseo_internal_allocate_work_bytes(
        context,
        capacity * sizeof(*slots)
    );
    if (slots == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Native operation table allocation failed."
        );
    }
    for (size_t index = 0u; index < capacity; index += 1u) {
        slots[index] = NULL;
    }
    queue_lock(queue);
    OseoOperation **previous = queue->slots;
    size_t previous_capacity = queue->slot_capacity;
    queue->slots = slots;
    queue->slot_capacity = capacity;
    queue->slot_count = 0u;
    for (size_t index = 0u; index < previous_capacity; index += 1u) {
        if (previous[index] != NULL) slots_insert(queue, previous[index]);
    }
    queue_unlock(queue);
    free(previous);
    return normal(oseo_undefined());
}

static OseoResult table_ensure(OseoContext *context) {
    if (context->ffi_operations != NULL) return normal(oseo_undefined());
    OperationTable *table =
        oseo_internal_allocate_work_bytes(context, sizeof(*table));
    if (table == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Native operation table allocation failed."
        );
    }
    OseoCompletionQueue *queue =
        oseo_internal_allocate_work_bytes(context, sizeof(*queue));
    if (queue == NULL || !queue_mutex_init(&queue->mutex)) {
        free(queue);
        free(table);
        return failure(
            context,
            "OSEO2001",
            "Native completion queue allocation failed."
        );
    }
    queue->references = 1u;
    queue->closed = false;
    queue->slots = NULL;
    queue->slot_capacity = 0u;
    queue->slot_count = 0u;
    queue->posted_head = NULL;
    queue->posted_tail = NULL;
    queue->armed_adapter = NULL;
    queue->armed_state = NULL;
    queue->failed_wakeups = 0u;
    atomic_fetch_add(&live_queues, 1u);
    table->hooks = &operation_hooks;
    table->queue = queue;
    table->head = NULL;
    table->record_count = 0u;
    table->next_token = 1u;
    table->counts = (OseoOperationCounts){0u, 0u, 0u, 0u, 0u, 0u};
    context->ffi_operations = table;
    return normal(oseo_undefined());
}

static void table_unlink(OperationTable *table, OseoOperation *operation) {
    if (operation->previous != NULL) {
        operation->previous->next = operation->next;
    } else {
        table->head = operation->next;
    }
    if (operation->next != NULL) {
        operation->next->previous = operation->previous;
    }
    table->record_count -= 1u;
}

/* Ends the bridge's part of one record that no producer can reach. */
static void operation_finish(OseoOperation *operation) {
    const OseoOperationClass *operation_class = operation->operation_class;
    if (operation->storage != NULL && operation_class->release != NULL) {
        operation_class->release(operation->storage, operation->capacity);
    }
    operation->storage = NULL;
    if (operation->bound && operation_class->finish != NULL) {
        operation_class->finish(operation->request);
    }
    operation->bound = false;
    operation->request = NULL;
}

/* Ends the link between a record and the offer it was prepared for. */
static void offer_detach(OseoOperation *operation) {
    OseoPrivateOperation *offer = operation->offer;
    if (offer == NULL) return;
    operation->offer = NULL;
    for (OseoPrivateOperation **link = &offers;
         *link != NULL;
         link = &(*link)->outer) {
        if (*link != offer) continue;
        *link = offer->outer;
        break;
    }
    *offer = (OseoPrivateOperation){NULL, NULL, NULL, false};
}

OseoResult oseo_internal_ffi_operation_prepare(
    OseoContext *context,
    const OseoOperationClass *operation_class,
    const OseoValue *roots,
    size_t root_count,
    OseoOperation **operation
) {
    *operation = NULL;
    if (operation_class == NULL ||
        root_count <= OSEO_OPERATION_ROOT_FALLBACK ||
        root_count > OSEO_OPERATION_ROOT_LIMIT) {
        return failure(
            context,
            "OSEO2001",
            "A native operation needs a class, a promise, and a fallback."
        );
    }
    if (context->agent != NULL) {
        return failure(
            context,
            "OSEO2001",
            "A cluster agent cannot own a native operation."
        );
    }
    OseoValue promise_value = roots[OSEO_OPERATION_ROOT_PROMISE];
    if (!is_promise(promise_value) ||
        promise_object(promise_value)->state != OSEO_PROMISE_PENDING ||
        promise_object(promise_value)->native_settlement !=
            OSEO_PROMISE_NATIVE_NONE ||
        tag_of(promise_object(promise_value)->reaction_head) !=
            OSEO_TAG_UNDEFINED) {
        return failure(
            context,
            "OSEO2001",
            "A native operation needs a pending promise without reactions."
        );
    }
    if (!oseo_clock_open(context)) {
        return failure(
            context,
            "OSEO2001",
            "The host clock cannot wake the scheduler for a completion."
        );
    }
    OseoResult result = table_ensure(context);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OperationTable *table = table_of(context);
    result = slots_reserve(context, table);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoOperation *record = oseo_internal_allocate_work_bytes(
        context,
        sizeof(*record) + root_count * sizeof(OseoValue)
    );
    if (record == NULL) {
        return failure(
            context,
            "OSEO2001",
            "Native operation allocation failed."
        );
    }
    record->previous = NULL;
    record->next = table->head;
    record->next_posted = NULL;
    record->context = context;
    record->offer = NULL;
    record->operation_class = operation_class;
    record->request = NULL;
    record->bound = false;
    record->token = table->next_token;
    record->root_count = root_count;
    record->state = OPERATION_PREPARED;
    record->cancel_requested = false;
    record->posted = false;
    record->status = OSEO_COMPLETION_FAILED;
    record->detail = 0;
    record->storage = NULL;
    record->count = 0u;
    record->capacity = 0u;
    for (size_t index = 0u; index < root_count; index += 1u) {
        record->roots[index] = roots[index];
    }
    table->next_token += 1u;
    if (table->head != NULL) table->head->previous = record;
    table->head = record;
    table->record_count += 1u;
    table->counts.prepared += 1u;
    promise_object(promise_value)->native_settlement =
        OSEO_PROMISE_NATIVE_OWNED;
    *operation = record;
    return normal(oseo_undefined());
}

void oseo_internal_ffi_operation_bind(OseoOperation *operation, void *request) {
    operation->request = request;
    operation->bound = true;
}

void oseo_internal_ffi_operation_set_root(
    OseoOperation *operation,
    size_t index,
    OseoValue value
) {
    if (index > OSEO_OPERATION_ROOT_FALLBACK &&
        index < operation->root_count) {
        operation->roots[index] = value;
    }
}

uint64_t oseo_internal_ffi_operation_token(const OseoOperation *operation) {
    return operation->token;
}

OseoContext *oseo_internal_ffi_operation_context(
    const OseoOperation *operation
) {
    return operation->context;
}

OseoCompletionQueue *oseo_internal_ffi_operation_queue(
    const OseoOperation *operation
) {
    /* A record exists only while its context's table and queue do. */
    OseoCompletionQueue *queue = table_of(operation->context)->queue;
    queue_lock(queue);
    queue->references += 1u;
    queue_unlock(queue);
    return queue;
}

OseoOperation *oseo_internal_ffi_operation_claim(
    const OseoOperationClass *operation_class,
    void *request
) {
    OseoPrivateOperation *offer = offers;
    if (operation_class == NULL || offer == NULL || offer->claimed) {
        return NULL;
    }
    offer->claimed = true;
    OseoOperation *operation = offer->operation;
    operation->operation_class = operation_class;
    operation->request = request;
    operation->bound = true;
    return operation;
}

OseoResult oseo_private_operation_offer(
    OseoContext *context,
    OseoPrivateOperation *offer,
    OseoValue promise,
    OseoValue fallback,
    OseoValue state
) {
    if (offer->operation != NULL) {
        return failure(
            context,
            "OSEO2001",
            "A trusted entry offers one native operation at a time."
        );
    }
    const OseoValue roots[3] = {promise, fallback, state};
    OseoOperation *operation = NULL;
    OseoResult result = oseo_internal_ffi_operation_prepare(
        context,
        &unclaimed_class,
        roots,
        3u,
        &operation
    );
    if (result.status != OSEO_STATUS_NORMAL) return result;
    *offer = (OseoPrivateOperation){context, offers, operation, false};
    operation->offer = offer;
    offers = offer;
    /* A context would need 2^53 operations before a token loses a bit. */
    return normal(oseo_number((double)operation->token));
}

OseoResult oseo_private_operation_withdraw(
    OseoContext *context,
    OseoPrivateOperation *offer
) {
    (void)context;
    oseo_private_operation_release(offer);
    return normal(oseo_undefined());
}

OseoResult oseo_private_operation_cancel(
    OseoContext *context,
    OseoValue token
) {
    if (!is_number(token)) return normal(oseo_boolean(false));
    double number = number_value(token);
    /* A token is a positive integer that a Number holds exactly. */
    if (!(number >= 1.0 && number <= 9007199254740991.0) ||
        trunc(number) != number) {
        return normal(oseo_boolean(false));
    }
    return normal(oseo_boolean(
        oseo_internal_ffi_operation_request_cancel(context, (uint64_t)number)
    ));
}

void oseo_private_operation_release(OseoPrivateOperation *offer) {
    if (offer->operation == NULL) return;
    oseo_internal_ffi_operation_abandon(offer->owner, offer->operation);
}

void oseo_internal_ffi_operation_abandon(
    OseoContext *context,
    OseoOperation *operation
) {
    OperationTable *table = table_of(context);
    if (table == NULL || operation->state != OPERATION_PREPARED) return;
    offer_detach(operation);
    table_unlink(table, operation);
    table->counts.prepared -= 1u;
    /*
     * A reaction attached while the operation was prepared reserved its
     * job, so that promise keeps reserving and any trusted code may settle
     * it. A promise without reactions is ordinary again, and its owner may
     * prepare another operation around it.
     */
    OseoPromise *promise =
        promise_object(operation->roots[OSEO_OPERATION_ROOT_PROMISE]);
    promise->native_settlement =
        tag_of(promise->reaction_head) == OSEO_TAG_UNDEFINED
            ? OSEO_PROMISE_NATIVE_NONE
            : OSEO_PROMISE_NATIVE_RELEASED;
    operation_finish(operation);
    free(operation);
}

uint64_t oseo_internal_ffi_operation_publish(
    OseoContext *context,
    OseoOperation *operation
) {
    OperationTable *table = table_of(context);
    if (operation->state != OPERATION_PREPARED) return operation->token;
    offer_detach(operation);
    OseoCompletionQueue *queue = table->queue;
    queue_lock(queue);
    slots_insert(queue, operation);
    queue_unlock(queue);
    operation->state = OPERATION_PUBLISHED;
    table->counts.prepared -= 1u;
    table->counts.in_flight += 1u;
    return operation->token;
}

bool oseo_internal_ffi_operation_request_cancel(
    OseoContext *context,
    uint64_t token
) {
    OperationTable *table = table_of(context);
    if (table == NULL) return false;
    OseoCompletionQueue *queue = table->queue;
    queue_lock(queue);
    OseoOperation *operation = slots_find(queue, token);
    queue_unlock(queue);
    /* Only this thread frees a record, so it is still valid here. */
    if (operation == NULL || operation->cancel_requested) return false;
    operation->cancel_requested = true;
    const OseoOperationClass *operation_class = operation->operation_class;
    if (operation->bound && operation_class->cancel != NULL) {
        operation_class->cancel(operation->request);
    }
    return true;
}

OseoResult oseo_internal_ffi_completion_queue_acquire(
    OseoContext *context,
    OseoCompletionQueue **queue
) {
    *queue = NULL;
    OseoResult result = table_ensure(context);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OseoCompletionQueue *shared = table_of(context)->queue;
    queue_lock(shared);
    shared->references += 1u;
    queue_unlock(shared);
    *queue = shared;
    return normal(oseo_undefined());
}

bool oseo_ffi_completion_post(
    OseoCompletionQueue *queue,
    uint64_t token,
    OseoCompletionStatus status,
    int32_t detail,
    void *storage,
    size_t count,
    size_t capacity
) {
    if (status != OSEO_COMPLETION_OK &&
        status != OSEO_COMPLETION_FAILED &&
        status != OSEO_COMPLETION_CANCELLED) {
        return false;
    }
    queue_lock(queue);
    OseoOperation *operation =
        queue->closed ? NULL : slots_find(queue, token);
    /* Storage the class could never free stays with the producer. */
    bool accepted = operation != NULL && !operation->posted &&
        (storage == NULL || operation->operation_class->release != NULL);
    if (accepted) {
        operation->posted = true;
        operation->status = status;
        operation->detail = detail;
        operation->storage = storage;
        operation->count = count;
        operation->capacity = capacity;
        operation->next_posted = NULL;
        if (queue->posted_tail == NULL) {
            queue->posted_head = operation;
        } else {
            queue->posted_tail->next_posted = operation;
        }
        queue->posted_tail = operation;
        /*
         * The owner disarms under this mutex after its wait returns, so
         * the adapter is open for as long as it is armed. A start is
         * refused unless the adapter has a wakeup facility, so the call
         * fails only when the facility itself does. The post stays
         * accepted then, because the queue already owns the completion
         * and its producer could do nothing with a refusal: the owner
         * delivers it when its wait next returns. ADR 0039 says when that
         * is and why the queue only counts the failure.
         */
        if (queue->armed_adapter != NULL &&
            !queue->armed_adapter->wake(queue->armed_state)) {
            queue->failed_wakeups += 1u;
        }
    }
    queue_unlock(queue);
    return accepted;
}

void oseo_ffi_completion_queue_release(OseoCompletionQueue *queue) {
    queue_lock(queue);
    queue->references -= 1u;
    bool last = queue->references == 0u;
    queue_unlock(queue);
    if (!last) return;
    free(queue->slots);
    queue_mutex_destroy(&queue->mutex);
    free(queue);
    atomic_fetch_sub(&live_queues, 1u);
}

size_t oseo_ffi_completion_live_queues(void) {
    return atomic_load(&live_queues);
}

void oseo_internal_ffi_operation_counts(
    const OseoContext *context,
    OseoOperationCounts *counts
) {
    const OperationTable *table = table_of(context);
    *counts = table == NULL
        ? (OseoOperationCounts){0u, 0u, 0u, 0u, 0u, 0u}
        : table->counts;
    if (table != NULL) {
        /* Posting threads write this one, so it lives with the queue. */
        queue_lock(table->queue);
        counts->failed_wakeups = table->queue->failed_wakeups;
        queue_unlock(table->queue);
    }
}

static bool operations_referenced(const OseoContext *context) {
    const OperationTable *table = table_of(context);
    return table != NULL && table->counts.in_flight != 0u;
}

static bool completions_ready(OseoContext *context) {
    OperationTable *table = table_of(context);
    if (table == NULL) return false;
    queue_lock(table->queue);
    bool ready = table->queue->posted_head != NULL;
    queue_unlock(table->queue);
    return ready;
}

/*
 * Creates the fresh result buffer and copies the bytes. It reports a
 * failed allocation without creating an error object, so the fallback
 * path that follows allocates nothing: the buffer starts empty and its
 * data block is requested here, where a refusal is a plain NULL.
 */
static bool result_buffer_create(
    OseoContext *context,
    const OseoOperation *operation,
    OseoValue *slot
) {
    OseoResult created =
        oseo_internal_array_buffer_create(context, 0.0, 0.0, false);
    if (created.status != OSEO_STATUS_NORMAL) {
        oseo_context_clear_language_error(context);
        return false;
    }
    *slot = created.value;
    if (operation->count == 0u) return true;
    /* A safepoint: the buffer is rooted through `slot`. */
    uint8_t *block =
        oseo_internal_allocate_heap_bytes(context, operation->count);
    if (block == NULL) {
        *slot = oseo_undefined();
        return false;
    }
    memcpy(block, operation->storage, operation->count);
    OseoArrayBuffer *buffer = array_buffer_object(*slot);
    buffer->data = block;
    buffer->byte_length = operation->count;
    return true;
}

static OseoResult completions_deliver(OseoContext *context, bool *delivered) {
    *delivered = false;
    OperationTable *table = table_of(context);
    if (table == NULL) return normal(oseo_undefined());
    OseoCompletionQueue *queue = table->queue;
    queue_lock(queue);
    OseoOperation *operation = queue->posted_head;
    if (operation != NULL) {
        queue->posted_head = operation->next_posted;
        if (queue->posted_head == NULL) queue->posted_tail = NULL;
        slots_remove(queue, operation);
    }
    queue_unlock(queue);
    if (operation == NULL) return normal(oseo_undefined());

    /*
     * The operation is terminal from here: no post, cancellation request,
     * or second delivery can find its token. The record stays on the
     * table's list until the end so the collector keeps tracing its roots
     * while the mapping runs.
     */
    *delivered = true;
    operation->state = OPERATION_DELIVERING;
    table->counts.in_flight -= 1u;
    table->counts.delivered += 1u;
    const OseoOperationClass *operation_class = operation->operation_class;
    OseoCompletionStatus status = operation->status;
    if (status == OSEO_COMPLETION_OK &&
        (operation->count > operation->capacity ||
         operation->count < operation_class->minimum_count ||
         operation->count > operation_class->maximum_count ||
         (uint64_t)operation->count > OPERATION_RESULT_LIMIT ||
         (operation->count != 0u && operation->storage == NULL))) {
        status = OSEO_COMPLETION_INVALID;
    }

    OseoValue arguments[4u + OSEO_OPERATION_ROOT_LIMIT];
    size_t extra = operation->root_count - 2u;
    size_t argument_count = 4u + extra;
    arguments[0] = oseo_number((double)status);
    arguments[1] = oseo_undefined();
    arguments[2] = oseo_number((double)operation->detail);
    arguments[3] = oseo_boolean(operation->cancel_requested);
    for (size_t index = 0u; index < extra; index += 1u) {
        arguments[4u + index] = operation->roots[2u + index];
    }
    OseoRootFrame frame = {NULL, arguments, argument_count};
    oseo_roots_push(context, &frame);
    OseoValue promise = operation->roots[OSEO_OPERATION_ROOT_PROMISE];
    OseoRealmScope scope;
    oseo_internal_realm_enter(
        context,
        &scope,
        promise_object(promise)->realm
    );

    bool fallback = false;
    size_t attempts_at_failure = 0u;
    if (status == OSEO_COMPLETION_OK &&
        !result_buffer_create(context, operation, &arguments[1])) {
        fallback = true;
        attempts_at_failure = context->allocation_attempts;
    }
    /* Terminal cleanup comes before any code that can fail or reenter. */
    operation_finish(operation);
    promise_object(promise)->native_settlement =
        OSEO_PROMISE_NATIVE_RELEASED;

    OseoResult result = normal(oseo_undefined());
    if (fallback) {
        result = oseo_promise_reject_into(
            context,
            promise,
            operation->roots[OSEO_OPERATION_ROOT_FALLBACK]
        );
        table->counts.fallbacks += 1u;
        table->counts.fallback_allocation_attempts =
            context->allocation_attempts - attempts_at_failure;
    } else if (operation_class->settle == NULL) {
        result = status == OSEO_COMPLETION_OK
            ? oseo_promise_resolve_into(context, promise, arguments[1])
            : oseo_promise_reject_into(
                context,
                promise,
                operation->roots[OSEO_OPERATION_ROOT_FALLBACK]
            );
    } else {
        result = operation_class->settle(
            context,
            oseo_undefined(),
            argument_count,
            arguments
        );
        if (result.status == OSEO_STATUS_NORMAL) {
            arguments[1] = result.value;
            result = oseo_promise_resolve_into(context, promise, arguments[1]);
        } else if (!context->has_diagnostic) {
            arguments[1] = result.value;
            oseo_context_clear_language_error(context);
            result = oseo_promise_reject_into(context, promise, arguments[1]);
        }
    }

    oseo_internal_realm_leave(context, &scope);
    oseo_roots_pop(context, &frame);
    table_unlink(table, operation);
    free(operation);
    return result.status == OSEO_STATUS_NORMAL
        ? normal(oseo_undefined())
        : result;
}

static OseoResult completions_wait(
    OseoContext *context,
    bool has_deadline,
    uint64_t deadline
) {
    OseoResult result = oseo_internal_clock_start(context);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    OperationTable *table = table_of(context);
    OseoCompletionQueue *queue = table == NULL ? NULL : table->queue;
    if (queue != NULL) {
        queue_lock(queue);
        if (queue->posted_head != NULL) {
            queue_unlock(queue);
            return normal(oseo_undefined());
        }
        /*
         * A post from here on wakes the adapter. A wakeup that arrives
         * before the wait begins makes that wait return at once.
         */
        queue->armed_adapter = context->clock_adapter;
        queue->armed_state = context->clock_state;
        queue_unlock(queue);
    }
    if (has_deadline) {
        result = oseo_internal_clock_wait_until(context, deadline);
    } else if (context->clock_adapter->wait(context->clock_state, false, 0u) ==
               OSEO_CLOCK_WAIT_FAILED) {
        result = failure(context, "OSEO2001", "The host clock wait failed.");
    }
    if (queue != NULL) {
        queue_lock(queue);
        queue->armed_adapter = NULL;
        queue->armed_state = NULL;
        queue_unlock(queue);
    }
    return result;
}

static void operations_trace(
    const OseoContext *context,
    void (*visit)(OseoValue value, void *state),
    void *state
) {
    const OperationTable *table = table_of(context);
    if (table == NULL) return;
    for (const OseoOperation *operation = table->head;
         operation != NULL;
         operation = operation->next) {
        for (size_t index = 0u; index < operation->root_count; index += 1u) {
            visit(operation->roots[index], state);
        }
    }
}

static void operations_destroy(OseoContext *context) {
    OperationTable *table = table_of(context);
    if (table == NULL) return;
    OseoCompletionQueue *queue = table->queue;
    for (OseoOperation *operation = table->head;
         operation != NULL;
         operation = operation->next) {
        const OseoOperationClass *operation_class =
            operation->operation_class;
        if (operation->state == OPERATION_PUBLISHED &&
            !operation->cancel_requested &&
            operation->bound &&
            operation_class->cancel != NULL) {
            operation->cancel_requested = true;
            operation_class->cancel(operation->request);
        }
    }
    /*
     * Closing forgets every token, so a producer that posts from now on
     * is refused and keeps its own storage. Completions posted before
     * this point are discarded below without a delivery.
     */
    queue_lock(queue);
    queue->closed = true;
    queue->posted_head = NULL;
    queue->posted_tail = NULL;
    for (size_t index = 0u; index < queue->slot_capacity; index += 1u) {
        queue->slots[index] = NULL;
    }
    queue->slot_count = 0u;
    queue->armed_adapter = NULL;
    queue->armed_state = NULL;
    queue_unlock(queue);
    while (table->head != NULL) {
        OseoOperation *operation = table->head;
        table->head = operation->next;
        offer_detach(operation);
        operation_finish(operation);
        free(operation);
    }
    free(table);
    context->ffi_operations = NULL;
    oseo_ffi_completion_queue_release(queue);
}

static const OseoOperationHooks operation_hooks = {
    operations_referenced,
    completions_ready,
    completions_deliver,
    completions_wait,
    operations_trace,
    operations_destroy,
};
