/* One private ring per read. Linux 5.6 added IORING_OP_READ. These
 * two submissions fit without recycling a slot, even if cancel loses. */
#include <linux/io_uring.h>
#include <poll.h>
#include <sys/mman.h>
#include <sys/syscall.h>

typedef struct {
    int fd;
    struct io_uring_params params;
    unsigned char *shared;
    struct io_uring_sqe *entries;
} Ring;

static int submit(Ring *ring, unsigned index) {
    unsigned char *base = ring->shared;
    struct io_sqring_offsets sq = ring->params.sq_off;
    unsigned *array = (void *)(base + sq.array);
    unsigned *tail = (void *)(base + sq.tail);
    array[index] = index;
    __atomic_store_n(tail, index + 1, __ATOMIC_RELEASE);
    long n;
    do {
        n = syscall(SYS_io_uring_enter, ring->fd, 1u, 0u, 0u, NULL, 0u);
    } while (n < 0 && errno == EINTR);
    return n == 1 ? 0 : n < 0 ? errno : EIO;
}

static void platform_cancel(void *platform) {
    Ring *ring = platform;
    struct io_uring_sqe *entry = &ring->entries[1];
    entry->opcode = IORING_OP_ASYNC_CANCEL;
    entry->fd = -1;
    entry->addr = 1;
    entry->user_data = 2;
    /* Cancellation is best effort. Only the read CQE ends buffer use. */
    (void)submit(ring, 1);
}

static int read_result(Ring *ring) {
    unsigned char *base = ring->shared;
    struct io_cqring_offsets cq = ring->params.cq_off;
    unsigned *head = (void *)(base + cq.head);
    unsigned *tail = (void *)(base + cq.tail);
    struct io_uring_cqe *events = (void *)(base + cq.cqes);
    unsigned index = 0;
    for (;;) {
        if (__atomic_load_n(tail, __ATOMIC_ACQUIRE) != index) {
            int read_done = events[index].user_data == 1;
            int result = events[index].res;
            __atomic_store_n(head, ++index, __ATOMIC_RELEASE);
            if (read_done) return result;
            continue;
        }
        struct pollfd wait = {ring->fd, POLLIN, 0};
        if (poll(&wait, 1, -1) < 0) {
            if (errno == EINTR) continue;
            /* No safe retry on another backend with a live kernel write. */
            abort();
        }
        if (!(wait.revents & POLLIN)) abort();
    }
}

/* A cancelled, already running request can report EINTR. Once the read
 * CQE ends kernel access, the worker can check for cancellation before
 * retrying an interrupted read. */
static int ring_result(int result, size_t *count, int *error) {
    if (result == -EINVAL || result == -EOPNOTSUPP || result == -EINTR ||
        result == -ENOSYS || result == -EPERM) return -result;
    if (result < 0) *error = -result;
    else {
        *count = (size_t)result;
        *error = 0;
    }
    return 0;
}

/* Return the reason to use pread, or zero and a terminal outcome. */
static int platform_read(Read *job, size_t *count, int *error) {
    if (probe.mode == RING_RETRY || probe.mode == RING_STOP)
        return ring_result(-EINTR, count, error);
    Ring ring = {0};
    struct io_uring_params *p = &ring.params;
    ring.fd = (int)syscall(SYS_io_uring_setup, 2u, p);
    if (ring.fd < 0) return errno;
    size_t sq = p->sq_off.array + p->sq_entries * sizeof(unsigned);
    size_t cq = p->cq_off.cqes + p->cq_entries * sizeof(struct io_uring_cqe);
    size_t bytes = sq > cq ? sq : cq;
    size_t entries = p->sq_entries * sizeof(*ring.entries);
    int fallback = ENOTSUP;
    if (!(p->features & IORING_FEAT_SINGLE_MMAP)) goto done;
    ring.shared = mmap(NULL, bytes, PROT_READ | PROT_WRITE,
        MAP_SHARED, ring.fd, IORING_OFF_SQ_RING);
    if (ring.shared == MAP_FAILED) {
        fallback = errno;
        goto done;
    }
    ring.entries = mmap(NULL, entries, PROT_READ | PROT_WRITE,
        MAP_SHARED, ring.fd, IORING_OFF_SQES);
    if (ring.entries == MAP_FAILED) {
        fallback = errno;
        goto unmap;
    }
    struct io_uring_sqe *entry = ring.entries;
    entry->opcode = IORING_OP_READ;
    entry->fd = job->file->fd;
    entry->off = (uint64_t)job->offset;
    entry->addr = (uintptr_t)job->buffer;
    entry->len = (unsigned)job->length;
    entry->user_data = 1;
    fallback = submit(&ring, 0);
    if (!fallback) {
        probe.backend = "io_uring";
        expose(job, &ring);
        int result = read_result(&ring);
        retire(job);
        fallback = ring_result(result, count, error);
    }
    munmap(ring.entries, entries);
unmap:
    munmap(ring.shared, bytes);
done:
    close(ring.fd);
    return fallback;
}
