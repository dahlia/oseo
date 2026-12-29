#include "hook_site.h"
#include "lease_probe.h"
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* No address is a parameter or a result of a site's entry. */
_Static_assert(_Generic((OseoHookEntry)0,
    OseoHookResult (*)(OseoContext *, const OseoValue *, size_t,
        OseoPrivateLease *): 1, default: 0), "hook shape");

enum { REENTER = 1u, TAIL, DEEP };
enum { TARGET, OTHER, CALLBACK, THROWN, ROOTS };

/* The callback's view of the site that is on the stack above it. */
static OseoPrivateLease *lent;
static size_t callbacks;

static OseoValue checked_at(OseoResult result, int line) {
    if (result.status != OSEO_STATUS_NORMAL) {
        fprintf(stderr, "line %d: unexpected completion\n", line);
        abort();
    }
    return result.value;
}
#define checked(result) checked_at(result, __LINE__)

static bool diagnosed(const OseoContext *context, const char *code) {
    return context->has_diagnostic && strcmp(context->error_code, code) == 0;
}

typedef struct {
    OseoRootFrame *roots;
    OseoActivation *activation;
    OseoPrivateLease *lease;
    OseoValue realm;
    size_t depth, slots;
} Snapshot;

static Snapshot snapshot(const OseoContext *context) {
    return (Snapshot){
        context->roots, context->activation, context->ffi_lease,
        context->realm_record, context->call_depth,
        context->active_frame_slots
    };
}

/* Every outcome leaves the context as the call found it. Arguments have no
 * order in C, so the snapshot is taken before the call that has one. */
static Snapshot before_call;
#define BALANCED(context, call) \
    (before_call = snapshot(context), balanced(context, call))

static OseoHookResult balanced(
    const OseoContext *context, OseoHookResult result
) {
    Snapshot before = before_call;
    Snapshot after = snapshot(context);
    assert(after.roots == before.roots && after.realm == before.realm);
    assert(after.activation == before.activation);
    assert(after.lease == before.lease && after.depth == before.depth);
    assert(after.slots == before.slots && !context->ffi_collecting);
    if (after.lease != NULL) {
        assert(after.lease->hook == NULL && after.lease->lender == NULL);
        assert(after.lease->grant == OSEO_LEASE_IDLE);
        assert(after.lease->access == OSEO_LEASE_IDLE);
    }
    return result;
}

static void broken(OseoContext *context, OseoHookResult result) {
    assert(result.status == OSEO_HOOK_THROW && result.length == 0u);
    assert(diagnosed(context, "OSEO3001"));
    oseo_context_clear_language_error(context);
}

static void type_error(OseoContext *context, OseoHookResult result) {
    assert(result.status == OSEO_HOOK_THROW && !context->has_diagnostic);
    assert(checked(oseo_internal_get_prototype(context, result.value)) ==
        checked(oseo_intrinsic(context, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE)));
}

/* While the entry holds the lease, no native path reaches the lender. */
static void locked(OseoContext *context, OseoValue token) {
    OseoPrivateLease own = {0};
    unsigned width = lent->width;
    void *data = lent->data;
    assert(!oseo_internal_ffi_lease_fits(lent, OSEO_LEASE_IN, 0u));
    assert(!oseo_internal_ffi_lease_borrow(lent, OSEO_LEASE_IN, 0u));
    assert(oseo_private_lease_read(context, lent, token, oseo_number(0))
        .status == OSEO_STATUS_THROW);
    assert(oseo_private_lease_write(
        context, lent, token, oseo_number(0), oseo_number(9))
        .status == OSEO_STATUS_THROW);
    assert(oseo_private_lease_close(context, lent, token).status ==
        OSEO_STATUS_THROW);
    /* A release while the lease is out neither frees nor detaches it. */
    oseo_private_lease_release(lent);
    assert(lent->owner == context && lent->data == data && lent->hook);
    /* The agent still has one lease, so the callback cannot get another. */
    assert(oseo_internal_ffi_lease_acquire(context, &own, width, 1u).status ==
        OSEO_STATUS_THROW);
    assert(own.owner == NULL);
    /* Nor can it lend the same storage to a second activation. */
    broken(context, hook_text(context, 0, oseo_number(1), lent));
    if (context->ffi_lease != lent) {
        /* The entry's own record of the storage is not one to lend either. */
        broken(context,
            hook_text(context, 0, oseo_number(1), context->ffi_lease));
    }
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t count, const OseoValue *arguments, OseoValue new_target
) {
    size_t code = 0u;
    (void)receiver;
    (void)new_target;
    checked(oseo_function_code_id(context, callee, &code));
    ++callbacks;
    if (code == DEEP) {
        /* The entry has the token but has not opened the lease. */
        if (count == 1u) locked(context, arguments[0]);
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(0)};
    }
    assert(count == 1u);
    if (code == TAIL) {
        /* The entry left before this ran, so its lease came back first. */
        assert(context->ffi_lease == lent);
        assert(lent->grant == OSEO_LEASE_IDLE);
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(1)};
    }
    size_t collections = context->collections;
    locked(context, arguments[0]);
    OseoHookResult inner = hook_convert(context, oseo_number(4));
    assert(inner.status == OSEO_HOOK_NORMAL && inner.value == oseo_number(9));
    oseo_collect(context);
    assert(context->collections >= collections);
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_undefined()};
}

static OseoValue callable(
    OseoContext *context, size_t code, OseoValue environment
) {
    static const uint16_t name[] = {'f'};
    return checked(oseo_function_create(
        context, code, environment, name, 1u, 1u, OSEO_FUNCTION_ORDINARY,
        oseo_undefined(), oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

typedef struct {
    OseoContext context;
    OseoRootFrame frame;
    OseoValue slots[ROOTS];
    OseoPrivateLease lease;
} Site;

static void open_site(Site *site, unsigned width, size_t capacity) {
    OseoContext *context = &site->context;
    oseo_context_init(context, "hook", 4u);
    oseo_context_set_function_dispatcher(context, dispatch);
    for (size_t i = 0; i < ROOTS; ++i) site->slots[i] = oseo_undefined();
    site->frame = (OseoRootFrame){NULL, site->slots, ROOTS};
    oseo_roots_push(context, &site->frame);
    OseoValue *scope = &site->slots[THROWN];
    *scope = checked(oseo_environment_create(context, 0u));
    site->slots[TARGET] = callable(context, REENTER, *scope);
    site->slots[OTHER] = callable(context, TAIL, *scope);
    site->slots[CALLBACK] = callable(context, DEEP, *scope);
    site->slots[THROWN] = checked(oseo_object_create(context, oseo_null()));
    site->lease = (OseoPrivateLease){0};
    checked(oseo_internal_ffi_lease_acquire(
        context, &site->lease, width, capacity));
    lent = &site->lease;
}

static void close_site(Site *site) {
    oseo_private_lease_release(&site->lease);
    assert(site->context.ffi_lease == NULL);
    oseo_roots_pop(&site->context, &site->frame);
    oseo_context_destroy(&site->context);
}

static void fill(OseoPrivateLease *lease, uint8_t byte) {
    uint8_t *data = oseo_internal_ffi_lease_borrow(lease, OSEO_LEASE_OUT, 1u);
    assert(data != NULL);
    data[0] = byte;
    assert(oseo_internal_ffi_lease_finish(lease, 1));
}

static void leases(void) {
    static Site site;
    open_site(&site, 8, 4);
    OseoContext *ctx = &site.context;
    OseoPrivateLease *lease = &site.lease;
    OseoValue *v = site.slots;
    void *storage = lease->data;
    OseoHookResult r;

    fill(lease, 7);
    r = BALANCED(ctx, hook_text(ctx, 0, oseo_number(9), lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 2u);
    assert(lease->written == 2u);
    const uint8_t *data = oseo_internal_ffi_lease_borrow(
        lease, OSEO_LEASE_IN, 2u);
    assert(data == storage && data[0] == 8u && data[1] == 9u);
    /* A site that still holds the address cannot call at all. */
    size_t before = callbacks;
    broken(ctx, hook_text(ctx, 3, v[OTHER], lease));
    assert(callbacks == before && lease->access == OSEO_LEASE_IN);
    assert(oseo_internal_ffi_lease_finish(lease, 0));

    /* The declared failures are -1 to -3. */
    for (int code = 1; code <= 3; ++code) {
        fill(lease, 7);
        r = BALANCED(ctx, hook_text(ctx, 1, oseo_number(-code), lease));
        assert(r.status == OSEO_HOOK_DECLINED && r.failure == (unsigned)code);
        assert(r.length == 0u && lease->written == 0u);
    }
    /* Nothing outside the declared set passes, and no output survives. */
    const double undeclared[] = {-4, -256, -0.5, 0.5, 2, 5, 0x1p64, 0x1p1000,
        -0x1p1000, INFINITY, -INFINITY, NAN};
    for (size_t i = 0; i < sizeof(undeclared) / sizeof(*undeclared); ++i) {
        fill(lease, 7);
        /* One byte was written, so 2 and 5 are lengths past the output. */
        broken(ctx, BALANCED(ctx, hook_text(
            ctx, 11, oseo_number(undeclared[i]), lease)));
        assert(lease->written == 0u);
    }
    broken(ctx, BALANCED(ctx, hook_text(ctx, 1, oseo_undefined(), lease)));
    broken(ctx, BALANCED(ctx, hook_text(ctx, 1, v[THROWN], lease)));
    fill(lease, 7);
    r = BALANCED(ctx, hook_text(ctx, 11, oseo_number(-0.0), lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 0u);

    /* A throw keeps its value, unwinds, and hands the storage back once. */
    for (int i = 0; i < 2; ++i) {
        fill(lease, 7);
        r = BALANCED(ctx, hook_text(ctx, 4, v[THROWN], lease));
        assert(r.status == OSEO_HOOK_THROW && r.value == v[THROWN]);
        assert(!ctx->has_diagnostic && lease->data == storage);
        assert(lease->written == 0u);
    }
    type_error(ctx, BALANCED(ctx, hook_text(ctx, 2, v[THROWN], lease)));
    type_error(ctx, BALANCED(ctx, hook_text(ctx, 5, v[THROWN], lease)));
    type_error(ctx, BALANCED(ctx, hook_text(ctx, 6, v[THROWN], lease)));
    type_error(ctx, BALANCED(ctx, hook_text(ctx, 7, v[THROWN], lease)));

    /* A callback under the entry, then one that replaces the entry. */
    before = callbacks;
    fill(lease, 0);
    r = BALANCED(ctx, hook_text(ctx, 8, v[TARGET], lease));
    assert(r.status == OSEO_HOOK_NORMAL && callbacks == before + 1u);
    fill(lease, 5);
    r = BALANCED(ctx, hook_text(ctx, 9, v[OTHER], lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 1u);
    fill(lease, 5);
    r = BALANCED(ctx, hook_text(ctx, 3, v[CALLBACK], lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 0u);
    assert(callbacks == before + 3u);

    /* The adopted lease also satisfies a forward adapter. */
    fill(lease, 41);
    r = BALANCED(ctx, hook_text(ctx, 10, oseo_number(1), lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 1u);
    data = oseo_internal_ffi_lease_borrow(lease, OSEO_LEASE_IN, 1u);
    assert(data != NULL && data[0] == 42u);
    assert(oseo_internal_ffi_lease_finish(lease, 0));

    /* The caller has to keep to the registered shape too. */
    before = callbacks;
    OseoPrivateLease stranger = {0};
    broken(ctx, hook_misuse(ctx, 1u, lease));
    broken(ctx, hook_misuse(ctx, 3u, lease));
    broken(ctx, hook_misuse(ctx, 2u, NULL));
    broken(ctx, hook_misuse(ctx, 2u, &stranger));
    broken(ctx, hook_unasked(ctx, lease));
    assert(callbacks == before && lease->written == 1u);
    broken(ctx, hook_limbs(ctx, 0, lease));

    /* NaN is a Number. `convert` returns any other operand without a numeric
     * value unchanged, which its contract does not declare. */
    r = BALANCED(ctx, hook_convert(ctx, oseo_number(NAN)));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(NAN));
    broken(ctx, BALANCED(ctx, hook_convert(ctx, oseo_undefined())));

    r = BALANCED(ctx, hook_digits(ctx, oseo_number(4096), lease));
    assert(r.status == OSEO_HOOK_NORMAL && r.length == 4u);
    assert(memcmp(storage, "4096", 4u) == 0);
    r = BALANCED(ctx, hook_digits(ctx, oseo_number(0.5), lease));
    assert(r.status == OSEO_HOOK_DECLINED && r.failure == 1u);
    /* Five digits do not fit. The entry's RangeError reaches the site. */
    r = BALANCED(ctx, hook_digits(ctx, oseo_number(40960), lease));
    assert(r.status == OSEO_HOOK_THROW && !ctx->has_diagnostic);
    assert(lease->written == 0u);
    close_site(&site);
}

static void read_only(void) {
    static Site site;
    open_site(&site, 32, 2);
    OseoContext *ctx = &site.context;
    uint32_t *data = oseo_internal_ffi_lease_borrow(
        &site.lease, OSEO_LEASE_OUT, 1u);
    data[0] = UINT32_MAX;
    assert(oseo_internal_ffi_lease_finish(&site.lease, 1));
    OseoHookResult r = BALANCED(ctx, hook_limbs(ctx, 0, &site.lease));
    assert(r.status == OSEO_HOOK_NORMAL);
    site.slots[OTHER] = r.value;
    site.slots[THROWN] = checked(oseo_internal_ascii_string(ctx, "0"));
    assert(checked(oseo_object_get(ctx, r.value, site.slots[THROWN])) ==
        oseo_number(UINT32_MAX));
    size_t providers = lease_calls;
    type_error(ctx, BALANCED(ctx, hook_limbs(ctx, -1, &site.lease)));
    r = BALANCED(ctx, hook_limbs(ctx, -2, &site.lease));
    assert(r.status == OSEO_HOOK_THROW && !ctx->has_diagnostic);
    /* An entry that only reads cannot change the prefix, even by throwing,
     * or hand the storage to a provider that writes. */
    assert(lease_calls == providers);
    assert(site.lease.written == 1u);
    close_site(&site);
}

static void *foreign(void *argument) {
    Site *site = argument;
    OseoContext *shared = &site->context;
    unsigned char before[sizeof(*shared)];
    memcpy(before, shared, sizeof(before));
    size_t calls = callbacks;
    OseoHookResult r = hook_text(
        shared, 9, site->slots[OTHER], &site->lease);
    assert(r.status == OSEO_HOOK_REFUSED);
    r = hook_convert(shared, oseo_number(1));
    assert(r.status == OSEO_HOOK_REFUSED);
    assert(callbacks == calls);
    assert(memcmp(before, shared, sizeof(before)) == 0);
    /* The same thread may enter a context that it started. */
    static OseoContext own;
    oseo_context_init(&own, "own", 3u);
    r = hook_convert(&own, oseo_number(1));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(3));
    oseo_context_destroy(&own);
    return NULL;
}

static OseoContext orphan;

static void *start_orphan(void *argument) {
    (void)argument;
    oseo_context_init(&orphan, "orphan", 6u);
    return NULL;
}

static void *enter_orphan(void *argument) {
    (void)argument;
    assert(hook_convert(&orphan, oseo_number(1)).status == OSEO_HOOK_REFUSED);
    return NULL;
}

static void on_thread(void *(*body)(void *), void *argument) {
    pthread_t thread;
    assert(pthread_create(&thread, NULL, body, argument) == 0);
    assert(pthread_join(thread, NULL) == 0);
}

static void threads(void) {
    static Site site;
    open_site(&site, 8, 1);
    fill(&site.lease, 7);
    on_thread(foreign, &site);
    assert(site.lease.written == 1u);
    OseoHookResult r = hook_convert(&site.context, oseo_number(1));
    assert(r.status == OSEO_HOOK_NORMAL);
    close_site(&site);
    /* A new thread can get the identifier of one that ended. It still does
     * not own that thread's context. */
    on_thread(start_orphan, NULL);
    on_thread(enter_orphan, NULL);
    assert(hook_convert(&orphan, oseo_number(1)).status == OSEO_HOOK_REFUSED);
    oseo_context_destroy(&orphan);
}

/* Runs inside a collection, through the test's copy of runtime_memory.c. */
static OseoContext *second;
static OseoContext *probed;
static size_t probes;

static void probe(OseoContext *context) {
    /* The other context's own allocations may collect as well. */
    if (context != probed) return;
    ++probes;
    assert(context->ffi_collecting);
    Snapshot before = snapshot(context);
    size_t attempts = context->allocation_attempts;
    assert(hook_convert(context, oseo_number(1)).status == OSEO_HOOK_REFUSED);
    assert(context->roots == before.roots && !context->has_diagnostic);
    assert(context->active_frame_slots == before.slots);
    assert(context->allocation_attempts == attempts);
    /* Another agent's context is not collecting. */
    assert(!second->ffi_collecting);
    OseoHookResult r = hook_convert(second, oseo_number(1));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(3));
    assert(context->ffi_collecting);
}

static void collection(void) {
    static OseoContext a, b;
    oseo_context_init(&a, "a", 1u);
    oseo_context_init(&b, "b", 1u);
    second = &b;
    probed = &a;
    hook_collection_probe = probe;
    for (int i = 0; i < 2; ++i) {
        size_t before = probes;
        oseo_collect(&a);
        assert(probes == before + 1u && !a.ffi_collecting);
        assert(hook_convert(&a, oseo_number(1)).status == OSEO_HOOK_NORMAL);
    }
    hook_collection_probe = NULL;
    oseo_context_destroy(&a);
    oseo_context_destroy(&b);
}

/* What one call costs with nothing else active, and where it stops. */
static void limits(void) {
    static Site site;
    open_site(&site, 8, 4);
    OseoContext *ctx = &site.context;
    OseoValue *v = site.slots;
    size_t cost = 0u;
    for (size_t slots = 1u; cost == 0u; ++slots) {
        ctx->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - slots;
        fill(&site.lease, 7);
        OseoHookResult r = BALANCED(
            ctx, hook_text(ctx, 1, oseo_number(-1), &site.lease));
        if (r.status == OSEO_HOOK_DECLINED) {
            cost = slots;
        } else {
            assert(r.status == OSEO_HOOK_THROW);
            assert(diagnosed(ctx, "OSEO2001"));
            /* A call that never reached its entry leaves the lease alone.
             * Once lent, any throw empties a writable one. */
            size_t own = OSEO_CALLABLE_FRAME_COST(
                OSEO_CALLABLE_FRAME_BASE_SLOTS + 3u);
            assert(site.lease.written == (slots < own ? 1u : 0u));
            oseo_context_clear_language_error(ctx);
        }
    }
    printf("hook slots %zu\n", cost);
    ctx->active_frame_slots = 0u;

    /* A hook charges no call depth. A call from its entry still does. */
    const size_t depths[] = {254u, 255u, 256u};
    for (size_t i = 0; i < 3u; ++i) {
        ctx->call_depth = depths[i];
        OseoResult control = oseo_call_function(ctx, v[CALLBACK],
            oseo_undefined(), 0u, NULL, oseo_undefined());
        const char *message = ctx->error_message;
        oseo_context_clear_language_error(ctx);
        OseoHookResult r = BALANCED(ctx, hook_convert(ctx, oseo_number(1)));
        assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(3));
        fill(&site.lease, 1);
        r = BALANCED(ctx, hook_text(ctx, 3, v[CALLBACK], &site.lease));
        assert((control.status == OSEO_STATUS_NORMAL) ==
            (depths[i] < OSEO_MAX_CALL_DEPTH));
        if (control.status == OSEO_STATUS_NORMAL) {
            assert(r.status == OSEO_HOOK_NORMAL && r.length == 0u);
        } else {
            assert(r.status == OSEO_HOOK_THROW && ctx->has_diagnostic);
            assert(strcmp(ctx->error_message, message) == 0);
        }
        oseo_context_clear_language_error(ctx);
    }
    ctx->call_depth = 0u;
    close_site(&site);
}

/* Fail each allocation of a call that adopts, writes, and returns. */
static void sweep(void) {
    size_t attempts = 0u;
    for (size_t i = 0; i <= attempts; ++i) {
        static Site site;
        open_site(&site, 8, 4);
        OseoContext *ctx = &site.context;
        fill(&site.lease, 7);
        /* This also restarts the count of attempts. Zero fails none. */
        oseo_context_fail_allocation_at(ctx, i);
        OseoHookResult r = BALANCED(
            ctx, hook_text(ctx, 0, oseo_number(9), &site.lease));
        if (i == 0u) {
            assert(r.status == OSEO_HOOK_NORMAL && r.length == 2u);
            attempts = ctx->allocation_attempts;
            assert(attempts != 0u);
            printf("hook allocations %zu\n", attempts);
        } else {
            assert(r.status == OSEO_HOOK_THROW && diagnosed(ctx, "OSEO2001"));
            assert(site.lease.written == 0u);
            oseo_context_clear_language_error(ctx);
            oseo_context_fail_allocation_at(ctx, 0u);
            fill(&site.lease, 7);
            r = hook_text(ctx, 0, oseo_number(9), &site.lease);
            assert(r.status == OSEO_HOOK_NORMAL && r.length == 2u);
        }
        close_site(&site);
    }
}

/* Teardown under a live adoption frees the lender's storage once. */
static void teardown(void) {
    static OseoContext ctx;
    static OseoPrivateLease lender, entry;
    OseoRootFrame hook = {NULL, NULL, 0u}, wrapper = hook, body = hook;
    oseo_context_init(&ctx, "teardown", 8u);
    OseoValue token = checked(oseo_internal_ffi_lease_acquire(
        &ctx, &lender, 8, 1));
    oseo_roots_push(&ctx, &hook);
    oseo_internal_ffi_lease_lend(&lender, &hook, OSEO_LEASE_INOUT);
    oseo_roots_push(&ctx, &wrapper);
    assert(oseo_private_lease_open(&ctx, &entry, token).status ==
        OSEO_STATUS_THROW);
    oseo_roots_push(&ctx, &body);
    checked(oseo_private_lease_open(&ctx, &entry, token));
    assert(ctx.ffi_lease == &entry && entry.data == lender.data);
    oseo_context_destroy(&ctx);
    assert(ctx.ffi_lease == NULL);
    assert(entry.owner == NULL && lender.owner == NULL);
}

int main(void) {
    leases();
    read_only();
    threads();
    collection();
    limits();
    sweep();
    teardown();
    puts("hook ok");
}
