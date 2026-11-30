package org.nostrocket.hypergolic.host

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.hardware.Camera
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

internal object NeighborInviteQr {
  fun image(payload:String):String {
    val matrix = NeighborInviteQrCodec.encode(payload)
    val pixels=IntArray(matrix.width*matrix.height) { i -> if(matrix[i%matrix.width,i/matrix.width]) Color.BLACK else Color.WHITE }
    val bitmap=Bitmap.createBitmap(pixels,matrix.width,matrix.height,Bitmap.Config.ARGB_8888)
    return try {
      val output=ByteArrayOutputStream()
      check(bitmap.compress(Bitmap.CompressFormat.PNG,100,output))
      "data:image/png;base64,"+Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP)
    } finally {bitmap.recycle()}
  }
}

/** The camera's one-shot callback supplies one local luminance frame at a time. */
@Suppress("DEPRECATION")
internal class NeighborInviteCamera(
  private val activity:Activity,
  private val found:(String)->Unit,
  private val fail:(String,String)->Unit,
) : TextureView.SurfaceTextureListener {
  private val main=Handler(Looper.getMainLooper())
  private val decoder=Executors.newSingleThreadExecutor()
  private val dialog=Dialog(activity,android.R.style.Theme_Material_NoActionBar)
  private val preview=TextureView(activity)
  private val container=FrameLayout(activity)
  private var camera:Camera?=null
  private var closed=false

  fun show() {
    val background=Color.rgb(20,16,14)
    val column=LinearLayout(activity).apply {
      orientation=LinearLayout.VERTICAL
      setBackgroundColor(background)
      setPadding(dp(16),dp(20),dp(16),dp(12))
    }
    val title=TextView(activity).apply {text="Scan a neighborhood invitation";textSize=23f;setTextColor(Color.WHITE)}
    val hint=TextView(activity).apply {
      text="Point your camera at the QR code on the other phone."
      textSize=16f
      setTextColor(Color.LTGRAY)
      setPadding(0,dp(8),0,dp(16))
    }
    val cancel=Button(activity).apply {text="Cancel";setOnClickListener { fail("ERR_CANCELED","Scan cancelled.") }}
    column.addView(title)
    column.addView(hint)
    container.addView(preview,FrameLayout.LayoutParams(-1,-1,Gravity.CENTER))
    column.addView(container,LinearLayout.LayoutParams(-1,0,1f))
    column.addView(cancel,LinearLayout.LayoutParams(-1,ViewGroup.LayoutParams.WRAP_CONTENT))
    preview.surfaceTextureListener=this
    dialog.setContentView(column)
    dialog.setOnCancelListener {fail("ERR_CANCELED","Scan cancelled.")}
    dialog.show()
  }
  private fun dp(value:Int)=(value*activity.resources.displayMetrics.density).roundToInt()
  override fun onSurfaceTextureAvailable(surface:SurfaceTexture,width:Int,height:Int) {
    try {
      val info=Camera.CameraInfo()
      val ids=0 until Camera.getNumberOfCameras()
      val id=ids.firstOrNull {Camera.getCameraInfo(it,info);info.facing==Camera.CameraInfo.CAMERA_FACING_BACK}
        ?: ids.firstOrNull() ?: error("No camera is available.")
      Camera.getCameraInfo(id,info)
      val rotation=when(activity.windowManager.defaultDisplay.rotation) {
        Surface.ROTATION_90 -> 90
        Surface.ROTATION_180 -> 180
        Surface.ROTATION_270 -> 270
        else -> 0
      }
      val angle=if(info.facing==Camera.CameraInfo.CAMERA_FACING_FRONT) (360-(info.orientation+rotation)%360)%360
        else (info.orientation-rotation+360)%360
      val device=Camera.open(id)
      camera=device
      val parameters=device.parameters
      val sizes=parameters.supportedPreviewSizes
      val size=sizes.filter {it.width<=1600 && it.height<=1200}.minByOrNull { abs(it.width-1280)+abs(it.height-720) }
        ?: sizes.minBy { it.width.toLong()*it.height }
      parameters.setPreviewSize(size.width,size.height)
      parameters.previewFormat=ImageFormat.NV21
      if(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE in parameters.supportedFocusModes.orEmpty()) {
        parameters.focusMode=Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE
      }
      device.parameters=parameters
      device.setDisplayOrientation(angle)
      val rotated=angle%180!=0
      val fw=if(rotated) size.height else size.width
      val fh=if(rotated) size.width else size.height
      val scale=minOf(width.toFloat()/fw,height.toFloat()/fh)
      preview.layoutParams=FrameLayout.LayoutParams((fw*scale).roundToInt(),(fh*scale).roundToInt(),Gravity.CENTER)
      device.setPreviewTexture(surface)
      device.setErrorCallback { _,_->fail("ERR_CAMERA","Camera preview stopped.") }
      device.startPreview()
      next(device,size.width,size.height)
    } catch (_:Exception) {fail("ERR_CAMERA","The camera preview could not be opened.")}
  }
  private fun next(device:Camera,width:Int,height:Int) {
    if(closed || camera!==device)return
    device.setOneShotPreviewCallback { data,_ ->
      if(closed || data==null)return@setOneShotPreviewCallback
      decoder.execute {
        val decoded=runCatching {
          NeighborInviteQrCodec.decode(data,width,height)
        }.getOrNull()
        main.post {
          if(!closed && camera===device) {
            if(decoded==null) next(device,width,height)
            else if(runCatching { NeighborInviteWire.checked(decoded) }.isSuccess) found(decoded)
            else fail("INVALID_INVITATION","This QR code is not a Hypergolic neighborhood invitation.")
          }
        }
      }
    }
  }
  override fun onSurfaceTextureDestroyed(surface:SurfaceTexture):Boolean {
    releaseCamera()
    return true
  }
  override fun onSurfaceTextureSizeChanged(surface:SurfaceTexture,w:Int,h:Int) {}
  override fun onSurfaceTextureUpdated(surface:SurfaceTexture) {}
  private fun releaseCamera() {
    val device=camera ?: return
    camera=null
    runCatching { device.setOneShotPreviewCallback(null) }
    runCatching { device.stopPreview() }
    runCatching { device.release() }
  }
  fun close() {
    if(closed)return
    closed=true
    releaseCamera()
    decoder.shutdownNow()
    dialog.setOnCancelListener(null)
    dialog.dismiss()
  }
}
