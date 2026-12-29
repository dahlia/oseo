#ifndef DIGEST_BRIDGE_H
#define DIGEST_BRIDGE_H

#include <stddef.h>

typedef struct digest_context digest_context;
digest_context *digest_create(void);
void digest_free(digest_context *);
int digest_update(digest_context *, const unsigned char *, size_t);
int digest_final(digest_context *, unsigned char *, size_t, int *);
int digest_start(digest_context *, const unsigned char *, size_t, int);
void digest_failed(void);

enum {
    NORMAL, SHORT_COUNT, SHORT_STORAGE, QUEUE_FAILURE, START_FAILURE,
    SUBMIT_FAILURE, PROVIDER_FAILURE, RESULT_FAILURE, FIRST_RESULT_FAILURE,
    THROW_NAME, MUTATE_NAME
};

typedef struct {
    unsigned created, closed, contexts, freed;
    unsigned jobs, finished, results, released;
    unsigned submissions, hashes;
    size_t copied;
} DigestCounts;

extern DigestCounts digest_counts;
const char *digest_library(void);
#endif
