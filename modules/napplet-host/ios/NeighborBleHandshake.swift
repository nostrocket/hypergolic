import CryptoKit
import Foundation
import Security

/// Commit to each channel key before either side reveals its random salt.
/// The code and both direction keys derive from the same ECDH secret and transcript.
final class NeighborBleHandshake {
  private static let domain = "hypergolic-neighbor-ble-v1|"
  private let key: P256.KeyAgreement.PrivateKey
  private let localKey: String
  private let localNonce: String
  private var commitment: String?
  private var transcript: Data?
  private var sender: SymmetricKey?, receiver: SymmetricKey?
  private var writeCounter: UInt64 = 0, readCounter: UInt64 = 0
  private(set) var code: String?
  enum Invalid: Error { case handshake, record }

  convenience init() throws {
    var nonce = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, nonce.count, &nonce) == errSecSuccess else { throw Invalid.handshake }
    try self.init(privateKey: P256.KeyAgreement.PrivateKey(), nonce: Data(nonce))
  }

  init(privateKey: P256.KeyAgreement.PrivateKey, nonce: Data) throws {
    guard nonce.count == 32 else { throw Invalid.handshake }
    key = privateKey
    localKey = Self.hex(privateKey.publicKey.x963Representation)
    localNonce = Self.hex(nonce)
  }

  func initial() throws -> Data {
    try JSONEncoder().encode(["BC1", Self.commit("ios", localKey, localNonce)])
  }

  func advance(_ frame: Data) throws -> Data? {
    guard code == nil, frame.count <= 256, let parts = try? JSONDecoder().decode([String].self, from: frame) else { throw Invalid.handshake }
    if commitment == nil {
      guard parts.count == 2, parts[0] == "BC1", Self.decode(parts[1], bytes: 32) != nil else { throw Invalid.handshake }
      commitment = parts[1]
      return try JSONEncoder().encode(["BR1", localKey, localNonce])
    }
    guard parts.count == 3, parts[0] == "BR1", parts[1] != localKey, let rawKey = Self.decode(parts[1], bytes: 65), rawKey.first == 4,
          Self.decode(parts[2], bytes: 32) != nil, Self.commit("android", parts[1], parts[2]) == commitment else { throw Invalid.handshake }
    let peer = try P256.KeyAgreement.PublicKey(x963Representation: rawKey)
    let secret = try key.sharedSecretFromKeyAgreement(with: peer)
    let material = Self.domain + "session|" + parts[1] + "|" + parts[2] + "|" + localKey + "|" + localNonce
    let hash = Data(SHA256.hash(data: Data(material.utf8)))
    func derive(_ direction: String) -> SymmetricKey {
      secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: hash, sharedInfo: Data((Self.domain + direction).utf8), outputByteCount: 32)
    }
    transcript = hash
    sender = derive("ios-to-android")
    receiver = derive("android-to-ios")
    let number = derive("compare").withUnsafeBytes { bytes in bytes.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) } }
    code = String(format: "%06u", number % 1_000_000)
    return nil
  }

  func seal(_ plain: Data) throws -> Data {
    guard let sender, let transcript, (1...32768).contains(plain.count), writeCounter < .max else { throw Invalid.record }
    var value = (writeCounter + 1).bigEndian
    let sequence = withUnsafeBytes(of: &value) { Data($0) }
    let nonce = try AES.GCM.Nonce(data: Data(repeating: 0, count: 4) + sequence)
    let sealed = try AES.GCM.seal(plain, using: sender, nonce: nonce, authenticating: transcript + sequence)
    writeCounter += 1
    return sequence + sealed.ciphertext + sealed.tag
  }

  func open(_ record: Data) throws -> Data {
    guard let receiver, let transcript, (25...32792).contains(record.count), readCounter < .max else { throw Invalid.record }
    let sequence = record.prefix(8)
    let value = sequence.reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    guard value == readCounter + 1 else { throw Invalid.record }
    let nonce = try AES.GCM.Nonce(data: Data(repeating: 0, count: 4) + sequence)
    let sealed = try AES.GCM.SealedBox(nonce: nonce, ciphertext: record.dropFirst(8).dropLast(16), tag: record.suffix(16))
    let plain = try AES.GCM.open(sealed, using: receiver, authenticating: transcript + sequence)
    readCounter = value
    return plain
  }

  private static func hex<T: Sequence>(_ bytes: T) -> String where T.Element == UInt8 {
    bytes.map { String(format: "%02x", $0) }.joined()
  }

  private static func commit(_ role: String, _ key: String, _ nonce: String) -> String {
    hex(SHA256.hash(data: Data((domain + role + "|" + key + "|" + nonce).utf8)))
  }

  private static func decode(_ hex: String, bytes: Int) -> Data? {
    let digits = Array(hex.utf8)
    guard digits.count == bytes * 2 else { return nil }
    func nibble(_ digit: UInt8) -> UInt8? {
      switch digit {
      case 48...57: digit - 48
      case 97...102: digit - 87
      default: nil
      }
    }
    var result = Data(capacity: bytes)
    for i in stride(from: 0, to: digits.count, by: 2) {
      guard let high = nibble(digits[i]), let low = nibble(digits[i + 1]) else { return nil }
      result.append(high << 4 | low)
    }
    return result
  }
}
