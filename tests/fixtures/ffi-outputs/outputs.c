#include "outputs.h"

static int calls;

int output_calls(void) { return calls; }

int write_probe(int *written, unsigned char *data, uint64_t *value,
    size_t capacity, int mode) {
    ++calls;
    if (mode == 1) return -1;
    if (mode == 2) {
        *written = -101;
        *value = 909;
        return 7;
    }
    if (mode == 3 || mode == 4) {
        *written = mode == 3 ? 4 : -1;
        return 0;
    }
    if (capacity > 3) return -2;
    for (size_t i = 0; i < capacity; ++i) data[i] = (unsigned char)(8 + i);
    *written = (int)capacity;
    *value = UINT64_MAX;
    return 0;
}

void pair_probe(double *first, int64_t *second) {
    ++calls;
    *first = -0.0;
    *second = INT64_MIN;
}
