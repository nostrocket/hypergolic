package org.nostrocket.hypergolic.host
import org.json.JSONObject
import java.io.File
internal object Proof {
 private fun privateResourceExtension(): Int {
  val hash="a".repeat(64); val address="neighborhood://"+"b".repeat(64)
  val url="blossom:sha256:"+hash+"?xs="+address
  val registry=CapabilityTransport.leases
  check(registry.register("nearby-reads"))
  val cases=listOf(
   Triple("resource.bytes", JSONObject().put("url",url), true),
   Triple("resource.bytesMany", JSONObject().put("urls",org.json.JSONArray(listOf(url))), true),
   Triple("resource.bytesMany", JSONObject().put("requests",org.json.JSONArray(listOf(JSONObject().put("url",url)))), true),
   Triple("resource.bytes", JSONObject().put("url","https://cdn.example.com/"+hash), false),
   Triple("resource.info", JSONObject().put("url",url), false))
  var count=0
  var sequence=0L
  for ((type,fields,eligible) in cases) {
   for ((fixture,grants) in listOf("published" to listOf("resource","neighbor"),"published" to listOf("resource"),"published" to listOf("neighbor"),"other" to listOf("resource","neighbor"))) {
    val reg=JSONObject().put("fixture",fixture).put("domains",org.json.JSONArray(grants))
    val captured=JSONObject().put("registration",reg).put("request",fields.put("type",type).put("id","asset").toString()).toString()
    val token=registry.admit("nearby-reads",++sequence,captured)!!
    check(!ResourceCapability.extendNeighbor(token,address,hash));registry.take(token)
    check(ResourceCapability.extendNeighbor(token,address,hash) == (eligible && fixture=="published" && grants.size==2))
    check(!ResourceCapability.extendNeighbor(token,address,"d".repeat(64)))
    check(registry.finish(token));check(!ResourceCapability.extendNeighbor(token,address,hash));count+=5
   }
  }
  registry.revoke("nearby-reads")
  return count
 }
 @JvmStatic fun main(args: Array<String>) {
  val input = JSONObject(File(args[0]).readText()); var count=0
  count += privateResourceExtension()
  val configs=input.getJSONArray("configs")
  for(i in 0 until configs.length()) { val c=configs.getJSONObject(i); val config=runCatching {CapabilityConfiguration(c.getJSONObject("value").toString(),"generation",true)}.getOrNull();check((config!=null)==c.getBoolean("ok")){c.getString("name")}; count++ }
  val config=CapabilityConfiguration(input.getJSONObject("base").toString(),"generation",true)
  check(!config.allowsRelayOperation("relay.publish") && !config.allowsRelayOperation("relay.subscribe") && config.grantedDomains.isEmpty()); count++
  val context=config.legacyReadOnly!!; check(context.matches(context.eventId,context.htmlHash));check(!context.matches("0".repeat(64),context.htmlHash));check(!context.matches(context.eventId,"0".repeat(64)));count+=3
  val rows=input.getJSONArray("requests")
  for(i in 0 until rows.length()){val row=rows.getJSONObject(i);val value=row.getJSONObject("value");check(context.allowsSubscribe(value)==row.getBoolean("subscribe")){row.getString("name")};check(context.allowsClose(value)==row.getBoolean("close")){row.getString("name")};count+=2}
  val images=input.getJSONArray("images")
  for(i in 0 until images.length()) {val row=images.getJSONObject(i);check(context.allowsImage(row.getJSONObject("value"))==row.getBoolean("ok")){row.getString("name")};count++}
  val effects=input.getJSONArray("effects");check(CapabilityTransport.leases.register("generation"))
  for(i in 0 until effects.length()) {
    val row=effects.getJSONObject(i);val registration=JSONObject(row.getJSONObject("registration").toString()).put("generation","generation")
    val captured=JSONObject().put("registration",registration).put("request",row.getJSONObject("request").toString()).toString()
    val url=row.getString("url");val expected=row.getBoolean("ok")
    check(LegacyReadOnlyContext.permitsImage(captured,url)==expected){row.getString("name")};count++
    val lease=CapabilityTransport.leases.admit("generation",i.toLong()+1,captured)!!
    check(ResourceCapability.admission(lease,url)==null);check(CapabilityTransport.leases.take(lease)==captured)
    check((ResourceCapability.admission(lease,url)!=null)==expected){row.getString("name")};count+=3
    CapabilityTransport.leases.finish(lease);check(ResourceCapability.admission(lease,url)==null);count++
  }
  val imageSnapshot=JSONObject().put("registration",JSONObject(config.request("{}")).getJSONObject("registration")).put("request",input.getJSONObject("image").toString()).toString()
  val imageToken=CapabilityTransport.leases.admit("generation",effects.length().toLong()+1,imageSnapshot)!!;check(CapabilityTransport.leases.take(imageToken)!=null)
  CapabilityTransport.leases.setForeground(false);check(ResourceCapability.admission(imageToken,input.getJSONObject("image").getString("url"))==null);count++
  CapabilityTransport.leases.setForeground(true)
  val generationToken=CapabilityTransport.leases.admit("generation",effects.length().toLong()+2,imageSnapshot)!!;check(CapabilityTransport.leases.take(generationToken)!=null)
  CapabilityTransport.leases.revoke("generation");check(ResourceCapability.admission(generationToken,input.getJSONObject("image").getString("url"))==null);count++
  check(CapabilityTransport.leases.register("generic"))
  for((index,grants) in listOf(listOf("resource"),emptyList()).withIndex()) {
    val registration=JSONObject().put("generation","generic").put("domains",org.json.JSONArray(grants))
    val captured=JSONObject().put("registration",registration).put("request",JSONObject().put("type","resource.bytes").put("id","ordinary").put("url","https://cdn.primal.net/a").toString()).toString()
    val lease=CapabilityTransport.leases.admit("generic",index.toLong()+1,captured)!!;check(CapabilityTransport.leases.take(lease)!=null)
    check((ResourceCapability.admission(lease,"https://cdn.primal.net/a")!=null)==grants.isNotEmpty());CapabilityTransport.leases.finish(lease);count++
  }
  check(CapabilityTransport.leases.register("expired"))
  val expired=CapabilityTransport.leases.admit("expired",1,imageSnapshot)!!;check(CapabilityTransport.leases.take(expired)!=null)
  CapabilityTransport.now=25_000L;check(ResourceCapability.admission(expired,input.getJSONObject("image").getString("url"))==null);count++
  val wires=input.getJSONArray("wires");val snapshot=config.request(input.getJSONObject("request").toString())
  for(i in 0 until wires.length()){val row=wires.getJSONObject(i);check(LegacyReadOnlyContext.permitsWire(snapshot,row.getString("url"),row.getString("wire"),"native-sub")==row.getBoolean("ok")){row.getString("name")};count++}
  check(!LegacyReadOnlyContext.permitsWire(null,"wss://relay.damus.io","[]","native-sub"));count++
  var clock=0L;var active=true;val registry=RelaySubscriptionRegistry({clock},{active});registry.setForeground(true)
  val token=registry.admit("generation",snapshot)!!;check(registry.take(token)==snapshot);check(registry.accept(token));check(registry.capturedSnapshot(token)==snapshot);count+=3
  registry.setForeground(false);check(!registry.mayDeliver(token));check(registry.admit("generation",snapshot)==null);count+=2
  registry.setForeground(true);val second=registry.admit("generation",snapshot)!!;val third=registry.admit("generation",snapshot)!!;check(registry.admit("generation",snapshot)==null);count++
  clock=25000;check(registry.take(second)==null && registry.take(third)==null);count++
  active=false;check(!registry.isActive(token) && registry.capturedSnapshot(token)==null);count++
  val history=LegacyReadOnlyContext.HistoryBudget();repeat(32){check(history.receive("[\"EVENT\",\"sub\",{}]"))};check(!history.receive("[\"EVENT\",\"sub\",{}]"));count+=33
  val live=LegacyReadOnlyContext.HistoryBudget();check(live.receive("[\"EOSE\",\"sub\"]"));repeat(40){check(live.receive("[\"EVENT\",\"sub\",{}]"))};count+=41
  println("Android legacy read-only: $count checks passed")
 }
}
