package org.nostrocket.hypergolic.host

import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window
import org.json.JSONArray
import org.json.JSONObject

/** Activity input is delivered once, before a WebView can consume the event. All methods run on the UI thread. */
internal object AndroidGamepads : InputManager.InputDeviceListener {
  interface Observer {
    fun acceptsControllerInput(): Boolean
    fun controllerState(state: JSONObject)
  }

  private val windows = mutableMapOf<Window, Hook>()
  private val observers = mutableMapOf<Observer, Window>()
  private val devices = mutableListOf<AndroidPad?>()
  private var manager: InputManager? = null
  private var focusedObserver: Observer? = null
  private var pending = false

  fun observe(observer: Observer, window: Window, input: InputManager) {
    if (observers[observer] !== window) remove(observer)
    if (manager == null) {
      try {
        input.registerInputDeviceListener(this, Handler(Looper.getMainLooper()))
        manager = input
        // Android device IDs are stable for the lifetime of a connection. Restore
        // surviving slots first, then reuse holes for devices attached while idle.
        val connected = input.inputDeviceIds.toSet()
        for (slot in devices.indices) {
          val device = devices[slot]?.device?.id?.takeIf { it in connected }?.let(input::getInputDevice)
          devices[slot] = device?.takeIf(::isController)?.let { AndroidPad(it, slot) }
        }
        connected.forEach { add(it) }
      } catch (_: SecurityException) {
        if (manager != null) input.unregisterInputDeviceListener(this)
        manager = null
        devices.clear()
        observer.controllerState(JSONObject().put("available", false).put("reason", "blocked").put("pads", JSONArray()))
        return
      }
    }
    observers[observer] = window
    if (windows[window] == null) {
      val hook = Hook(window, window.callback)
      windows[window] = hook
      window.callback = hook
    }
    focus(observer, observer.acceptsControllerInput())
    refresh(observer)
  }

  fun remove(observer: Observer) {
    if (focusedObserver === observer) focusedObserver = null
    val window = observers.remove(observer) ?: return
    if (window !in observers.values) {
      val hook = windows.remove(window)
      if (hook != null && window.callback === hook) window.callback = hook.original
    }
    if (observers.isEmpty()) {
      manager?.unregisterInputDeviceListener(this)
      manager = null
      devices.filterNotNull().forEach { it.reset() }
      if (pending) Choreographer.getInstance().removeFrameCallback(frame)
      pending = false
    }
  }

  private class Hook(val window: Window, val original: Window.Callback) : Window.Callback by original {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      val handled = windows[window] === this && pad(event.deviceId)?.key(event) == true
      if (handled) changed()
      return (handled && ownsInput(window)) || original.dispatchKeyEvent(event)
    }
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
      val handled = windows[window] === this && pad(event.deviceId)?.motion(event) == true
      if (handled) changed()
      return (handled && ownsInput(window)) || original.dispatchGenericMotionEvent(event)
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) {
      if (windows[window] === this && !hasFocus) devices.filterNotNull().forEach { it.reset() }
      original.onWindowFocusChanged(hasFocus)
    }
  }
  fun focus(observer: Observer, enabled: Boolean) {
    if (observer !in observers) return
    val old = focusedObserver
    if (enabled) focusedObserver = observer else if (old === observer) focusedObserver = null
    if (old !== focusedObserver) {
      old?.let { refresh(it) }
      focusedObserver?.let { refresh(it) }
    }
  }
  private fun ownsInput(window: Window): Boolean {
    val owner = focusedObserver ?: return false
    return observers[owner] === window && owner.acceptsControllerInput()
  }
  private fun pad(deviceId: Int) = devices.firstOrNull { it?.device?.id == deviceId }

  private fun isController(device: InputDevice) = !device.isVirtual &&
    (device.supportsSource(InputDevice.SOURCE_GAMEPAD) || device.supportsSource(InputDevice.SOURCE_JOYSTICK))

  private fun add(id: Int) {
    val device = manager?.getInputDevice(id) ?: return
    if (!isController(device)) return
    if (pad(id) != null) return
    val slot = devices.indexOf(null)
    if (slot >= 0) devices[slot] = AndroidPad(device, slot)
    else if (devices.size < 16) devices.add(AndroidPad(device, devices.size))
  }
  override fun onInputDeviceAdded(id: Int) { add(id); changed() }
  override fun onInputDeviceRemoved(id: Int) {
    val slot = devices.indexOfFirst { it?.device?.id == id }
    if (slot >= 0) { devices[slot] = null; changed() }
  }
  override fun onInputDeviceChanged(id: Int) {
    val slot = devices.indexOfFirst { it?.device?.id == id }
    val device = manager?.getInputDevice(id)
    if (slot >= 0 && device != null && isController(device)) {
      devices[slot] = AndroidPad(device, slot)
    } else { onInputDeviceRemoved(id); add(id) }
    changed()
  }

  private val frame = Choreographer.FrameCallback {
    pending = false
    for (observer in observers.keys.toList()) refresh(observer)
  }
  private fun changed() {
    if (pending || observers.isEmpty()) return
    pending = true
    Choreographer.getInstance().postFrameCallback(frame)
  }
  fun refresh(observer: Observer) {
    if (observer !in observers) return
    val focused = focusedObserver === observer && observer.acceptsControllerInput()
    val slots = JSONArray()
    devices.forEach { slots.put(it?.snapshot(focused) ?: JSONObject.NULL) }
    observer.controllerState(JSONObject().put("available", true).put("pads", slots))
  }
}
