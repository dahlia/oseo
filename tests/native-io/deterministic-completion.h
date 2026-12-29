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

#ifndef OSEO_DETERMINISTIC_COMPLETION_H
#define OSEO_DETERMINISTIC_COMPLETION_H

#include "deterministic-clock.h"
#include "runtime_ffi_completion.h"

/*
 * The deterministic completion source of FFI rollout unit F4-09. It is
 * the bridge of one probe operation, and a test scripts every terminal
 * state it can reach.
 *
 * A start has one of two forms, each made of generated adapter calls into
 * this file. In the first, `completion_reserve` takes the operation the
 * test bound, copies the caller's bytes into storage the job owns, and
 * reports the token, and `completion_publish` publishes it. In the second,
 * `completion_start` claims the operation its caller offered through
 * runtime_private_operation.h and does both in one call. That form learns
 * its operation, its context, and its queue from the claim alone.
 *
 * A published job then follows the plan: it posts before the publishing
 * call returns, from this thread or from another one; it leaves the post
 * to the next scheduler wait, to a gated thread, or to the test; or it
 * reports a failed submission as a terminal completion.
 *
 * A successful result holds each byte of the snapshot inverted. The class
 * accepts one to sixteen result bytes, so a plan can report a count that
 * the delivery must refuse.
 *
 * Every function except a gated thread's own post runs on the thread that
 * owns the context. The counters are atomic because those threads write
 * some of them.
 */

typedef enum {
    /* The scheduler's next wait posts it, in publication order. */
    DETERMINISTIC_COMPLETION_ON_WAIT = 0,
    /* `completion_publish` posts it before it returns. */
    DETERMINISTIC_COMPLETION_INLINE = 1,
    /* Another thread posts it and is joined before publish returns. */
    DETERMINISTIC_COMPLETION_THREAD_EARLY = 2,
    /* Another thread posts it once the gate opens. */
    DETERMINISTIC_COMPLETION_THREAD_GATED = 3,
    /* Submission fails after publication: a FAILED post with `detail`. */
    DETERMINISTIC_COMPLETION_SUBMIT_FAILS = 4,
    /* Only `deterministic_completion_post_held` posts it. */
    DETERMINISTIC_COMPLETION_HELD = 5,
} DeterministicCompletionMode;

typedef struct {
    DeterministicCompletionMode mode;
    OseoCompletionStatus status;
    int32_t detail;
    /* The count an OK post reports, and the bytes it really allocates. */
    size_t count;
    size_t capacity;
    /* The start reports this nonzero status and keeps nothing. */
    int reserve_status;
    /* A post after a cancellation request reports CANCELLED instead. */
    bool honor_cancel;
    /* The producer posts a second time; the queue must refuse it. */
    bool duplicate;
    /*
     * `completion_start` claims the offer, then reports this nonzero
     * status without publishing, so the offer's owner has to abandon it.
     */
    int claim_status;
} DeterministicCompletionPlan;

typedef struct {
    size_t reserved;
    size_t published;
    size_t accepted;
    size_t refused;
    size_t storage_allocated;
    /* Freed by the class's release hook, which the delivery task runs. */
    size_t storage_released;
    /* Freed by the producer after a refused post. */
    size_t storage_returned;
    size_t cancel_requests;
    size_t finished;
    size_t jobs_live;
} DeterministicCompletionCounts;

extern const OseoOperationClass deterministic_completion_class;

/*
 * The clock adapter to install with `oseo_context_set_clock`. Its state
 * is a DeterministicClock; a wait first posts the oldest ON_WAIT job and
 * returns a wakeup, and otherwise is the deterministic clock's own wait.
 */
extern const OseoClockAdapter deterministic_completion_adapter;

/* Selects the mapping every later operation of the class settles with. */
void deterministic_completion_set_settle(OseoCompletionSettle settle);

/* Takes the source's queue reference for `context`. False on failure. */
bool deterministic_completion_open(OseoContext *context);

/*
 * Joins every producer thread and drops the queue reference. The context
 * may already be destroyed.
 */
void deterministic_completion_close(void);

/*
 * The plan the next start consumes. `completion_reserve` takes
 * `operation`; with NULL the start is `completion_start`, which claims
 * the operation its caller offered.
 */
void deterministic_completion_bind(
    OseoOperation *operation,
    const DeterministicCompletionPlan *plan
);

/* Clears the binding. True when the start published an operation. */
bool deterministic_completion_unbind(void);

/* The status the last start returned, and its token or zero. */
int deterministic_completion_started(uint64_t *token);

/* Lets every gated thread post; `close` joins them. */
void deterministic_completion_open_gate(void);

/* Joins the producer threads started so far. */
void deterministic_completion_join(void);

/* Posts one HELD job from this thread. False when the post was refused. */
bool deterministic_completion_post_held(uint64_t token);

void deterministic_completion_counts(DeterministicCompletionCounts *counts);

/* The bridge's entry points, which the generated adapters call. */
int completion_reserve(
    int tag,
    const unsigned char *snapshot,
    size_t size,
    uint64_t *token
);
void completion_publish(uint64_t token);
int completion_start(int tag, const unsigned char *snapshot, size_t size);
int completion_cancel(uint64_t token);
int completion_last_tag(void);

#endif
