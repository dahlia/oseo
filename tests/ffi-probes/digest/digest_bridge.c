#include "digest_bridge.h"
#include "runtime_ffi_completion.h"
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

void *digest_provider_create(void);
void digest_provider_free(void *);
int digest_provider_update(void *, const unsigned char *, size_t);
int digest_provider_final(void *, unsigned char *);

DigestCounts digest_counts;
struct digest_context { void *state; };

digest_context *digest_create(void) {
    digest_context *context = malloc(sizeof(*context));
    if (!context) return NULL;
    context->state = digest_provider_create();
    if (!context->state) {
        free(context);
        return NULL;
    }
    digest_counts.created++;
    digest_counts.contexts++;
    return context;
}

static void dispose(void *state) {
    if (state) {
        digest_provider_free(state);
        digest_counts.freed++;
    }
}

void digest_free(digest_context *context) {
    dispose(context->state);
    free(context);
    digest_counts.closed++;
}

int digest_update(digest_context *context, const unsigned char *data,
    size_t n) {
    return !context->state || !digest_provider_update(context->state, data, n);
}

int digest_final(digest_context *context, unsigned char *out, size_t capacity,
    int *count) {
    if (!context->state || capacity < 32) return 1;
    if (!digest_provider_final(context->state, out)) return 1;
    *count = 32;
    digest_counts.hashes++;
    return 0;
}

/* The worker owns a single queue slot. No handle, JS value or borrowed
 * range survives in it. finish joins even on teardown before freeing it. */
typedef struct {
    OseoCompletionQueue *queue;
    uint64_t token;
} Ticket;

typedef struct {
    pthread_t thread;
    int running;
    Ticket *ticket;
    void *state;
    int mode;
    size_t length;
    unsigned char input[];
} Job;

static void release(void *storage, size_t capacity) {
    (void)capacity;
    free(storage);
    digest_counts.released++;
}

static void finish(void *request) {
    Job *job = request;
    if (!job) return;
    if (job->running && pthread_join(job->thread, NULL)) abort();
    dispose(job->state);
    free(job->ticket);
    free(job);
    digest_counts.finished++;
}

static const OseoOperationClass digest_class = {
    .minimum_count = 32, .maximum_count = 32,
    .release = release, .finish = finish
};

static void post(Ticket ticket, void *storage, size_t count, size_t capacity) {
    OseoCompletionStatus status =
        storage ? OSEO_COMPLETION_OK : OSEO_COMPLETION_FAILED;
    if (!oseo_ffi_completion_post(ticket.queue, ticket.token, status, 0,
            storage, count, capacity) && storage) {
        release(storage, capacity);
    }
    oseo_ffi_completion_queue_release(ticket.queue);
}

static void *produce(void *request) {
    Job *job = request;
    unsigned char digest[32];
    unsigned char *out = NULL;
    size_t capacity = job->mode == SHORT_STORAGE ? 31 : 32;
    size_t count = job->mode == SHORT_COUNT ? 31 : 32;
    if (job->mode != PROVIDER_FAILURE &&
        digest_provider_update(job->state, job->input, job->length) &&
        digest_provider_final(job->state, digest)) {
        digest_counts.hashes++;
        out = malloc(capacity);
        if (out) {
            digest_counts.results++;
            memcpy(out, digest, capacity);
        }
    }
    post(*job->ticket, out, count, capacity);
    return NULL;
}

/* A failed preparation needs only the already reserved delivery. */
static Ticket publish(Job *job) {
    OseoOperation *operation =
        oseo_internal_ffi_operation_claim(&digest_class, job);
    if (!operation) abort();
    Ticket ticket;
    ticket.queue = oseo_internal_ffi_operation_queue(operation);
    ticket.token = oseo_internal_ffi_operation_publish(
        oseo_internal_ffi_operation_context(operation), operation);
    return ticket;
}

void digest_failed(void) {
    post(publish(NULL), NULL, 0, 0);
}

int digest_start(digest_context *context, const unsigned char *data,
    size_t size, int mode) {
    Job *job = mode == QUEUE_FAILURE || size > SIZE_MAX - sizeof(Job)
        ? NULL : malloc(sizeof(Job) + size);
    if (!job) return 1;
    digest_counts.jobs++;
    job->running = 0;
    job->state = NULL;
    job->ticket = mode == START_FAILURE ? NULL : malloc(sizeof(Ticket));
    if (!job->ticket) {
        finish(job);
        return 1;
    }
    job->length = size;
    job->mode = mode;
    if (size) memcpy(job->input, data, size);
    digest_counts.copied += size;
    /* Move ownership before publication. Closing the handle frees only
     * its shell from here on. The operation's finish owns the context. */
    job->state = context->state;
    context->state = NULL;
    *job->ticket = publish(job);
    digest_counts.submissions++;
    if (mode == SUBMIT_FAILURE ||
        pthread_create(&job->thread, NULL, produce, job)) {
        post(*job->ticket, NULL, 0, 0);
    } else {
        job->running = 1;
    }
    return 0;
}
