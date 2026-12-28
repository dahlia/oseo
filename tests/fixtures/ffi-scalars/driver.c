#include "runtime_internal.h"
#include "probe.h"

extern OseoResult oseo_private_entry_ffi_scalars_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "scalar probe", 12);
    OseoResult input = oseo_internal_bigint_from_uint64(
        &context, UINT64_MAX, false);
    if (input.status != OSEO_STATUS_NORMAL) {
        oseo_context_destroy(&context);
        return 1;
    }
    OseoRootFrame frame = {NULL, &input.value, 1};
    oseo_roots_push(&context, &frame);
    OseoResult result = oseo_private_entry_ffi_scalars_probe(
        &context, oseo_undefined(), 1, &input.value);
    bool valid = result.status == OSEO_STATUS_NORMAL &&
        is_bigint(result.value) &&
        oseo_internal_bigint_compare_number(result.value, 0) > 0 &&
        oseo_internal_bigint_to_raw_uint64(result.value) == UINT64_MAX &&
        scalar_last_u64() == UINT64_MAX && scalar_calls() == 1;
    oseo_roots_pop(&context, &frame);
    oseo_context_destroy(&context);
    return valid ? 0 : 1;
}
