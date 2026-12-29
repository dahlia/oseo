#include "runtime_internal.h"

OSEO_FFI_RECORD(fields);
OSEO_FFI_RECORD(wide);
OSEO_FFI_RECORD(pair);

typedef struct {
    const OseoRecordLayout *layout;
    const OseoValue *values;
    size_t count;
    OseoRecordAnswer answer;
} Lent;

/* The registered sites. Each lends one record around its hook. */
OseoHookResult site_visit(
    OseoContext *, const Lent *, double op, OseoValue extra);
OseoHookResult site_wide(OseoContext *, const Lent *, double index);
OseoHookResult site_both(
    OseoContext *, const Lent *, double order, OseoPrivateLease *);
/* The bare hooks, for a token that no site lends for this call. */
OseoHookResult hook_visit(
    OseoContext *, double op, OseoValue token, OseoValue extra);
OseoHookResult hook_wide(OseoContext *, OseoValue token, double index);

/* The token of the last record that a site lent. */
extern OseoValue lent_token;
/* Runs between the two halves of a site when it is set. */
extern void (*site_interlude)(OseoContext *);
