import Foundation
@main struct Proof {
  static func main() throws {
    var count = 0
    func check(_ value: Bool) {precondition(value, "check \(count)"); count += 1}
    func owner(_ app: String) throws -> IdentityListAccess.Owner {try .init(user: String(repeating: "1", count: 64), publisher: String(repeating: "2", count: 64), appId: app)}
    func rejects(_ action: () throws -> Void) {do {try action(); preconditionFailure("accepted invalid input")} catch {count += 1}}
    let policy = IdentityListAccess(), a = try owner("A"), b = try owner("B"), pending = policy.capture(a)
    check(!policy.permits(pending)); try policy.replace([a]); check(policy.permits(pending)); check(!policy.permits(policy.capture(b)))
    try policy.replace([a,b]); check(policy.permits(pending)); let oldB = policy.capture(b); check(policy.permits(oldB))
    let foreignUser = try IdentityListAccess.Owner(user: String(repeating: "3", count: 64), publisher: a.publisher, appId: a.appId)
    let foreignPublisher = try IdentityListAccess.Owner(user: a.user, publisher: String(repeating: "3", count: 64), appId: a.appId)
    check(!policy.permits(policy.capture(foreignUser))); check(!policy.permits(policy.capture(foreignPublisher))); check(!policy.permits(policy.capture(try owner("A\0B"))))
    try policy.replace([b]); check(!policy.permits(pending)); check(!policy.permits(oldB))
    try policy.replace([a,b]); check(!policy.permits(pending)); let fresh = policy.capture(a); check(policy.permits(fresh)); check(policy.permits(policy.capture(b)))
    rejects {try policy.replace([a,a])}; check(!policy.permits(fresh)); try policy.replace([a]); check(!policy.permits(fresh))
    let latest = policy.capture(a); check(policy.permits(latest)); policy.clear(); check(!policy.permits(latest))
    rejects {_ = try owner("")}; rejects {_ = try owner(String(repeating: "雪", count: 342))}; check(try owner(String(repeating: "雪", count: 341)).appId.count == 341)
    rejects {_ = try IdentityListAccess.Owner(user: String(repeating: "A", count: 64), publisher: a.publisher, appId: "app")}
    rejects {try policy.replace(try (0..<65).map {try owner("app-\($0)")})}
    try policy.replace([a]); let raced = policy.capture(a); let group = DispatchGroup(); group.enter()
    DispatchQueue.global().async {policy.clear(); group.leave()}; group.wait(); check(!policy.permits(raced))
    rejects {_ = try IdentityListAccess.Owner(user: a.user, publisher: a.publisher, appId: a.appId, scope: "private-bookmarks")}
    func message(_ version: String, _ card: String?) throws -> IdentityListAccess.Owner {
      try .init(user: a.user, publisher: a.publisher, appId: a.appId, scope: "relay-direct", version: String(repeating: version, count: 64), card: card)
    }
    let direct = try message("3", "one"), remembered = try message("3", nil)
    let directPending = policy.capture(direct)
    try policy.replace([a])
    check(!policy.permits(directPending))
    try policy.replace([a,direct]); check(policy.permits(directPending))
    try policy.replace([a,remembered]); check(policy.permits(directPending))
    try policy.replace([a]); check(!policy.permits(directPending))
    try policy.replace([a,direct]); check(!policy.permits(directPending)); check(policy.permits(policy.capture(direct)))
    // A remembered version covers every card of that version. A temporary one covers only its card.
    let otherCard = try message("3", "two"), otherVersion = try message("4", "one")
    try policy.replace([a,remembered])
    check(policy.permits(policy.capture(direct))); check(policy.permits(policy.capture(otherCard))); check(!policy.permits(policy.capture(otherVersion)))
    try policy.replace([a,direct]); let temporary = policy.capture(direct), list = policy.capture(a)
    check(policy.permits(temporary)); check(!policy.permits(policy.capture(otherCard))); check(!policy.permits(policy.capture(otherVersion)))
    // Ending temporary access leaves other napplets' queued replies alone.
    try policy.replace([a]); check(!policy.permits(temporary)); check(policy.permits(list))
    let version = String(repeating: "3", count: 64)
    for (scope, value, card) in [("relay-direct", nil, nil), ("relay-direct", "3", nil), ("zaps", version, nil), (nil, version, nil), (nil, nil, "one"), ("relay-direct", version, "not a card")] as [(String?, String?, String?)] {
      rejects {_ = try IdentityListAccess.Owner(user: a.user, publisher: a.publisher, appId: a.appId, scope: scope, version: value, card: card)}
    }
    print("PASS native identity-list Swift \(count) checks")
  }
}
