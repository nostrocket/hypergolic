import Foundation
import Network

@main struct DirectRelayTLSProof {
  static func main() async throws {
    let args = CommandLine.arguments
    let relay = "wss://relay.example.org:\(args[1])/fixture"
    let anchor = try Data(contentsOf: URL(fileURLWithPath: args[2]))
    let addresses = [PublishedPinnedHTTPS.Address(host:.ipv4(IPv4Address("127.0.0.1")!),bytes:Data([127,0,0,1]))]
    let sender = try NativeVaultKey(secret: Data(repeating:13,count:32))
    let recipient = try NativeVaultKey(secret: Data(repeating:19,count:32))
    let first = try sender.publicKey(), second = try recipient.publicKey()
    let plaintext = "Recipient only · café ☔️"
    let registry = ApprovalTransport.registry
    let generation = "direct-relay-proof"
    precondition(CapabilityTransport.leases.register(generation))
    precondition(registry.register(generation))
    registry.setForeground(true)
    registry.setFocused(generation, active:true)
    defer { registry.revoke(generation); CapabilityTransport.leases.revoke(generation) }
    let owner = OutboxPublicationOwner(proofTarget:.init(url:relay,addresses:addresses,anchorDER:anchor,beforeSend:{}))
    var receipts: [[String:String]] = []
    for (index, legacy) in [false,true].enumerated() {
      let ciphertext = try NativeDirectMessage.encrypt(key:sender,recipient:second,content:plaintext,legacy:legacy)
      let template: [String:Any] = ["kind":4,"created_at":3,"tags":[["p",second]],"content":ciphertext]
      let hash = try NativeOutboxPlan.eventHash(template,identity:first)
      let own = ["user":first,"domains":["relay"],"fixture":"published"] as [String:Any]
      let id = "direct-\(index)"
      let request: [String:Any] = ["type":NativeOutboxPlan.directPublish,"id":id,"event":template]
      let snapshot = try proofWire(["registration":own,"request":proofWire(request)])
      let reviewed: [String:Any] = ["event":template,"selectedPubkey":first,"destinations":[relay],"hash":hash]
      let plan: [String:Any] = ["requestId":id,"event":reviewed,
        "destinations":[["relay":relay,"sources":[["kind":"explicit"]]]],
        "requiredInboxes":[String](),"ownSource":"skipped","ancillary":NSNull()]
      let token = registry.admit(generation,snapshot:snapshot,wireId:id,reply:{_ in})!
      precondition(registry.take(token) == snapshot)
      precondition(!registry.approve(token))
      let rawPlan = try proofWire(plan)
      precondition(registry.prepareOutbox(token,raw:rawPlan))
      let reviewWire = try proofWire(reviewed)
      precondition(registry.prepareSigning(token,raw:reviewWire))
      precondition(registry.approve(token))
      var unsigned = template
      unsigned["pubkey"] = first
      let signed = try sender.sign(ExactSignerEvent(json:proofWire(unsigned),expectedPubkey:first))
      let receipt = try await proofReceipt(owner.publish(token:token,group:"primary",event:signed,relay:relay),expected:"accepted")
      precondition(receipt["eventId"] == hash)
      receipts.append(receipt)
      registry.finish(token,response:nil)
      proofOwnerIdle(owner)

      let subId = "direct-read-\(index)"
      let requestWire = try proofWire(["REQ",subId,["kinds":[4],"#p":[second],"limit":1]] as [Any])
      let rows = try await withCheckedThrowingContinuation { continuation in
        do {
          _ = try PublishedRelayWebSocketQuery.queryForProof(relay,subscription:requestWire,addresses:addresses,anchorDER:anchor,
            classifyText:{PublishedRelayEnvelope.classify($0,subscriptionId:subId)}) { continuation.resume(with:$0) }
        } catch { continuation.resume(throwing:error) }
      }
      precondition(rows.count == 2)
      let frame = try JSONSerialization.jsonObject(with: Data(rows[0].utf8)) as! [Any]
      precondition(frame[0] as? String == "EVENT" && frame[1] as? String == subId)
      let eventWire = try proofWire(frame[2])
      let received = try NativeDirectMessage.decrypt(key:recipient,user:second,json:eventWire)
      precondition(received == plaintext)
      do {
        _ = try NativeDirectMessage.decrypt(key:sender,user:first,json:eventWire)
        fatalError("Opened an event addressed to another identity")
      } catch NativeVaultFailure.signerResponseInvalid {}
    }
    print(try proofWire(["status":"passed","receipts":receipts,"recipient":second]))
  }
}
