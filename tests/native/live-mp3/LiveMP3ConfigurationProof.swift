import Foundation
@main struct ConfigurationProof {
  static func main() throws {
    var count=0
    func check(_ value:Bool){precondition(value);count+=1}
    func raw(_ row:[String:Any])throws->String{String(decoding:try JSONSerialization.data(withJSONObject:row),as:UTF8.self)}
    var input:[String:Any]=["sessionId":"session","instanceId":"instance","epoch":1,"user":String(repeating:"1",count:64),"publisher":String(repeating:"2",count:64),"appId":"test","version":String(repeating:"3",count:64),"fixture":"published","domains":["common","identity","outbox","cvm","media"],"commonProfile":"social-v1","cvmProfile":"free-foreground-v1","mediaProfile":"finite-live-mp3-v1"]
    let current=try CapabilityConfiguration(raw(input),generation:"generation")
    check(current.commonProfile=="social-v1" && current.cvmProfile=="free-foreground-v1" && current.mediaProfile=="finite-live-mp3-v1")
    let snapshot=try JSONSerialization.jsonObject(with:Data(current.snapshot.utf8))as![String:Any]
    for key in ["commonProfile","cvmProfile","mediaProfile"]{check(snapshot[key]as?String==input[key]as?String)}
    for invalid:Any in [true,1,"unknown",NSNull(),[String:Any]()]{var row=input;row["mediaProfile"]=invalid;check((try? CapabilityConfiguration(raw(row),generation:"invalid"))==nil)}
    var missing=input;missing["domains"]=["common","identity","outbox","cvm"];check((try? CapabilityConfiguration(raw(missing),generation:"missing"))==nil)
    var directory = input
    directory["cvmProfile"] = "directory-free-v2"
    let configuredDirectory = try CapabilityConfiguration(raw(directory), generation: "directory")
    check(configuredDirectory.cvmProfile == "directory-free-v2")
    var read: [String: Any] = ["type": "cvm.directory", "id": "carrier", "timeoutMs": 100, "operation": ["type": "cvm.discover"]]
    check(configuredDirectory.allowsCvmDirectory(read))
    check(!current.allowsCvmDirectory(read))
    read["operation"] = ["type": "cvm.registry.call"]
    check(!configuredDirectory.allowsCvmDirectory(read))
    directory["domains"] = ["common", "identity", "outbox", "media"]
    check((try? CapabilityConfiguration(raw(directory), generation: "missing-cvm")) == nil)
    input.removeValue(forKey:"mediaProfile")
    let old=try CapabilityConfiguration(raw(input),generation:"old")
    check(old.mediaProfile==nil && old.commonProfile=="social-v1" && old.cvmProfile=="free-foreground-v1")
    var unprofiled=input;unprofiled.removeValue(forKey:"cvmProfile")
    check((try? CapabilityConfiguration(raw(unprofiled),generation:"unprofiled-cvm"))==nil)
    var plain:[String:Any]=["sessionId":"session","instanceId":"instance","epoch":1,"user":String(repeating:"1",count:64),"publisher":String(repeating:"2",count:64),"appId":"test","version":String(repeating:"3",count:64)]
    func grants(_ fixture:String,_ domains:[String])throws->Bool{plain["fixture"]=fixture;plain["domains"]=domains;return (try? CapabilityConfiguration(raw(plain),generation:"plain"))?.domains==Set(domains)}
    // Neighbor follows the shared definition. This proof has no app bundle, so an identifier check would refuse it.
    check(try grants("published",["neighbor"]))
    check(try grants("published",["lists","relay"]));check(try !grants("published",["lists"]));check(try !grants("published",["unknown"]))
    check(try grants("feed-lab",["identity","outbox","relay","theme"]));check(try !grants("feed-lab",["identity","relay","theme"]))
    check(try !grants("feed-lab",["identity","neighbor","outbox","relay","theme"]))
    print("LiveMP3ConfigurationProof: \(count) checks passed (actual extracted configuration struct)")
  }
}
