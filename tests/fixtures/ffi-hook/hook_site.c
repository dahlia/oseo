#include "hook_site.h"

void (*hook_collection_probe)(OseoContext *);

OSEO_FFI_HOOK_SITE(text);
OSEO_FFI_HOOK_SITE(limbs);
OSEO_FFI_HOOK_SITE(digits);
OSEO_FFI_HOOK_SITE(convert);

OseoHookResult hook_text(
    OseoContext *context, double op, OseoValue value, OseoPrivateLease *lease
) {
    const OseoValue values[] = {oseo_number(op), value};
    return oseo_ffi_site_text(context, values, 2u, lease);
}

OseoHookResult hook_limbs(
    OseoContext *context, double index, OseoPrivateLease *lease
) {
    const OseoValue values[] = {oseo_number(index)};
    return oseo_ffi_site_limbs(context, values, 1u, lease);
}

OseoHookResult hook_digits(
    OseoContext *context, OseoValue value, OseoPrivateLease *lease
) {
    return oseo_ffi_site_digits(context, &value, 1u, lease);
}

OseoHookResult hook_convert(OseoContext *context, OseoValue value) {
    return oseo_ffi_site_convert(context, &value, 1u, NULL);
}

OseoHookResult hook_misuse(
    OseoContext *context, size_t count, OseoPrivateLease *lease
) {
    const OseoValue values[3] = {
        oseo_undefined(), oseo_undefined(), oseo_undefined()
    };
    return oseo_ffi_site_text(context, values, count, lease);
}

OseoHookResult hook_unasked(OseoContext *context, OseoPrivateLease *lease) {
    const OseoValue value = oseo_number(1);
    return oseo_ffi_site_convert(context, &value, 1u, lease);
}
