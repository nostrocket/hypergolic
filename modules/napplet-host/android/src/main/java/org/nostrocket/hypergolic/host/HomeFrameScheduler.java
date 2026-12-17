package org.nostrocket.hypergolic.host;

import android.os.SystemClock;
import android.view.Choreographer;
import android.view.Choreographer.FrameCallback;
import com.facebook.react.internal.ChoreographerProvider;
import com.facebook.react.modules.core.ReactChoreographer;
import java.util.IdentityHashMap;
import java.util.Map;

/** Space out React Native's combined frame dispatch only on quiet Home screens. */
public final class HomeFrameScheduler implements ChoreographerProvider.Choreographer {
  private static final long QUIET_MS = 2_000;
  private static final long IDLE_DELAY_MS = 180;

  // Install on the main thread before ReactInstance initializes its process singleton.
  private static HomeFrameScheduler installed;
  public static void install() {
    if (installed != null) return;
    HomeFrameScheduler scheduler = new HomeFrameScheduler(Choreographer.getInstance());
    installed = scheduler;
    ReactChoreographer.initialize(() -> scheduler);
  }

  public static void setEligible(boolean eligible) {
    if (installed != null) installed.changeEligibility(eligible);
  }

  public static void wake() {
    if (installed != null) installed.resumeFrames();
  }

  private final Choreographer frames;
  private final Map<FrameCallback, Pending> pending = new IdentityHashMap<>();
  private Pending spare;
  private boolean eligible;
  private long lastWake;

  private HomeFrameScheduler(Choreographer frames) {
    this.frames = frames;
  }

  private synchronized void changeEligibility(boolean value) {
    if (eligible == value) return;
    eligible = value;
    resumeFrames();
  }

  private synchronized void resumeFrames() {
    long now = SystemClock.uptimeMillis();
    boolean wasQuiet = now - lastWake > QUIET_MS;
    lastWake = now;
    // No delayed callback can have been posted within the grace period.
    if (!wasQuiet) return;
    for (Map.Entry<FrameCallback, Pending> entry : pending.entrySet()) {
      Pending old = entry.getValue();
      if (!old.delayed) continue;
      frames.removeFrameCallback(old);
      Pending replacement = ticket(entry.getKey(), false);
      entry.setValue(replacement);
      frames.postFrameCallback(replacement);
    }
  }

  // ReactChoreographer can post or remove while holding its own lock on another thread.
  @Override public synchronized void postFrameCallback(FrameCallback callback) {
    if (pending.containsKey(callback)) return;
    boolean delay = eligible && SystemClock.uptimeMillis() - lastWake > QUIET_MS;
    Pending next = ticket(callback, delay);
    pending.put(callback, next);
    if (delay) frames.postFrameCallbackDelayed(next, IDLE_DELAY_MS);
    else frames.postFrameCallback(next);
  }

  @Override public synchronized void removeFrameCallback(FrameCallback callback) {
    Pending old = pending.remove(callback);
    if (old != null) frames.removeFrameCallback(old);
  }

  // RN re-posts one combined callback every frame. Reuse only a delivered ticket,
  // never one removed from the queue, since Android may still dispatch the latter.
  private Pending ticket(FrameCallback callback, boolean delayed) {
    Pending next = spare != null ? spare : new Pending();
    spare = null;
    next.callback = callback;
    next.delayed = delayed;
    return next;
  }

  private final class Pending implements FrameCallback {
    private FrameCallback callback;
    private boolean delayed;

    @Override public void doFrame(long frameTimeNanos) {
      FrameCallback ready;
      synchronized (HomeFrameScheduler.this) {
        // Android may have already dequeued a cancelled or promoted callback.
        if (pending.get(callback) != this) return;
        pending.remove(callback);
        ready = callback;
        callback = null;
        spare = this;
      }
      // Allow a re-post during dispatch and avoid reversing the RN lock order.
      ready.doFrame(frameTimeNanos);
    }
  }
}
