#include "probe.h"
#include <stdlib.h>

static int observed;

double recorded(int tag, const void *a, size_t n, const void *b, double x) {
    if (a == NULL || b == NULL) abort();
    if (n && ((const unsigned char *)a)[n - 1] != tag) abort();
    if (n && ((const unsigned char *)b)[n - 1] != tag) abort();
    ++observed;
    return x;
}

int result(void) { return observed; }
void reset_calls(void) { observed = 0; }
