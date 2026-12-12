import Foundation
import CommonCrypto
import Security

enum NativeDirectMessage {
  private static let maximum = 8_192
  private static let maximumEvent = 25_000

  static func decrypt(key: NativeVaultKey, user: String, json: String) throws -> String {
    var parser = SignerJSONParser(json, maximumBytes: maximumEvent)
    guard case .object(let fields) = try parser.parse(), case .string(let sender) = fields["pubkey"] else {
      throw NativeVaultFailure.signerResponseInvalid
    }
    let event = try NativeNostrSignedEvent(json: json, peer: sender, maximumBytes: maximumEvent).event
    let recipients = event.tags.filter { $0.first == "p" }
    guard event.kind == 4, recipients.count == 1, recipients.first?.dropFirst().first == user, !event.content.isEmpty else {
      throw NativeVaultFailure.signerResponseInvalid
    }
    var output = event.content.contains("?iv=") ? try legacyDecrypt(key, sender, event.content)
      : try key.decryptAuthenticated(peer: sender, payload: Data(event.content.utf8))
    defer { output.resetBytes(in: 0..<output.count) }
    guard (1...maximum).contains(output.count), let plaintext = String(data: output, encoding: .utf8) else {
      throw NativeVaultFailure.signerResponseInvalid
    }
    return plaintext
  }

  static func encrypt(key: NativeVaultKey, recipient: String, content: String, legacy: Bool) throws -> String {
    guard (1...maximum).contains(content.utf8.count) else { throw NativeVaultFailure.invalidInput }
    var plain = Data(content.utf8)
    defer { plain.resetBytes(in: 0..<plain.count) }
    if !legacy {
      let bytes = try key.encrypt(peer: recipient, plaintext: plain)
      guard let payload = String(data: bytes, encoding: .utf8) else { throw NativeVaultFailure.signerResponseInvalid }
      return payload
    }
    var iv = Data(count: kCCBlockSizeAES128)
    let random = iv.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
    guard random == errSecSuccess else { throw NativeVaultFailure.storage }
    let cipher = try key.withNip04Key(peer: recipient) { try aes(plain, secret: $0, iv: iv, encrypt: true) }
    return cipher.base64EncodedString() + "?iv=" + iv.base64EncodedString()
  }

  private static func legacyDecrypt(_ key: NativeVaultKey, _ sender: String, _ content: String) throws -> Data {
    let fields = content.components(separatedBy: "?iv=")
    guard fields.count == 2,
      let data = Data(base64Encoded: fields[0]), data.base64EncodedString() == fields[0],
      let iv = Data(base64Encoded: fields[1]), iv.base64EncodedString() == fields[1],
      iv.count == kCCBlockSizeAES128, (16...maximum + 16).contains(data.count),
      data.count.isMultiple(of: kCCBlockSizeAES128) else { throw NativeVaultFailure.signerResponseInvalid }
    return try key.withNip04Key(peer: sender) { try aes(data, secret: $0, iv: iv, encrypt: false) }
  }

  private static func aes(_ input: Data, secret: Data, iv: Data, encrypt: Bool) throws -> Data {
    var output = Data(count: input.count + kCCBlockSizeAES128), written = 0
    defer { output.resetBytes(in: 0..<output.count) }
    let status = output.withUnsafeMutableBytes { to in
      input.withUnsafeBytes { from in
        secret.withUnsafeBytes { key in
          iv.withUnsafeBytes { vector in
            CCCrypt(CCOperation(encrypt ? kCCEncrypt : kCCDecrypt), CCAlgorithm(kCCAlgorithmAES),
              CCOptions(kCCOptionPKCS7Padding), key.baseAddress, key.count, vector.baseAddress,
              from.baseAddress, from.count, to.baseAddress, to.count, &written)
          }
        }
      }
    }
    guard status == kCCSuccess else { throw NativeVaultFailure.signerResponseInvalid }
    return output.prefix(written)
  }
}
