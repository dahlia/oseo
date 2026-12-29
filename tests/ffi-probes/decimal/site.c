#include "runtime_internal.h"

extern const OseoHookEntry oseo_ffi_site_decimal_parse;
extern const OseoHookEntry oseo_ffi_site_decimal_format;

OseoHookResult decimal_parse(
    OseoContext *, OseoPrivateLease *, size_t
);
OseoHookResult decimal_format(
    OseoContext *, OseoPrivateLease *, OseoValue, size_t, int
);

OseoHookResult decimal_parse(
    OseoContext *context, OseoPrivateLease *lease, size_t length
) {
    OseoValue args[] = {oseo_number((double)length)};
    return oseo_ffi_site_decimal_parse(context, args, 1u, lease);
}

OseoHookResult decimal_format(
    OseoContext *context, OseoPrivateLease *lease, OseoValue value,
    size_t capacity, int precision
) {
    OseoValue args[] = {
        value, oseo_number((double)capacity), oseo_number((double)precision)
    };
    return oseo_ffi_site_decimal_format(context, args, 3u, lease);
}
