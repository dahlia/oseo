#include "handles.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

struct probe_context { int seed; int live; };
struct probe_session_state { int seed; int live; };

static int calls;
static int created;
static int released;
static void (*release_hook)(void);

static void fail(const char *message) {
    fprintf(stderr, "handle provider: %s\n", message);
    exit(9);
}

static probe_context *new_context(int seed) {
    probe_context *context = malloc(sizeof(*context));
    if (context == NULL) fail("out of memory");
    context->seed = seed;
    context->live = 1;
    ++created;
    return context;
}

static void run_hook(void) {
    void (*hook)(void) = release_hook;
    release_hook = NULL;
    if (hook != NULL) hook();
}

probe_context *context_create(int seed) {
    ++calls;
    return seed < 0 ? NULL : new_context(seed);
}

/* A negative seed reports a size outside the safe integers. */
probe_context *context_measure(int seed, int64_t *size) {
    ++calls;
    *size = seed < 0 ? INT64_MAX : seed;
    return new_context(seed);
}

int context_read(probe_context *context) {
    ++calls;
    if (!context->live) fail("read after release");
    return context->seed;
}

int context_sum(probe_context *left, probe_context *right) {
    ++calls;
    int64_t sum = (int64_t)left->seed + right->seed;
    if (sum < INT_MIN || sum > INT_MAX) fail("sum out of range");
    return (int)sum;
}

void context_free(probe_context *context) {
    if (!context->live) fail("second release");
    context->live = 0;
    ++released;
    run_hook();
    free(context);
}

int session_open(
    int mode, probe_session *session, probe_context **context, int *flag
) {
    ++calls;
    if (mode == 1) return 5;
    if (mode == 2) {
        /* A failed call owns nothing, whatever it left in the slots. */
        static struct probe_session_state stale_session;
        static probe_context stale_context;
        *session = &stale_session;
        *context = &stale_context;
        return 6;
    }
    *session = malloc(sizeof(**session));
    if (*session == NULL) fail("out of memory");
    (*session)->seed = 40;
    (*session)->live = 1;
    ++created;
    *flag = 7;
    if (mode == 3) return 0;
    *context = new_context(2);
    return 0;
}

int session_read(probe_session session) {
    ++calls;
    if (!session->live) fail("session read after release");
    return session->seed;
}

void session_close(probe_session session) {
    if (!session->live) fail("second session release");
    session->live = 0;
    ++released;
    run_hook();
    free(session);
}

int handle_calls(void) { return calls; }
int handles_created(void) { return created; }
int handles_released(void) { return released; }
void handles_on_release(void (*hook)(void)) { release_hook = hook; }
