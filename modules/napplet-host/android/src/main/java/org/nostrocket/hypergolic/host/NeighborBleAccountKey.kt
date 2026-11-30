package org.nostrocket.hypergolic.host

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.spec.ECGenParameterSpec

/** The local device credential is independent of the account's Nostr signer. */
internal object NeighborBleAccountKey {
  @Synchronized fun delete(account: String) {
    val alias = NeighborBleIdentity.accountAlias(account)
    KeyStore.getInstance("AndroidKeyStore").apply { load(null); deleteEntry(alias) }
  }

  @Synchronized fun open(account: String): NeighborBleIdentity {
    val alias = NeighborBleIdentity.accountAlias(account)
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val keys = if (store.containsAlias(alias)) {
      KeyPair(checkNotNull(store.getCertificate(alias)).publicKey, store.getKey(alias, null) as PrivateKey)
    } else {
      val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .build()
      KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
        initialize(spec)
        generateKeyPair()
      }
    }
    return NeighborBleIdentity(keys)
  }
}
