#include "hypergolic_nip49.h"
#include "monocypher.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* Payload: version, log_n, salt, nonce, key security byte, sealed scalar, tag. */
#define PAYLOAD 91
#define WORDS 146
#define PREFIX_LENGTH 10
#define SALT 2
#define NONCE 18
#define SECURITY 42
#define SEALED 43
#define TAG 75
/* scrypt with r = 8 and p = 1, the only parameters NIP-49 allows. */
#define BLOCK_WORDS 256
#define BLOCK_BYTES 1024
/* "This client does not track how the key was handled." */
#define SECURITY_UNTRACKED 2

static const char prefix[] = "ncryptsec1";
static const char alphabet[] = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

static uint32_t load32(const unsigned char *in) {
    return (uint32_t)in[0] | (uint32_t)in[1] << 8 | (uint32_t)in[2] << 16 | (uint32_t)in[3] << 24;
}
static void store32(unsigned char *out, uint32_t value) {
    out[0] = (unsigned char)value; out[1] = (unsigned char)(value >> 8);
    out[2] = (unsigned char)(value >> 16); out[3] = (unsigned char)(value >> 24);
}
static uint32_t rotate(uint32_t value, unsigned int bits) { return value << bits | value >> (32 - bits); }

/* PBKDF2-HMAC-SHA256 with one iteration, which is all scrypt uses, is one
 * platform HMAC per 32-byte block. */
static int pbkdf2_once(const hypergolic_nip44_crypto *crypto, hypergolic_nip44_bytes password,
                       hypergolic_nip44_bytes salt, unsigned char *out, size_t blocks) {
    unsigned char input[BLOCK_BYTES + 4];
    size_t index;
    int success = 1;
    if (salt.length > BLOCK_BYTES) return 0;
    memcpy(input, salt.data, salt.length);
    for (index = 0; index < blocks && success; ++index) {
        input[salt.length] = 0; input[salt.length + 1] = 0;
        input[salt.length + 2] = (unsigned char)((index + 1) >> 8);
        input[salt.length + 3] = (unsigned char)(index + 1);
        success = crypto->hmac(crypto->hmac_context, password.data, password.length,
                               input, salt.length + 4, out + index * 32) == 1;
    }
    crypto_wipe(input, sizeof(input));
    return success;
}
static void salsa20_8(uint32_t state[16]) {
    uint32_t x[16];
    unsigned int round, i;
    memcpy(x, state, sizeof(x));
#define QUARTER(a, b, c, d) \
    x[b] ^= rotate(x[a] + x[d], 7); x[c] ^= rotate(x[b] + x[a], 9); \
    x[d] ^= rotate(x[c] + x[b], 13); x[a] ^= rotate(x[d] + x[c], 18)
    for (round = 0; round < 4; ++round) {
        QUARTER(0, 4, 8, 12); QUARTER(5, 9, 13, 1); QUARTER(10, 14, 2, 6); QUARTER(15, 3, 7, 11);
        QUARTER(0, 1, 2, 3); QUARTER(5, 6, 7, 4); QUARTER(10, 11, 8, 9); QUARTER(15, 12, 13, 14);
    }
#undef QUARTER
    for (i = 0; i < 16; ++i) state[i] += x[i];
    crypto_wipe(x, sizeof(x));
}
/* scryptBlockMix: even output blocks fill the first half, odd ones the second. */
static void block_mix(const uint32_t in[BLOCK_WORDS], uint32_t out[BLOCK_WORDS]) {
    uint32_t x[16];
    unsigned int block, i;
    memcpy(x, in + BLOCK_WORDS - 16, sizeof(x));
    for (block = 0; block < BLOCK_WORDS / 16; ++block) {
        for (i = 0; i < 16; ++i) x[i] ^= in[block * 16 + i];
        salsa20_8(x);
        memcpy(out + (block / 2 + (block & 1) * (BLOCK_WORDS / 32)) * 16, x, sizeof(x));
    }
    crypto_wipe(x, sizeof(x));
}
static hypergolic_nip49_status scrypt(hypergolic_nip44_bytes password, hypergolic_nip44_bytes salt,
                                      unsigned int log_n, const hypergolic_nip44_crypto *crypto,
                                      unsigned char out32[32]) {
    const size_t count = (size_t)1 << log_n;
    unsigned char block[BLOCK_BYTES];
    const hypergolic_nip44_bytes mixed = {block, BLOCK_BYTES};
    uint32_t x[BLOCK_WORDS], y[BLOCK_WORDS], *memory = NULL;
    size_t step, i;
    hypergolic_nip49_status result = HYPERGOLIC_NIP49_CRYPTO_FAILED;
    memset(x, 0, sizeof(x)); memset(y, 0, sizeof(y));
    if (!pbkdf2_once(crypto, password, salt, block, BLOCK_BYTES / 32)) goto cleanup;
    memory = malloc(count * BLOCK_BYTES);
    if (!memory) goto cleanup;
    for (i = 0; i < BLOCK_WORDS; ++i) x[i] = load32(block + i * 4);
    for (step = 0; step < count; ++step) {
        memcpy(memory + step * BLOCK_WORDS, x, sizeof(x));
        block_mix(x, y);
        memcpy(x, y, sizeof(x));
    }
    for (step = 0; step < count; ++step) {
        const uint32_t *chosen = memory + (size_t)(x[BLOCK_WORDS - 16] & (uint32_t)(count - 1)) * BLOCK_WORDS;
        for (i = 0; i < BLOCK_WORDS; ++i) x[i] ^= chosen[i];
        block_mix(x, y);
        memcpy(x, y, sizeof(x));
    }
    for (i = 0; i < BLOCK_WORDS; ++i) store32(block + i * 4, x[i]);
    if (pbkdf2_once(crypto, password, mixed, out32, 1)) result = HYPERGOLIC_NIP49_OK;
cleanup:
    if (memory) { crypto_wipe(memory, count * BLOCK_BYTES); free(memory); }
    crypto_wipe(block, sizeof(block)); crypto_wipe(x, sizeof(x)); crypto_wipe(y, sizeof(y));
    if (result != HYPERGOLIC_NIP49_OK) crypto_wipe(out32, 32);
    return result;
}

static uint32_t checksum_step(uint32_t checksum, unsigned int value) {
    static const uint32_t generators[5] = {0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3};
    uint32_t top = checksum >> 25;
    unsigned int i;
    checksum = (checksum & 0x1ffffff) << 5 ^ value;
    for (i = 0; i < 5; ++i) if (top >> i & 1) checksum ^= generators[i];
    return checksum;
}
static uint32_t checksum_start(void) {
    uint32_t checksum = 1;
    size_t i;
    for (i = 0; i < PREFIX_LENGTH - 1; ++i) checksum = checksum_step(checksum, (unsigned char)prefix[i] >> 5);
    checksum = checksum_step(checksum, 0);
    for (i = 0; i < PREFIX_LENGTH - 1; ++i) checksum = checksum_step(checksum, prefix[i] & 31);
    return checksum;
}
static void encode(const unsigned char payload[PAYLOAD], char out[163]) {
    uint32_t checksum = checksum_start(), held = 0;
    unsigned int bits = 0, value, i;
    size_t next = 0, position = PREFIX_LENGTH;
    memcpy(out, prefix, PREFIX_LENGTH);
    for (i = 0; i < WORDS; ++i) {
        if (bits < 5) { held = held << 8 | (next < PAYLOAD ? payload[next] : 0); ++next; bits += 8; }
        bits -= 5;
        value = held >> bits & 31;
        checksum = checksum_step(checksum, value);
        out[position++] = alphabet[value];
    }
    for (i = 0; i < 6; ++i) checksum = checksum_step(checksum, 0);
    checksum ^= 1;
    for (i = 0; i < 6; ++i) out[position++] = alphabet[checksum >> 5 * (5 - i) & 31];
    out[position] = 0;
}
static int decode(hypergolic_nip44_bytes text, unsigned char payload[PAYLOAD]) {
    uint32_t checksum = checksum_start(), held = 0;
    unsigned int bits = 0;
    size_t i, written = 0;
    if (text.length != HYPERGOLIC_NIP49_TEXT_LENGTH || memcmp(text.data, prefix, PREFIX_LENGTH)) return 0;
    for (i = PREFIX_LENGTH; i < text.length; ++i) {
        const char *found = text.data[i] ? strchr(alphabet, text.data[i]) : NULL;
        if (!found) return 0;
        checksum = checksum_step(checksum, (unsigned int)(found - alphabet));
        if (i >= PREFIX_LENGTH + WORDS) continue;
        held = (held << 5 | (uint32_t)(found - alphabet)) & 0xfff;
        bits += 5;
        if (bits >= 8) { bits -= 8; payload[written++] = (unsigned char)(held >> bits); }
    }
    return checksum == 1 && written == PAYLOAD && !(held & ((1u << bits) - 1));
}
static int copy_scalar(void *context, const unsigned char *secret, size_t length) {
    if (length != 32) return 0;
    memcpy(context, secret, 32);
    return 1;
}
static int usable(hypergolic_nip44_bytes password, const hypergolic_nip44_crypto *crypto) {
    return password.data && password.length && password.length <= HYPERGOLIC_NIP49_MAX_PASSWORD &&
        crypto && crypto->hmac && crypto->entropy;
}

hypergolic_nip49_status hypergolic_nip49_encrypt(const hypergolic_signer_key *key,
    hypergolic_nip44_bytes password, const hypergolic_nip44_crypto *crypto, char out_text[163]) {
    unsigned char payload[PAYLOAD] = {0}, derived[32] = {0}, scalar[32] = {0};
    const hypergolic_nip44_bytes salt = {payload + SALT, NONCE - SALT};
    hypergolic_nip49_status result = HYPERGOLIC_NIP49_INVALID;
    if (!out_text) return result;
    memset(out_text, 0, HYPERGOLIC_NIP49_TEXT_LENGTH + 1);
    if (!key || !usable(password, crypto)) return result;
    payload[0] = 2;
    payload[1] = HYPERGOLIC_NIP49_LOG_N;
    payload[SECURITY] = SECURITY_UNTRACKED;
    result = HYPERGOLIC_NIP49_CRYPTO_FAILED;
    if (crypto->entropy(crypto->entropy_context, payload + SALT, SECURITY - SALT) != 1) goto cleanup;
    result = scrypt(password, salt, HYPERGOLIC_NIP49_LOG_N, crypto, derived);
    if (result != HYPERGOLIC_NIP49_OK) goto cleanup;
    if (!hypergolic_signer_serialize(key, copy_scalar, scalar)) { result = HYPERGOLIC_NIP49_CRYPTO_FAILED; goto cleanup; }
    crypto_aead_lock(payload + SEALED, payload + TAG, derived, payload + NONCE, payload + SECURITY, 1, scalar, 32);
    encode(payload, out_text);
cleanup:
    crypto_wipe(scalar, sizeof(scalar)); crypto_wipe(derived, sizeof(derived)); crypto_wipe(payload, sizeof(payload));
    return result;
}

hypergolic_nip49_status hypergolic_nip49_decrypt(hypergolic_nip44_bytes text,
    hypergolic_nip44_bytes password, const hypergolic_nip44_crypto *crypto, hypergolic_signer_key **out_key) {
    unsigned char payload[PAYLOAD] = {0}, derived[32] = {0}, scalar[32] = {0};
    const hypergolic_nip44_bytes salt = {payload + SALT, NONCE - SALT};
    hypergolic_nip49_status result = HYPERGOLIC_NIP49_INVALID;
    if (!out_key) return result;
    *out_key = NULL;
    if (!text.data || !usable(password, crypto) || !decode(text, payload)) goto cleanup;
    if (payload[0] != 2) { result = HYPERGOLIC_NIP49_UNSUPPORTED_VERSION; goto cleanup; }
    if (!payload[1]) goto cleanup;
    if (payload[1] > HYPERGOLIC_NIP49_MAX_LOG_N) { result = HYPERGOLIC_NIP49_TOO_COSTLY; goto cleanup; }
    result = scrypt(password, salt, payload[1], crypto, derived);
    if (result != HYPERGOLIC_NIP49_OK) goto cleanup;
    if (crypto_aead_unlock(scalar, payload + TAG, derived, payload + NONCE, payload + SECURITY, 1, payload + SEALED, 32)) {
        result = HYPERGOLIC_NIP49_AUTH_FAILED; goto cleanup;
    }
    if (!hypergolic_signer_import(scalar, 32, crypto->entropy, crypto->entropy_context, out_key)) result = HYPERGOLIC_NIP49_INVALID;
cleanup:
    crypto_wipe(scalar, sizeof(scalar)); crypto_wipe(derived, sizeof(derived)); crypto_wipe(payload, sizeof(payload));
    return result;
}
#ifdef HYPERGOLIC_NIP49_TEST
/* Published scrypt vectors are reachable only in the host test build. */
int nip49_test_scrypt(hypergolic_nip44_bytes password, hypergolic_nip44_bytes salt, unsigned int log_n,
    const hypergolic_nip44_crypto *crypto, unsigned char out32[32]) {
    return scrypt(password, salt, log_n, crypto, out32) == HYPERGOLIC_NIP49_OK;
}
#endif
