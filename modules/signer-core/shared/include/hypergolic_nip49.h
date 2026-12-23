#ifndef HYPERGOLIC_NIP49_H
#define HYPERGOLIC_NIP49_H
#include "hypergolic_nip44.h"
#ifdef __cplusplus
extern "C" {
#endif

/* Password-encrypted key backups (NIP-49, "ncryptsec"). Native-only: the scalar
 * never leaves these calls, and the password must never cross JavaScript.
 * Both calls hold 1 KiB * 2^log_n of memory and take a noticeable time, so run
 * them away from the main thread. */
#define HYPERGOLIC_NIP49_TEXT_LENGTH ((size_t)162)
#define HYPERGOLIC_NIP49_LOG_N 16
/* 256 MiB. A costlier file could make the system end the app instead of failing. */
#define HYPERGOLIC_NIP49_MAX_LOG_N 18
#define HYPERGOLIC_NIP49_MAX_PASSWORD ((size_t)1024)

typedef enum {
    HYPERGOLIC_NIP49_OK = 1,
    HYPERGOLIC_NIP49_INVALID = 0,
    HYPERGOLIC_NIP49_UNSUPPORTED_VERSION = -1,
    /* A wrong password and a damaged file cannot be told apart. */
    HYPERGOLIC_NIP49_AUTH_FAILED = -2,
    HYPERGOLIC_NIP49_CRYPTO_FAILED = -3,
    HYPERGOLIC_NIP49_TOO_COSTLY = -4
} hypergolic_nip49_status;

/* The caller passes the password as NFKC-normalized UTF-8 and clears its copy.
 * On success out_text holds 162 lowercase ASCII characters and a terminator. */
hypergolic_nip49_status hypergolic_nip49_encrypt(const hypergolic_signer_key *key,
    hypergolic_nip44_bytes password, const hypergolic_nip44_crypto *crypto,
    char out_text[163]);
/* Sets *out_key to NULL on failure. */
hypergolic_nip49_status hypergolic_nip49_decrypt(hypergolic_nip44_bytes text,
    hypergolic_nip44_bytes password, const hypergolic_nip44_crypto *crypto,
    hypergolic_signer_key **out_key);
#ifdef __cplusplus
}
#endif
#endif
