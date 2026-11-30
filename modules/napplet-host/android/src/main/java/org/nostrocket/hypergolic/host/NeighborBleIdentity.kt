package org.nostrocket.hypergolic.host

import java.security.KeyPair
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey

/** An installation-local signing key belonging to one shell account. The wire carries
 * only its public point and a role-bound signature for this approved channel. */
internal class NeighborBleIdentity(private val keys: KeyPair) {
  private val local = keys.public as ECPublicKey
  val publicHex = NeighborBleKeys.publicHex(local)
  val fingerprint: String get() = fingerprint(publicHex)

  companion object {
    private fun fingerprint(publicHex: String) =
      NeighborBleKeys.hex(MessageDigest.getInstance("SHA-256").digest(bytes(publicHex)))

    private fun bytes(value: String): ByteArray = ByteArray(value.length / 2) { index ->
      value.substring(index * 2, index * 2 + 2).toInt(16).toByte()
    }

    fun accountAlias(account: String): String {
      require(account.matches(Regex("[0-9a-f]{64}")))
      val digest = MessageDigest.getInstance("SHA-256").digest(("neighbor-account-v1|" + account).toByteArray(Charsets.US_ASCII))
      return "hypergolic.neighbor.identity." + NeighborBleKeys.hex(digest)
    }
  }

  fun sign(records: NeighborBleRecords): String = Signature.getInstance("SHA256withECDSA").run {
    initSign(keys.private)
    update(records.identityChallenge(records.role.label, publicHex))
    NeighborBleKeys.hex(sign())
  }

  fun verify(records: NeighborBleRecords, peerPublic: String, der: String): String {
    require(peerPublic != publicHex && der.length in 16..144 && der.length % 2 == 0 && der.matches(Regex("[0-9a-f]+")))
    val peer = NeighborBleKeys.decodePoint(peerPublic, local.params)
    val valid = Signature.getInstance("SHA256withECDSA").run {
      initVerify(peer)
      update(records.identityChallenge(records.role.other.label, peerPublic))
      verify(bytes(der))
    }
    require(valid)
    return fingerprint(peerPublic)
  }
}
