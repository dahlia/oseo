/* Preprocess only these includes with the execution target's compiler.
 * The header, including the platform typedefs, enters the archive key. */
#if defined(__linux__)
#define _GNU_SOURCE
#include <dlfcn.h>
#include <openssl/evp.h>
#if OPENSSL_VERSION_MAJOR == 3
static const char soname[] = "libcrypto.so.3";
#elif OPENSSL_VERSION_MAJOR == 4
static const char soname[] = "libcrypto.so.4";
#else
#error The probe requires OpenSSL 3 or 4.
#endif
enum { expected_major = OPENSSL_VERSION_MAJOR, open_now = RTLD_NOW };
#elif defined(__APPLE__)
#define _DARWIN_C_SOURCE
#include <dlfcn.h>
#include <CommonCrypto/CommonDigest.h>
_Static_assert(CC_SHA256_DIGEST_LENGTH == 32, "SHA-256 size");
#else
#error No digest provider for this target.
#endif
#include <stdlib.h>
#include <string.h>
