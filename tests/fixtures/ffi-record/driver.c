#include "record_site.h"
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The entry's operations, by the number that visit.ts gives them. */
enum {
    IGNORE = 1, EARLY, TWICE, KEEP, KEY, VALUE, HAS, CALL, ANSWER, LENGTH,
    FOREIGN, TAIL, CATCH, ALL
};
/* Functions that the driver's dispatcher runs. */
enum { RECEIVER = 1u, THROW, NEST, STEAL, STRAY };
/* Rooted values of one site. SCRATCH is also the environment of functions. */
enum { NAME, SECRET, THROWN, REALM, CALLEE, SCRATCH, KEPT, ITEM, ROOTS };

typedef struct {
    OseoContext context;
    OseoRootFrame frame;
    /* The last three are a record with a key, a value, and a callable. */
    OseoValue v[ROOTS + 3];
    OseoValue *slots;
    Lent lent;
} Site;

static Site *current;
static size_t callbacks;
static size_t answers;

static OseoValue checked_at(OseoResult result, int line) {
    if (result.status != OSEO_STATUS_NORMAL) {
        fprintf(stderr, "line %d: unexpected completion\n", line);
        abort();
    }
    return result.value;
}
#define checked(result) checked_at(result, __LINE__)

typedef struct {
    OseoRootFrame *roots;
    OseoActivation *activation;
    OseoPrivateRecord *record;
    OseoPrivateLease *lease;
    OseoValue realm;
    size_t depth, slots;
} Snapshot;

static Snapshot snapshot(const OseoContext *context) {
    return (Snapshot){
        context->roots, context->activation, context->ffi_record,
        context->ffi_lease, context->realm_record, context->call_depth,
        context->active_frame_slots
    };
}

/* A callback makes balanced calls of its own, so the snapshots stack up.
 * Arguments have no order in C, so each is taken before its call. */
static Snapshot taken[4];
static size_t taken_count;
#define BALANCED(context, call) \
    (taken[taken_count++] = snapshot(context), balanced(context, call))

static OseoHookResult balanced(
    const OseoContext *context, OseoHookResult result
) {
    const Snapshot before = taken[--taken_count];
    const Snapshot after = snapshot(context);
    assert(after.roots == before.roots && after.realm == before.realm);
    assert(after.activation == before.activation);
    assert(after.record == before.record && after.lease == before.lease);
    assert(after.depth == before.depth && after.slots == before.slots);
    return result;
}

static bool diagnosed(const OseoContext *context, const char *code) {
    return context->has_diagnostic && strcmp(context->error_code, code) == 0;
}

static void stopped(
    OseoContext *context, OseoHookResult result, const char *code
) {
    assert(result.status == OSEO_HOOK_THROW && diagnosed(context, code));
    oseo_context_clear_language_error(context);
}

static void raised(
    OseoContext *context, OseoHookResult result, OseoIntrinsic prototype
) {
    assert(result.status == OSEO_HOOK_THROW && !context->has_diagnostic);
    assert(checked(oseo_internal_get_prototype(context, result.value)) ==
        checked(oseo_intrinsic(context, prototype)));
}
#define type_error(context, result) \
    raised(context, result, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE)
#define range_error(context, result) \
    raised(context, result, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE)

/* Reads one element of an array that only `KEPT` roots. */
static OseoValue item(Site *site, OseoValue array, const char *index) {
    site->v[KEPT] = array;
    site->v[ITEM] = checked(oseo_internal_ascii_string(&site->context, index));
    return checked(oseo_object_get(
        &site->context, site->v[KEPT], site->v[ITEM]));
}

/* A visit whose record holds the site's own slots. */
static OseoHookResult visit(Site *site, double op, OseoValue extra) {
    return BALANCED(
        &site->context, site_visit(&site->context, &site->lent, op, extra));
}

static OseoResult accept(
    OseoContext *context, const OseoPrivateRecord *record, size_t index,
    OseoValue value
) {
    ++answers;
    assert(index == 0u);
    assert(oseo_internal_ffi_record_slot(record, index) == current->slots[0]);
    /* The entry roots the value and the record roots its slots. */
    oseo_collect(context);
    assert(value == current->slots[1]);
    /* The entry does not see what the owner returns. */
    return (OseoResult){OSEO_STATUS_NORMAL, value};
}

static OseoResult decline(
    OseoContext *context, const OseoPrivateRecord *record, size_t index,
    OseoValue value
) {
    (void)context;
    (void)record;
    (void)index;
    (void)value;
    return (OseoResult){OSEO_STATUS_THROW, current->v[THROWN]};
}

/* A second record lives and dies while the first one is lent. */
static void nest(Site *site) {
    OseoContext *context = &site->context;
    OseoPrivateRecord *outer = context->ffi_record;
    const OseoValue outer_token = lent_token;
    const OseoValue value = oseo_number(7);
    const Lent inner = {&oseo_ffi_record_wide, &value, 1u, NULL};
    OseoHookResult r = BALANCED(context, site_wide(context, &inner, 0));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(7));
    assert(context->ffi_record == outer);
    /* The outer token names nothing while the inner record is lent, and the
     * running entry has already opened it otherwise. */
    const Lent again = {
        &oseo_ffi_record_fields, site->slots, 3u, NULL
    };
    r = BALANCED(context, site_visit(context, &again, FOREIGN, outer_token));
    type_error(context, r);
    type_error(context, BALANCED(
        context, hook_visit(context, LENGTH, outer_token, oseo_null())));
    lent_token = outer_token;
}

static OseoResult dispatch(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t count, const OseoValue *arguments, OseoValue new_target
) {
    size_t code = 0u;
    (void)new_target;
    checked(oseo_function_code_id(context, callee, &code));
    ++callbacks;
    switch (code) {
    case RECEIVER:
        assert(count == 0u);
        oseo_collect(context);
        return (OseoResult){OSEO_STATUS_NORMAL, receiver};
    case THROW:
        return (OseoResult){OSEO_STATUS_THROW, current->v[THROWN]};
    case NEST:
        nest(current);
        return (OseoResult){OSEO_STATUS_NORMAL, receiver};
    case STEAL:
        /* The entry above has the token but has not opened the record. A
         * call to the same entry that does not lend it cannot open it. */
        type_error(context, BALANCED(context,
            hook_visit(context, LENGTH, arguments[0], oseo_null())));
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(1)};
    case STRAY:
        /* That entry has returned, so its view is gone and stays gone. */
        assert(context->ffi_record->adopted);
        assert(context->ffi_record->view == NULL);
        type_error(context, BALANCED(context,
            hook_visit(context, LENGTH, arguments[0], oseo_null())));
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(2)};
    default:
        return oseo_unknown_function(context, code);
    }
}

static OseoValue callable(Site *site, size_t code) {
    site->v[SCRATCH] = checked(oseo_environment_create(&site->context, 0u));
    return checked(oseo_function_create(&site->context, code,
        site->v[SCRATCH], NULL, 0u, 0u, OSEO_FUNCTION_ORDINARY,
        oseo_undefined(), oseo_undefined(), OSEO_FUNCTION_NAME_PREFIX_NONE));
}

static void open_site(Site *site) {
    OseoContext *context = &site->context;
    current = site;
    oseo_context_init(context, "record", 6u);
    oseo_context_set_function_dispatcher(context, dispatch);
    for (size_t i = 0; i < ROOTS + 3u; ++i) site->v[i] = oseo_undefined();
    site->slots = &site->v[ROOTS];
    site->frame = (OseoRootFrame){NULL, site->v, ROOTS + 3u};
    oseo_roots_push(context, &site->frame);
    site->slots[0] = checked(oseo_internal_ascii_string(context, "field"));
    site->slots[1] = checked(oseo_object_create(context, oseo_null()));
    site->slots[2] = callable(site, RECEIVER);
    site->v[SECRET] = checked(oseo_private_name_create(context));
    site->v[THROWN] = checked(oseo_object_create(context, oseo_null()));
    site->lent = (Lent){&oseo_ffi_record_fields, site->slots, 3u, accept};
}

static void close_site(Site *site) {
    assert(site->context.ffi_record == NULL);
    oseo_roots_pop(&site->context, &site->frame);
    oseo_context_destroy(&site->context);
}

static void reads(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    OseoHookResult r;

    /* Every slot, across a call, a collection, and an answer. */
    r = visit(&site, ALL, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL && callbacks == 1u && answers == 1u);
    const OseoValue all = r.value;
    assert(item(&site, all, "0") == site.slots[0]);
    assert(item(&site, all, "1") == site.slots[1]);
    assert(item(&site, all, "2") == site.slots[1]);

    r = visit(&site, KEY, oseo_number(0));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[0]);
    r = visit(&site, VALUE, oseo_number(1));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[1]);
    r = visit(&site, HAS, oseo_number(2));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_boolean(true));
    r = visit(&site, CALL, oseo_number(2));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[1]);
    r = visit(&site, ANSWER, oseo_number(0));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_undefined());
    r = visit(&site, LENGTH, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(3));

    /* Each accessor takes only the slots of its own kind. */
    const size_t before = callbacks + answers;
    const struct { int op, index; } wrong[] = {
        {KEY, 1}, {KEY, 2}, {VALUE, 0}, {VALUE, 2}, {HAS, 0}, {HAS, 1},
        {CALL, 0}, {CALL, 1}, {ANSWER, 1}, {ANSWER, 2},
    };
    for (size_t i = 0; i < sizeof(wrong) / sizeof(*wrong); ++i) {
        type_error(ctx, visit(&site, wrong[i].op, oseo_number(wrong[i].index)));
    }
    const double outside[] = {-1, 3, 64, 0.5, 0x1p64, INFINITY, NAN};
    for (int op = KEY; op <= ANSWER; ++op) {
        for (size_t i = 0; i < sizeof(outside) / sizeof(*outside); ++i) {
            range_error(ctx, visit(&site, op, oseo_number(outside[i])));
        }
        type_error(ctx, visit(&site, op, oseo_undefined()));
        type_error(ctx, visit(&site, op, site.slots[0]));
    }
    r = visit(&site, KEY, oseo_number(-0.0));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[0]);

    /* A shorter record has only the slots it was lent with. */
    site.lent.count = 2u;
    range_error(ctx, visit(&site, HAS, oseo_number(2)));
    r = visit(&site, LENGTH, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(2));
    site.lent.count = 3u;

    /* A callable slot may be empty, and is then not called. */
    const OseoValue function = site.slots[2];
    site.v[CALLEE] = function;
    site.slots[2] = oseo_undefined();
    r = visit(&site, HAS, oseo_number(2));
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_boolean(false));
    type_error(ctx, visit(&site, CALL, oseo_number(2)));
    site.slots[2] = function;

    /* A private name is a key, but never a value that the entry gets. */
    const OseoValue name = site.slots[0];
    site.v[NAME] = name;
    site.slots[0] = site.v[SECRET];
    type_error(ctx, visit(&site, KEY, oseo_number(0)));
    assert(callbacks + answers == before);
    r = visit(&site, ANSWER, oseo_number(0));
    assert(r.status == OSEO_HOOK_NORMAL && callbacks + answers == before + 1u);
    site.slots[0] = name;
    site.lent.answer = NULL;
    type_error(ctx, visit(&site, ANSWER, oseo_number(0)));
    close_site(&site);
}

/* The record alone keeps its values alive and at their identities. */
static void rooted(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    static OseoValue values[OSEO_FFI_RECORD_SLOTS];
    const Lent all = {
        &oseo_ffi_record_wide, values, OSEO_FFI_RECORD_SLOTS, NULL
    };
    assert(oseo_ffi_record_wide.count == OSEO_FFI_RECORD_SLOTS);
    for (size_t i = 0; i < OSEO_FFI_RECORD_SLOTS; i += 9u) {
        for (size_t j = 0; j < OSEO_FFI_RECORD_SLOTS; ++j) {
            values[j] = oseo_number((double)j);
        }
        values[i] = checked(oseo_object_create(ctx, oseo_null()));
        const OseoValue object = values[i];
        site_interlude = oseo_collect;
        OseoHookResult r = BALANCED(ctx, site_wide(ctx, &all, (double)i));
        site_interlude = NULL;
        assert(r.status == OSEO_HOOK_NORMAL && r.value == object);
        assert(tag_of(object) == OSEO_TAG_HEAP);
        assert(heap_object(object)->kind == OSEO_HEAP_OBJECT);
    }
    close_site(&site);
}

static void throws(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    site.slots[2] = callable(&site, THROW);
    OseoHookResult r = visit(&site, CALL, oseo_number(2));
    assert(r.status == OSEO_HOOK_THROW && !ctx->has_diagnostic);
    assert(r.value == site.v[THROWN]);
    r = visit(&site, CATCH, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL);
    const OseoValue caught = r.value;
    assert(item(&site, caught, "0") == site.v[THROWN]);
    assert(item(&site, caught, "1") == site.slots[0]);
    assert(item(&site, caught, "2") == site.slots[1]);
    /* So does a value that the native owner throws at an answer. */
    site.lent.answer = decline;
    r = visit(&site, ANSWER, oseo_number(0));
    assert(r.status == OSEO_HOOK_THROW && !ctx->has_diagnostic);
    assert(r.value == site.v[THROWN]);
    close_site(&site);
}

static OseoValue swapped;
static void swap_realm(OseoContext *context) {
    const OseoValue realm = context->realm_record;
    context->realm_record = swapped;
    swapped = realm;
}

static void scope(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    OseoHookResult r;
    type_error(ctx, visit(&site, TWICE, oseo_undefined()));

    /* The token outlives the call, but opens nothing afterwards. */
    r = visit(&site, KEEP, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL && r.value == lent_token);
    site.v[KEPT] = r.value;
    type_error(ctx, BALANCED(ctx,
        hook_visit(ctx, LENGTH, site.v[KEPT], oseo_null())));
    /* Nor does it name a later record, in either position. */
    type_error(ctx, visit(&site, FOREIGN, site.v[KEPT]));
    site.v[CALLEE] = callable(&site, STEAL);
    r = visit(&site, EARLY, site.v[CALLEE]);
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(1));
    site.v[CALLEE] = callable(&site, STRAY);
    r = visit(&site, TAIL, site.v[CALLEE]);
    assert(r.status == OSEO_HOOK_NORMAL && r.value == oseo_number(2));

    /* A record is lent to the one entry that its registration trusts. */
    const Lent mine = {&oseo_ffi_record_fields, site.slots, 3u, NULL};
    type_error(ctx, BALANCED(ctx, site_wide(ctx, &mine, 1)));
    const Lent theirs = {&oseo_ffi_record_wide, &site.slots[1], 1u, NULL};
    type_error(ctx, BALANCED(
        ctx, site_visit(ctx, &theirs, VALUE, oseo_number(0))));

    /* A reentrant call lends its own record and leaves this one intact. */
    site.slots[2] = callable(&site, NEST);
    r = visit(&site, ALL, oseo_undefined());
    assert(r.status == OSEO_HOOK_NORMAL);
    const OseoValue all = r.value;
    assert(item(&site, all, "0") == site.slots[0]);
    assert(item(&site, all, "1") == site.slots[1]);

    /* The record belongs to the realm that lent it. */
    site.v[REALM] = checked(oseo_internal_realm_create(ctx));
    const OseoValue home = ctx->realm_record;
    swapped = site.v[REALM];
    site_interlude = swap_realm;
    r = site_visit(ctx, &site.lent, LENGTH, oseo_undefined());
    site_interlude = NULL;
    assert(r.status == OSEO_HOOK_THROW && !ctx->has_diagnostic);
    assert(ctx->realm_record == site.v[REALM]);
    ctx->realm_record = home;
    close_site(&site);
}

/* The helpers judge a view on its own, whatever entry holds it. */
static void agents(void) {
    static Site site;
    static OseoContext other;
    open_site(&site);
    OseoContext *ctx = &site.context;
    oseo_context_init(&other, "other", 5u);
    OseoPrivateRecord record = {0};
    OseoPrivateRecordView view = {0}, stranger = {0};
    OseoHookResult refused;
    OseoValue token;
    const OseoRecordLayout *const granted[] = {&oseo_ffi_record_fields};
    assert(oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, accept, &token, &refused));
    OseoRootFrame frames[3] = {{NULL, NULL, 0u}};
    /* Too few frames, then as many as a hooked entry has, then too many. */
    for (int i = 0; i < 4; ++i) {
        const bool direct = i == 3;
        OseoResult r = oseo_private_record_adopt(
            ctx, &view, token, granted, 0u);
        assert(r.status == OSEO_STATUS_THROW && !record.adopted);
        r = oseo_private_record_adopt(&other, &view, token, granted, 1u);
        assert(r.status == OSEO_STATUS_THROW && view.record == NULL);
        r = oseo_private_record_adopt(ctx, &view, token, granted, 1u);
        assert((r.status == OSEO_STATUS_NORMAL) == direct);
        if (!direct) oseo_roots_push(ctx, &frames[i]);
    }
    assert(view.record == &record);
    const OseoValue zero = oseo_number(0);
#define REFUSED(context, view, token) \
    assert(oseo_private_record_length(context, view, token).status == \
        OSEO_STATUS_THROW); \
    assert(oseo_private_record_key(context, view, token, zero).status == \
        OSEO_STATUS_THROW); \
    assert(oseo_private_record_answer(context, view, token, zero, zero) \
        .status == OSEO_STATUS_THROW)
    checked(oseo_private_record_key(ctx, &view, token, zero));
    REFUSED(&other, &view, token);
    REFUSED(ctx, &stranger, token);
    REFUSED(ctx, &view, oseo_undefined());
    REFUSED(ctx, &view, zero);
    checked(oseo_private_record_key(ctx, &view, token, zero));
    /* Nor can a view be used while a later record is lent. */
    OseoPrivateRecord later = {0};
    OseoValue unused;
    assert(oseo_internal_ffi_record_lend(ctx, &later,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &unused, &refused));
    REFUSED(ctx, &view, token);
    oseo_internal_ffi_record_reclaim(&later);
    checked(oseo_private_record_key(ctx, &view, token, zero));
    /* A released view is over, and the record does not open again. */
    oseo_private_record_release(&view);
    REFUSED(ctx, &view, token);
    assert(oseo_private_record_adopt(ctx, &stranger, token, granted, 1u)
        .status == OSEO_STATUS_THROW);
    assert(record.adopted && stranger.record == NULL);
    for (int i = 2; i >= 0; --i) oseo_roots_pop(ctx, &frames[i]);
    oseo_internal_ffi_record_reclaim(&record);
    /* The owner takes a record back even from a view that is open. */
    assert(oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &refused));
    for (int i = 0; i < 3; ++i) oseo_roots_push(ctx, &frames[i]);
    checked(oseo_private_record_adopt(ctx, &view, token, granted, 1u));
    for (int i = 2; i >= 0; --i) oseo_roots_pop(ctx, &frames[i]);
    oseo_internal_ffi_record_reclaim(&record);
    assert(view.record == NULL && record.owner == NULL);
    REFUSED(ctx, &view, token);
    /* It may already have rooted a result above the record. */
    assert(oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &refused));
    oseo_roots_push(ctx, &frames[0]);
    oseo_internal_ffi_record_reclaim(&record);
    assert(ctx->roots == &frames[0] && frames[0].previous == &site.frame);
    oseo_roots_pop(ctx, &frames[0]);
    /* Or lent another record, which stays usable without this one. */
    assert(oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &unused, &refused));
    assert(oseo_internal_ffi_record_lend(ctx, &later,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &refused));
    oseo_internal_ffi_record_reclaim(&record);
    assert(ctx->ffi_record == &later && later.outer == NULL);
    assert(ctx->roots == &later.frame && later.frame.previous == &site.frame);
    for (int i = 0; i < 3; ++i) oseo_roots_push(ctx, &frames[i]);
    checked(oseo_private_record_adopt(ctx, &view, token, granted, 1u));
    checked(oseo_private_record_key(ctx, &view, token, zero));
    for (int i = 2; i >= 0; --i) oseo_roots_pop(ctx, &frames[i]);
    oseo_internal_ffi_record_reclaim(&later);
    assert(ctx->ffi_record == NULL && ctx->roots == &site.frame);
    oseo_private_record_release(&view);
    oseo_internal_ffi_record_reclaim(&record);
    oseo_context_destroy(&other);
    close_site(&site);
}

static void *foreign(void *argument) {
    Site *site = argument;
    OseoContext *shared = &site->context;
    unsigned char before[sizeof(*shared)];
    memcpy(before, shared, sizeof(before));
    OseoHookResult r = site_visit(
        shared, &site->lent, LENGTH, oseo_undefined());
    assert(r.status == OSEO_HOOK_REFUSED);
    assert(memcmp(before, shared, sizeof(before)) == 0);
    return NULL;
}

/* A site cannot lend what its registration does not declare. */
static void contract(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    const Lent good = site.lent;
    const size_t attempts = ctx->allocation_attempts;
    site.lent.count = 0u;
    stopped(ctx, visit(&site, LENGTH, oseo_undefined()), "OSEO3001");
    site.lent.count = 4u;
    stopped(ctx, visit(&site, LENGTH, oseo_undefined()), "OSEO3001");
    site.lent = good;
    const struct { size_t slot; OseoValue value; } wrong[] = {
        {0u, oseo_number(0)}, {0u, site.slots[1]}, {0u, oseo_undefined()},
        {1u, site.v[SECRET]}, {1u, oseo_uninitialized()},
        {1u, site.v[SCRATCH]},
        {2u, oseo_number(0)}, {2u, site.slots[1]}, {2u, oseo_null()},
    };
    for (size_t i = 0; i < sizeof(wrong) / sizeof(*wrong); ++i) {
        const OseoValue slot = site.slots[wrong[i].slot];
        site.slots[wrong[i].slot] = wrong[i].value;
        stopped(ctx, visit(&site, LENGTH, oseo_undefined()), "OSEO3001");
        site.slots[wrong[i].slot] = slot;
    }
    assert(ctx->allocation_attempts == attempts);
    /* A record that is already lent cannot be lent again. */
    OseoPrivateRecord record = {0};
    OseoHookResult r;
    OseoValue token;
    assert(oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &r));
    assert(!oseo_internal_ffi_record_lend(ctx, &record,
        &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &r));
    stopped(ctx, r, "OSEO3001");
    assert(ctx->ffi_record == &record && record.outer == NULL);
    oseo_internal_ffi_record_reclaim(&record);

    pthread_t thread;
    assert(pthread_create(&thread, NULL, foreign, &site) == 0);
    assert(pthread_join(thread, NULL) == 0);
    ctx->ffi_collecting = true;
    r = visit(&site, LENGTH, oseo_undefined());
    assert(r.status == OSEO_HOOK_REFUSED && !ctx->has_diagnostic);
    ctx->ffi_collecting = false;
    close_site(&site);
}

/* A record and a scratch lease that one hook lends together. */
static void with_lease(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    OseoPrivateLease lease = {0};
    checked(oseo_internal_ffi_lease_acquire(ctx, &lease, 8u, 1u));
    uint8_t *data = oseo_internal_ffi_lease_borrow(&lease, OSEO_LEASE_OUT, 1u);
    data[0] = 42u;
    assert(oseo_internal_ffi_lease_finish(&lease, 1));
    const Lent pair = {&oseo_ffi_record_pair, &site.slots[1], 1u, NULL};
    for (int order = 0; order < 2; ++order) {
        OseoHookResult r = BALANCED(ctx, site_both(ctx, &pair, order, &lease));
        assert(r.status == OSEO_HOOK_NORMAL);
        const OseoValue both = r.value;
        assert(item(&site, both, "0") == site.slots[1]);
        assert(item(&site, both, "1") == oseo_number(42));
    }
    oseo_private_lease_release(&lease);
    close_site(&site);
}

/* The fewest free slots with which a visit completes, and what it then
 * allocates once the strings that calls share exist. */
static size_t smallest(Site *site, bool lends, size_t *attempts) {
    OseoContext *ctx = &site->context;
    assert(visit(site, IGNORE, oseo_undefined()).status == OSEO_HOOK_NORMAL);
    for (size_t slots = 1u;; ++slots) {
        ctx->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS - slots;
        const size_t before = ctx->allocation_attempts;
        OseoHookResult r = lends
            ? visit(site, IGNORE, oseo_undefined())
            : BALANCED(ctx, hook_visit(
                ctx, IGNORE, oseo_undefined(), oseo_undefined()));
        if (r.status == OSEO_HOOK_NORMAL) {
            ctx->active_frame_slots = 0u;
            *attempts = ctx->allocation_attempts - before;
            return slots;
        }
        stopped(ctx, r, "OSEO2001");
    }
}

static void limits(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    size_t bare_attempts = 0u, attempts = 0u;
    const size_t bare = smallest(&site, false, &bare_attempts);
    const size_t lent = smallest(&site, true, &attempts);
    printf("record slots %zu\nrecord allocations %zu\n",
        lent - bare, attempts - bare_attempts);
    /* The record charges its roots and 32 slots, and nothing else. */
    assert(lent - bare == OSEO_CALLABLE_FRAME_COST(
        OSEO_CALLABLE_FRAME_BASE_SLOTS + 5u));

    /* A record charges no call depth. The function in it still does. */
    const size_t depths[] = {254u, 255u, 256u};
    for (size_t i = 0; i < 3u; ++i) {
        ctx->call_depth = depths[i];
        OseoHookResult r = visit(&site, VALUE, oseo_number(1));
        assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[1]);
        r = visit(&site, CALL, oseo_number(2));
        if (depths[i] < OSEO_MAX_CALL_DEPTH) {
            assert(r.status == OSEO_HOOK_NORMAL && r.value == site.slots[1]);
        } else {
            stopped(ctx, r, "OSEO2001");
        }
    }
    ctx->call_depth = 0u;
    close_site(&site);
}

/* Fail each allocation of a visit that reads, calls, and answers. */
static void sweep(void) {
    size_t attempts = 0u;
    for (size_t i = 0; i <= attempts; ++i) {
        static Site site;
        open_site(&site);
        OseoContext *ctx = &site.context;
        oseo_context_fail_allocation_at(ctx, i);
        OseoHookResult r = visit(&site, ALL, oseo_undefined());
        if (i == 0u) {
            assert(r.status == OSEO_HOOK_NORMAL);
            attempts = ctx->allocation_attempts;
            assert(attempts > 2u);
            printf("visit allocations %zu\n", attempts);
        } else {
            stopped(ctx, r, "OSEO2001");
            oseo_context_fail_allocation_at(ctx, 0u);
            r = visit(&site, ALL, oseo_undefined());
            assert(r.status == OSEO_HOOK_NORMAL);
        }
        close_site(&site);
    }
}

/* Teardown inside a call takes back every record that is still lent. */
static void teardown(void) {
    static Site site;
    open_site(&site);
    OseoContext *ctx = &site.context;
    OseoPrivateRecord records[2] = {{0}, {0}};
    OseoHookResult r;
    OseoValue token;
    for (int i = 0; i < 2; ++i) {
        assert(oseo_internal_ffi_record_lend(ctx, &records[i],
            &oseo_ffi_record_fields, site.slots, 3u, NULL, &token, &r));
    }
    assert(ctx->ffi_record == &records[1] && records[1].outer == &records[0]);
    oseo_context_destroy(ctx);
    assert(ctx->ffi_record == NULL && ctx->active_frame_slots == 0u);
    assert(records[0].owner == NULL && records[1].owner == NULL);
}

int main(void) {
    reads();
    rooted();
    throws();
    scope();
    agents();
    contract();
    with_lease();
    limits();
    sweep();
    teardown();
    puts("record ok");
}
