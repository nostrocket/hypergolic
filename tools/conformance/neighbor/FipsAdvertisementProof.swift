@main
struct FipsAdvertisementProof {
  static func main() {
    servicePublication()
    stopBeforeCompletion()
    reenableBeforeCompletion()
    realFailureAndRetry()
    print("iOS FIPS advertising lifecycle passed")
  }

  static func servicePublication() {
    var ad = FipsAdvertisement()
    precondition(ad.request(true, ready: false) == .none)
    precondition(ad.requested)
    // Registration and the first synchronous FIPS command can request the same start.
    precondition(ad.request(ad.requested, ready: true) == .start)
    precondition(ad.request(true, ready: true) == .none)
    precondition(ad.completed(success: true) == .none)
    precondition(ad.completed(success: false) == .none)
    precondition(ad.request(true, ready: true) == .none)
    precondition(ad.request(false, ready: true) == .stop)
    precondition(ad.request(false, ready: true) == .none)
    precondition(ad.completed(success: true) == .none)
  }

  static func stopBeforeCompletion() {
    for success in [false, true] {
      var ad = FipsAdvertisement()
      precondition(ad.request(true, ready: true) == .start)
      precondition(ad.request(false, ready: true) == .none)
      precondition(!ad.requested)
      precondition(ad.completed(success: success) == (success ? .stop : .none))
      precondition(ad.completed(success: success) == .none)
      precondition(ad.request(true, ready: true) == .start)
    }
  }

  static func reenableBeforeCompletion() {
    var ad = FipsAdvertisement()
    precondition(ad.request(true, ready: true) == .start)
    precondition(ad.request(false, ready: true) == .none)
    precondition(ad.request(true, ready: true) == .none)
    precondition(ad.completed(success: true) == .none)
    precondition(ad.request(true, ready: true) == .none)
    precondition(ad.request(false, ready: true) == .stop)
  }

  static func realFailureAndRetry() {
    var ad = FipsAdvertisement()
    precondition(ad.completed(success: false) == .none)
    precondition(ad.request(true, ready: true) == .start)
    precondition(ad.completed(success: false) == .failed)
    precondition(ad.completed(success: false) == .none)
    precondition(ad.request(true, ready: true) == .start)
    precondition(ad.completed(success: true) == .none)
    precondition(ad.request(false, ready: true) == .stop)
  }
}
