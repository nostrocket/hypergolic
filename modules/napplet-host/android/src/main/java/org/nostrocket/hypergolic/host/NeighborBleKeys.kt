package org.nostrocket.hypergolic.host

import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Deployed wire labels designate roles; either platform can take either role. */
internal enum class NeighborBleRole(val label: String) {
  PERIPHERAL("android"), CENTRAL("ios");
  val other: NeighborBleRole get() = if (this == PERIPHERAL) CENTRAL else PERIPHERAL
}

/** Ephemeral P-256 key pair per connection. The human comparison and both AEAD
 * traffic keys use the same committed transcript and ECDH secret. */
internal class NeighborBleKeys @JvmOverloads constructor(private val pair: KeyPair, salt: ByteArray,
  private val role: NeighborBleRole = NeighborBleRole.PERIPHERAL) {
  companion object {
    const val DOMAIN = "hypergolic-neighbor-ble-v1|"
    private val digits = "0123456789abcdef".toCharArray()
    fun generate(role: NeighborBleRole): NeighborBleKeys {
      val keygen = KeyPairGenerator.getInstance("EC")
      keygen.initialize(ECGenParameterSpec("secp256r1"))
      return NeighborBleKeys(keygen.generateKeyPair(), ByteArray(32).also(SecureRandom()::nextBytes),role)
    }
    private fun hash(text:String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.US_ASCII))
    fun hex(bytes:ByteArray) = buildString(bytes.size * 2) {
      for (b in bytes) { val n = b.toInt() and 255; append(digits[n ushr 4]); append(digits[n and 15]) }
    }
    private fun pointBytes(v:BigInteger):ByteArray = v.toByteArray().takeLast(32).toByteArray().let {
      ByteArray(32-it.size) + it
    }
    fun publicHex(key: ECPublicKey): String =
      hex(byteArrayOf(4) + pointBytes(key.w.affineX) + pointBytes(key.w.affineY))

    fun decodePoint(encoded: String, params: ECParameterSpec): ECPublicKey {
      require(encoded.matches(Regex("04[0-9a-f]{128}")))
      val x = BigInteger(encoded.substring(2, 66), 16)
      val y = BigInteger(encoded.substring(66), 16)
      val curve = params.curve
      val p = (curve.field as ECFieldFp).p
      require(x < p && y < p && y.pow(2).mod(p) == (x.pow(3) + curve.a * x + curve.b).mod(p))
      return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), params)) as ECPublicKey
    }

    private fun mac(key:ByteArray, data:ByteArray):ByteArray = Mac.getInstance("HmacSHA256").run {
      init(SecretKeySpec(key,"HmacSHA256")); doFinal(data)
    }
    fun commitment(role:String, key:String, nonce:String) = hex(hash(DOMAIN + role + "|" + key + "|" + nonce))
  }
  private val local = pair.public as ECPublicKey
  val publicHex = publicHex(local)
  val saltHex = hex(salt.also { require(it.size == 32) })
  val commitment = commitment(role.label,publicHex,saltHex)

  fun finish(peerCommit:String, peerHex:String, nonce:String): NeighborBleRecords {
    require(peerHex.matches(Regex("04[0-9a-f]{128}")) && nonce.matches(Regex("[0-9a-f]{64}")) &&
      peerCommit == commitment(role.other.label,peerHex,nonce) && peerHex != publicHex)
    val peer = decodePoint(peerHex, local.params)
    val shared = KeyAgreement.getInstance("ECDH").run { init(pair.private); doPhase(peer,true); generateSecret() }
    val localPart = publicHex + "|" + saltHex
    val remotePart = peerHex + "|" + nonce
    val ordered = if (role == NeighborBleRole.PERIPHERAL) localPart + "|" + remotePart else remotePart + "|" + localPart
    val transcript = hash(DOMAIN + "session|" + ordered)
    try {
      require(shared.size == 32)
      val prk = mac(transcript,shared)
      try {
        // RFC 5869 HKDF-Expand, a single SHA-256 block for each independent label.
        fun expand(label:String) = mac(prk,(DOMAIN+label).toByteArray(Charsets.US_ASCII) + byteArrayOf(1))
        val comparison = expand("compare")
        val number = (ByteBuffer.wrap(comparison).int.toLong() and 0xffffffffL) % 1_000_000L
        comparison.fill(0)
        return NeighborBleRecords(number.toString().padStart(6,'0'),transcript,expand(role.label + "-to-" + role.other.label),expand(role.other.label + "-to-" + role.label),role)
      } finally { prk.fill(0) }
    } finally { shared.fill(0) }
  }
}

internal class NeighborBleRecords(val code:String, private val transcript:ByteArray,
  private val outgoing:ByteArray, private val incoming:ByteArray, val role: NeighborBleRole) {
  private var sent = 0L
  private var received = 0L
  private var open = true
  private fun cipher(mode:Int, key:ByteArray, sequence:ByteArray):Cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
    init(mode,SecretKeySpec(key,"AES"),GCMParameterSpec(128,ByteArray(4) + sequence))
    updateAAD(transcript + sequence)
  }
  @Synchronized fun identityChallenge(role: String, publicHex: String): ByteArray {
    require(open && role in setOf("android", "ios"))
    return (NeighborBleKeys.DOMAIN + "identity|" + role + "|" + NeighborBleKeys.hex(transcript) + "|" + publicHex)
      .toByteArray(Charsets.US_ASCII)
  }

  @Synchronized fun seal(bytes:ByteArray):ByteArray {
    require(open && bytes.size in 1..32768 && sent < Long.MAX_VALUE)
    val sequence = ByteBuffer.allocate(8).putLong(++sent).array()
    return sequence + cipher(Cipher.ENCRYPT_MODE,outgoing,sequence).doFinal(bytes)
  }
  @Synchronized fun open(record:ByteArray):ByteArray {
    require(open && record.size in 25..32792 && received < Long.MAX_VALUE)
    val sequence = record.copyOfRange(0,8)
    require(ByteBuffer.wrap(sequence).long == received+1)
    val bytes = cipher(Cipher.DECRYPT_MODE,incoming,sequence).doFinal(record,8,record.size-8)
    received++
    return bytes
  }
  @Synchronized fun destroy() { open = false; outgoing.fill(0); incoming.fill(0) }
}
