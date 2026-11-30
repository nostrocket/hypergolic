import CryptoKit
import Foundation
import Security

/// A separate, device-bound Bluetooth signing key for each local account.
/// The account identifier is only used to look up the private key in this app's Keychain.
struct NeighborBleIdentity {
  private let key: SecKey
  let publicKey: Data
  enum Failure: Error { case keychain, signature }

  init(account: String) throws {
    guard account.utf8.count == 64, account.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      throw Failure.keychain
    }
    var query = Self.keyQuery(account)
    query[kSecReturnRef] = true
    query[kSecMatchLimit] = kSecMatchLimitOne
    func lookup() throws -> SecKey? {
      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      if status == errSecItemNotFound { return nil }
      guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else { throw Failure.keychain }
      return (item as! SecKey)
    }
    if let existing = try lookup() {
      key = existing
    } else {
      var failure: Unmanaged<CFError>?
      guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage], &failure) else {
        throw Failure.keychain
      }
      var attributes: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256,
        kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: query[kSecAttrApplicationTag]!, kSecAttrAccessControl: access]]
      #if !targetEnvironment(simulator)
      attributes[kSecAttrTokenID] = kSecAttrTokenIDSecureEnclave
      #endif
      if let created = SecKeyCreateRandomKey(attributes as CFDictionary, &failure) { key = created }
      else if let error = failure?.takeRetainedValue(), CFErrorGetCode(error) == errSecDuplicateItem, let existing = try lookup() { key = existing }
      else { throw Failure.keychain }
    }
    guard let pub = SecKeyCopyPublicKey(key), let representation = SecKeyCopyExternalRepresentation(pub, nil) as Data?,
          representation.count == 65, representation.first == 4 else { throw Failure.keychain }
    publicKey = representation
  }

  private static func keyQuery(_ account: String) -> [CFString: Any] {
    let tag = Data(SHA256.hash(data: Data(("hypergolic.neighbor.identity.v1." + account).utf8)))
    return [kSecClass: kSecClassKey, kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass: kSecAttrKeyClassPrivate, kSecAttrApplicationTag: tag]
  }

  static func remove(_ account: String) throws {
    let status = SecItemDelete(keyQuery(account) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.keychain }
  }

  func sign(_ data: Data) throws -> Data {
    guard let raw = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, data as CFData, nil) as Data? else { throw Failure.signature }
    return raw
  }
}
