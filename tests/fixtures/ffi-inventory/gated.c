#define _POSIX_C_SOURCE 200809L
#include "gated.h"

int inventory_calls;

inventory_count_t inventory_exponent(inventory_count_t value) {
    ++inventory_calls;
    return value;
}
