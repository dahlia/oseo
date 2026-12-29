#include "digest_sdk.h"
#define NULL ((void *)0)

/* Keep platform types inside this translation unit. */
#if defined(__linux__)
static struct {
    __typeof__(&OPENSSL_version_major) major;
    __typeof__(&EVP_MD_CTX_new) create;
    __typeof__(&EVP_MD_CTX_free) destroy;
    __typeof__(&EVP_sha256) sha256;
    __typeof__(&EVP_DigestInit_ex) init;
    __typeof__(&EVP_DigestUpdate) update;
    __typeof__(&EVP_DigestFinal_ex) finish;
} api;

static const char *loaded;

/* The test process retains one library. Check every function's image.
 * POSIX dlsym returns a function address as void *. */
const char *digest_library(void) {
    if (loaded) return loaded;
    void *library = dlopen(soname, open_now);
    if (!library) return NULL;
    void *base = NULL;
    Dl_info info;
#define LOAD(field, symbol) do {                                            \
    void *address = dlsym(library, #symbol);                                \
    if (!address || !dladdr(address, &info)) return NULL;                   \
    if (base && base != info.dli_fbase) return NULL;                        \
    base = info.dli_fbase;                                                  \
    _Static_assert(sizeof(api.field) == sizeof(address), "function ABI");   \
    memcpy(&api.field, &address, sizeof(address));                          \
} while (0)
    LOAD(major, OPENSSL_version_major);
    LOAD(create, EVP_MD_CTX_new);
    LOAD(destroy, EVP_MD_CTX_free);
    LOAD(sha256, EVP_sha256);
    LOAD(init, EVP_DigestInit_ex);
    LOAD(update, EVP_DigestUpdate);
    LOAD(finish, EVP_DigestFinal_ex);
#undef LOAD
    if (api.major() != expected_major) return NULL;
    loaded = info.dli_fname;
    return loaded;
}

void *digest_provider_create(void) {
    return digest_library() ? api.create() : NULL;
}

void digest_provider_free(void *state) { api.destroy(state); }

int digest_provider_update(void *state, const unsigned char *data, size_t n) {
    return api.init(state, api.sha256(), NULL) == 1 &&
        (n == 0 || api.update(state, data, n) == 1);
}

int digest_provider_final(void *state, unsigned char *output) {
    unsigned int count = 0;
    return api.finish(state, output, &count) == 1 && count == 32;
}
#elif defined(__APPLE__)
typedef CC_SHA256_CTX State;

const char *digest_library(void) {
    Dl_info info;
    void *address;
    __typeof__(&CC_SHA256_Init) init = &CC_SHA256_Init;
    _Static_assert(sizeof(init) == sizeof(address), "function ABI");
    memcpy(&address, &init, sizeof(address));
    return dladdr(address, &info) ? info.dli_fname : NULL;
}

void *digest_provider_create(void) { return malloc(sizeof(State)); }
void digest_provider_free(void *state) { free(state); }

int digest_provider_update(void *state, const unsigned char *data, size_t n) {
    if (CC_SHA256_Init(state) != 1) return 0;
    while (n) {
        CC_LONG bytes = n > 0xffffffffu ? 0xffffffffu : (CC_LONG)n;
        if (CC_SHA256_Update(state, data, bytes) != 1) return 0;
        n -= bytes;
        data += bytes;
    }
    return 1;
}

int digest_provider_final(void *state, unsigned char *output) {
    return CC_SHA256_Final(output, state) == 1;
}
#endif
