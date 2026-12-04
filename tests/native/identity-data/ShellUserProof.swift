import Foundation

@main
struct ShellUserProof {
  @MainActor static func main() async {
    let host = ShellUserIdentity.shared
    let first = String(repeating:"1",count:64), second = String(repeating:"2",count:64)
    var seen: [String] = []
    await host.synchronize(first,epoch:0,connected:false)
    precondition(host.register("public",user:first,epoch:0) { preconditionFailure() } == "")
    await host.synchronize(first,epoch:1,connected:true)
    precondition(host.register("stale",user:first,epoch:0) { preconditionFailure() } == "")
    precondition(host.register("other",user:second,epoch:1) { preconditionFailure() } == "")
    precondition(host.register("live",user:first,epoch:1) {
      seen.append("clear"); host.acknowledge("live")
    } == first)
    host.acknowledge("live")
    await host.synchronize(first,epoch:2,connected:false)
    precondition(seen == ["clear"])
    precondition(host.register("disconnected",user:first,epoch:2) { preconditionFailure() } == "")
    await host.synchronize(first,epoch:3,connected:true)
    _ = host.register("closed",user:first,epoch:3) { preconditionFailure() }
    host.remove("closed")
    _ = host.register("same",user:first,epoch:3) { preconditionFailure() }
    await host.synchronize(first,epoch:4,connected:true)
    _ = host.register("switch",user:first,epoch:4) { seen.append("switch"); host.acknowledge("switch") }
    await host.synchronize(second,epoch:5,connected:true)
    precondition(seen == ["clear","switch"])
    precondition(host.register("new",user:second,epoch:5) {} == second)
    print("iOS shell-user lifecycle proof passed")
  }
}
