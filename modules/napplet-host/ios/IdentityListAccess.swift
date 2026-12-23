import Foundation

/// Trusted app-only mirror. Revocation invalidates already queued native list replies.
final class IdentityListAccess: @unchecked Sendable {
  struct Owner: Hashable, Sendable {
    let user: String, publisher: String, appId: String
    let scope: String?, version: String?, card: String?
    /// Message access names one version. A card is present only while that access is temporary.
    init(user: String, publisher: String, appId: String, scope: String? = nil, version: String? = nil, card: String? = nil) throws {
      guard user.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
        publisher.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
        (1...1024).contains(appId.utf8.count),
        scope.map({ ["zaps", "blocks", "relay-direct"].contains($0) }) ?? true,
        (scope == "relay-direct") == (version != nil),
        version.map({ $0.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil }) ?? true,
        card.map({ version != nil && $0.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil }) ?? true else {throw Failure.invalid}
      self.user = user; self.publisher = publisher; self.appId = appId; self.scope = scope; self.version = version; self.card = card
    }
    private init(remembered owner: Owner) {
      user = owner.user; publisher = owner.publisher; appId = owner.appId; scope = owner.scope; version = owner.version; card = nil
    }
    var remembered: Owner {Owner(remembered: self)}
  }
  struct Ticket: Sendable {let owner: Owner; let epoch: UInt64}
  enum Failure: Error {case invalid}
  static let shared = IdentityListAccess()
  private let lock = NSLock()
  private var allowed: Set<Owner> = []
  private var epoch: UInt64 = 0
  func capture(_ owner: Owner) -> Ticket {lock.lock(); defer {lock.unlock()}; return Ticket(owner: owner, epoch: epoch)}
  func permits(_ ticket: Ticket?) -> Bool {
    guard let ticket else {return true}
    lock.lock(); defer {lock.unlock()}; return ticket.epoch == epoch && (allowed.contains(ticket.owner) || allowed.contains(ticket.owner.remembered))
  }
  func replace(_ owners: [Owner]) throws {
    lock.lock(); defer {lock.unlock()}
    guard epoch < UInt64.max else {allowed = []; throw Failure.invalid}
    let next = Set(owners)
    guard owners.count <= 64, owners.count == next.count else {allowed = []; if epoch < UInt64.max {epoch += 1}; throw Failure.invalid}
    // A closed card's generation is already revoked, so ending its temporary access must not expire other napplets' replies.
    if allowed.contains(where: { $0.card == nil && !next.contains($0) }) {guard epoch < UInt64.max else {allowed = []; throw Failure.invalid}; epoch += 1}
    allowed = next
  }
  func clear() {lock.lock(); defer {lock.unlock()}; allowed = []; if epoch < UInt64.max {epoch += 1}}
}
