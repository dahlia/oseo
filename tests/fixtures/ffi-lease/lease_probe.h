#include <stdint.h>
#include <stddef.h>

extern size_t lease_calls;
int lease_shift(uint8_t *, size_t, int);
int lease_pair(uint8_t *, uint8_t *, size_t);
int lease_fill(uint32_t *, size_t);
int lease_first(const uint32_t *, size_t);
