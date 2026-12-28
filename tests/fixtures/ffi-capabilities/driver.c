#include "capability_table.h"
#include <stddef.h>

/* LAYOUT */

int main(void) {
    OseoContext context;
    oseo_context_init(&context, "capabilities", 12);
    OseoResult converted = capability_site_convert(&context, 41.0);
    bool valid = converted.status == OSEO_STATUS_NORMAL &&
        is_number(converted.value) &&
        number_value(converted.value) == 42.0 &&
        capability_cases[0].flags == 1u &&
        capability_cases[1].code == 0x1F600u &&
        capability_cases[1].delta == -2;
    oseo_context_destroy(&context);
    return valid ? 0 : 1;
}
