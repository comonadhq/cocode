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

  func remove() { try? FileManager.default.removeItem(at: file) }
}

final class CoCodeNativeImageMarkup: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let item = FilePreviewItem()
  private let title: String
  private let onClose: (CoCodeMarkedImage?) -> Void
  private var lastCopy: CoCodeMarkedImage?
  private var closed = false

  init(file: URL, title: String, onClose: @escaping (CoCodeMarkedImage?) -> Void) {
    item.previewItemURL = file
    item.previewItemTitle = title
    self.title = title
    self.onClose = onClose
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
    let preview = QLPreviewController()
    preview.dataSource = self
    preview.delegate = self
    preview.overrideUserInterfaceStyle = .dark
    presenter.present(preview, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func cancel() {
    closed = true
    lastCopy?.remove()
    lastCopy = nil
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { item }

  func previewController(_ controller: QLPreviewController,
                         editingModeFor previewItem: QLPreviewItem) -> QLPreviewItemEditingMode { .createCopy }

  func previewController(_ controller: QLPreviewController, didSaveEditedCopyOf previewItem: QLPreviewItem,
                         at modifiedContentsURL: URL) {
    guard !closed, let copy = CoCodeMarkedImage(movingCopyFrom: modifiedContentsURL, title: title) else { return }
    lastCopy?.remove()
    lastCopy = copy
  }

  func previewControllerDidDismiss(_ controller: QLPreviewController) {
    guard !closed else { return }
    closed = true
    onClose(lastCopy)
  }
}
