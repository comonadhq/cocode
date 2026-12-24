import ImageIO
import QuickLook
import UIKit
import UniformTypeIdentifiers

struct CoCodeMarkedImage: Equatable {
  private(set) var file: URL
  let name: String
  let mimeType: String
  private(set) var sizeBytes: Int

  init?(movingCopyFrom url: URL, title: String) {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }),
      let mimeType = type.preferredMIMEType, let fileExtension = type.preferredFilenameExtension,
      let sizeBytes = Self.sizeBytes(of: url)
    else { return nil }
    let kept = Self.temporaryFile(fileExtension)
    guard (try? FileManager.default.moveItem(at: url, to: kept)) != nil else { return nil }
    file = kept
    name = "\((title as NSString).deletingPathExtension).\(fileExtension)"
    self.mimeType = mimeType
    self.sizeBytes = sizeBytes
  }

  static func remove(_ file: URL) { try? FileManager.default.removeItem(at: file) }

  func withoutEditingModel() -> CoCodeMarkedImage {
    let light = Self.temporaryFile(file.pathExtension)
    guard Self.write(file, withoutEditingModelTo: light), let sizeBytes = Self.sizeBytes(of: light) else {
      Self.remove(light)
      return self
    }
    Self.remove(file)
    var copy = self
    copy.file = light
    copy.sizeBytes = sizeBytes
    return copy
  }

  // Quick Look hides its editing model in the metadata, and ImageIO can drop it from a PNG only with a new encode.
  private static func write(_ file: URL, withoutEditingModelTo light: URL) -> Bool {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let type = CGImageSourceGetType(source),
      let metadata = CGImageSourceCopyMetadataAtIndex(source, 0, nil).flatMap(CGImageMetadataCreateMutableCopy),
      CGImageMetadataRemoveTagWithPath(metadata, nil, "apple_ppk:enc_model" as CFString),
      let destination = CGImageDestinationCreateWithURL(light as CFURL, type, 1, nil)
    else { return false }
    guard UTType(type as String) == .png else {
      let options = [kCGImageDestinationMetadata: metadata, kCGImageDestinationMergeMetadata: false] as CFDictionary
      return CGImageDestinationCopyImageSource(destination, source, options, nil)
    }
    CGImageDestinationAddImageFromSource(destination, source, 0, [kCGImageMetadataShouldExcludeXMP: true] as CFDictionary)
    return CGImageDestinationFinalize(destination)
  }

  private static func temporaryFile(_ fileExtension: String) -> URL {
    FileManager.default.temporaryDirectory
      .appendingPathComponent("cocode-marked-\(UUID().uuidString)").appendingPathExtension(fileExtension)
  }

  private static func sizeBytes(of file: URL) -> Int? {
    try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize
  }
}

private final class CoCodeImageMarkupNavigation: UINavigationController {
  var onClosed: () -> Void = {}

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed { onClosed() }
  }
}

private final class CoCodeImageMarkupController: QLPreviewController {
  // Quick Look holds its delegate weakly and can save after the viewer let go of the drawing.
  var markup: CoCodeNativeImageMarkup?
  private let item = CoCodeImageMarkupNavigationItem()
  override var navigationItem: UINavigationItem { item }

  override func setToolbarItems(_ toolbarItems: [UIBarButtonItem]?, animated: Bool) {
    super.setToolbarItems(toolbarItems?.withoutQuickLookShare, animated: animated)
  }
}

private extension [UIBarButtonItem] {
  var withoutQuickLookShare: [UIBarButtonItem] {
    filter { $0.accessibilityIdentifier != "QLOverlayDefaultActionButtonAccessibilityIdentifier" }
  }
}

// Quick Look saves when a person opens its title menu or its Share sheet, and that ends the drawing.
private final class CoCodeImageMarkupNavigationItem: UINavigationItem {
  override var documentProperties: UIDocumentProperties? {
    get { nil }
    set {}
  }
  override var titleMenuProvider: (([UIMenuElement]) -> UIMenu?)? {
    get { nil }
    set {}
  }

  override func setRightBarButtonItems(_ items: [UIBarButtonItem]?, animated: Bool) {
    super.setRightBarButtonItems(items?.withoutQuickLookShare, animated: animated)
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
  private(set) var delivery: Task<Void, Never>?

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
    navigation.modalTransitionStyle = UIAccessibility.isReduceMotionEnabled ? .crossDissolve : .coverVertical
    navigation.overrideUserInterfaceStyle = .dark
    preview.navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .done, primaryAction: UIAction { [weak navigation] _ in navigation?.dismiss(animated: true) })
    presenter.present(navigation, animated: true)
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
    delivery?.cancel()
  }

  private func deliver(_ copy: CoCodeMarkedImage) {
    stage = .ended
    delivery = Task { @MainActor [onMarkedUp] in
      let light = await Task.detached(priority: .userInitiated) { copy.withoutEditingModel() }.value
      if Task.isCancelled { CoCodeMarkedImage.remove(light.file) } else { onMarkedUp(light) }
    }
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
      screen.presentingViewController?.dismiss(animated: true)
    case .closed:
      guard let copy = CoCodeMarkedImage(movingCopyFrom: modifiedContentsURL, title: title) else { return }
      deliver(copy)
    case .saved, .ended: CoCodeMarkedImage.remove(modifiedContentsURL)
    }
  }
}
