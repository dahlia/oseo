#include "runtime_internal.h"
#include "runtime_ffi_completion.h"
#include "digest_bridge.h"

#undef NDEBUG
#include <assert.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

OseoResult oseo_private_entry_ffi_digest_async(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult oseo_private_entry_ffi_digest_sync(
    OseoContext *, OseoValue, size_t, const OseoValue *);

enum {
    ALGORITHM, DATA, SNAPSHOT, MODE, BUFFER, COPY, PAIR, NAME, GETTER, REASON,
    KEY, TEMP, PROMISE, FIRST, SECOND, VALUE, SYNC, COUNT
};
enum { TAKE_COPY = 1, GET_NAME, REACTION_A, REACTION_B };

static OseoValue live[COUNT];
static unsigned reads, reactions;
static size_t copied;

static OseoValue ok(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

/* Private BufferSource copy primitive supplied to the compiled wrapper.
 * Use internal slots, never user-visible buffer, offset or length getters. */
static OseoResult snapshot(OseoContext *ctx, OseoValue data) {
    OseoValue storage = data;
    size_t offset = 0, length = 0;
    if (is_data_view(data)) {
        OseoDataView *view = data_view_object(data);
        storage = view->buffer;
        offset = view->byte_offset;
    } else if (is_typed_array(data)) {
        OseoTypedArray *view = typed_array_object(data);
        storage = view->viewed_buffer;
        offset = view->byte_offset;
    }
    if (!is_array_buffer(storage) || array_buffer_object(storage)->shared)
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_null()};
    OseoArrayBuffer *buffer = array_buffer_object(storage);
    if (!buffer->detached && offset <= buffer->byte_length) {
        size_t available = buffer->byte_length - offset;
        length = available;
        if (is_data_view(data)) {
            OseoDataView *view = data_view_object(data);
            if (!view->track_length) length = view->byte_length;
        } else if (is_typed_array(data)) {
            OseoTypedArray *view = typed_array_object(data);
            size_t width =
                oseo_internal_typed_array_element_size(view->element_kind);
            length = view->array_length == SIZE_MAX
                ? available - available % width : view->array_length * width;
        }
        if (length > available) length = 0;
    }
    OseoResult result =
        oseo_internal_array_buffer_create(ctx, (double)length, 0, false);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    live[COPY] = result.value;
    if (length)
        memcpy(array_buffer_object(live[COPY])->data,
            array_buffer_object(storage)->data + offset, length);
    copied += length;
    result = oseo_array_create(ctx, 0);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    live[PAIR] = result.value;
    result = oseo_array_append(ctx, live[PAIR], live[COPY]);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    result = oseo_array_append(ctx, live[PAIR], oseo_number((double)length));
    if (result.status != OSEO_STATUS_NORMAL) return result;
    return (OseoResult){OSEO_STATUS_NORMAL, live[PAIR]};
}

static void overwrite(OseoValue value) {
    OseoArrayBuffer *buffer = array_buffer_object(value);
    if (!buffer->shared && buffer->byte_length)
        memset(buffer->data, 0, buffer->byte_length);
}

static OseoResult dispatch(OseoContext *ctx, OseoValue callee,
    OseoValue receiver, size_t argc, const OseoValue *argv, OseoValue target) {
    (void)receiver;
    (void)target;
    size_t code = function_object(callee)->code_id;
    if (code == TAKE_COPY) {
        assert(argc == 1);
        return snapshot(ctx, argv[0]);
    }
    if (code == GET_NAME) {
        reads++;
        assert(is_array_buffer(live[COPY]));
        overwrite(live[BUFFER]);
        oseo_collect(ctx);
        if (number_value(live[MODE]) == THROW_NAME)
            return (OseoResult){OSEO_STATUS_THROW, live[REASON]};
        return (OseoResult){OSEO_STATUS_NORMAL, live[NAME]};
    }
    assert(argc == 1 && reactions < 2 && code == REACTION_A + reactions);
    if (!reactions) live[VALUE] = argv[0];
    assert(live[VALUE] == argv[0]);
    reactions++;
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static OseoValue function(OseoContext *ctx, size_t id) {
    live[TEMP] = ok(oseo_environment_create(ctx, 0));
    return ok(oseo_function_create(ctx, id, live[TEMP], NULL, 0, 0,
        OSEO_FUNCTION_ORDINARY, oseo_undefined(), oseo_undefined(),
        OSEO_FUNCTION_NAME_PREFIX_NONE));
}

static void init(OseoContext *ctx, OseoRootFrame *frame,
    const char *kind, const char *state, size_t offset, size_t length,
    unsigned seed, unsigned step, int mode) {
    oseo_context_init(ctx, "digest.c", 8);
    oseo_context_set_function_dispatcher(ctx, dispatch);
    for (size_t i = 0; i < COUNT; i++) live[i] = oseo_undefined();
    *frame = (OseoRootFrame){NULL, live, COUNT};
    oseo_roots_push(ctx, frame);
    reads = reactions = 0;
    copied = 0;
    digest_counts = (DigestCounts){0};
    live[MODE] = oseo_number(mode);
    live[SNAPSHOT] = function(ctx, TAKE_COPY);
    live[FIRST] = function(ctx, REACTION_A);
    live[SECOND] = function(ctx, REACTION_B);
    live[NAME] = ok(oseo_internal_ascii_string(ctx,
        mode == MUTATE_NAME ? "sHa-256" : "SHA-256"));
    live[ALGORITHM] = live[NAME];
    live[KEY] = ok(oseo_internal_ascii_string(ctx, "name"));
    if (mode == THROW_NAME || mode == MUTATE_NAME) {
        live[REASON] = ok(oseo_object_create(ctx, oseo_null()));
        live[ALGORITHM] = ok(oseo_object_create(ctx, oseo_null()));
        live[GETTER] = function(ctx, GET_NAME);
        ok(oseo_object_define_accessor(ctx, live[ALGORITHM], live[KEY],
            live[GETTER], oseo_undefined(), true, false,
            (OseoPropertyAttributes){true, false, false, true}));
    }
    int view = strcmp(kind, "buffer");
    int shared = !strcmp(state, "shared");
    assert(length <= 8192 && offset <= 62);
    size_t total = view ? offset + length : length;
    if (view && mode != MUTATE_NAME) total += 5;
    OseoValue size = oseo_number((double)total);
    live[TEMP] = ok(oseo_intrinsic(ctx, shared ?
        OSEO_INTRINSIC_SHARED_ARRAY_BUFFER : OSEO_INTRINSIC_ARRAY_BUFFER));
    live[BUFFER] = ok(oseo_call_function(ctx, live[TEMP], oseo_undefined(),
        1, &size, live[TEMP]));
    if (!shared) {
        unsigned char *bytes = array_buffer_object(live[BUFFER])->data;
        for (size_t i = 0; i < total; i++)
            bytes[i] = (unsigned char)(seed + i * step);
    }
    live[DATA] = live[BUFFER];
    if (view) {
        int wide = !strcmp(kind, "uint16");
        live[TEMP] = ok(oseo_intrinsic(ctx, wide ? OSEO_INTRINSIC_UINT16_ARRAY :
            !strcmp(kind, "data") ? OSEO_INTRINSIC_DATA_VIEW :
            OSEO_INTRINSIC_UINT8_ARRAY));
        OseoValue args[] = {live[BUFFER], oseo_number((double)offset),
            oseo_number((double)(wide ? length / 2 : length))};
        live[DATA] = ok(oseo_call_function(ctx, live[TEMP], oseo_undefined(),
            3, args, live[TEMP]));
    }
    if (!strcmp(state, "detached"))
        oseo_internal_array_buffer_release(heap_object(live[BUFFER]));
}

static void cleanup(OseoContext *ctx, OseoRootFrame *frame) {
    assert(ctx->roots == frame);
    oseo_roots_pop(ctx, frame);
    oseo_context_destroy(ctx);
    assert(digest_counts.created == digest_counts.closed);
    assert(digest_counts.contexts == digest_counts.freed);
    assert(digest_counts.jobs == digest_counts.finished);
    assert(digest_counts.results == digest_counts.released);
    assert(!oseo_ffi_completion_live_queues());
}

static OseoResult start(OseoContext *ctx) {
    return oseo_private_entry_ffi_digest_async(ctx, oseo_undefined(), 4, live);
}

/* An unavailable delivery path must stop even the first native create. */
static void unavailable_delivery(void) {
    OseoContext ctx;
    OseoRootFrame frame;
    init(&ctx, &frame, "buffer", "ordinary", 0, 3, 97, 1, NORMAL);
    oseo_context_restrict_clock(&ctx,
        OSEO_CLOCK_RESTRICT_PRIMARY_WAKEUP | OSEO_CLOCK_RESTRICT_PIPE_WAKEUP);
    OseoResult result = start(&ctx);
    assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
    assert(!strcmp(ctx.error_code, "OSEO2001"));
    assert(copied == 3 && !digest_counts.created && !digest_counts.submissions);
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&ctx, &counts);
    assert(!counts.prepared && !counts.in_flight && !counts.delivered);
    assert(!oseo_ffi_completion_live_queues());
    cleanup(&ctx, &frame);
}

static void hex(OseoValue result, char *text) {
    assert(is_array_buffer(result));
    OseoArrayBuffer *buffer = array_buffer_object(result);
    assert(buffer->byte_length == 32 && !buffer->shared);
    for (size_t i = 0; i < 32; i++)
        snprintf(text + i * 2, 3, "%02x", (unsigned)buffer->data[i]);
}

static void check(const char *kind, const char *state, size_t offset,
    size_t length, unsigned seed, unsigned step, int mode, char *text) {
    OseoContext ctx;
    OseoRootFrame frame;
    init(&ctx, &frame, kind, state, offset, length, seed, step, mode);
    int shared = !strcmp(state, "shared");
    int early = mode == THROW_NAME || shared;
    int success = !shared && (mode == NORMAL || mode == MUTATE_NAME);
    size_t size = !strcmp(state, "ordinary") ? length : 0;
    live[PROMISE] = ok(start(&ctx));
    /* Check the shell before collection or context teardown can close it. */
    assert(digest_counts.closed == digest_counts.created);
    if (mode == QUEUE_FAILURE || mode == START_FAILURE)
        assert(digest_counts.freed == 1);
    assert(oseo_promise_state(live[PROMISE]) ==
        (early ? OSEO_PROMISE_REJECTED : OSEO_PROMISE_PENDING));
    assert(reads == (unsigned)(mode == THROW_NAME || mode == MUTATE_NAME));
    assert(copied == size);
    overwrite(live[BUFFER]);
    if (!shared) overwrite(live[COPY]);
    for (size_t i = FIRST; i <= SECOND; i++)
        ok(oseo_promise_then(&ctx, live[PROMISE], live[i], live[i]));
    oseo_collect(&ctx);
    assert(reactions == 0);
    if (!early && mode != NORMAL && mode != MUTATE_NAME) {
        while (!oseo_internal_ffi_completions_ready(&ctx)) sched_yield();
        /* Invalid results must not even attempt a buffer allocation. */
        size_t fail = mode == RESULT_FAILURE ? 2 :
            mode == FIRST_RESULT_FAILURE ? 1 : 0;
        oseo_context_fail_allocation_at(&ctx, fail);
        bool delivered;
        ok(oseo_internal_ffi_completions_deliver(&ctx, &delivered));
        assert(delivered && ctx.allocation_attempts == fail && !reactions);
        oseo_context_fail_allocation_at(&ctx, 0);
    }
    ok(oseo_event_loop_run(&ctx, oseo_undefined()));
    OseoOperationCounts counts;
    oseo_internal_ffi_operation_counts(&ctx, &counts);
    assert(counts.prepared == 0 && counts.in_flight == 0);
    assert(counts.delivered == (unsigned)!early);
    assert(counts.fallbacks == (unsigned)(mode == RESULT_FAILURE ||
        mode == FIRST_RESULT_FAILURE));
    assert(counts.fallback_allocation_attempts == 0);
    assert(reactions == 2 && live[VALUE] ==
        ok(oseo_promise_result(&ctx, live[PROMISE])));
    assert(oseo_promise_state(live[PROMISE]) ==
        (success ? OSEO_PROMISE_FULFILLED : OSEO_PROMISE_REJECTED));
    int submitted = !early && mode != QUEUE_FAILURE && mode != START_FAILURE;
    int hashed = submitted && mode != SUBMIT_FAILURE &&
        mode != PROVIDER_FAILURE;
    assert(digest_counts.copied == (submitted ? size : 0));
    assert(digest_counts.created == (unsigned)!early);
    assert(digest_counts.submissions == (unsigned)submitted);
    assert(digest_counts.hashes == (unsigned)hashed);
    assert(digest_counts.released == (unsigned)hashed);
    if (success) {
        assert(live[VALUE] != live[COPY] && live[VALUE] != live[BUFFER]);
        hex(live[VALUE], text);
    } else if (mode == THROW_NAME) {
        assert(live[VALUE] == live[REASON]);
    } else {
        OseoIntrinsic expected = shared ? OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE
            : OSEO_INTRINSIC_ERROR_PROTOTYPE;
        OseoValue prototype = ok(oseo_intrinsic(&ctx, expected));
        assert(ok(oseo_internal_get_prototype(&ctx, live[VALUE])) == prototype);
        live[TEMP] = ok(oseo_object_get(&ctx, live[VALUE], live[KEY]));
        const char *name = shared ? "TypeError" : "OperationError";
        assert(oseo_internal_string_equal(live[TEMP],
            ok(oseo_internal_ascii_string(&ctx, name))));
        strcpy(text, name);
    }
    cleanup(&ctx, &frame);
}

static const char abc[] =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

static void synchronous(void) {
    OseoContext ctx;
    OseoRootFrame frame;
    init(&ctx, &frame, "buffer", "ordinary", 0, 3, 97, 1, NORMAL);
    live[TEMP] = ok(oseo_intrinsic(&ctx, OSEO_INTRINSIC_ARRAY_BUFFER));
    OseoValue args[] = {live[DATA], oseo_number(3), live[TEMP]};
    live[SYNC] = ok(oseo_private_entry_ffi_digest_sync(
        &ctx, oseo_undefined(), 3, args));
    char text[65];
    hex(live[SYNC], text);
    assert(!strcmp(text, abc));
    assert(digest_counts.created == 1 && digest_counts.closed == 1);
    assert(digest_counts.hashes == 1 && digest_counts.freed == 1);
    cleanup(&ctx, &frame);
}

/* Fail each allocation in a warm start. A diagnostic in the VM must
 * leave no live job. A bridge refusal uses its reserved completion. */
static size_t sweep(int sync) {
    for (size_t attempt = 1; ; attempt++) {
        OseoContext ctx;
        OseoRootFrame frame;
        init(&ctx, &frame, "buffer", "ordinary", 0, 3, 97, 1, NORMAL);
        live[TEMP] = ok(oseo_intrinsic(&ctx, OSEO_INTRINSIC_ARRAY_BUFFER));
        OseoValue args[] = {live[DATA], oseo_number(3), live[TEMP]};
        OseoRootFrame roots = {NULL, args, 3};
        oseo_roots_push(&ctx, &roots);
        live[PROMISE] = ok(start(&ctx));
        ok(oseo_event_loop_run(&ctx, oseo_undefined()));
        oseo_context_fail_allocation_at(&ctx, attempt);
        OseoResult result = sync ? oseo_private_entry_ffi_digest_sync(
            &ctx, oseo_undefined(), 3, args) : start(&ctx);
        bool failed = ctx.allocation_attempts >= attempt;
        oseo_context_fail_allocation_at(&ctx, 0);
        OseoOperationCounts counts;
        oseo_internal_ffi_operation_counts(&ctx, &counts);
        assert(!counts.prepared);
        if (failed) {
            if (result.status == OSEO_STATUS_NORMAL) {
                assert(!sync && oseo_promise_state(result.value) ==
                    OSEO_PROMISE_REJECTED);
            } else {
                assert(result.status == OSEO_STATUS_THROW);
            }
            assert(counts.in_flight == 0 && digest_counts.submissions == 1);
        } else {
            live[TEMP] = ok(result);
            assert(counts.in_flight == (unsigned)!sync);
            ok(oseo_event_loop_run(&ctx, oseo_undefined()));
        }
        oseo_roots_pop(&ctx, &roots);
        cleanup(&ctx, &frame);
        if (!failed) return attempt - 1;
    }
}

int main(int argc, char **argv) {
    char text[65];
    assert(digest_library());
    if (argc == 7) {
        check(argv[1], argv[2], strtoul(argv[3], NULL, 10),
            strtoul(argv[4], NULL, 10), (unsigned)atoi(argv[5]),
            (unsigned)atoi(argv[6]), NORMAL, text);
        puts(text);
        return 0;
    }
    puts(digest_library());
    unavailable_delivery();
    synchronous();
    for (int mode = NORMAL; mode <= MUTATE_NAME; mode++) {
        check("uint8", "ordinary", 0, 3, 97, 1, mode, text);
        if (mode == NORMAL || mode == MUTATE_NAME) assert(!strcmp(text, abc));
    }
    printf("sync allocations %zu\n", sweep(1));
    printf("async allocations %zu\n", sweep(0));
    /* Both changes independently overwrite the plan's 16-byte view. */
    check("uint8", "ordinary", 8, 16, 90, 0, MUTATE_NAME, text);
    puts(text);
    puts("digest ok");
}
