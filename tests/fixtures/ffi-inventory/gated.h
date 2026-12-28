#include <stdint.h>

#if defined(_POSIX_C_SOURCE) && _POSIX_C_SOURCE == 200809L
typedef int16_t inventory_count_t;
inventory_count_t inventory_exponent(inventory_count_t);
#endif
