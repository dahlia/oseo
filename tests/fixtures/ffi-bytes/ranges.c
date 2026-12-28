#include "ranges.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static int calls;

int sum_input(const unsigned char *input, size_t length) {
    int sum = 0;
    ++calls;
    if (input == NULL) abort();
    for (size_t i = 0; i < length; ++i) sum += input[i];
    return sum;
}

int fill_output(void *output, size_t capacity, int first) {
    unsigned char *bytes = output;
    ++calls;
    if (bytes == NULL) abort();
    for (size_t i = 0; i < capacity; ++i)
        bytes[i] = (unsigned char)((unsigned int)first + i);
    return (int)capacity;
}

void invert(unsigned char *bytes, size_t length) {
    ++calls;
    if (bytes == NULL) abort();
    for (size_t i = 0; i < length; ++i) bytes[i] ^= 0xffu;
}

int exchange(size_t input_length, const void *input,
    unsigned char *output, void *state, size_t capacity) {
    unsigned char *bytes = state;
    int sum = sum_input(input, input_length);
    if (output == NULL || bytes == NULL) abort();
    for (size_t i = 0; i < capacity; ++i)
        output[i] = (unsigned char)((unsigned int)sum + 3u * i + 1u);
    for (size_t i = 0; i < capacity; ++i)
        bytes[i] ^= (unsigned char)(0xa5u + i);
    return sum;
}

int same_input(const void *left, const void *right, size_t length) {
    (void)length;
    ++calls;
    return left == right;
}

/* Each write needs a real object even though the span holds no bytes. */
int touch_empty(void *output, size_t capacity) {
    ++calls;
    if (output == NULL || capacity != 0) abort();
    *(unsigned char *)output = 0x5a;
    return *(unsigned char *)output;
}

int touch_two_empty(unsigned char *left, unsigned char *right,
    size_t capacity) {
    ++calls;
    if (left == NULL || right == NULL || capacity != 0) abort();
    *left = 1;
    *right = 2;
    return *left == 1 && *right == 2;
}

int call_count(void) { return calls; }
void reset_count(void) { calls = 0; }

/* Feeds generated operands to one prebuilt program. */
double next_number(void) {
    double value;
    return scanf("%lf", &value) == 1 ? value : -1.0;
}
