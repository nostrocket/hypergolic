import Foundation

@main enum NeighborUploadReceiptProof {
  static func check(_ rail: String, _ reason: String, dispatched: Bool, expected: String) throws {
    let wire = try UploadWire.json(UploadWire.status("receipt", "failed", error: reason, rail: rail))
    let result = try UploadWire.terminal(wire, id: "receipt", rail: rail)
    let guest = UploadWire.failedCompletion(result, id: "receipt", rail: rail, dispatched: dispatched)
    precondition(guest["ok"] as? Bool == false && guest["error"] as? String == expected)
    precondition(guest["rail"] as? String == rail && guest["status"] as? String == "failed" && guest["url"] == nil)
  }

  static func main() throws {
    let neighbor = "blossom-neighborhood"
    try check(neighbor, "revoked", dispatched: true, expected: "revoked")
    try check(neighbor, "revoked", dispatched: false, expected: "revoked")
    try check(neighbor, "user cancelled", dispatched: true, expected: "outcome unknown")
    try check(neighbor, "upload failed", dispatched: true, expected: "outcome unknown")
    try check("blossom", "user cancelled", dispatched: true, expected: "outcome unknown")
    try check("blossom", "server rejected", dispatched: true, expected: "server rejected")
    print("Apple Upload wire: six terminal responses passed")
  }
}
