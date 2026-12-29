#include "format_probe.h"
#include <stdarg.h>
#include <stdio.h>

unsigned print_calls;
int print_mode;

int print_probe(char *dst, size_t capacity, const char *format, ...) {
    ++print_calls;
    if (print_mode) {
        if (capacity) dst[0] = '7';
        if (print_mode == 1) return -7;
        if (print_mode == 2) return 1; /* No terminator. */
        if (capacity > 2) dst[2] = 0;
        return 2; /* Missing byte in the reported prefix. */
    }
    va_list args;
    va_start(args, format);
    int result = vsnprintf(dst, capacity, format, args);
    va_end(args);
    return result;
}
