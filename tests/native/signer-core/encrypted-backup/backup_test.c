/* Host checks of the shipped NIP-49 source. HMAC, entropy and allocation are the only stand-ins. */
#include "hypergolic_nip49.h"
#include "util.h"
#include "hash_impl.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int nip49_test_scrypt(hypergolic_nip44_bytes password, hypergolic_nip44_bytes salt, unsigned int log_n,
    const hypergolic_nip44_crypto *crypto, unsigned char out32[32]);

static unsigned int assertions, hmac_calls, hmac_failure, live;
static int entropy_result = 1, allocation_failure;
static size_t allocated;
static void check(int condition, int line) {
    ++assertions;
    if (!condition) { fprintf(stderr, "Assertion failed at line %d\n", line); exit(1); }
}
#undef CHECK
#define CHECK(x) check(!!(x), __LINE__)
void *backup_test_malloc(size_t size) {
    if (allocation_failure) return NULL;
    ++live; allocated = size;
    return malloc(size);
}
void backup_test_free(void *pointer) {
    size_t i;
    if (!pointer) return;
    for (i = 0; i < allocated; ++i) if (((unsigned char *)pointer)[i]) { fprintf(stderr, "Freed memory was not cleared\n"); exit(1); }
    --live; free(pointer);
}
static int entropy(void *context, unsigned char *out, size_t length) {
    static unsigned char next = 1;
    size_t i;
    (void)context;
    for (i = 0; i < length; ++i) out[i] = next++;
    return entropy_result;
}
static int hmac(void *context, const unsigned char *key, size_t key_length,
                const unsigned char *message, size_t message_length, unsigned char out32[32]) {
    secp256k1_hash_ctx hash;
    secp256k1_hmac_sha256 state;
    (void)context;
    if (++hmac_calls == hmac_failure) return 0;
    secp256k1_hash_ctx_init(&hash);
    secp256k1_hmac_sha256_initialize(&hash, &state, key, key_length);
    secp256k1_hmac_sha256_write(&hash, &state, message, message_length);
    secp256k1_hmac_sha256_finalize(&hash, &state, out32);
    return 1;
}
static const hypergolic_nip44_crypto crypto = {hmac, NULL, entropy, NULL};
static hypergolic_nip44_bytes text(const char *value) {
    hypergolic_nip44_bytes bytes = {(const unsigned char *)value, strlen(value)};
    return bytes;
}
static size_t from_hex(const char *hex, unsigned char *out, size_t capacity) {
    size_t length = strlen(hex) / 2, i;
    unsigned int byte;
    if (length > capacity) exit(2);
    for (i = 0; i < length; ++i) { if (sscanf(hex + i * 2, "%2x", &byte) != 1) exit(2); out[i] = (unsigned char)byte; }
    return length;
}
static void to_hex(const unsigned char *bytes, size_t length, char *out) {
    size_t i;
    for (i = 0; i < length; ++i) snprintf(out + i * 2, 3, "%02x", bytes[i]);
}
static int keep(void *context, const unsigned char *secret, size_t length) { memcpy(context, secret, length); return 1; }
static void scalar_hex(const hypergolic_signer_key *key, char out[65]) {
    unsigned char scalar[32];
    CHECK(hypergolic_signer_serialize(key, keep, scalar));
    to_hex(scalar, 32, out);
}

static const char published[] = "ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p";

static void vectors(void) {
    unsigned char derived[32];
    char hex[65];
    hypergolic_signer_key *key = NULL;
    /* RFC 7914 section 12, N = 16384, r = 8, p = 1: the first 32 bytes of its longer output. */
    CHECK(nip49_test_scrypt(text("pleaseletmein"), text("SodiumChloride"), 14, &crypto, derived));
    to_hex(derived, 32, hex);
    CHECK(!strcmp(hex, "7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2"));
    /* NIP-49's own example. */
    CHECK(hypergolic_nip49_decrypt(text(published), text("nostr"), &crypto, &key) == HYPERGOLIC_NIP49_OK && key);
    scalar_hex(key, hex);
    CHECK(!strcmp(hex, "3501454135014541350145413501453fefb02227e449e57cf4d3a3ce05378683"));
    CHECK(!live);
    hypergolic_signer_destroy(key);
}
static void rejects(void) {
    char damaged[163], again[163], made[163], hex[65];
    unsigned char scalar[32] = {0};
    size_t i;
    hypergolic_signer_key *key = NULL, *restored = NULL;
    unsigned char long_password[1025];
    hypergolic_nip44_bytes password = text("correct horse battery");
    scalar[31] = 7;
    CHECK(hypergolic_signer_import(scalar, 32, entropy, NULL, &key));
    CHECK(hypergolic_nip49_encrypt(key, password, &crypto, made) == HYPERGOLIC_NIP49_OK && strlen(made) == 162);
    CHECK(hypergolic_nip49_encrypt(key, password, &crypto, again) == HYPERGOLIC_NIP49_OK && strcmp(made, again));
    CHECK(hypergolic_nip49_decrypt(text(made), password, &crypto, &restored) == HYPERGOLIC_NIP49_OK);
    scalar_hex(restored, hex);
    CHECK(!strcmp(hex, "0000000000000000000000000000000000000000000000000000000000000007"));
    hypergolic_signer_destroy(restored);
    CHECK(hypergolic_nip49_decrypt(text(made), text("correct horse batterY"), &crypto, &restored) == HYPERGOLIC_NIP49_AUTH_FAILED && !restored);
    /* One changed character never reaches the slow step: the checksum catches it. */
    for (i = 0; i < 162; ++i) {
        memcpy(damaged, made, sizeof(damaged));
        damaged[i] = damaged[i] == 'q' ? 'p' : 'q';
        hmac_calls = 0;
        CHECK(hypergolic_nip49_decrypt(text(damaged), password, &crypto, &restored) == HYPERGOLIC_NIP49_INVALID && !restored && !hmac_calls);
    }
    made[161] = 0;
    CHECK(hypergolic_nip49_decrypt(text(made), password, &crypto, &restored) == HYPERGOLIC_NIP49_INVALID);
    CHECK(hypergolic_nip49_decrypt(text(published), text(""), &crypto, &restored) == HYPERGOLIC_NIP49_INVALID);
    memset(long_password, 'a', sizeof(long_password));
    password.data = long_password; password.length = sizeof(long_password);
    CHECK(hypergolic_nip49_encrypt(key, password, &crypto, made) == HYPERGOLIC_NIP49_INVALID && !made[0]);
    password = text("correct horse battery");
    /* A failed platform call leaves no text, no key and no memory. scrypt makes 33 HMAC calls. */
    for (i = 1; i <= 33; i += 32) {
        hmac_calls = 0; hmac_failure = (unsigned int)i;
        CHECK(hypergolic_nip49_encrypt(key, password, &crypto, made) == HYPERGOLIC_NIP49_CRYPTO_FAILED && !made[0]);
        hmac_calls = 0;
        CHECK(hypergolic_nip49_decrypt(text(published), password, &crypto, &restored) == HYPERGOLIC_NIP49_CRYPTO_FAILED && !restored);
    }
    hmac_failure = 0; allocation_failure = 1;
    CHECK(hypergolic_nip49_encrypt(key, password, &crypto, made) == HYPERGOLIC_NIP49_CRYPTO_FAILED && !made[0]);
    allocation_failure = 0; entropy_result = 0;
    CHECK(hypergolic_nip49_encrypt(key, password, &crypto, made) == HYPERGOLIC_NIP49_CRYPTO_FAILED && !made[0]);
    entropy_result = 1;
    CHECK(!live);
    hypergolic_signer_destroy(key);
}

int main(int argc, char **argv) {
    unsigned char input[1024], other[1024], output[32];
    char out[163];
    hypergolic_signer_key *key = NULL;
    hypergolic_nip44_bytes password = {input, 0}, encoded;
    if (argc == 2 && !strcmp(argv[1], "check")) {
        vectors(); rejects();
        printf("%u\n", assertions);
        return 0;
    }
    if (argc < 4) return 2;
    password.length = from_hex(argv[2], input, sizeof(input));
    if (!strcmp(argv[1], "scrypt") && argc == 5) {
        hypergolic_nip44_bytes salt = {other, 0};
        salt.length = from_hex(argv[3], other, sizeof(other));
        if (!nip49_test_scrypt(password, salt, (unsigned int)atoi(argv[4]), &crypto, output)) return 1;
        to_hex(output, 32, out);
    } else if (!strcmp(argv[1], "encrypt")) {
        if (from_hex(argv[3], other, sizeof(other)) != 32 || !hypergolic_signer_import(other, 32, entropy, NULL, &key) ||
            hypergolic_nip49_encrypt(key, password, &crypto, out) != HYPERGOLIC_NIP49_OK) return 1;
    } else if (!strcmp(argv[1], "decrypt")) {
        int status;
        encoded = text(argv[3]);
        status = hypergolic_nip49_decrypt(encoded, password, &crypto, &key);
        if (status != HYPERGOLIC_NIP49_OK) { printf("status %d\n", status); return 0; }
        scalar_hex(key, out);
    } else return 2;
    hypergolic_signer_destroy(key);
    puts(out);
    return 0;
}
