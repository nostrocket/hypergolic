package org.nostrocket.hypergolic.host

/** Shared by the trusted WebView hosts on the UI thread. */
internal object KeyboardBindings {
  private data class Owner(val generation: String, val lease: String)
  private val reservations = mutableMapOf<String, Owner>()

  fun claim(key: String, generation: String, lease: String): Boolean {
    if (key in reservations || reservations.values.count { it.generation == generation } >= 32) return false
    reservations[key] = Owner(generation, lease)
    return true
  }

  fun release(key: String, generation: String, lease: String) {
    if (reservations[key] == Owner(generation, lease)) reservations.remove(key)
  }

  fun retire(generation: String) {
    reservations.entries.removeAll { it.value.generation == generation }
  }
}
