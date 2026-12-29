#include "lease_probe.h"

#undef NDEBUG
#include <assert.h>

size_t lease_calls;

int lease_shift(uint8_t *data, size_t n, int report) {
    ++lease_calls;
    assert(data != NULL);
    for (size_t i = 0; i < n; ++i) data[i] = (uint8_t)(data[i] + 1u);
    return report;
}

int lease_pair(uint8_t *a, uint8_t *b, size_t n) {
    ++lease_calls;
    (void)a;
    (void)b;
    return (int)n;
}

int lease_fill(uint32_t *data, size_t n) {
    ++lease_calls;
    assert(data != NULL && (uintptr_t)data % _Alignof(uint32_t) == 0);
    for (size_t i = 0; i < n; ++i) data[i] = (uint32_t)i + 40u;
    return (int)n;
}

int lease_first(const uint32_t *data, size_t n) {
    ++lease_calls;
    return n == 0 ? -1 : (int)data[0];
}
