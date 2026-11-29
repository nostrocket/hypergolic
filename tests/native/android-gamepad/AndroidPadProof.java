package org.nostrocket.hypergolic.host;

import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runs the app's compiled mapper against a controller registered with Android InputManager. */
public final class AndroidPadProof {
  private static void check(boolean actual, String message) {
    if (!actual) throw new AssertionError(message);
  }

  private static void press(AndroidPad pad, int key) {
    check(pad.key(new KeyEvent(KeyEvent.ACTION_DOWN, key)), "Ignored key " + key);
  }

  private static JSONObject button(AndroidPad pad, int index) throws Exception {
    return pad.snapshot(true).getJSONArray("buttons").getJSONObject(index);
  }

  private static void checkTravel(AndroidPad pad, int index, double value, boolean pressed) throws Exception {
    JSONObject button = button(pad, index);
    check(Math.abs(button.getDouble("value") - value) < 0.001, "Travel at " + index + ": " + button);
    check(button.getBoolean("pressed") == pressed && button.getBoolean("touched") == pressed, "Flags at " + index);
  }

  public static void main(String[] args) throws Exception {
    Looper.prepare();
    InputDevice device = null;
    for (int id : InputDevice.getDeviceIds()) {
      InputDevice candidate = InputDevice.getDevice(id);
      if (candidate != null && args[0].equals(candidate.getName())) device = candidate;
    }
    check(device != null && device.supportsSource(InputDevice.SOURCE_JOYSTICK), "Missing fixture joystick");
    AndroidPad pad = new AndroidPad(device, 3);
    check(pad.snapshot(true).getString("mapping").equals("standard"), "Fixture missing required standard controls");
    check(pad.snapshot(true).getInt("index") == 3, "Wrong controller slot");
    press(pad, KeyEvent.KEYCODE_BUTTON_START);
    checkTravel(pad, 9, 1, true);
    checkTravel(pad, 8, 0, false);
    press(pad, KeyEvent.KEYCODE_BUTTON_SELECT);
    checkTravel(pad, 8, 1, true);
    checkTravel(pad, 6, 0, false);
    checkTravel(pad, 7, 0, false);
    press(pad, KeyEvent.KEYCODE_BUTTON_L2);
    MotionEvent.PointerProperties pointer = new MotionEvent.PointerProperties();
    pointer.id = 0;
    MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
    coords.setAxisValue(MotionEvent.AXIS_LTRIGGER, 0.25f);
    coords.setAxisValue(MotionEvent.AXIS_RTRIGGER, 0.75f);
    coords.setAxisValue(MotionEvent.AXIS_HAT_X, 1f);
    coords.setAxisValue(MotionEvent.AXIS_X, -0.5f);
    long now = SystemClock.uptimeMillis();
    MotionEvent motion = MotionEvent.obtain(now, now, MotionEvent.ACTION_MOVE, 1,
        new MotionEvent.PointerProperties[]{pointer}, new MotionEvent.PointerCoords[]{coords}, 0, 0,
        1f, 1f, device.getId(), 0, InputDevice.SOURCE_JOYSTICK, 0);
    try { check(pad.motion(motion), "Ignored joystick motion"); } finally { motion.recycle(); }
    checkTravel(pad, 6, 0.25, true);
    checkTravel(pad, 7, 0.75, true);
    checkTravel(pad, 15, 1, true);
    check(pad.snapshot(true).getJSONArray("axes").getDouble(0) == -0.5, "Wrong X axis");
    JSONObject idle = pad.snapshot(false);
    check(idle.getLong("timestamp") == 0, "Inactive timestamp");
    JSONArray axes = idle.getJSONArray("axes"), buttons = idle.getJSONArray("buttons");
    for (int i = 0; i < axes.length(); i++) check(axes.getDouble(i) == 0, "Inactive axis");
    for (int i = 0; i < buttons.length(); i++) {
      JSONObject b = buttons.getJSONObject(i);
      check(b.getDouble("value") == 0 && !b.getBoolean("pressed") && !b.getBoolean("touched"), "Inactive button");
    }
    pad.reset();
    check(pad.snapshot(true).getLong("timestamp") == 0, "Reset timestamp");
    checkTravel(pad, 6, 0, false);
    System.out.println("AndroidPad proof passed");
  }
}
