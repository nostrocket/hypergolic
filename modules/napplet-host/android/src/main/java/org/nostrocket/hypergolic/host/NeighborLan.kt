package org.nostrocket.hypergolic.host

import android.content.Context
import android.net.ConnectivityManager
import java.net.InetAddress
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Date
import java.util.UUID
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.security.auth.x500.X500Principal
import org.json.JSONObject

/** Development-only, one foreground Wi-Fi peer. A new invitation replaces and retires its link. */
internal class NeighborLan private constructor() {
  companion object { val shared = NeighborLan() }
  private var emitter: ((String, Map<String,String>) -> Unit)? = null
  @Synchronized fun observe(callback: ((String, Map<String,String>) -> Unit)?) { emitter = callback }
  private data class LanAddress(val address:InetAddress, val prefixLength:Int)
  private class Link(val user: String, val address: LanAddress, val listener: SSLServerSocket, val token: ByteArray) {
    val id = UUID.randomUUID().toString()
    val deadline = SystemClock.elapsedRealtime() + 180_000
    val writer = Any()
    val outgoing = mutableMapOf<String,java.util.concurrent.CompletableFuture<Boolean>>()
    val incoming = LinkedHashSet<String>()
    var socket: SSLSocket? = null
  }
  private val random = SecureRandom()
  private val keyAlias = "hypergolic.dev.neighbor.experiment"
  private var link: Link? = null
  private var phase = "idle"
  private var code = ""
  private var detail = ""
  private var foreground = false

  @Synchronized fun connectedPeer(): NeighborRoutes.Peer? {
    val row = link ?: return null
    return connectedSession()?.let { session ->
      val key = NeighborBleKeys.hex(MessageDigest.getInstance("SHA-256").digest(("neighbor-lan|" + session).toByteArray(Charsets.US_ASCII)))
      NeighborRoutes.Peer(row.user, key, session, true)
    }
  }
  @Synchronized fun status() = mapOf("phase" to phase,"session" to (link?.id ?: ""),"code" to code,"detail" to detail) +
    (connectedPeer()?.let { mapOf("peerKey" to it.peerKey) } ?: emptyMap())
  private fun change(next: String, message: String = "") {
    phase = next
    detail = message
    emitter?.invoke("onNeighborState", status())
  }
  @Synchronized fun foreground(value: Boolean) {
    foreground = value
    if (!value) close()
  }
  @Synchronized fun closeSession(session: String) { if (link?.id == session) close() }
  @Synchronized fun close() {
    val row = link ?: return
    link = null
    row.token.fill(0)
    for (reply in row.outgoing.values.toList()) reply.complete(false)
    row.outgoing.clear(); row.incoming.clear()
    runCatching { row.listener.close() }
    runCatching { row.socket?.close() }
    runCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null); deleteEntry(keyAlias) } }
    code = ""
    change("idle")
  }
  @Synchronized private fun closeIfCurrent(row: Link, reason: String) {
    if (link !== row) return
    close()
    if (reason.isNotEmpty()) change("idle", reason)
  }
  private fun wifiAddress(ctx: Context): LanAddress {
    val networks = ctx.getSystemService(ConnectivityManager::class.java)
    return networks.allNetworks.firstNotNullOfOrNull { network ->
      if (networks.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) != true) null
      else networks.getLinkProperties(network)?.linkAddresses?.firstOrNull {
        it.address is Inet4Address && (it.address.isSiteLocalAddress || it.address.isLinkLocalAddress) && it.prefixLength in 1..32
      }?.let { LanAddress(it.address,it.prefixLength) }
    } ?: offlineHotspotAddress(ctx,networks)
  }

  /** Android 16 supplies the exact downstream Wi-Fi interface of a system-managed hotspot. */
  private fun offlineHotspotAddress(ctx:Context, networks:ConnectivityManager): LanAddress {
    check(android.os.Build.VERSION.SDK_INT >= 36) { "Connect both phones to a local Wi-Fi network." }
    check(networks.allNetworks.none { networks.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true }) {
      "Disable cellular data and Wi-Fi sharing before using the offline hotspot."
    }
    val tethering = ctx.getSystemService(android.net.TetheringManager::class.java)
    val names = java.util.concurrent.CompletableFuture<Set<String>>()
    val callback = object : android.net.TetheringManager.TetheringEventCallback {
      override fun onTetheredInterfacesChanged(interfaces: Set<android.net.TetheringInterface>) {
        names.complete(interfaces.filter { it.type == android.net.TetheringManager.TETHERING_WIFI }.map { it.getInterface() }.toSet())
      }
    }
    tethering.registerTetheringEventCallback(Runnable::run,callback)
    val name = try { names.get(3,java.util.concurrent.TimeUnit.SECONDS).singleOrNull() }
      finally { tethering.unregisterTetheringEventCallback(callback) }
    check(name != null) { "Connect to Wi-Fi or enable a single local Wi-Fi hotspot." }
    val iface = checkNotNull(java.net.NetworkInterface.getByName(name))
    check(iface.isUp && !iface.isLoopback && !iface.isPointToPoint)
    val local = iface.interfaceAddresses.singleOrNull {
      it.address is Inet4Address && it.address.isSiteLocalAddress && it.networkPrefixLength in 1..30
    } ?: error("The system hotspot has no unambiguous local address.")
    return LanAddress(local.address,local.networkPrefixLength.toInt())
  }
  private fun sameLan(local: LanAddress, remote: ByteArray): Boolean {
    val address = local.address.address
    return remote.size == 4 && (0 until local.prefixLength).all { i ->
      ((address[i / 8].toInt() xor remote[i / 8].toInt()) and (128 shr (i % 8))) == 0
    }
  }
  private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

  @Synchronized fun host(ctx: Context, user: String): String {
    require(user.matches(Regex("[0-9a-f]{64}")))
    check(ctx.packageName == "org.nostrocket.hypergolic.dev" && foreground) { "Open the development app in the foreground." }
    close()
    val address = wifiAddress(ctx)
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (store.containsAlias(keyAlias)) store.deleteEntry(keyAlias)
    val now = System.currentTimeMillis()
    val parameters = KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
      // Conscrypt signs the already-hashed TLS transcript with this ephemeral Keystore key.
      .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
      .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
      .setCertificateSubject(X500Principal("CN=Hypergolic experimental peer"))
      .setCertificateNotBefore(Date(now - 24 * 3600_000L)).setCertificateNotAfter(Date(now + 24 * 3600_000L)).build()
    KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply { initialize(parameters); generateKeyPair() }
    val cert = store.getCertificate(keyAlias) as X509Certificate
    // Expose only this credential to JSSE. Other AndroidKeyStore aliases belong to other shell services.
    val key = store.getKey(keyAlias, null) as java.security.PrivateKey
    val manager = object : javax.net.ssl.X509ExtendedKeyManager() {
      override fun chooseServerAlias(type:String?, issuers:Array<out java.security.Principal>?, socket:java.net.Socket?) = if (type == "EC") keyAlias else null
      override fun chooseEngineServerAlias(type:String?, issuers:Array<out java.security.Principal>?, engine:javax.net.ssl.SSLEngine?) = if (type == "EC") keyAlias else null
      override fun getServerAliases(type:String?, issuers:Array<out java.security.Principal>?) = if (type == "EC") arrayOf(keyAlias) else null
      override fun getCertificateChain(alias:String?) = if (alias == keyAlias) arrayOf(cert) else null
      override fun getPrivateKey(alias:String?) = if (alias == keyAlias) key else null
      override fun chooseClientAlias(types:Array<out String>?, issuers:Array<out java.security.Principal>?, socket:java.net.Socket?):String? = null
      override fun getClientAliases(type:String?, issuers:Array<out java.security.Principal>?):Array<String>? = null
    }
    val context = SSLContext.getInstance("TLS").apply { init(arrayOf(manager), null, random) }
    val server = context.serverSocketFactory.createServerSocket() as SSLServerSocket
    try {
      server.enabledProtocols = arrayOf("TLSv1.3")
      server.bind(InetSocketAddress(address.address, 0), 1)
      val row = Link(user,address, server, ByteArray(32).also(random::nextBytes))
      link = row
      change("inviting")
      val invite = JSONObject().put("v",1).put("host",address.address.hostAddress).put("port",server.localPort)
        .put("pin",hex(MessageDigest.getInstance("SHA-256").digest(cert.encoded))).put("token",hex(row.token)).toString()
      Thread({ serve(row) }, "Neighbor-LAN-receive").apply { isDaemon=true; start() }
      return invite
    } catch (failure: Exception) {
      server.close()
      close()
      throw failure
    }
  }
  private fun read(input: DataInputStream, limit: Int): String {
    val length = input.readInt()
    check(length in 1..limit)
    return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(ByteArray(length).also(input::readFully))).toString()
  }
  private fun write(row: Link, socket: SSLSocket, value: String) {
    val bytes = value.toByteArray(StandardCharsets.UTF_8)
    check(bytes.size in 1..32768)
    synchronized(row.writer) {
      DataOutputStream(socket.outputStream).apply { writeInt(bytes.size); write(bytes); flush() }
    }
  }
  private fun serve(row: Link) {
    var problem = "No phone connected before the invitation expired."
    try {
      row.listener.soTimeout = (row.deadline-SystemClock.elapsedRealtime()).coerceIn(1,180_000).toInt()
      val socket = row.listener.accept() as SSLSocket
      synchronized(this) {
        if (link !== row || !sameLan(row.address, socket.inetAddress.address)) { socket.close(); error("Unpaired connection") }
        row.socket = socket
      }
      row.listener.close()
      socket.soTimeout = 10_000
      problem = "Could not establish the encrypted connection."
      socket.startHandshake()
      val input = DataInputStream(socket.inputStream)
      problem = "The phone did not present the current invitation."
      val request = JSONObject(read(input,256))
      synchronized(this) {
        check(link === row && request.length()==2 && SystemClock.elapsedRealtime() < row.deadline)
        check(MessageDigest.isEqual(request.getString("token").toByteArray(), hex(row.token).toByteArray()))
        val confirm = request.getString("code")
        require(confirm.matches(Regex("[0-9]{6}")))
        row.token.fill(0)
        code = confirm
        socket.soTimeout = (row.deadline-SystemClock.elapsedRealtime()).coerceIn(1,180_000).toInt()
        change("confirm")
      }
      // Waiting on the socket until the local owner approves would keep the earlier short timeout
      // on a pending read. Poll approval with a deadline before beginning ordinary traffic.
      while (synchronized(this) { link === row && phase == "confirm" }) {
        check(SystemClock.elapsedRealtime() < row.deadline)
        Thread.sleep(100)
      }
      socket.soTimeout = 0
      problem = "The local link closed."
      var windowStart = SystemClock.elapsedRealtime()
      var frames = 0
      while (true) {
        val packet = read(input,32768)
        val now = SystemClock.elapsedRealtime()
        if (now - windowStart >= 1000) { windowStart=now; frames=0 }
        check(++frames <= 64)
        synchronized(this) {
          if (link !== row || phase != "connected") return
          val wire = org.json.JSONArray(packet)
          check(wire.length() == 2)
          if (wire.getString(0) == "OK") {
            row.outgoing.remove(wire.getString(1))?.complete(true)
          } else {
            check(wire.getString(0) == "EVENT")
            val id = wire.getJSONObject(1).getString("id")
            check(id.matches(Regex("[0-9a-f]{64}")))
            if (row.incoming.size >= 64) row.incoming.remove(row.incoming.first())
            row.incoming.add(id)
            emitter?.invoke("onNeighborPacket", mapOf("session" to row.id,"packet" to packet))
          }
        }
      }
    } catch (_: Exception) {
      closeIfCurrent(row,problem)
    }
  }
  @Synchronized fun approve(expectedSession: String, expectedCode: String) {
    val row = checkNotNull(link)
    check(foreground && phase == "confirm" && SystemClock.elapsedRealtime() < row.deadline &&
      expectedSession == row.id && expectedCode == code)
    write(row,checkNotNull(row.socket),"paired")
    change("connected")
  }
  @Synchronized fun connectedSession():String? = link?.id?.takeIf { foreground && phase == "connected" }
  @Synchronized fun enqueue(lease:NeighborRoutes.Lease,id:String,frame:String):java.util.concurrent.CompletableFuture<Boolean> {
    val row=checkNotNull(link)
    val session = lease.peer.session
    check(NeighborRoutes.live(lease, connectedPeer()) && row.outgoing.size < 4 && !row.outgoing.containsKey(id))
    val ack=java.util.concurrent.CompletableFuture<Boolean>()
    row.outgoing[id]=ack
    ack.whenComplete { _, _ -> synchronized(this) { if (row.outgoing[id]===ack) row.outgoing.remove(id) } }
    Thread({ try { send(session,frame,lease) } catch (_:Exception) { ack.complete(false) } }, "Neighbor-LAN-send").apply { isDaemon=true;start() }
    return ack
  }
  fun acknowledge(session:String,id:String) {
    synchronized(this) { check(session==connectedSession() && link?.incoming?.remove(id)==true) }
    send(session,org.json.JSONArray().put("OK").put(id).toString())
  }
  private fun send(session: String, packet: String, lease: NeighborRoutes.Lease? = null) {
    val (row,socket) = synchronized(this) {
      val row = checkNotNull(link)
      check(foreground && phase=="connected" && row.id==session && (lease == null || NeighborRoutes.live(lease,connectedPeer())))
      row to checkNotNull(row.socket)
    }
    try { write(row,socket,packet) } catch (failure: Exception) { closeIfCurrent(row, "The local link closed."); throw failure }
  }
}
