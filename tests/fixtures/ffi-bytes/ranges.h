#include <stddef.h>

int sum_input(const unsigned char *input, size_t length);
int fill_output(void *output, size_t capacity, int first);
void invert(unsigned char *bytes, size_t length);
int exchange(size_t input_length, const void *input,
    unsigned char *output, void *state, size_t capacity);
int same_input(const void *left, const void *right, size_t length);
int touch_empty(void *output, size_t capacity);
int touch_two_empty(unsigned char *left, unsigned char *right,
    size_t capacity);
int call_count(void);
void reset_count(void);
double next_number(void);
