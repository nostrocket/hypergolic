package org.nostrocket.hypergolic.host

import kotlinx.coroutines.runBlocking

fun main() = runBlocking {
  val first = "1".repeat(64)
  val second = "2".repeat(64)
  val seen = mutableListOf<String>()
  ShellUserIdentity.synchronize(first,0,false)
  check(ShellUserIdentity.register("public",first,0) { error("No signer to retire") } == "")
  ShellUserIdentity.synchronize(first,1,true)
  check(ShellUserIdentity.register("old",first,0) { error("Stale generation") } == "")
  check(ShellUserIdentity.register("other",second,1) { error("Wrong owner") } == "")
  check(ShellUserIdentity.register("live",first,1) {
    seen += "clear"
    ShellUserIdentity.acknowledge("live")
  } == first)
  ShellUserIdentity.acknowledge("live")
  ShellUserIdentity.synchronize(first,2,false)
  check(seen == listOf("clear"))
  check(ShellUserIdentity.register("disconnected",first,2) { error("Already disconnected") } == "")
  ShellUserIdentity.synchronize(first,3,true)
  ShellUserIdentity.register("closed",first,3) { error("View was closed") }
  ShellUserIdentity.remove("closed")
  ShellUserIdentity.register("same",first,3) { error("Signer identity unchanged") }
  ShellUserIdentity.synchronize(first,4,true)
  ShellUserIdentity.register("switch",first,4) { seen += "switch"; ShellUserIdentity.acknowledge("switch") }
  ShellUserIdentity.synchronize(second,5,true)
  check(seen == listOf("clear","switch"))
  check(ShellUserIdentity.register("new",second,5) { } == second)
  println("Android shell-user lifecycle proof passed")
}
