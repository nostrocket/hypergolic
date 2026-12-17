import android.os.SystemClock;
import android.view.Choreographer;
import android.view.Choreographer.FrameCallback;
import com.facebook.react.modules.core.ReactChoreographer;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.nostrocket.hypergolic.host.HomeFrameScheduler;

import static com.facebook.react.modules.core.ReactChoreographer.frames;

public final class HomeFrameSchedulerProof {
  private static final Choreographer display = Choreographer.getInstance();
  private static void check(boolean ok, String reason) {
    if (!ok) throw new AssertionError(reason);
  }

  private static FrameCallback next(long expectedDelay) {
    check(display.queue.size() == 1, "Expected one pending frame");
    Choreographer.Frame frame = display.queue.remove(0);
    check(frame.delay() == expectedDelay, "Unexpected frame delay " + frame.delay());
    return frame.callback();
  }

  private static void worker(Runnable block) throws Exception {
    FutureTask<Void> job = new FutureTask<>(block, null);
    Thread thread = new Thread(job);
    thread.setDaemon(true);
    thread.start();
    job.get(2, TimeUnit.SECONDS);
  }

  public static void main(String[] args) throws Exception {
    SystemClock.now = 60_000;
    HomeFrameScheduler.wake();
    HomeFrameScheduler.install();
    HomeFrameScheduler.install();
    int[] calls = {0};
    FrameCallback rn = nanos -> {
      check(!Thread.holdsLock(ReactChoreographer.frames), "Invoked RN while holding scheduler lock");
      check(nanos == 123, "Frame timestamp changed");
      calls[0]++;
    };

    frames.postFrameCallback(rn);
    next(0).doFrame(123);
    HomeFrameScheduler.setEligible(true);
    SystemClock.now += 2_000;
    frames.postFrameCallback(rn);
    next(0).doFrame(123);
    SystemClock.now++;
    HomeFrameScheduler.setEligible(true);
    worker(() -> frames.postFrameCallback(rn));
    frames.postFrameCallback(rn);
    FrameCallback stale = next(180);
    HomeFrameScheduler.wake();
    HomeFrameScheduler.wake();
    stale.doFrame(999);
    next(0).doFrame(123);
    check(calls[0] == 3, "Input promotion lost or duplicated a frame");

    SystemClock.now += 1_999;
    frames.postFrameCallback(rn);
    next(0).doFrame(123);
    SystemClock.now += 2;
    frames.postFrameCallback(rn);
    HomeFrameScheduler.setEligible(false);
    next(0).doFrame(123);
    SystemClock.now += 10_000;
    frames.postFrameCallback(rn);
    next(0).doFrame(123);

    HomeFrameScheduler.setEligible(true);
    SystemClock.now += 2_001;
    frames.postFrameCallback(rn);
    FrameCallback cancelled = next(180);
    worker(() -> {
      frames.removeFrameCallback(rn);
      frames.postFrameCallback(rn);
    });
    cancelled.doFrame(999);
    next(180).doFrame(123);
    frames.postFrameCallback(rn);
    worker(() -> frames.removeFrameCallback(rn));
    HomeFrameScheduler.wake();
    check(display.queue.isEmpty() && calls[0] == 7, "Cancellation resurrected an old frame");

    // Simulate RN re-posting its own callback from inside frame dispatch.
    FrameCallback loop = new FrameCallback() {
      @Override public void doFrame(long nanos) {
        rn.doFrame(nanos);
        frames.postFrameCallback(this);
      }
    };
    frames.postFrameCallback(loop);
    FrameCallback first = next(0);
    first.doFrame(123);
    for (int i = 0; i < 1_000; i++) {
      FrameCallback again = next(0);
      check(first == again, "Fresh ticket allocated on every frame");
      again.doFrame(123);
    }
    SystemClock.now += 2_001;
    next(0).doFrame(123);
    next(180).doFrame(123);
    HomeFrameScheduler.wake();
    worker(() -> frames.removeFrameCallback(loop));
    check(display.queue.isEmpty() && calls[0] == 1_010, "Reposting or cancellation failed");
    System.out.println("Home scheduler timing, input wake, cancellation, worker and re-entry checks passed");
  }
}
