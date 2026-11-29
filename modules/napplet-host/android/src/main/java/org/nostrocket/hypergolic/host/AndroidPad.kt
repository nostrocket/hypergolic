package org.nostrocket.hypergolic.host

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max

/** Android's logical button names map to the corresponding standard physical controls. */
internal class AndroidPad(val device: InputDevice, private val slot: Int) {
  private val ranges = device.motionRanges.filter { (it.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK }
    .associateBy { it.axis }
  private val rightStick = if (MotionEvent.AXIS_Z in ranges && MotionEvent.AXIS_RZ in ranges)
    listOf(MotionEvent.AXIS_Z, MotionEvent.AXIS_RZ) else listOf(MotionEvent.AXIS_RX, MotionEvent.AXIS_RY)
  private val triggers = listOf(listOf(MotionEvent.AXIS_LTRIGGER, MotionEvent.AXIS_BRAKE), listOf(MotionEvent.AXIS_RTRIGGER, MotionEvent.AXIS_GAS))
  private val analogTriggers = triggers.map { aliases -> aliases.any { it in ranges } }
  private val standardAxes = listOf(MotionEvent.AXIS_X, MotionEvent.AXIS_Y) + rightStick
  private val extraAxes = ranges.keys.minus(standardAxes.toSet() + triggers.flatten() + listOf(MotionEvent.AXIS_HAT_X, MotionEvent.AXIS_HAT_Y)).sorted()
  private val axes = standardAxes + extraAxes
  private val stick = DoubleArray(axes.size)
  private val supportedExtras = extraKeys.zip(device.hasKeys(*extraKeys.toIntArray()).toList()).filter { it.second }.map { it.first }
  private val buttons = standardKeys + supportedExtras
  private val keys = BooleanArray(buttons.size)
  private val analog = DoubleArray(buttons.size)
  private val mapping = if (device.hasKeys(KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_BUTTON_B, KeyEvent.KEYCODE_BUTTON_X, KeyEvent.KEYCODE_BUTTON_Y,
      KeyEvent.KEYCODE_BUTTON_L1, KeyEvent.KEYCODE_BUTTON_R1, KeyEvent.KEYCODE_BUTTON_START, KeyEvent.KEYCODE_BUTTON_SELECT).all { it } &&
      standardAxes.all { it in ranges }) "standard" else ""
  private var timestamp = 0L

  fun reset() { keys.fill(false); analog.fill(0.0); stick.fill(0.0); timestamp = 0 }
  fun key(event: KeyEvent): Boolean {
    if (event.action != KeyEvent.ACTION_DOWN && event.action != KeyEvent.ACTION_UP) return false
    val index = buttons.indexOf(event.keyCode)
    if (index < 0) return false
    val pressed = event.action == KeyEvent.ACTION_DOWN
    if (keys[index] != pressed) { keys[index] = pressed; timestamp = event.eventTime }
    return true
  }
  fun motion(event: MotionEvent): Boolean {
    if (!event.isFromSource(InputDevice.SOURCE_JOYSTICK) || event.actionMasked != MotionEvent.ACTION_MOVE) return false
    fun value(axis: Int, trigger: Boolean = false): Double {
      val range = ranges[axis] ?: return 0.0
      val raw = event.getAxisValue(axis).toDouble()
      if (!raw.isFinite() || range.range <= 0) return 0.0
      if (trigger) return ((raw - range.min) / range.range).coerceIn(0.0, 1.0)
      if (abs(raw) <= range.flat) return 0.0
      return (if (raw < 0 && range.min < 0) raw / -range.min else if (range.max > 0) raw / range.max else 0.0).coerceIn(-1.0, 1.0)
    }
    fun update(values: DoubleArray, index: Int, newValue: Double) {
      if (values[index] != newValue) { values[index] = newValue; timestamp = event.eventTime }
    }
    axes.forEachIndexed { i, axis -> update(stick, i, value(axis)) }
    triggers.forEachIndexed { i, aliases -> update(analog, 6+i, aliases.maxOf { value(it, true) }) }
    val hatX = value(MotionEvent.AXIS_HAT_X); val hatY = value(MotionEvent.AXIS_HAT_Y)
    listOf(-hatY, hatY, -hatX, hatX).forEachIndexed { i, n -> update(analog, 12+i, if (n > 0.5) 1.0 else 0.0) }
    return true
  }
  fun snapshot(focused: Boolean): JSONObject {
    val axisValues = JSONArray()
    val buttonValues = JSONArray()
    stick.forEach { axisValues.put(if (focused) it else 0.0) }
    buttons.indices.forEach { i ->
      val hasTravel = i in 6..7 && analogTriggers[i - 6]
      val travel = when {
        !focused -> 0.0
        hasTravel -> analog[i]
        else -> max(if (keys[i]) 1.0 else 0.0, analog[i])
      }
      val pressed = focused && (keys[i] || travel > 0.5)
      buttonValues.put(JSONObject().put("value", travel).put("pressed", pressed).put("touched", pressed))
    }
    return JSONObject().put("index", slot).put("id", device.name).put("connected", true).put("mapping", mapping)
      .put("timestamp", if (focused) timestamp else 0L).put("axes", axisValues).put("buttons", buttonValues)
  }

  companion object {
    private val standardKeys = listOf(KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_BUTTON_B, KeyEvent.KEYCODE_BUTTON_X, KeyEvent.KEYCODE_BUTTON_Y,
      KeyEvent.KEYCODE_BUTTON_L1, KeyEvent.KEYCODE_BUTTON_R1, KeyEvent.KEYCODE_BUTTON_L2, KeyEvent.KEYCODE_BUTTON_R2,
      KeyEvent.KEYCODE_BUTTON_SELECT, KeyEvent.KEYCODE_BUTTON_START, KeyEvent.KEYCODE_BUTTON_THUMBL, KeyEvent.KEYCODE_BUTTON_THUMBR,
      KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_BUTTON_MODE)
    private val extraKeys = listOf(KeyEvent.KEYCODE_BUTTON_C, KeyEvent.KEYCODE_BUTTON_Z) + (KeyEvent.KEYCODE_BUTTON_1..KeyEvent.KEYCODE_BUTTON_16)
  }
}
