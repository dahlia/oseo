/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

#if defined(__linux__)
#define _GNU_SOURCE
#elif defined(__APPLE__)
#define _DARWIN_C_SOURCE
#endif

#include "deterministic-completion.h"

#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#define JOB_LIMIT 64u

/*
 * One started operation. The runtime's record holds one reference, which
 * the class's `finish` hook drops, and the producer holds another until
 * its last post attempt. A gated thread can therefore outlive the
 * context that started its job.
 */
typedef struct Job {
    struct Job *next_waiting;
    OseoCompletionQueue *queue;
    OseoOperation *operation;
    uint64_t token;
    DeterministicCompletionPlan plan;
    unsigned char *snapshot;
    size_t snapshot_size;
    atomic_size_t references;
    atomic_bool cancel_requested;
    pthread_t thread;
    bool has_thread;
    bool published;
    bool posted;
} Job;

static OseoContext *bound_context;
static OseoCompletionQueue *bound_queue;
static OseoOperation *bound_operation;
static DeterministicCompletionPlan bound_plan;
static bool bound_planned;
static bool bound_published;
static int started_status;
static uint64_t started_token;
static Job *reserved_job;
static Job *waiting_head;
static Job *waiting_tail;
static Job *jobs[JOB_LIMIT];
static size_t job_count;
static int last_tag;
static OseoCompletionSettle selected_settle;

static pthread_mutex_t gate_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t gate_condition = PTHREAD_COND_INITIALIZER;
static bool gate_open;

static atomic_size_t count_reserved;
static atomic_size_t count_published;
static atomic_size_t count_accepted;
static atomic_size_t count_refused;
static atomic_size_t count_storage_allocated;
static atomic_size_t count_storage_released;
static atomic_size_t count_storage_returned;
static atomic_size_t count_cancel_requests;
static atomic_size_t count_finished;
static atomic_size_t count_jobs_live;

static void job_release(Job *job) {
    if (atomic_fetch_sub(&job->references, 1u) != 1u) return;
    free(job->snapshot);
    free(job);
    atomic_fetch_sub(&count_jobs_live, 1u);
}

/* One post attempt. The producer keeps storage the queue refuses. */
static bool job_post_once(Job *job) {
    const DeterministicCompletionPlan *plan = &job->plan;
    OseoCompletionStatus status = plan->status;
    if (plan->honor_cancel && atomic_load(&job->cancel_requested)) {
        status = OSEO_COMPLETION_CANCELLED;
    }
    unsigned char *storage = NULL;
    size_t capacity = 0u;
    if (status == OSEO_COMPLETION_OK && plan->capacity != 0u) {
        capacity = plan->capacity;
        storage = malloc(capacity);
        if (storage == NULL) abort();
        for (size_t index = 0u; index < capacity; index += 1u) {
            storage[index] = job->snapshot_size == 0u
                ? 0u
                : (unsigned char)~job->snapshot[index % job->snapshot_size];
        }
        atomic_fetch_add(&count_storage_allocated, 1u);
    }
    bool accepted = oseo_ffi_completion_post(
        job->queue,
        job->token,
        status,
        plan->detail,
        storage,
        status == OSEO_COMPLETION_OK ? plan->count : 0u,
        capacity
    );
    if (accepted) {
        atomic_fetch_add(&count_accepted, 1u);
    } else {
        atomic_fetch_add(&count_refused, 1u);
        if (storage != NULL) {
            free(storage);
            atomic_fetch_add(&count_storage_returned, 1u);
        }
    }
    return accepted;
}

/* The producer's whole part: one post, or two for a duplicate plan. */
static bool job_post(Job *job) {
    bool accepted = job_post_once(job);
    if (job->plan.duplicate) (void)job_post_once(job);
    job_release(job);
    return accepted;
}

static void *early_thread(void *argument) {
    (void)job_post(argument);
    return NULL;
}

static void *gated_thread(void *argument) {
    (void)pthread_mutex_lock(&gate_mutex);
    while (!gate_open) (void)pthread_cond_wait(&gate_condition, &gate_mutex);
    (void)pthread_mutex_unlock(&gate_mutex);
    (void)job_post(argument);
    return NULL;
}

static void class_release(void *storage, size_t capacity) {
    (void)capacity;
    free(storage);
    atomic_fetch_add(&count_storage_released, 1u);
}

static void class_cancel(void *request) {
    Job *job = request;
    atomic_store(&job->cancel_requested, true);
    atomic_fetch_add(&count_cancel_requests, 1u);
}

static void class_finish(void *request) {
    Job *job = request;
    job->operation = NULL;
    if (reserved_job == job) reserved_job = NULL;
    atomic_fetch_add(&count_finished, 1u);
    if (!job->published) {
        /*
         * An abandoned start has no producer to drop the second reference,
         * and the list has no later use for the job, so its place is free
         * for the next reservation.
         */
        job_release(job);
        for (size_t index = 0u; index < job_count; index += 1u) {
            if (jobs[index] != job) continue;
            job_count -= 1u;
            jobs[index] = jobs[job_count];
            job_release(job);
            break;
        }
    }
    job_release(job);
}

static OseoResult class_settle(
    OseoContext *context,
    OseoValue receiver,
    size_t argument_count,
    const OseoValue *arguments
) {
    return selected_settle(context, receiver, argument_count, arguments);
}

const OseoOperationClass deterministic_completion_class = {
    1u,
    16u,
    class_release,
    class_cancel,
    class_finish,
    class_settle,
};

void deterministic_completion_set_settle(OseoCompletionSettle settle) {
    selected_settle = settle;
}

bool deterministic_completion_open(OseoContext *context) {
    OseoCompletionQueue *queue = NULL;
    OseoResult result =
        oseo_internal_ffi_completion_queue_acquire(context, &queue);
    if (result.status != OSEO_STATUS_NORMAL) return false;
    bound_context = context;
    bound_queue = queue;
    (void)pthread_mutex_lock(&gate_mutex);
    gate_open = false;
    (void)pthread_mutex_unlock(&gate_mutex);
    return true;
}

void deterministic_completion_join(void) {
    for (size_t index = 0u; index < job_count; index += 1u) {
        if (!jobs[index]->has_thread) continue;
        (void)pthread_join(jobs[index]->thread, NULL);
        jobs[index]->has_thread = false;
    }
}

void deterministic_completion_close(void) {
    deterministic_completion_open_gate();
    deterministic_completion_join();
    /* Jobs the scheduler never reached have a producer reference left. */
    for (size_t index = 0u; index < job_count; index += 1u) {
        Job *job = jobs[index];
        if (job->published && !job->posted) job_release(job);
        job_release(job);
    }
    job_count = 0u;
    waiting_head = NULL;
    waiting_tail = NULL;
    reserved_job = NULL;
    bound_operation = NULL;
    bound_context = NULL;
    if (bound_queue != NULL) oseo_ffi_completion_queue_release(bound_queue);
    bound_queue = NULL;
}

void deterministic_completion_bind(
    OseoOperation *operation,
    const DeterministicCompletionPlan *plan
) {
    bound_operation = operation;
    bound_plan = *plan;
    bound_planned = true;
    bound_published = false;
}

bool deterministic_completion_unbind(void) {
    bound_operation = NULL;
    bound_planned = false;
    return bound_published;
}

int deterministic_completion_started(uint64_t *token) {
    *token = started_token;
    return started_status;
}

void deterministic_completion_open_gate(void) {
    (void)pthread_mutex_lock(&gate_mutex);
    gate_open = true;
    (void)pthread_cond_broadcast(&gate_condition);
    (void)pthread_mutex_unlock(&gate_mutex);
}

bool deterministic_completion_post_held(uint64_t token) {
    for (size_t index = 0u; index < job_count; index += 1u) {
        Job *job = jobs[index];
        if (job->token != token || !job->published || job->posted) continue;
        if (job->plan.mode != DETERMINISTIC_COMPLETION_HELD) return false;
        job->posted = true;
        return job_post(job);
    }
    return false;
}

void deterministic_completion_counts(DeterministicCompletionCounts *counts) {
    counts->reserved = atomic_load(&count_reserved);
    counts->published = atomic_load(&count_published);
    counts->accepted = atomic_load(&count_accepted);
    counts->refused = atomic_load(&count_refused);
    counts->storage_allocated = atomic_load(&count_storage_allocated);
    counts->storage_released = atomic_load(&count_storage_released);
    counts->storage_returned = atomic_load(&count_storage_returned);
    counts->cancel_requests = atomic_load(&count_cancel_requests);
    counts->finished = atomic_load(&count_finished);
    counts->jobs_live = atomic_load(&count_jobs_live);
}

int completion_last_tag(void) {
    return last_tag;
}

/* The job's own storage: a copy of the caller's bytes. NULL on failure. */
static Job *job_create(const unsigned char *snapshot, size_t size) {
    Job *job = malloc(sizeof(*job));
    unsigned char *copy = malloc(size == 0u ? 1u : size);
    if (job == NULL || copy == NULL) {
        free(job);
        free(copy);
        return NULL;
    }
    if (size != 0u) memcpy(copy, snapshot, size);
    job->next_waiting = NULL;
    job->queue = bound_queue;
    job->operation = NULL;
    job->token = 0u;
    job->plan = bound_plan;
    job->snapshot = copy;
    job->snapshot_size = size;
    /* The record, the producer, and this file's own list. */
    atomic_init(&job->references, 3u);
    atomic_init(&job->cancel_requested, false);
    job->has_thread = false;
    job->published = false;
    job->posted = false;
    return job;
}

/* Enters a job whose operation is bound to it into this file's list. */
static void job_reserve(Job *job, OseoOperation *operation) {
    job->operation = operation;
    job->token = oseo_internal_ffi_operation_token(operation);
    jobs[job_count] = job;
    job_count += 1u;
    atomic_fetch_add(&count_reserved, 1u);
    atomic_fetch_add(&count_jobs_live, 1u);
}

static void job_publish(Job *job, OseoContext *context);

int completion_reserve(
    int tag,
    const unsigned char *snapshot,
    size_t size,
    uint64_t *token
) {
    last_tag = tag;
    if (bound_operation == NULL || reserved_job != NULL) return 2;
    if (bound_plan.reserve_status != 0) return bound_plan.reserve_status;
    if (job_count == JOB_LIMIT) return 3;
    Job *job = job_create(snapshot, size);
    if (job == NULL) return 4;
    oseo_internal_ffi_operation_bind(bound_operation, job);
    job_reserve(job, bound_operation);
    reserved_job = job;
    *token = job->token;
    return 0;
}

void completion_publish(uint64_t token) {
    Job *job = reserved_job;
    if (job == NULL || job->token != token) abort();
    reserved_job = NULL;
    job_publish(job, bound_context);
}

/*
 * The one-call start. Nothing here comes from the test's binding except
 * the plan: the claim supplies the operation, and the operation supplies
 * the context to publish in and the queue to post to.
 */
int completion_start(int tag, const unsigned char *snapshot, size_t size) {
    last_tag = tag;
    started_token = 0u;
    started_status = 2;
    if (!bound_planned || bound_operation != NULL) return started_status;
    started_status = bound_plan.reserve_status;
    if (started_status != 0) return started_status;
    started_status = 3;
    if (job_count == JOB_LIMIT) return started_status;
    Job *job = job_create(snapshot, size);
    started_status = 4;
    if (job == NULL) return started_status;
    OseoOperation *operation = oseo_internal_ffi_operation_claim(
        &deterministic_completion_class,
        job
    );
    if (operation == NULL) {
        free(job->snapshot);
        free(job);
        started_status = 5;
        return started_status;
    }
    /* From here the class's `finish` hook owns the job's cleanup. */
    job_reserve(job, operation);
    OseoContext *context = oseo_internal_ffi_operation_context(operation);
    OseoCompletionQueue *queue = oseo_internal_ffi_operation_queue(operation);
    if (context != bound_context || queue != bound_queue) abort();
    oseo_ffi_completion_queue_release(queue);
    started_status = bound_plan.claim_status;
    if (started_status != 0) return started_status;
    started_token = job->token;
    job_publish(job, context);
    return 0;
}

static void job_publish(Job *job, OseoContext *context) {
    job->published = true;
    bound_published = true;
    (void)oseo_internal_ffi_operation_publish(context, job->operation);
    atomic_fetch_add(&count_published, 1u);
    switch (job->plan.mode) {
    case DETERMINISTIC_COMPLETION_INLINE:
        job->posted = true;
        (void)job_post(job);
        break;
    case DETERMINISTIC_COMPLETION_SUBMIT_FAILS:
        job->posted = true;
        job->plan.status = OSEO_COMPLETION_FAILED;
        (void)job_post(job);
        break;
    case DETERMINISTIC_COMPLETION_THREAD_EARLY:
        job->posted = true;
        if (pthread_create(&job->thread, NULL, early_thread, job) != 0) {
            abort();
        }
        (void)pthread_join(job->thread, NULL);
        break;
    case DETERMINISTIC_COMPLETION_THREAD_GATED:
        job->posted = true;
        if (pthread_create(&job->thread, NULL, gated_thread, job) != 0) {
            abort();
        }
        job->has_thread = true;
        break;
    case DETERMINISTIC_COMPLETION_ON_WAIT:
        if (waiting_tail == NULL) {
            waiting_head = job;
        } else {
            waiting_tail->next_waiting = job;
        }
        waiting_tail = job;
        break;
    case DETERMINISTIC_COMPLETION_HELD:
    default:
        break;
    }
}

int completion_cancel(uint64_t token) {
    return oseo_internal_ffi_operation_request_cancel(bound_context, token)
        ? 1
        : 0;
}

static OseoClockWaitResult completion_wait(
    void *state,
    bool has_deadline,
    uint64_t deadline
) {
    Job *job = waiting_head;
    if (job == NULL) {
        return deterministic_clock_adapter.wait(state, has_deadline, deadline);
    }
    waiting_head = job->next_waiting;
    if (waiting_head == NULL) waiting_tail = NULL;
    job->posted = true;
    (void)job_post(job);
    /* The post asked for a wakeup; this return is that wakeup. */
    atomic_store(&((DeterministicClock *)state)->pending_wakeup, false);
    return OSEO_CLOCK_WAIT_WAKEUP;
}

static bool completion_monotonic(void *state, uint64_t *nanoseconds) {
    return deterministic_clock_adapter.monotonic(state, nanoseconds);
}

static bool completion_real_time(void *state, double *milliseconds) {
    return deterministic_clock_adapter.real_time(state, milliseconds);
}

static bool completion_wake(void *state) {
    return deterministic_clock_adapter.wake(state);
}

static void completion_describe(
    void *state,
    OseoClockCapabilities *capabilities
) {
    deterministic_clock_adapter.describe(state, capabilities);
}

static void completion_close(void *state) {
    deterministic_clock_adapter.close(state);
}

const OseoClockAdapter deterministic_completion_adapter = {
    completion_monotonic,
    completion_real_time,
    completion_wait,
    completion_wake,
    completion_describe,
    completion_close,
};
