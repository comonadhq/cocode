import ImageIO
import QuickLook
import UIKit
import UniformTypeIdentifiers

struct CoCodeMarkedImage: Equatable {
  let file: URL
  let name: String
  let mimeType: String
  let sizeBytes: Int

  init?(movingCopyFrom url: URL, title: String) {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }),
      let mimeType = type.preferredMIMEType, let fileExtension = type.preferredFilenameExtension,
      let sizeBytes = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize
    else { return nil }
    let kept = FileManager.default.temporaryDirectory
      .appendingPathComponent("cocode-marked-\(UUID().uuidString)").appendingPathExtension(fileExtension)
    guard (try? FileManager.default.moveItem(at: url, to: kept)) != nil else { return nil }
    file = kept
    name = "\((title as NSString).deletingPathExtension).\(fileExtension)"
    self.mimeType = mimeType
    self.sizeBytes = sizeBytes
  }

  static func remove(_ file: URL) { try? FileManager.default.removeItem(at: file) }
}

private final class CoCodeImageMarkupNavigation: UINavigationController {
  var onClosed: () -> Void = {}

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed { onClosed() }
  }
}

private final class CoCodeImageMarkupController: QLPreviewController {
  /// Keeps the drawing until its last save, which can come after the viewer let go of it.
  var markup: CoCodeNativeImageMarkup?
  private let item = CoCodeImageMarkupNavigationItem()
  override var navigationItem: UINavigationItem { item }
}

// Quick Look saves when its title menu opens, and that ends the drawing.
private final class CoCodeImageMarkupNavigationItem: UINavigationItem {
  override var documentProperties: UIDocumentProperties? {
    get { nil }
    set {}
  }
  override var titleMenuProvider: (([UIMenuElement]) -> UIMenu?)? {
    get { nil }
    set {}
  }
}

final class CoCodeNativeImageMarkup: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private enum Stage {
    case open
    case saved(CoCodeMarkedImage)
    case closed
    case ended
  }

  private let item = FilePreviewItem()
  private let title: String
  private let onMarkedUp: (CoCodeMarkedImage) -> Void
  private var stage = Stage.open

  init(file: URL, title: String, onMarkedUp: @escaping (CoCodeMarkedImage) -> Void) {
    item.previewItemURL = file
    item.previewItemTitle = title
    self.title = title
    self.onMarkedUp = onMarkedUp
    super.init()
  }

  /// Quick Look shows no Markup button for an animated image, and a file name cannot tell one apart.
  nonisolated static func supports(_ file: URL) -> Bool {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), CGImageSourceGetCount(source) == 1,
      let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) })
    else { return false }
    return [.png, .jpeg, .webP, .gif, .heic].contains(type)
  }

  func present(from presenter: UIViewController) {
    let preview = CoCodeImageMarkupController()
    preview.markup = self
    preview.dataSource = self
    preview.delegate = self
    // Presented on its own, Quick Look opens an image with its bars and the Markup button hidden (iOS 27).
    let navigation = CoCodeImageMarkupNavigation(rootViewController: preview)
    navigation.onClosed = { [weak self] in self?.didClose() }
    navigation.modalPresentationStyle = .fullScreen
    navigation.overrideUserInterfaceStyle = .dark
    preview.navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .done, primaryAction: UIAction { [weak navigation] _ in
        navigation?.dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
      })
    presenter.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func didClose() {
    switch stage {
    case .open: stage = .closed
    case .saved(let copy): deliver(copy)
    case .closed, .ended: break
    }
  }

  func cancel() {
    if case .saved(let copy) = stage { CoCodeMarkedImage.remove(copy.file) }
    stage = .ended
  }

  private func deliver(_ copy: CoCodeMarkedImage) {
    stage = .ended
    onMarkedUp(copy)
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { item }

  func previewController(_ controller: QLPreviewController,
                         editingModeFor previewItem: QLPreviewItem) -> QLPreviewItemEditingMode { .createCopy }

  // On iOS 27 only the first readable save has every stroke, and it can come after the screen closed.
  func previewController(_ controller: QLPreviewController, didSaveEditedCopyOf previewItem: QLPreviewItem,
                         at modifiedContentsURL: URL) {
    switch stage {
    case .open:
      guard let copy = CoCodeMarkedImage(movingCopyFrom: modifiedContentsURL, title: title) else { return }
      stage = .saved(copy)
      guard let screen = controller.navigationController, !screen.isBeingDismissed else { return }
      screen.presentingViewController?.dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
    case .closed:
      guard let copy = CoCodeMarkedImage(movingCopyFrom: modifiedContentsURL, title: title) else { return }
      deliver(copy)
    case .saved, .ended: CoCodeMarkedImage.remove(modifiedContentsURL)
    }
  }
}
