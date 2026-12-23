import UIKit
@main final class Probe: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    window = UIWindow(frame: UIScreen.main.bounds); window?.rootViewController = Host(); window?.makeKeyAndVisible(); return true
  }
}
final class Host: UIViewController {
  let status = UILabel()
  override func viewDidLoad() {
    super.viewDidLoad(); view.backgroundColor = .systemBackground
    status.accessibilityIdentifier = "status"; status.text = "none"
    let stack = UIStackView(arrangedSubviews: [status]); stack.axis = .vertical; stack.spacing = 20
    for name in ["centred", "plain", "anchored"] {
      let button = UIButton(type: .system, primaryAction: UIAction(title: name) { [weak self] action in self?.share(name, action.sender as? UIView) })
      button.accessibilityIdentifier = name; stack.addArrangedSubview(button)
    }
    stack.frame = CGRect(x: 40, y: 80, width: 280, height: 220); view.addSubview(stack)
  }
  func share(_ name: String, _ button: UIView?) {
    status.text = "open"
    let sheet = UIActivityViewController(activityItems: ["ncryptsec1probe"], applicationActivities: nil)
    if name == "centred" {
      sheet.popoverPresentationController?.sourceView = view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
      sheet.popoverPresentationController?.permittedArrowDirections = []
    } else if name == "anchored" { sheet.popoverPresentationController?.sourceView = button }
    sheet.completionWithItemsHandler = { [weak self] _, done, _, _ in self?.status.text = "finished \(done)" }
    present(sheet, animated: true)
  }
}
