#include "runtime_internal.h"

extern int inventory_calls;
extern OseoResult oseo_private_entry_inventory(
    OseoContext *, OseoValue, size_t, const OseoValue *);

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "inventory", 9);
    OseoValue args[] = {oseo_number(12.5), oseo_number(-2)};
    OseoResult scaled = oseo_private_entry_inventory(
        &context, oseo_undefined(), 2, args);
    bool valid = scaled.status == OSEO_STATUS_NORMAL &&
        is_number(scaled.value) && number_value(scaled.value) == 3.125 &&
        inventory_calls == 1;
    args[1] = oseo_number(32768);
    OseoResult refused = oseo_private_entry_inventory(
        &context, oseo_undefined(), 2, args);
    valid = valid && refused.status == OSEO_STATUS_THROW &&
        inventory_calls == 1;
    oseo_context_destroy(&context);
    return valid ? 0 : 1;
}
