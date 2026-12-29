#include "record_site.h"

OSEO_FFI_HOOK_SITE(visit);
OSEO_FFI_HOOK_SITE(wide);
OSEO_FFI_HOOK_SITE(both);

OseoValue lent_token;
void (*site_interlude)(OseoContext *);

static bool lend(
    OseoContext *context, OseoPrivateRecord *record, const Lent *lent,
    OseoValue *token, OseoHookResult *refused
) {
    if (!oseo_internal_ffi_record_lend(context, record, lent->layout,
            lent->values, lent->count, lent->answer, token, refused)) {
        return false;
    }
    lent_token = *token;
    if (site_interlude != NULL) site_interlude(context);
    return true;
}

OseoHookResult hook_visit(
    OseoContext *context, double op, OseoValue token, OseoValue extra
) {
    const OseoValue values[] = {oseo_number(op), token, extra};
    return oseo_ffi_site_visit(context, values, 3u, NULL);
}

OseoHookResult hook_wide(OseoContext *context, OseoValue token, double index) {
    const OseoValue values[] = {token, oseo_number(index)};
    return oseo_ffi_site_wide(context, values, 2u, NULL);
}

OseoHookResult site_visit(
    OseoContext *context, const Lent *lent, double op, OseoValue extra
) {
    OseoPrivateRecord record = {0};
    OseoHookResult result;
    OseoValue token;
    if (!lend(context, &record, lent, &token, &result)) return result;
    result = hook_visit(context, op, token, extra);
    oseo_internal_ffi_record_reclaim(&record);
    return result;
}

OseoHookResult site_wide(
    OseoContext *context, const Lent *lent, double index
) {
    OseoPrivateRecord record = {0};
    OseoHookResult result;
    OseoValue token;
    if (!lend(context, &record, lent, &token, &result)) return result;
    result = hook_wide(context, token, index);
    oseo_internal_ffi_record_reclaim(&record);
    return result;
}

OseoHookResult site_both(
    OseoContext *context, const Lent *lent, double order,
    OseoPrivateLease *lease
) {
    OseoPrivateRecord record = {0};
    OseoHookResult result;
    OseoValue token;
    if (!lend(context, &record, lent, &token, &result)) return result;
    const OseoValue values[] = {oseo_number(order), token};
    result = oseo_ffi_site_both(context, values, 2u, lease);
    oseo_internal_ffi_record_reclaim(&record);
    return result;
}
