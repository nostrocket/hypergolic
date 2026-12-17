"""Run the production Java scheduler against a controllable Android clock and frame queue."""
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
HOST = HERE.parents[2] / "modules/napplet-host/android/src/main/java/org/nostrocket/hypergolic/host"

# Minimal platform interfaces. Taking a frame before invoking it simulates an
# Android callback which has already left the queue when a cancellation arrives.
STUBS = {
    "SystemClock.java": """package android.os;
public final class SystemClock {
  public static long now;
  public static long uptimeMillis() { return now; }
}
""",
    "Choreographer.java": """package android.view;
import java.util.ArrayList;
public final class Choreographer {
  public interface FrameCallback { void doFrame(long nanos); }
  public record Frame(FrameCallback callback, long delay) {}
  public static final Choreographer instance = new Choreographer();
  public static Choreographer getInstance() { return instance; }
  public final ArrayList<Frame> queue = new ArrayList<>();
  public void postFrameCallback(FrameCallback f) { postFrameCallbackDelayed(f, 0); }
  public synchronized void postFrameCallbackDelayed(FrameCallback f, long delay) {
    queue.add(new Frame(f, delay));
  }
  public synchronized void removeFrameCallback(FrameCallback f) {
    queue.removeIf(frame -> frame.callback() == f);
  }
}
""",
    "ChoreographerProvider.java": """package com.facebook.react.internal;
import android.view.Choreographer.FrameCallback;
public interface ChoreographerProvider {
  interface Choreographer {
    void postFrameCallback(FrameCallback f);
    void removeFrameCallback(FrameCallback f);
  }
  Choreographer getChoreographer();
}
""",
    "ReactChoreographer.java": """package com.facebook.react.modules.core;
import com.facebook.react.internal.ChoreographerProvider;
public final class ReactChoreographer {
  public static ChoreographerProvider.Choreographer frames;
  public static void initialize(ChoreographerProvider provider) {
    if (frames != null) throw new AssertionError("Reinstalled provider");
    frames = provider.getChoreographer();
  }
}
""",
}

with tempfile.TemporaryDirectory(prefix="home-frame-scheduler-") as directory:
    tmp = Path(directory)
    for name, content in STUBS.items():
        (tmp / name).write_text(content, encoding="utf-8")
    subprocess.run(["javac", "-Xlint:all", "-Werror", "-d", tmp, *tmp.glob("*.java"),
                    HOST / "HomeFrameScheduler.java", HERE / "HomeFrameSchedulerProof.java"], check=True)
    subprocess.run(["java", "-cp", tmp, "HomeFrameSchedulerProof"], check=True, timeout=10)
