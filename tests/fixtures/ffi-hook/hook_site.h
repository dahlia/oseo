#include "runtime_internal.h"

/* The registered sites. No other file names an adapter. */
OseoHookResult hook_text(
    OseoContext *, double op, OseoValue, OseoPrivateLease *);
OseoHookResult hook_limbs(OseoContext *, double index, OseoPrivateLease *);
OseoHookResult hook_digits(OseoContext *, OseoValue, OseoPrivateLease *);
OseoHookResult hook_convert(OseoContext *, OseoValue);
/* A call that ignores the registered shape. */
OseoHookResult hook_misuse(OseoContext *, size_t count, OseoPrivateLease *);
/* `convert` declares no lease. */
OseoHookResult hook_unasked(OseoContext *, OseoPrivateLease *);

/* The test's copy of the collector calls this while it runs. */
extern void (*hook_collection_probe)(OseoContext *);
