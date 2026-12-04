package org.nostrocket.hypergolic.host

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/** Main-thread only. A view can learn only its own connected signer or an empty key. */
internal object ShellUserIdentity {
  private data class Owner(val user: String, val epoch: Long, val connected: Boolean)
  private var owner: Owner? = null
  private val views = mutableMapOf<String, (String) -> Unit>()
  private val retiring = mutableMapOf<String, CompletableDeferred<Unit>>()

  fun register(generation: String, user: String, epoch: Long, deliver: (String) -> Unit): String {
    val current = owner ?: return ""
    if (current.user != user || current.epoch != epoch) return ""
    views[generation] = deliver
    return if (current.connected) user else ""
  }

  fun remove(generation: String) {
    views.remove(generation)
    acknowledge(generation)
  }

  fun acknowledge(generation: String) { retiring.remove(generation)?.complete(Unit) }

  suspend fun synchronize(user: String, epoch: Long, connected: Boolean) {
    require(user.matches(Regex("[0-9a-f]{64}")) && epoch >= 0)
    val next = Owner(user,epoch,connected)
    val previous = owner
    if (previous == next) return
    owner = next
    val old = views.toMap()
    views.clear()
    if (previous == null) return
    val wasConnected = previous.connected
    val nowConnectedForPreviousUser = previous.user == user && connected
    if (wasConnected == nowConnectedForPreviousUser) return
    val pubkey = if (nowConnectedForPreviousUser) previous.user else ""
    val acknowledgements = old.mapValues { CompletableDeferred<Unit>() }
    retiring.putAll(acknowledgements)
    for ((generation,deliver) in old) {
      try { deliver(pubkey) } catch (_: RuntimeException) { remove(generation) }
    }
    try {
      withTimeoutOrNull(500) { for (receipt in acknowledgements.values) receipt.await() }
    } finally {
      for ((generation,receipt) in acknowledgements) if (retiring[generation] === receipt) retiring.remove(generation)
    }
  }
}
