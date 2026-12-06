/* Keep the fixture assertions in optimized builds. */
#ifdef NDEBUG
#undef NDEBUG
#endif

#include "runtime_internal.h"

#include <assert.h>

_Static_assert(OSEO_MAX_STRING_LENGTH == 256u, "private String limit");

OseoResult uri_test_observe_encode_call(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argc, const OseoValue *argv, OseoValue new_target
);

/* Every generated unit sees the alias, but only one defines the trace. */
#if !defined(OSEO_C_BODY_UNIT) || OSEO_C_BODY_UNIT == 0
typedef struct EncodeCall {
    struct EncodeCall *previous;
    OseoContext *context;
    OseoValue realm_record;
    const OseoRealm *realm;
    size_t errors;
} EncodeCall;

static EncodeCall *active_call;
static size_t calls[2];
static size_t creations[2][OSEO_ERROR_KIND_COUNT];

/* Called at entry to the private copy of the original C error factory. */
void uri_test_observe_error_creation(
    const OseoContext *context, OseoErrorKind kind
) {
    if (active_call == NULL) return;
    assert(context == active_call->context);
    assert(context->realm_record == active_call->realm_record);
    assert(context->realm == active_call->realm);
    const bool foreign = context->realm_record != oseo_undefined();
    assert(kind == OSEO_ERROR_RANGE || kind == OSEO_ERROR_URI ||
        kind == OSEO_ERROR_TYPE);
    creations[foreign][kind]++;
    active_call->errors++;
}

OseoResult uri_test_observe_encode_call(
    OseoContext *context, OseoValue callee, OseoValue receiver,
    size_t argc, const OseoValue *argv, OseoValue new_target
) {
    if (!is_function(callee)) {
        return oseo_call_function(
            context, callee, receiver, argc, argv, new_target
        );
    }
    const OseoValue called_realm = function_object(callee)->realm;
    const OseoRealm *realm = oseo_internal_realm_state(context, called_realm);
    if (callee != realm->intrinsics[OSEO_INTRINSIC_ENCODE_URI] &&
        callee != realm->intrinsics[OSEO_INTRINSIC_ENCODE_URI_COMPONENT]) {
        return oseo_call_function(
            context, callee, receiver, argc, argv, new_target
        );
    }

    const OseoValue caller_realm = context->realm_record;
    const OseoRealm *caller = context->realm;
    const OseoRootFrame *roots = context->roots;
    const OseoActivation *activation = context->activation;
    const OseoConstructorScope *constructor_scope = context->constructor_scope;
    const size_t depth = context->call_depth;
    const size_t slots = context->active_frame_slots;
    calls[called_realm != oseo_undefined()]++;
    EncodeCall call = {active_call, context, called_realm, realm, 0u};
    active_call = &call;
    const OseoResult result = oseo_call_function(
        context, callee, receiver, argc, argv, new_target
    );
    active_call = call.previous;
    assert(context->realm_record == caller_realm && context->realm == caller);
    assert(context->roots == roots && context->activation == activation);
    assert(context->constructor_scope == constructor_scope);
    assert(context->call_depth == depth);
    assert(context->active_frame_slots == slots);
    assert(!context->has_diagnostic);
    assert(call.errors <= 1u);
    if (call.errors != 0u) assert(result.status == OSEO_STATUS_THROW);
    return result;
}

static int realm_main(int argc, char **argv);

int main(int argc, char **argv) {
    const int status = realm_main(argc, argv);
    assert(status == 0);
    assert(active_call == NULL);
    /* realm.js calls two local and four foreign encoders. errors.js adds
     * two sets of eight calls and two reentries in each realm. */
    assert(calls[0] == 20u);
    assert(calls[1] == 22u);
    /* realm.js makes two foreign URI errors and one TypeError in each realm. */
    assert(creations[0][OSEO_ERROR_TYPE] == 1u);
    assert(creations[1][OSEO_ERROR_TYPE] == 1u);
    assert(creations[0][OSEO_ERROR_RANGE] == 4u);
    assert(creations[1][OSEO_ERROR_RANGE] == 4u);
    assert(creations[0][OSEO_ERROR_URI] == 4u);
    assert(creations[1][OSEO_ERROR_URI] == 6u);
    return status;
}
#endif

/* Apply the aliases only to the generated fixture translation unit. */
#define oseo_call_function uri_test_observe_encode_call
#define main realm_main
