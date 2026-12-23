package org.nostrocket.hypergolic.host

import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicBoolean

/** Tells JavaScript to check native authority again. The event carries no token and grants nothing. */
internal object AuthorityEvents {
  private val main = Handler(Looper.getMainLooper())
  private val queued = AtomicBoolean()
  @Volatile private var sink: (() -> Unit)? = null
  fun observe(value: (() -> Unit)?) { sink = value }
  /** Changes made in the same main-thread turn share one event. Safe to call while holding a lock. */
  @Volatile var at = 0L
  fun changed() {
    if (sink == null || !queued.compareAndSet(false, true)) return
    at = System.currentTimeMillis()
    main.post { queued.set(false); sink?.invoke() }
  }
}
