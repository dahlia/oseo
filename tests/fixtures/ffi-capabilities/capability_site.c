#include "capability_table.h"

extern OseoResult oseo_private_entry_ffi_capabilities_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

const CapabilityCase capability_cases[2] = {
    {0x41u, 32, 1u},
    {0x1F600u, -2, 0u},
};

OseoResult capability_site_convert(OseoContext *context, double value) {
    OseoValue args[] = {oseo_number(value)};
    return oseo_private_entry_ffi_capabilities_probe(
        context, oseo_undefined(), 1, args);
}
