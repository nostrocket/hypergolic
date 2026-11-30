package org.nostrocket.hypergolic.host

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Trusted UI only. No module or payload is exposed through the napplet message port. */
class NearbyInvitesModule : Module() {
  private val main=Handler(Looper.getMainLooper())
  private var current:Any?=null
  private var pending:Promise?=null
  private var camera:NeighborInviteCamera?=null
  private var nfc:NeighborInviteNfc?=null
  private var timeout:Runnable?=null

  override fun definition()=ModuleDefinition {
    Name("HypergolicNearbyInvites")
    Function("supportsNfc") {appContext.reactContext?.let(NeighborInviteNfc::supports) ?: false}
    Function("canPresentNfc") {appContext.reactContext?.let(NeighborInviteNfc::canPresent) ?: false}
    AsyncFunction("qrImage") {payload:String -> NeighborInviteQr.image(payload)}
    AsyncFunction("scanQr") {promise:Promise ->
      start(promise) { activity,token ->
        if(activity.checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) {
          finish(token,"ERR_CAMERA_PERMISSION","Allow camera access to scan a neighborhood invitation.")
        } else {
          camera=NeighborInviteCamera(activity,{value->deliver(token,value)},{code,detail->finish(token,code,detail)})
          camera!!.show()
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("readNfc") {promise:Promise ->
      start(promise) {activity,token->
        nfc=NeighborInviteNfc(activity)
        nfc!!.read {result->result.fold({value->deliver(token,value)},{finish(token,"INVALID_INVITATION","The tag did not contain a neighborhood invitation.")})}
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("presentNfc") {payload:String,promise:Promise->
      start(promise) {activity,_->
        nfc=NeighborInviteNfc(activity)
        nfc!!.present(payload)
        // Keep the promise until timeout, cancellation or foreground loss clears the HCE service.
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancel") {cancel()}.runOnQueue(Queues.MAIN)
    OnActivityEntersBackground { cancelOnMain() }
    OnActivityDestroys { cancelOnMain() }
    OnDestroy { cancelOnMain() }
  }
  private fun start(promise:Promise,work:(Activity,Any)->Unit) {
    val activity=appContext.currentActivity
    if(activity==null || activity.isFinishing || activity.isDestroyed) {
      promise.reject("ERR_UNAVAILABLE","Open Nearby settings to use an invitation.",null)
      return
    }
    cancel()
    val token=Any()
    current=token
    pending=promise
    timeout=Runnable {finish(token,"ERR_CANCELED","The invitation session expired.")}.also {main.postDelayed(it,INVITE_CARRIER_WINDOW_MS)}
    try {work(activity,token)} catch(error:Exception) {
      finish(token,"ERR_UNAVAILABLE",error.message ?: "The invitation carrier is unavailable.")
    }
  }
  private fun deliver(token:Any,value:String) {
    if(current!==token)return
    val result=pending
    clear()
    result?.resolve(value)
  }
  private fun finish(token:Any,code:String,detail:String) {
    if(current!==token)return
    val result=pending
    clear()
    result?.reject(code,detail,null)
  }
  private fun cancel() {current?.let { finish(it,"ERR_CANCELED","Invitation session cancelled.") }}
  private fun cancelOnMain() {
    if(Looper.myLooper()==Looper.getMainLooper())cancel() else main.post {cancel()}
  }
  private fun clear() {
    current=null
    pending=null
    timeout?.let(main::removeCallbacks)
    timeout=null
    camera?.close()
    camera=null
    nfc?.close()
    nfc=null
  }
}
