package org.nostrocket.hypergolic.host

/** The optional Rust engine is included only in explicitly FIPS-enabled builds. */
internal object FipsCore {
  val available = try {
    System.loadLibrary("hypergolic_fips_jni")
    true
  } catch (_: UnsatisfiedLinkError) { false }

  external fun start(psm: Int): Long
  external fun stop(node: Long)
  external fun poll(node: Long, command: LongArray): Int
  external fun seen(node: Long, peer: Long, psm: Int, rssi: Int)
  external fun opened(node: Long, dial: Long, peer: Long, tx: Int, rx: Int): Long
  external fun dialFailed(node: Long, dial: Long, peer: Long)
  external fun closed(node: Long, channel: Long)
  external fun received(node: Long, channel: Long, data: ByteArray, count: Int): Boolean
  external fun nextSend(node: Long, channel: Long, buffer: ByteArray): Int
  external fun takeStream(node: Long, role: IntArray): Int
}
