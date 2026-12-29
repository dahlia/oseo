#include <stddef.h>
#include <stdint.h>

/* Implemented by tests/native-io/deterministic-completion.c. */
int completion_reserve(int, const unsigned char *, size_t, uint64_t *);
void completion_publish(uint64_t);
int completion_start(int, const unsigned char *, size_t);
int completion_cancel(uint64_t);
int completion_last_tag(void);
