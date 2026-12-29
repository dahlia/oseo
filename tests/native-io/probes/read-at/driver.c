#define _POSIX_C_SOURCE 200809L
#include "runtime_internal.h"
#include "runtime_ffi_completion.h"
#include "read_bridge.h"

#undef NDEBUG
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define ENTRY(name) OseoResult oseo_private_entry_ffi_read_##name(\
    OseoContext *, OseoValue, size_t, const OseoValue *)
ENTRY(file);
ENTRY(readat);
ENTRY(abort);

enum {
    FILE_HANDLE, OFFSET, LENGTH, OPTIONS, SIGNAL, GETTER, REASON, FIRST,
    SECOND, VALUE, PROMISE, TEMP, KEY, EXTRA, COUNT
};
enum { ABORTED = 1, REACTION_A, REACTION_B };

static OseoValue live[COUNT];
static unsigned reactions;
static int aborted;
static OseoContext ctx;
static OseoRootFrame frame;

static OseoValue ok(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static OseoValue key(const char *name) {
    live[KEY] = ok(oseo_internal_ascii_string(&ctx, name));
    return live[KEY];
}

static void set(OseoValue object, const char *name, OseoValue value) {
    ok(oseo_object_set(&ctx, object, key(name), value, true));
}

static OseoResult dispatch(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t argc, const OseoValue *argv, OseoValue target) {
    (void)context;
    (void)receiver;
    (void)target;
    size_t code = function_object(callee)->code_id;
    if (code == ABORTED) {
        if (probe.mode == RECHECK && probe.observer) aborted = 1;
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_boolean(aborted)};
    }
    assert(argc == 1 && reactions < 2 && code == REACTION_A + reactions);
    if (!reactions) live[VALUE] = argv[0];
    assert(live[VALUE] == argv[0]);
    reactions++;
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static OseoValue function(size_t id) {
    live[TEMP] = ok(oseo_environment_create(&ctx, 0));
    return ok(oseo_function_create(&ctx, id, live[TEMP], NULL, 0, 0,
        OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE));
}

static void fire(OseoValue reason) {
    if (aborted) return;
    aborted = 1;
    if (probe.observer) {
        OseoValue args[] = {oseo_number((double)probe.observer),
            live[SIGNAL], reason};
        assert(ok(oseo_private_entry_ffi_read_abort(
            &ctx, oseo_undefined(), 3, args)) == oseo_boolean(true));
    }
}

static void posted(void) {
    while (!oseo_internal_ffi_completions_ready(&ctx)) sched_yield();
}

/* An armed scheduler with no deadline. Let the real read post before
 * returning a failed wait so the test cannot strand the owning thread. */
static OseoClockWaitResult wait_for_post(void *state, bool timed, uint64_t ns) {
    (void)state;
    (void)ns;
    assert(!timed);
    read_resume();
    posted();
    return OSEO_CLOCK_WAIT_FAILED;
}

static bool refuse_wake(void *state) {
    (void)state;
    return false;
}

static void init(const char *path, enum ReadMode mode,
    double offset, double length) {
    probe = (ReadProbe){.path = path, .mode = mode};
    oseo_context_init(&ctx, "read.c", 6);
    oseo_context_set_function_dispatcher(&ctx, dispatch);
    if (mode == WAKE_FAILURE) {
        static OseoClockAdapter adapter;
        assert(oseo_clock_open(&ctx));
        adapter = *ctx.clock_adapter;
        adapter.wait = wait_for_post;
        adapter.wake = refuse_wake;
        ctx.clock_adapter = &adapter;
    }
    for (size_t i = 0; i < COUNT; i++) live[i] = oseo_undefined();
    frame = (OseoRootFrame){NULL, live, COUNT};
    oseo_roots_push(&ctx, &frame);
    reactions = 0;
    aborted = mode == PRE_ABORT;
    live[FILE_HANDLE] = ok(oseo_private_entry_ffi_read_file(
        &ctx, oseo_undefined(), 0, NULL));
    assert(live[FILE_HANDLE] != oseo_null());
    live[OFFSET] = oseo_number(offset);
    live[LENGTH] = oseo_number(length);
    live[OPTIONS] = ok(oseo_object_create(&ctx, oseo_null()));
    live[SIGNAL] = ok(oseo_object_create(&ctx, oseo_null()));
    live[REASON] = ok(oseo_object_create(&ctx, oseo_null()));
    set(live[OPTIONS], "signal", live[SIGNAL]);
    set(live[SIGNAL], "reason", mode == PRE_ABORT || mode == RECHECK ?
        live[REASON] : oseo_undefined());
    live[GETTER] = function(ABORTED);
    ok(oseo_object_define_accessor(&ctx, live[SIGNAL], key("aborted"),
        live[GETTER], oseo_undefined(), true, false,
        (OseoPropertyAttributes){true, false, false, true}));
    live[FIRST] = function(REACTION_A);
    live[SECOND] = function(REACTION_B);
}

static void cleanup(void) {
    assert(ctx.roots == &frame);
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
    assert(!oseo_ffi_completion_live_queues());
    assert(probe.closes == 1 && !probe.observer);
    assert(probe.buffers == probe.releases);
    assert(probe.registrations == probe.removals);
    assert(probe.finishes == probe.registrations);
#if defined(__APPLE__)
    if (probe.publications && (probe.mode == AUTO ||
        probe.mode == ACTIVE_CANCEL || probe.mode == ACTIVE_TEARDOWN)) {
        assert(!probe.fallback && probe.backend);
        assert(!strcmp(probe.backend, "dispatch_io"));
    }
#endif
}

static OseoResult start(void) {
    return oseo_private_entry_ffi_read_readat(&ctx, oseo_undefined(), 4, live);
}

static void close_file(void) {
    assert(ok(oseo_private_entry_ffi_read_file(
        &ctx, oseo_undefined(), 1, live)) == oseo_boolean(true));
}

static void name_is(const char *name) {
    live[TEMP] = ok(oseo_object_get(&ctx, live[VALUE], key("name")));
    assert(oseo_internal_string_equal(live[TEMP], key(name)));
}

static void rejected(double offset, double length, int closed,
    const char *path) {
    init(path, AUTO, offset, length);
    if (closed) close_file();
    live[PROMISE] = ok(start());
    assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_REJECTED);
    live[VALUE] = ok(oseo_promise_result(&ctx, live[PROMISE]));
    name_is(closed ? "TypeError" : "RangeError");
    assert(!probe.registrations && !probe.publications && !probe.buffers);
    cleanup();
}

/* Fail every allocation of a warm start, including preparation of the
 * fallback and of the offer. A failure must never reach publication. */
static void sweep(const char *path) {
    for (size_t attempt = 1; ; attempt++) {
        init(path, UNAVAILABLE, 1, 3);
        live[PROMISE] = ok(start());
        ok(oseo_event_loop_run(&ctx, oseo_undefined()));
        oseo_context_fail_allocation_at(&ctx, attempt);
        OseoResult result = start();
        int failed = ctx.allocation_attempts >= attempt;
        if (failed) assert(ctx.allocation_attempts == attempt);
        oseo_context_fail_allocation_at(&ctx, 0);
        OseoOperationCounts counts;
        oseo_internal_ffi_operation_counts(&ctx, &counts);
        assert(!counts.prepared);
        if (failed) {
            assert(result.status == OSEO_STATUS_THROW);
            assert(!counts.in_flight && !probe.observer);
            assert(probe.publications == 1 && probe.buffers == probe.releases);
        } else {
            live[PROMISE] = ok(result);
            assert(counts.in_flight == 1 && probe.publications == 2);
            ok(oseo_event_loop_run(&ctx, oseo_undefined()));
        }
        cleanup();
        if (!failed) {
            printf("start allocations %zu\n", attempt - 1);
            return;
        }
    }
}

static void report_backend(void) {
    assert(probe.backend);
    printf("backend=%s fallback=%d\n", probe.backend, probe.fallback);
}

enum Scenario { FIXED, GENERATED, FAIL_LAUNCH };

static void check(const char *path, enum ReadMode mode, double offset,
    double length, enum Scenario scenario) {
    init(path, mode, offset, length);
    probe.fail_launch = scenario == FAIL_LAUNCH || mode == SUBMIT_ERROR;
    int early = mode == NO_JOB || mode == NO_BUFFER || mode == REFUSE ||
        mode == PRE_ABORT || mode == RECHECK;
    live[PROMISE] = ok(start());
    assert(oseo_promise_state(live[PROMISE]) ==
        (early ? OSEO_PROMISE_REJECTED : OSEO_PROMISE_PENDING));
    assert(probe.publications == (unsigned)!early);
    assert(probe.registrations == (unsigned)(!early ||
        mode == RECHECK || mode == REFUSE));
    assert(!!probe.observer == !early);
    if (probe.fail_launch) {
        assert(!read_wait());
        /* Only the driver changes expectations. The bridge still sees
         * the original mode, including its producer pause points. */
        mode = SUBMIT_ERROR;
    }
    if (mode == WORKER || mode == WIN || mode == LOSE_OK ||
        mode == LOSE_ERROR || mode == TEARDOWN || mode == ACTIVE_CANCEL ||
        mode == ACTIVE_TEARDOWN || mode == WAKE_FAILURE || mode == RING_STOP)
        assert(read_wait());
    if (mode == WORKER) {
        live[EXTRA] = ok(start());
        assert(oseo_promise_state(live[EXTRA]) == OSEO_PROMISE_REJECTED);
        ok(oseo_promise_then(&ctx, live[EXTRA],
            oseo_undefined(), live[GETTER]));
    }
    close_file();
    assert(probe.closes == (unsigned)early);
    if (mode == WORKER) {
        live[EXTRA] = ok(start());
        assert(oseo_promise_state(live[EXTRA]) == OSEO_PROMISE_REJECTED);
        ok(oseo_promise_then(&ctx, live[EXTRA],
            oseo_undefined(), live[GETTER]));
        char other[] = "other-XXXXXX";
        int fd = mkstemp(other);
        assert(fd >= 0 && fd != probe.descriptor);
        assert(write(fd, "DIFFERENT", 9) == 9);
        assert(!close(fd) && !unlink(other));
        read_resume();
    }
    if (mode == POSTED_ABORT || mode == DISCARD) posted();
    if (mode == TEARDOWN || mode == ACTIVE_TEARDOWN || mode == DISCARD) {
        cleanup();
        assert(probe.cancels == 1 && probe.refused == (mode != DISCARD));
        return;
    }
    if (mode == WIN || mode == LOSE_OK || mode == LOSE_ERROR ||
        mode == ACTIVE_CANCEL || mode == POSTED_ABORT || mode == RING_STOP) {
        fire(live[REASON]);
        fire(oseo_null());
        assert(probe.cancels == 1);
        assert(oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_PENDING);
        if (mode != POSTED_ABORT) read_resume();
    }
    for (size_t i = FIRST; i <= SECOND; i++)
        ok(oseo_promise_then(&ctx, live[PROMISE], live[i], live[i]));
    live[OPTIONS] = live[SIGNAL] = oseo_undefined();
    oseo_collect(&ctx);
    assert(!reactions);
    size_t fail = mode == FIRST_ALLOC ? 1 : mode == SECOND_ALLOC ? 2 : 0;
    if (fail || mode == BAD_COUNT) {
        posted();
        oseo_context_fail_allocation_at(&ctx, fail);
        bool delivered;
        ok(oseo_internal_ffi_completions_deliver(&ctx, &delivered));
        assert(delivered && !reactions);
        if (fail) assert(ctx.allocation_attempts == fail);
        assert(!probe.observer && probe.closes == 1 && probe.releases == 1);
        oseo_context_fail_allocation_at(&ctx, 0);
    }
    if (mode == WAKE_FAILURE) {
        assert(oseo_event_loop_run(&ctx, oseo_undefined()).status ==
            OSEO_STATUS_THROW && ctx.has_diagnostic);
        oseo_context_clear_language_error(&ctx);
        assert(!reactions && oseo_internal_ffi_completions_ready(&ctx));
    }
    ok(oseo_event_loop_run(&ctx, oseo_undefined()));
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&ctx, &counts);
    assert(!counts.in_flight && !counts.prepared);
    assert(counts.failed_wakeups == (mode == WAKE_FAILURE));
    assert(counts.delivered == (unsigned)!early && counts.fallbacks == !!fail);
    assert(!counts.fallback_allocation_attempts);
    assert(reactions == 2 && live[VALUE] ==
        ok(oseo_promise_result(&ctx, live[PROMISE])));
    assert(!probe.observer && probe.closes == 1 && !probe.refused);
    assert(probe.releases == probe.buffers && probe.buffers == (unsigned)
        (mode != PRE_ABORT && mode != NO_JOB && mode != NO_BUFFER));
    if (mode == WORKER) {
        assert(fcntl(probe.descriptor, F_GETFD) == -1 && errno == EBADF);
        int reused = open(path, O_RDONLY);
        assert(reused == probe.descriptor && !close(reused));
    }
    if (mode == AUTO || mode == UNAVAILABLE) report_backend();
    if (mode == UNAVAILABLE) assert(probe.fallback == ENOSYS &&
        !strcmp(probe.backend, "pread"));
    if (mode == RING_RETRY || mode == RING_STOP)
        assert(probe.fallback == EINTR && probe.backend &&
            !strcmp(probe.backend, "pread"));
    int success = mode == RING_RETRY || mode == AUTO || mode == WORKER ||
        mode == UNAVAILABLE || mode == LOSE_OK || mode == POSTED_ABORT ||
        mode == WAKE_FAILURE;
    if (mode == ACTIVE_CANCEL) {
        if (!probe.fallback) assert(probe.native_cancels == 1);
        success = oseo_promise_state(live[PROMISE]) == OSEO_PROMISE_FULFILLED;
        printf("active cancel %s via %s\n", success ? "lost" : "won",
            probe.backend);
    }
    assert(oseo_promise_state(live[PROMISE]) ==
        (success ? OSEO_PROMISE_FULFILLED : OSEO_PROMISE_REJECTED));
    if (success) {
        assert(is_array_buffer(live[VALUE]));
        OseoArrayBuffer *buffer = array_buffer_object(live[VALUE]);
        assert(!buffer->shared);
        if (scenario == GENERATED) {
            for (size_t i = 0; i < buffer->byte_length; i++)
                printf("%02x", (unsigned)buffer->data[i]);
            puts("");
        } else {
            assert(buffer->byte_length == 3 && !memcmp(buffer->data, "bcd", 3));
        }
    } else if (mode == WIN || mode == RING_STOP || mode == ACTIVE_CANCEL ||
        mode == PRE_ABORT || mode == RECHECK) {
        assert(live[VALUE] == live[REASON]);
    } else if (fail || mode == NO_JOB || mode == NO_BUFFER) {
        name_is("AllocationError");
    } else {
        name_is("FileError");
        int expected = mode == UNSOLICITED ? ECANCELED :
            (mode == SUBMIT_ERROR || mode == REFUSE) ? EAGAIN :
            mode == BAD_COUNT ? 0 : EBADF;
        assert(number_value(ok(oseo_object_get(&ctx, live[VALUE],
            key("errno")))) == expected);
    }
    cleanup();
}

int main(int argc, char **argv) {
    if (argc == 4) {
        check(argv[1], AUTO, strtod(argv[2], NULL),
            strtod(argv[3], NULL), GENERATED);
        check(argv[1], UNAVAILABLE, strtod(argv[2], NULL),
            strtod(argv[3], NULL), GENERATED);
        return 0;
    }
    char path[] = "original-XXXXXX";
    int fd = mkstemp(path);
    assert(fd >= 0 && write(fd, "abcdef", 6) == 6 && !close(fd));
    assert(read_fits(INT64_MAX, 1) && !read_fits(INT64_MAX, 2));
    assert(!read_fits(INT64_MAX - 65534, 65536));
    for (int mode = AUTO; mode <= WAKE_FAILURE; mode++)
        check(path, mode, 1, 3, FIXED);
#if defined(__linux__)
    check(path, RING_RETRY, 1, 3, FIXED);
    check(path, RING_STOP, 1, 3, FIXED);
#endif
    check(path, LOSE_OK, 1, 3, FAIL_LAUNCH);
    check(path, LOSE_ERROR, 1, 3, FAIL_LAUNCH);
    rejected(1, 1, 1, path);
    rejected(-1, 1, 0, path);
    rejected(0.5, 1, 0, path);
    rejected(9007199254740992.0, 1, 0, path);
    rejected(0, 0, 0, path);
    rejected(0, 1.5, 0, path);
    rejected(0, 65537, 0, path);
    sweep(path);
    assert(!unlink(path));
    puts("read-at ok");
}
