/* The two sites of the resource probe. probe.ts puts one selection first:
 * SELECT_C, SELECT_HOOK, or SELECT_SCALAR with the emitted function. */
#include "runtime_internal.h"
#include <stdlib.h>

OseoResult probe_convert(OseoContext *, OseoValue, OseoPrivateLease *);
OseoResult probe_digits(OseoContext *, OseoValue, OseoPrivateLease *);

#ifdef SELECT_HOOK
OSEO_FFI_HOOK_SITE(convert);
OSEO_FFI_HOOK_SITE(digits);

OseoResult probe_convert(
    OseoContext *context, OseoValue operand, OseoPrivateLease *lease
) {
    (void)lease;
    OseoHookResult r = oseo_ffi_site_convert(context, &operand, 1u, NULL);
    return (OseoResult){
        r.status == OSEO_HOOK_NORMAL ? OSEO_STATUS_NORMAL : OSEO_STATUS_THROW,
        r.value};
}

OseoResult probe_digits(
    OseoContext *context, OseoValue operand, OseoPrivateLease *lease
) {
    OseoHookResult r = oseo_ffi_site_digits(context, &operand, 1u, lease);
    if (r.status == OSEO_HOOK_NORMAL) {
        return (OseoResult){
            OSEO_STATUS_NORMAL, oseo_number((double)r.length)};
    }
    if (r.status == OSEO_HOOK_DECLINED) {
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(-1)};
    }
    return (OseoResult){OSEO_STATUS_THROW, r.value};
}
#else
#ifndef SELECT_SCALAR
static double oseo_scalar(double x) {
    if (x != x) return x;
    return x * 2 + 1;
}
#endif

OseoResult probe_convert(
    OseoContext *context, OseoValue operand, OseoPrivateLease *lease
) {
    (void)lease;
    OseoResult r = oseo_to_number(context, operand);
    if (r.status != OSEO_STATUS_NORMAL) return r;
    return (OseoResult){
        OSEO_STATUS_NORMAL, oseo_number(oseo_scalar(number_value(r.value)))};
}

OseoResult probe_digits(
    OseoContext *context, OseoValue operand, OseoPrivateLease *lease
) {
    OseoResult r = oseo_to_number(context, operand);
    if (r.status != OSEO_STATUS_NORMAL) return r;
    double x = number_value(r.value);
    if (!(x >= 0 && x <= UINT32_MAX) || x != (double)(uint32_t)x) {
        return (OseoResult){OSEO_STATUS_NORMAL, oseo_number(-1)};
    }
    uint32_t rest = (uint32_t)x;
    uint8_t text[10];
    size_t length = 0u;
    do {
        text[length++] = (uint8_t)('0' + rest % 10u);
        rest /= 10u;
    } while (rest != 0u);
    uint8_t *data = oseo_internal_ffi_lease_borrow(
        lease, OSEO_LEASE_OUT, length);
    if (data == NULL) {
        return oseo_internal_throw_error(
            context, OSEO_ERROR_RANGE, "Scratch lease range exceeded.");
    }
    for (size_t i = 0; i < length; ++i) data[i] = text[length - 1u - i];
    if (!oseo_internal_ffi_lease_finish(lease, (double)length)) abort();
    return (OseoResult){OSEO_STATUS_NORMAL, oseo_number((double)length)};
}
#endif
