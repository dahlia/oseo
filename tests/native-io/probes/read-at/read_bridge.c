#define _GNU_SOURCE
#include "read_bridge.h"
#include "runtime_ffi_completion.h"
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

OseoResult oseo_private_entry_ffi_read_settle(
    OseoContext *, OseoValue, size_t, const OseoValue *);

ReadProbe probe;

/* Only the owning thread changes the handle and lease counts. A new open
 * file description starts at zero, as required by DISPATCH_IO_RANDOM. */
struct read_file {
    int fd;
    unsigned owners;
};

read_file *read_open(void) {
    read_file *file = malloc(sizeof(*file));
    if (!file) return NULL;
    int flags = probe.mode == BAD_FD || probe.mode == LOSE_ERROR
        ? O_WRONLY : O_RDONLY;
    int fd = open(probe.path, flags | O_CLOEXEC);
    struct stat st;
    if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode)) {
        if (fd >= 0) close(fd);
        free(file);
        return NULL;
    }
    probe.descriptor = fd;
    *file = (read_file){fd, 1};
    return file;
}

void read_close(read_file *file) {
    if (--file->owners) return;
    if (close(file->fd)) abort();
    probe.closes++;
    free(file);
}

_Static_assert(sizeof(off_t) == 8 && (off_t)-1 < 0, "signed 64-bit off_t");

int read_fits(off_t offset, size_t length) {
    return offset >= 0 && length && length <= 65536 &&
        length - 1 <= (uint64_t)(INT64_MAX - offset);
}

typedef struct {
    OseoCompletionQueue *queue;
    uint64_t token;
    read_file *file;
    off_t offset;
    size_t length;
    void *buffer;
    pthread_t thread;
    int running;
    int paused, resume;
    int cancelled, committed;
    unsigned leases;
    void *platform;
} Read;

/* One fixture process has one slot. Only the owner sees the operation. */
static Read *slot;
static OseoOperation *offer;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;

/* The driver pauses the producer at a specific boundary, without sleeps. */
static void pause_read(Read *job) {
    pthread_mutex_lock(&lock);
    job->paused = 1;
    pthread_cond_broadcast(&changed);
    while (!job->resume) pthread_cond_wait(&changed, &lock);
    pthread_mutex_unlock(&lock);
}

int read_wait(void) {
    if (!slot->running) return 0;
    pthread_mutex_lock(&lock);
    while (!slot->paused) pthread_cond_wait(&changed, &lock);
    pthread_mutex_unlock(&lock);
    return 1;
}

void read_resume(void) {
    pthread_mutex_lock(&lock);
    slot->resume = 1;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
}

static int cancelled(Read *job) {
    pthread_mutex_lock(&lock);
    int stop = job->cancelled;
    pthread_mutex_unlock(&lock);
    return stop;
}

/* A cancel borrows this platform request outside the commitment lock.
 * Withdraw it and wait out any such call before reclaiming its storage. */
static void platform_cancel(void *platform);

static int hold_platform(void) {
    return probe.mode == ACTIVE_CANCEL || probe.mode == ACTIVE_TEARDOWN;
}

static void expose(Read *job, void *platform) {
    pthread_mutex_lock(&lock);
    job->platform = platform;
    int stop = job->cancelled;
    pthread_mutex_unlock(&lock);
    /* An abort during setup had no platform object to borrow. */
    if (stop) platform_cancel(platform);
    if (hold_platform()) pause_read(job);
}

static void retire(Read *job) {
    pthread_mutex_lock(&lock);
    job->platform = NULL;
    while (job->leases) pthread_cond_wait(&changed, &lock);
    pthread_mutex_unlock(&lock);
}

#if defined(__linux__)
#include "ring.h"
#elif defined(__APPLE__)
#include "dispatch_io.h"
#else
#error No positioned read probe for this target
#endif

static void cancel(void *request) {
    Read *job = request;
    probe.cancels++;
    pthread_mutex_lock(&lock);
    if (job->committed) {
        pthread_mutex_unlock(&lock);
        return;
    }
    job->cancelled = 1;
    job->leases++;
    void *platform = job->platform;
    pthread_mutex_unlock(&lock);
    if (platform) {
        platform_cancel(platform);
        probe.native_cancels++;
    }
    pthread_mutex_lock(&lock);
    job->leases--;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
}

static void release(void *storage, size_t capacity) {
    (void)capacity;
    free(storage);
    probe.releases++;
}

static void finish(void *request) {
    Read *job = request;
    if (job->running) {
        read_resume();
        if (pthread_join(job->thread, NULL)) abort();
    }
    if (job->buffer) release(job->buffer, job->length);
    read_close(job->file);
    probe.observer = 0;
    probe.removals++;
    probe.finishes++;
    free(job);
    slot = NULL;
    offer = NULL;
}

static OseoResult settle(OseoContext *ctx, OseoValue receiver,
    size_t argc, const OseoValue *argv) {
    /* Invalid counts must reach the mapping without even attempting the
     * first allocation for a copy. The driver zeroes the counter first. */
    if (probe.mode == BAD_COUNT && ctx->allocation_attempts) abort();
    return oseo_private_entry_ffi_read_settle(ctx, receiver, argc, argv);
}

static const OseoOperationClass read_class = {
    .maximum_count = 65536,
    .release = release, .cancel = cancel, .finish = finish,
    .settle = settle
};

int read_reserve(read_file *file, off_t offset, size_t length) {
    if (slot) return EBUSY;
    if (!read_fits(offset, length)) return EOVERFLOW;
    Read *job = probe.mode == NO_JOB ? NULL : calloc(1, sizeof(*job));
    if (!job) return -1;
    job->buffer = probe.mode == NO_BUFFER ? NULL : malloc(length);
    if (!job->buffer) {
        free(job);
        return -1;
    }
    probe.buffers++;
    offer = oseo_internal_ffi_operation_claim(&read_class, job);
    if (!offer) {
        release(job->buffer, length);
        free(job);
        return EINVAL;
    }
    slot = job;
    job->offset = offset;
    job->length = length;
    job->file = file;
    file->owners++;
    probe.observer = oseo_internal_ffi_operation_token(offer);
    probe.registrations++;
    return probe.mode == REFUSE ? EAGAIN : 0;
}

/* The first commitment is final even if the observer runs before posting.
 * Only an explicit backend cancellation can lose the bytes or errno. */
static void complete(Read *job, int error, size_t count, int producer) {
    pthread_mutex_lock(&lock);
    job->committed = 1;
    OseoCompletionStatus status = !error ? OSEO_COMPLETION_OK :
        error == ECANCELED && job->cancelled ? OSEO_COMPLETION_CANCELLED :
        OSEO_COMPLETION_FAILED;
    pthread_mutex_unlock(&lock);
    if (producer && (probe.mode == LOSE_OK || probe.mode == LOSE_ERROR))
        pause_read(job);
    void *storage = job->buffer;
    job->buffer = NULL;
    if (!oseo_ffi_completion_post(job->queue, job->token, status, error,
            storage, count, job->length)) {
        release(storage, job->length);
        probe.refused++;
    }
    oseo_ffi_completion_queue_release(job->queue);
}

static int worker_read(Read *job, size_t *count) {
    probe.backend = "pread";
    if (cancelled(job)) return ECANCELED;
    ssize_t n;
    do {
        n = pread(job->file->fd, job->buffer, job->length, job->offset);
    } while (n < 0 && errno == EINTR);
    if (n < 0) return errno;
    *count = (size_t)n;
    return 0;
}

static void *produce(void *request) {
    Read *job = request;
    enum ReadMode mode = probe.mode;
    if (mode == WORKER || mode == WIN || mode == TEARDOWN ||
        mode == WAKE_FAILURE || mode == RING_STOP) pause_read(job);
    size_t count = 0;
    int error = 0;
    if (mode == AUTO || hold_platform() || mode == UNAVAILABLE ||
        mode == RING_RETRY || mode == RING_STOP) {
        probe.fallback = mode == UNAVAILABLE ? ENOSYS :
            platform_read(job, &count, &error);
        if (probe.fallback) {
            if (hold_platform()) pause_read(job);
            error = worker_read(job, &count);
        }
    } else {
        error = worker_read(job, &count);
    }
    if (mode == UNSOLICITED) error = ECANCELED;
    if (mode == BAD_COUNT) count = job->length + 1;
    complete(job, error, count, 1);
    return NULL;
}

void read_publish(void) {
    Read *job = slot;
    job->queue = oseo_internal_ffi_operation_queue(offer);
    job->token = oseo_internal_ffi_operation_publish(
        oseo_internal_ffi_operation_context(offer), offer);
    offer = NULL;
    probe.publications++;
    int error = probe.fail_launch ? EAGAIN :
        pthread_create(&job->thread, NULL, produce, job);
    if (error) complete(job, error, 0, 0);
    else job->running = 1;
}
