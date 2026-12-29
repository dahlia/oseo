#ifndef READ_BRIDGE_H
#define READ_BRIDGE_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

typedef struct read_file read_file;
read_file *read_open(void);
void read_close(read_file *);
int read_reserve(read_file *, off_t, size_t);
void read_publish(void);

/* Controls for the single-slot driver. The private signal's observer is
 * installed on claim and removed on every exit, including abandonment. */
enum ReadMode {
    AUTO, WORKER, UNAVAILABLE, NO_JOB, NO_BUFFER, REFUSE, SUBMIT_ERROR,
    BAD_FD, BAD_COUNT, UNSOLICITED, FIRST_ALLOC, SECOND_ALLOC,
    PRE_ABORT, RECHECK, WIN, LOSE_OK, LOSE_ERROR, POSTED_ABORT,
    ACTIVE_CANCEL, TEARDOWN, ACTIVE_TEARDOWN, DISCARD, WAKE_FAILURE,
    RING_RETRY, RING_STOP
};
typedef struct {
    enum ReadMode mode;
    const char *path;
    int descriptor, fallback, fail_launch;
    uint64_t observer;
    unsigned closes, finishes, registrations, removals, publications;
    unsigned buffers, releases, cancels, refused, native_cancels;
    const char *backend;
} ReadProbe;

extern ReadProbe probe;
int read_wait(void);
void read_resume(void);
int read_fits(off_t offset, size_t length);
#endif
