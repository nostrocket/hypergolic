import UIKit
import AVFoundation

/// Foreground shell source card. Publisher Play/autoplay never starts a connection.
@MainActor final class NativeLiveRadio {
  @MainActor private final class Session {
    let id="media-"+UUID().uuidString.lowercased(),displayURL:String,push:([String:Any])->Void
    var playback:LiveMP3Playback!
    var details: NativeMediaMetadata
    var phase="paused",pauseReason="user"
    init(displayURL:String,details:NativeMediaMetadata,push:@escaping([String:Any])->Void){self.displayURL=displayURL;self.details=details;self.push=push}
  }
  private final class Weak { weak var value:NativeLiveRadio?;init(_ value:NativeLiveRadio){self.value=value} }
  private static var instances:[String:Weak]=[:]
  private weak var host:UIView?
  private let generation:String,profile:()->String?,scope:()->String?,permit:@Sendable()->String?,allowed:()->Bool
  var onAudio: (([String: Any]) -> Void)?
  var approvalOverlay: UIView? { panel as? MediaApproval }
  private var session:Session?,panel:UIView?,heading:UILabel?,play:UIButton?
  private var metadata:UIStackView?,actions:UIStackView?,bodyHeight:NSLayoutConstraint?
  private static let surface=(UIColor(named: "ShellSurface") ?? .secondarySystemBackground)
  private static let ink=(UIColor(named: "ShellText") ?? .label)
  private static let muted=(UIColor(named: "ShellMuted") ?? .secondaryLabel)
  private static let accent=(UIColor(named: "ShellAccent") ?? .systemOrange)
  private var created=0,disposed=false
  private var interruption:NSObjectProtocol?
  private var textSizeObserver:NSObjectProtocol?
  init(host:UIView,generation:String,profile:@escaping()->String?,scope:@escaping()->String?,permit:@escaping @Sendable()->String?,allowed:@escaping()->Bool){
    self.host=host;self.generation=generation;self.profile=profile;self.scope=scope;self.permit=permit;self.allowed=allowed
    Self.instances[generation]=Weak(self)
    interruption=NotificationCenter.default.addObserver(forName:AVAudioSession.interruptionNotification,object:nil,queue:.main){[weak self] notification in
      guard notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else{return}
      MainActor.assumeIsolated{if let row=self?.session{row.pauseReason="focus-lost";row.playback.pause()}}
    }
    textSizeObserver=NotificationCenter.default.addObserver(forName:UIContentSizeCategory.didChangeNotification,object:nil,queue:.main){[weak self] _ in
      Task{@MainActor [weak self] in self?.host?.setNeedsLayout()}
    }
  }
  var hasSession:Bool{session != nil}
  func ownsSession(_ value:String?)->Bool{value != nil && value == session?.id}
  func receive(_ request:[String:Any],push:@escaping([String:Any])->Void){
    if request["type"] as? String == "media.session.create"{create(request,push:push);return}
    guard let row=session,request["sessionId"] as? String == row.id else{return}
    if request["type"] as? String == "media.session.update", permit() != nil {
      row.details.merge(request["metadata"]); heading?.text = panelTitle(row); host?.setNeedsLayout(); return
    }
    let fields=Set(request.keys)
    if request["type"] as? String == "media.session.destroy",fields == ["type","sessionId"]{row.playback.retire("destroyed");return}
    guard allowed(),permit() != nil,request["type"] as? String == "media.command",fields.subtracting(["reason"]) == ["type","sessionId","action"] else{return}
    switch request["action"] as? String{
    case "pause":row.pauseReason="user";row.playback.pause()
    case "stop":row.playback.retire("user")
    default:break // Publisher Play cannot resume a connection; native source Play remains required.
    }
  }
  private func create(_ request:[String:Any],push:@escaping([String:Any])->Void){
    guard let id=request["id"] as? String,id.range(of:"^[!-~]{1,128}$",options:.regularExpression) != nil else{return}
    func reject(_ text:String){push(["type":"media.session.create.result","id":id,"error":text])}
    guard profile() == LiveMP3Owner.profile else{reject("Live radio needs renewed Media access. Close this napplet and reopen it from Discover.");return}
    guard !disposed,allowed(),permit() != nil,let scope=scope(),created<64 else{reject("Media is unavailable while this napplet is not active.");return}
    guard session == nil else{reject("Close the radio player before creating another source.");return}
    guard request["owner"] as? String == "shell", Set(request.keys).subtracting(["metadata"]) == ["type","id","owner","url","live"],let live=request["live"] as? NSNumber,
      CFGetTypeID(live)==CFBooleanGetTypeID(),live.boolValue,let url=request["url"] as? String,
      let endpoint = try? PublishedPinnedHTTPS.Request(url,liveMP3Profile:true) else{reject("Unsupported radio source.");return}
    let authority = endpoint.port == 443 ? endpoint.host : "\(endpoint.host):\(endpoint.port)"
    let row=Session(displayURL:"https://\(authority)\(endpoint.target)",details:NativeMediaMetadata(request["metadata"]),push:push)
    row.playback=LiveMP3Playback(url:url,profile:profile(),scope:scope,permit:permit){[weak self,weak row] event in
      Task{@MainActor in if let self,let row{self.handle(row,event)}}
    }
    session=row;created += 1;show(row)
    push(["type":"media.session.create.result","id":id,"sessionId":row.id,"owner":"shell"]);state(row);capabilities(row)
    row.push(["type":"media.controls", "sessionId":row.id, "controls":["play", "pause", "stop"]])
  }
  private func panelTitle(_ row:Session)->String{
    let status=row.phase == "playing" ? "Playing":row.phase == "buffering" ? "Buffering":"Paused"
    return ["Hypergolic · Radio · \(status)",row.details.displayText].filter { !$0.isEmpty }.joined(separator: "\n")
  }
  private func action(_ title:String,primary:Bool)->UIButton{
    let button=UIButton(type:.system)
    var style=UIButton.Configuration.filled();style.title=title
    style.baseBackgroundColor=primary ? Self.accent:(UIColor(named: "ShellRaised") ?? .tertiarySystemBackground)
    style.baseForegroundColor=primary ? (UIColor(named: "ShellOnAccent") ?? .label):Self.ink
    style.contentInsets=NSDirectionalEdgeInsets(top:10,leading:12,bottom:10,trailing:12);style.titleLineBreakMode = .byWordWrapping
    style.titleTextAttributesTransformer=UIConfigurationTextAttributesTransformer{ incoming in
      var attributes=incoming;attributes.font=UIFont.preferredFont(forTextStyle:.subheadline);return attributes
    }
    button.configuration=style;button.titleLabel?.numberOfLines=0
    button.titleLabel?.adjustsFontForContentSizeCategory=true
    return button
  }
  private func show(_ row:Session){
    let start = UIButton(type: .system), close = UIButton(type: .system)
    start.isEnabled = false
    let approval = MediaApproval(source: row.displayURL, kind: "radio", disclosure: "Foreground MP3 · 15 minutes / 32 MiB",
                                 canSave: false, play: start, cancel: close)
    start.addAction(UIAction { [weak self, weak row, weak approval, weak start] _ in
      guard let self, let row, let approval, self.session === row, self.panel === approval,
            approval.window != nil, !approval.isHidden, start?.isEnabled == true,
            self.allowed(), self.permit() != nil else { return }
      guard row.playback.nativePlay() else {
        approval.notice.text = MediaPlaybackReservation.shared.hint
        self.host?.setNeedsLayout()
        return
      }
      approval.removeFromSuperview()
      self.onAudio?(["mediaId": row.id, "status": "retired"])
      self.showDock(row)
    }, for: .touchUpInside)
    close.addAction(UIAction { [weak self, weak row] _ in
      if let row, self?.session === row { row.playback.retire("user") }
    }, for: .touchUpInside)
    panel = approval
    host?.addSubview(approval)
    host?.setNeedsLayout()
    onAudio?(["mediaId": row.id, "status": "approval", "kind": "audio"])
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak start] in start?.isEnabled = true }
  }

  private func showDock(_ row:Session){
    let card=UIView();card.backgroundColor=Self.surface;card.clipsToBounds=true
    card.layer.cornerRadius = 16; card.layer.cornerCurve = .continuous
    func text(_ value:String,style:UIFont.TextStyle,color:UIColor)->UILabel{
      let label=UILabel();label.text=value;label.textColor=color;label.numberOfLines=0
      label.font=UIFont.preferredFont(forTextStyle:style);label.adjustsFontForContentSizeCategory=true;return label
    }
    let title=text(panelTitle(row),style:.caption1,color:Self.accent)
    let source=text(row.displayURL,style:.subheadline,color:Self.ink)
    source.lineBreakMode = .byWordWrapping;source.accessibilityLabel="Source: \(row.displayURL)"
    let limits=text("MP3 · 15 minutes / 32 MiB · foreground only",style:.caption1,color:Self.muted)
    let details=UIStackView(arrangedSubviews:[title,source,limits]);details.axis = .vertical;details.spacing=2
    details.translatesAutoresizingMaskIntoConstraints=false
    let scroll=UIScrollView();scroll.contentInsetAdjustmentBehavior = .never;scroll.addSubview(details)
    let start=action("Play radio",primary:true)
    start.addAction(UIAction{[weak self,weak row] _ in
      guard let self,let row,self.session === row,self.allowed(),self.permit() != nil,self.panel?.window != nil,self.panel?.isHidden == false else{return}
      if row.phase == "playing" || row.phase == "buffering"{row.pauseReason="user";row.playback.pause()}
      else if !row.playback.nativePlay(){self.heading?.text="Hypergolic · Radio\n\(MediaPlaybackReservation.shared.hint)";self.host?.setNeedsLayout()}
    },for:.touchUpInside)
    let close=action("Close radio",primary:false)
    close.addAction(UIAction{[weak self,weak row] _ in if let row,self?.session === row{row.playback.retire("user")}},for:.touchUpInside)
    let buttons=UIStackView(arrangedSubviews:[start,close]);buttons.axis = .horizontal;buttons.spacing=8;buttons.distribution = .fillEqually
    let content=UIStackView(arrangedSubviews:[scroll,buttons]);content.axis = .vertical;content.spacing=6;content.translatesAutoresizingMaskIntoConstraints=false
    let scrollHeight=scroll.heightAnchor.constraint(equalToConstant:1)
    let minimum=buttons.heightAnchor.constraint(greaterThanOrEqualToConstant:44);minimum.priority = .defaultHigh
    card.addSubview(content);host?.addSubview(card)
    NSLayoutConstraint.activate([content.leadingAnchor.constraint(equalTo:card.leadingAnchor,constant:12),content.trailingAnchor.constraint(equalTo:card.trailingAnchor,constant:-12),content.topAnchor.constraint(equalTo:card.topAnchor,constant:10),content.bottomAnchor.constraint(equalTo:card.bottomAnchor,constant:-10),
      details.leadingAnchor.constraint(equalTo:scroll.contentLayoutGuide.leadingAnchor),details.trailingAnchor.constraint(equalTo:scroll.contentLayoutGuide.trailingAnchor),details.topAnchor.constraint(equalTo:scroll.contentLayoutGuide.topAnchor),details.bottomAnchor.constraint(equalTo:scroll.contentLayoutGuide.bottomAnchor),details.widthAnchor.constraint(equalTo:scroll.frameLayoutGuide.widthAnchor),scrollHeight,minimum])
    panel=card;heading=title;play=start;metadata=details;actions=buttons;bodyHeight=scrollHeight;host?.setNeedsLayout()
  }
  func layout(){
    if let host, let approval = panel as? MediaApproval { approval.place(in: host); return }
    guard let host,let panel,let metadata,let actions,let bodyHeight else{return}
    let area=host.bounds.inset(by:host.safeAreaInsets)
    guard area.width>0,area.height>0 else{return}
    let target=CGSize(width:max(0,area.width-24),height:UIView.layoutFittingCompressedSize.height)
    let details=metadata.systemLayoutSizeFitting(target,withHorizontalFittingPriority:.required,verticalFittingPriority:.fittingSizeLevel).height
    let buttons=max(44,actions.systemLayoutSizeFitting(target,withHorizontalFittingPriority:.required,verticalFittingPriority:.fittingSizeLevel).height)
    let chrome:CGFloat=26
    let limit=min(area.height,max(area.height*0.45,buttons+chrome+32))
    let height=min(details+buttons+chrome,limit)
    bodyHeight.constant=max(0,height-buttons-chrome)
    panel.frame=CGRect(x:area.minX,y:area.maxY-height,width:area.width,height:height);panel.layoutIfNeeded()
  }
  private func handle(_ row:Session,_ event:LiveMP3Playback.Event){
    guard !disposed,session === row else{return}
    switch event{
    case .ended(let reason):
      onAudio?(["mediaId":row.id, "status":"retired"])
      session=nil;panel?.removeFromSuperview();panel=nil;heading=nil;play=nil;metadata=nil;actions=nil;bodyHeight=nil
      row.push(["type":"media.session.ended","sessionId":row.id,"reason":reason]);return
    case .buffering:row.phase="buffering"
    case .playing:row.phase="playing"
    case .paused:row.phase="paused"
    }
    if var style=play?.configuration{style.title=row.phase == "paused" ? "Play radio":"Pause radio";play?.configuration=style}
    heading?.text=panelTitle(row);state(row);capabilities(row);host?.setNeedsLayout()
  }
  private func state(_ row:Session){
    var value:[String:Any]=["type":"media.state","sessionId":row.id,"status":row.phase]
    if row.phase == "paused"{value["reason"]=row.pauseReason};row.push(value)
  }
  private func capabilities(_ row:Session){row.push(["type":"media.capabilities","sessionId":row.id,"actions":row.phase == "paused" ? ["pause","stop"]:["play","pause","stop"]])}
  func focusChanged(visible:Bool){guard let row=session else{return};let focused=visible&&allowed();panel?.isHidden = !focused;if !focused{row.pauseReason="focus-lost";row.playback.pause()}}
  func retire(_ reason:String="policy"){session?.playback.retire(reason)}
  func dispose(){retire();disposed=true;Self.instances.removeValue(forKey:generation);if let interruption{NotificationCenter.default.removeObserver(interruption)};interruption=nil;if let textSizeObserver{NotificationCenter.default.removeObserver(textSizeObserver)};textSizeObserver=nil;panel?.removeFromSuperview();panel=nil;heading=nil;play=nil;metadata=nil;actions=nil;bodyHeight=nil;session=nil}
  static func revokeGenerations(_ generations:Set<String>){for generation in generations{instances[generation]?.value?.retire("policy")}}
}
