package org.nostrocket.hypergolic.host

import java.io.InputStream
import java.io.OutputStream

internal data class NeighborAppStream(val input: InputStream, val output: OutputStream, val role: NeighborBleRole)

internal interface NeighborAppCarrier {
  fun start()
  fun accept(): NeighborAppStream
  fun systemBondInProgress(): Boolean = false
  fun close()
}
