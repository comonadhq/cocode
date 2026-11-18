import ImageIO
import Photos
import UIKit

@MainActor
final class CoCodeNativeImageViewer {
  let identifier: String
  private(set) weak var presenter: UIViewController?
  private weak var sources: CoCodePresentationSources?
  private let sourceIdentifiers: [String]
  private let onFinish: () -> Void
  private var controller: CoCodeImageViewerController?
  private let titles: [String]
  private var urls: [URL?]
  private var originals: [Int: URL] = [:]
  private var requests: [Int: Task<Void, Never>] = [:]
  private var decodes: [Int: Task<Void, Never>] = [:]
  private var decoded: Set<Int> = []
  private let decoder = CoCodeImageDecoder()
  private var failed: Set<Int> = []
  private var unavailable: Set<Int> = []
  private var currentIndex: Int
  private var finished = false

  init(identifier: String, sources: CoCodePresentationSources, sourceIdentifiers: [String],
       urls: [URL?], titles: [String], selectedIndex: Int, presenter: UIViewController,
       onFinish: @escaping () -> Void) {
    self.identifier = identifier
    self.sources = sources
    self.sourceIdentifiers = sourceIdentifiers
    self.urls = urls
    self.titles = titles
    self.currentIndex = selectedIndex
    self.presenter = presenter
    self.onFinish = onFinish
  }

  func present(from presenter: UIViewController) {
    guard !finished else { return }
    let viewer = CoCodeImageViewerController(titles: titles, selectedIndex: currentIndex)
    viewer.sourceView = { [weak self] index in self?.thumbnailView(index) }
    viewer.original = { [weak self] index in self?.originals[index] }
    viewer.onRetry = { [weak self] index in
      self?.failed.remove(index)
      self?.prepareOriginals()
    }
    viewer.onPageChange = { [weak self] index in self?.select(index) }
    viewer.onDismissed = { [weak self] in self?.finish() }
    viewer.overrideUserInterfaceStyle = presenter.traitCollection.userInterfaceStyle
    controller = viewer
    viewer.loadViewIfNeeded()
    select(currentIndex)
    presenter.present(viewer, animated: false) { [weak viewer] in viewer?.reveal() }
  }

  func update(index: Int, url: URL?) {
    guard !finished, urls.indices.contains(index), urls[index] == nil else { return }
    urls[index] = url
    if url == nil {
      unavailable.insert(index)
      controller?.showFailure(index, canRetry: false)
    } else {
      unavailable.remove(index)
      prepareOriginals()
    }
  }

  func dismiss() {
    if let controller { controller.close() } else { finish() }
  }

  func finishImmediately(afterDismissal: (() -> Void)? = nil) {
    let complete = { [self] in
      finish()
      afterDismissal?()
    }
    guard let controller, controller.presentingViewController != nil else {
      complete()
      return
    }
    if controller.isBeingDismissed, let transition = controller.transitionCoordinator,
      transition.animate(alongsideTransition: nil, completion: { _ in complete() }) {
      return
    }
    controller.dismiss(animated: false, completion: complete)
  }

  private func thumbnailView(_ index: Int) -> UIView? {
    guard let view = sources?.view(for: sourceIdentifiers[index]), let window = view.window,
      window.bounds.intersects(view.convert(view.bounds, to: window)) else { return nil }
    return view
  }

  private func isNear(_ index: Int) -> Bool { abs(index - currentIndex) <= 1 }

  private func select(_ index: Int) {
    let previouslyVisible = [currentIndex - 1, currentIndex, currentIndex + 1]
    currentIndex = index
    for page in previouslyVisible where urls.indices.contains(page) && !isNear(page) {
      decodes[page]?.cancel()
      decoded.remove(page)
      controller?.release(page)
    }
    let order = [index, index - 1, index + 1]
    for page in order where urls.indices.contains(page) {
      if !decoded.contains(page), let view = thumbnailView(page), let thumbnail = Self.thumbnail(view) {
        controller?.showImage(thumbnail, index: page, original: false)
      }
      if unavailable.contains(page) || failed.contains(page) {
        controller?.showFailure(page, canRetry: failed.contains(page))
      } else if !decoded.contains(page) {
        controller?.showLoading(page)
        decode(page)
      }
    }
    prepareOriginals()
  }

  private func prepareOriginals() {
    guard !finished, controller != nil else { return }
    let nearby = [currentIndex, currentIndex - 1, currentIndex + 1].filter { urls.indices.contains($0) }
    for index in nearby + urls.indices.filter({ !isNear($0) }) {
      guard requests.count < 3 else { break }
      if requests[index] == nil, originals[index] == nil, !failed.contains(index), let url = urls[index] {
        prepareOriginal(index, url: url)
      }
    }
  }

  private func prepareOriginal(_ index: Int, url: URL) {
    if isNear(index) { controller?.showLoading(index) }
    let title = titles[index]
    requests[index] = Task { @MainActor [self] in
      defer {
        requests[index] = nil
        prepareOriginals()
      }
      do {
        let file = try await CoCodeNativeFilePresentation.prepareFile(url: url, title: title)
        guard !finished, !Task.isCancelled else { Self.remove(file); return }
        originals[index] = file
        decode(index)
      } catch {
        guard !finished, !Task.isCancelled else { return }
        failed.insert(index)
        controller?.showFailure(index, canRetry: true)
      }
    }
  }

  private func decode(_ index: Int) {
    guard !finished, isNear(index), !decoded.contains(index),
      decodes[index] == nil, let file = originals[index] else { return }
    decodes[index] = Task { @MainActor [self] in
      defer {
        decodes[index] = nil
        if Task.isCancelled { decode(index) }
      }
      guard !finished, !Task.isCancelled, isNear(index) else { return }
      let image: UIImage?
      if file.pathExtension.lowercased() == "svg" {
        image = thumbnailView(index).flatMap { Self.snapshot($0, enlarged: true) }
          ?? controller?.thumbnail(index)
      } else {
        image = await decoder.decode(file)
      }
      guard !finished, !Task.isCancelled, isNear(index) else { return }
      if let image {
        decoded.insert(index)
        controller?.showImage(image, index: index, original: true)
      } else {
        originals[index] = nil
        Self.remove(file)
        failed.insert(index)
        controller?.showFailure(index, canRetry: true)
      }
    }
  }

  private func finish() {
    guard !finished else { return }
    finished = true
    for request in requests.values { request.cancel() }
    requests.removeAll()
    for task in decodes.values { task.cancel() }
    decodes.removeAll()
    for file in originals.values { Self.remove(file) }
    originals.removeAll()
    controller = nil
    onFinish()
  }

  nonisolated private static func remove(_ file: URL) {
    try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
  }

  private static func thumbnail(_ view: UIView) -> UIImage? {
    var views = [view]
    var largest: (image: UIImage, area: CGFloat)?
    while let candidate = views.popLast() {
      views.append(contentsOf: candidate.subviews)
      guard let image = (candidate as? UIImageView)?.image else { continue }
      let area = candidate.bounds.width * candidate.bounds.height
      if area > (largest?.area ?? 0) { largest = (image, area) }
    }
    if let largest, largest.area >= view.bounds.width * view.bounds.height / 2 {
      return largest.image
    }
    return snapshot(view, enlarged: false)
  }

  private static func snapshot(_ view: UIView, enlarged: Bool) -> UIImage? {
    guard view.bounds.width > 1, view.bounds.height > 1, let window = view.window else { return nil }
    let format = UIGraphicsImageRendererFormat()
    let scale = window.traitCollection.displayScale
    let fit = min(window.bounds.width / view.bounds.width, window.bounds.height / view.bounds.height)
    format.scale = enlarged ? min(max(1, fit) * scale, 4_096 / max(view.bounds.width, view.bounds.height)) : scale
    return UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { _ in
      view.drawHierarchy(in: view.bounds, afterScreenUpdates: false)
    }
  }

}

private actor CoCodeImageDecoder {
  func decode(_ file: URL) -> UIImage? {
    guard !Task.isCancelled, let source = CGImageSourceCreateWithURL(file as CFURL, nil)
    else { return nil }
    let count = CGImageSourceGetCount(source)
    guard count > 0 else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: 4_096,
    ]
    var frameOptions = options
    frameOptions[kCGImageSourceThumbnailMaxPixelSize] = 1_024
    if count > 1, let first = CGImageSourceCreateThumbnailAtIndex(source, 0, frameOptions as CFDictionary),
      count <= (16 * 1_024 * 1_024) / max(1, first.bytesPerRow * first.height) {
      let budget = 16 * 1_024 * 1_024
      var decodedBytes = first.bytesPerRow * first.height
      var frames = [(UIImage(cgImage: first), Self.frameDuration(source, 0))]
      for index in 1..<count {
        if Task.isCancelled { return nil }
        guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, frameOptions as CFDictionary) else {
          continue
        }
        decodedBytes += frame.bytesPerRow * frame.height
        guard decodedBytes <= budget else { return UIImage(cgImage: first) }
        frames.append((UIImage(cgImage: frame), Self.frameDuration(source, index)))
      }
      if frames.count > 1 {
        let tick = max(0.02, frames.reduce(0) { $0 + $1.1 } / 1_000)
        let timeline = frames.flatMap { image, delay in
          Array(repeating: image, count: max(1, Int((delay / tick).rounded())))
        }
        return UIImage.animatedImage(with: timeline, duration: Double(timeline.count) * tick)
      }
    }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
  }

  private static func frameDuration(_ source: CGImageSource, _ index: Int) -> Double {
    let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
    let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
    let png = properties?[kCGImagePropertyPNGDictionary] as? [CFString: Any]
    let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double
      ?? gif?[kCGImagePropertyGIFDelayTime] as? Double
      ?? png?[kCGImagePropertyAPNGUnclampedDelayTime] as? Double
      ?? png?[kCGImagePropertyAPNGDelayTime] as? Double
      ?? 0.1
    return delay.isFinite && delay >= 0.011 ? delay : 0.1
  }
}

private final class CoCodeImageViewerPage: UIView, UIScrollViewDelegate {
  let scroll = UIScrollView()
  let imageView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .large)
  private let failure = UIStackView()
  private var spinnerDelay: DispatchWorkItem?
  private var laidOutSize = CGSize.zero
  private(set) var isFull = false
  var onRetry: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    scroll.delegate = self
    scroll.showsVerticalScrollIndicator = false
    scroll.showsHorizontalScrollIndicator = false
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.decelerationRate = .fast
    scroll.alwaysBounceVertical = false
    scroll.alwaysBounceHorizontal = false
    scroll.bouncesZoom = true
    addSubview(scroll)
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    imageView.isAccessibilityElement = false
    imageView.accessibilityTraits = .image
    scroll.addSubview(imageView)
    spinner.color = .secondaryLabel
    spinner.accessibilityLabel = "Loading image"
    spinner.hidesWhenStopped = true
    addSubview(spinner)
    configureFailure()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  private func configureFailure() {
    let icon = UIImageView(image: UIImage(systemName: "exclamationmark.triangle"))
    icon.tintColor = .secondaryLabel
    icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 28, weight: .regular)
    let label = UILabel()
    label.text = "Image unavailable"
    label.textColor = .secondaryLabel
    label.font = .preferredFont(forTextStyle: .subheadline)
    label.adjustsFontForContentSizeCategory = true
    label.textAlignment = .center
    label.numberOfLines = 0
    var configuration = UIButton.Configuration.gray()
    configuration.title = "Try Again"
    configuration.cornerStyle = .capsule
    configuration.baseForegroundColor = .label
    let retry = UIButton(configuration: configuration, primaryAction: UIAction { [weak self] _ in self?.onRetry?() })
    failure.axis = .vertical
    failure.alignment = .center
    failure.spacing = 12
    failure.isHidden = true
    for view in [icon, label, retry] { failure.addArrangedSubview(view) }
    addSubview(failure)
  }

  var image: UIImage? { imageView.image }

  func setImage(_ image: UIImage, full: Bool) {
    guard full || !isFull else { return }
    let previous = imageView.image?.size
    imageView.image = image
    imageView.isAccessibilityElement = true
    isFull = full
    stopLoading()
    failure.isHidden = true
    let ratio = { (size: CGSize) in size.width / max(size.height, 1) }
    if previous == nil || abs(ratio(previous ?? .zero) - ratio(image.size)) > 0.01 { laidOutSize = .zero }
    setNeedsLayout()
  }

  func releaseImage() {
    isFull = false
    imageView.image = nil
    imageView.isAccessibilityElement = false
    resetZoom(animated: false)
    laidOutSize = .zero
    failure.isHidden = true
    stopLoading()
    setNeedsLayout()
  }

  func setLoading() {
    failure.isHidden = true
    imageView.alpha = 1
    guard !isFull, imageView.image == nil, spinnerDelay == nil else { return }
    let work = DispatchWorkItem { [weak self] in self?.spinner.startAnimating() }
    spinnerDelay = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
  }

  func setFailed(retryable: Bool) {
    stopLoading()
    guard !isFull else { return }
    failure.arrangedSubviews.last?.isHidden = !retryable
    failure.isHidden = false
    imageView.alpha = imageView.image == nil ? 1 : 0.35
  }

  private func stopLoading() {
    spinnerDelay?.cancel()
    spinnerDelay = nil
    spinner.stopAnimating()
    imageView.alpha = 1
  }

  var isZoomed: Bool { scroll.zoomScale > scroll.minimumZoomScale + 0.01 }

  func resetZoom(animated: Bool) { scroll.setZoomScale(scroll.minimumZoomScale, animated: animated) }

  override func layoutSubviews() {
    super.layoutSubviews()
    scroll.frame = bounds
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
    let width = max(0, min(bounds.width - 48, 320))
    let height = failure.systemLayoutSizeFitting(CGSize(width: width, height: 0),
                                                 withHorizontalFittingPriority: .required,
                                                 verticalFittingPriority: .fittingSizeLevel).height
    failure.frame = CGRect(x: (bounds.width - width) / 2, y: (bounds.height - height) / 2, width: width, height: height)
    guard bounds.width > 0, bounds.height > 0, bounds.size != laidOutSize,
      let size = imageView.image?.size, size.width > 0, size.height > 0 else { return }
    laidOutSize = bounds.size
    let fit = min(bounds.width / size.width, bounds.height / size.height)
    scroll.minimumZoomScale = 1
    scroll.zoomScale = 1
    imageView.transform = .identity
    imageView.frame = CGRect(x: 0, y: 0, width: size.width * fit, height: size.height * fit)
    scroll.contentSize = imageView.frame.size
    let fill = max(bounds.width / imageView.frame.width, bounds.height / imageView.frame.height)
    let pixels = 1 / fit / (window?.traitCollection.displayScale ?? 2)
    scroll.maximumZoomScale = max(3, fill * 1.5, pixels)
    centerImage()
  }

  func imageFrame(in view: UIView) -> CGRect {
    layoutIfNeeded()
    return imageView.convert(imageView.bounds, to: view)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

  func scrollViewDidZoom(_ scrollView: UIScrollView) { centerImage() }

  private func centerImage() {
    let content = scroll.contentSize
    imageView.center = CGPoint(x: max(content.width, scroll.bounds.width) / 2,
                               y: max(content.height, scroll.bounds.height) / 2)
  }

  func toggleZoom(at point: CGPoint) {
    if isZoomed { resetZoom(animated: true); return }
    guard imageView.image != nil, imageView.bounds.width > 0, imageView.bounds.height > 0 else { return }
    let location = convert(point, to: imageView)
    let fill = max(scroll.bounds.width / imageView.bounds.width, scroll.bounds.height / imageView.bounds.height)
    let scale = min(scroll.maximumZoomScale, fill > 1.2 ? fill : 2.5)
    let width = scroll.bounds.width / scale
    let height = scroll.bounds.height / scale
    scroll.zoom(to: CGRect(x: location.x - width / 2, y: location.y - height / 2, width: width, height: height),
                animated: true)
  }
}

private final class CoCodeImageViewerController: UIViewController, UIScrollViewDelegate, UIGestureRecognizerDelegate {
  var sourceView: (Int) -> UIView? = { _ in nil }
  var original: (Int) -> URL? = { _ in nil }
  var onRetry: (Int) -> Void = { _ in }
  var onPageChange: (Int) -> Void = { _ in }
  var onDismissed: () -> Void = {}

  private let titles: [String]
  private var index: Int
  private let backdrop = UIView()
  private let pager = UIScrollView()
  private let titleLabel = UILabel()
  private let pageLabel = UILabel()
  private var controls: [UIView] = []
  private var pages: [CoCodeImageViewerPage] = []
  private var laidOutSize = CGSize.zero
  private var layingOut = false
  private var closing = false
  private var closeRequested = false
  private lazy var closeButton = button("xmark", label: "Close image preview") { [weak self] in self?.close() }
  private lazy var previousButton = button("chevron.left", label: "Previous image") { [weak self] in self?.previousPage() }
  private lazy var nextButton = button("chevron.right", label: "Next image") { [weak self] in self?.nextPage() }
  private lazy var actionsButton = button("ellipsis", label: "Image actions") {}
  private lazy var dismissPan = UIPanGestureRecognizer(target: self, action: #selector(dragToClose(_:)))

  init(titles: [String], selectedIndex: Int) {
    self.titles = titles
    index = selectedIndex
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .overFullScreen
    modalPresentationCapturesStatusBarAppearance = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.accessibilityViewIsModal = true
    backdrop.backgroundColor = .systemBackground
    backdrop.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(backdrop)

    let galleryIcon = UIImageView(image: UIImage(systemName: "photo.on.rectangle.angled"))
    galleryIcon.tintColor = .secondaryLabel
    galleryIcon.contentMode = .scaleAspectFit
    galleryIcon.setContentHuggingPriority(.required, for: .horizontal)
    titleLabel.font = .preferredFont(forTextStyle: .headline)
    titleLabel.adjustsFontForContentSizeCategory = true
    titleLabel.accessibilityTraits = .header
    pageLabel.font = .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
    pageLabel.textColor = .secondaryLabel
    pageLabel.textAlignment = .center
    pageLabel.setContentHuggingPriority(.required, for: .horizontal)

    let header = row([galleryIcon, titleLabel, closeButton])
    let counter = row([previousButton, pageLabel, nextButton])
    counter.backgroundColor = .secondarySystemBackground
    counter.layer.cornerRadius = 22
    counter.spacing = 0
    counter.setContentHuggingPriority(.required, for: .horizontal)
    let footer = row([UIView(), counter, actionsButton])
    actionsButton.showsMenuAsPrimaryAction = true
    actionsButton.menu = UIMenu(children: [
      UIAction(title: "Share original", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in
        self?.share()
      },
      UIAction(title: "Save to Photos", image: UIImage(systemName: "square.and.arrow.down")) { [weak self] _ in
        self?.save()
      },
    ])

    pager.translatesAutoresizingMaskIntoConstraints = false
    pager.delegate = self
    pager.isPagingEnabled = true
    pager.showsHorizontalScrollIndicator = false
    pager.showsVerticalScrollIndicator = false
    pager.contentInsetAdjustmentBehavior = .never
    pager.isDirectionalLockEnabled = true
    view.addSubview(pager)
    view.addSubview(header)
    view.addSubview(footer)
    controls = [header, footer]
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      backdrop.topAnchor.constraint(equalTo: view.topAnchor),
      backdrop.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      backdrop.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      backdrop.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      header.topAnchor.constraint(equalTo: safe.topAnchor, constant: 4),
      header.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      header.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -12),
      footer.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
      footer.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 12),
      footer.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -12),
      pager.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 6),
      pager.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -6),
      pager.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      pager.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
    pages = titles.enumerated().map { page, title in
      let image = CoCodeImageViewerPage(frame: .zero)
      image.imageView.accessibilityLabel = title
      image.accessibilityElementsHidden = page != index
      image.onRetry = { [weak self] in self?.onRetry(page) }
      pager.addSubview(image)
      return image
    }
    dismissPan.delegate = self
    dismissPan.maximumNumberOfTouches = 1
    pager.addGestureRecognizer(dismissPan)
    pager.panGestureRecognizer.require(toFail: dismissPan)
    let zoom = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:)))
    zoom.numberOfTapsRequired = 2
    pager.addGestureRecognizer(zoom)
    let toggle = UITapGestureRecognizer(target: self, action: #selector(toggleControls))
    toggle.require(toFail: zoom)
    toggle.delegate = self
    pager.addGestureRecognizer(toggle)
    updateControls()
  }

  private func row(_ views: [UIView]) -> UIStackView {
    let row = UIStackView(arrangedSubviews: views)
    row.translatesAutoresizingMaskIntoConstraints = false
    row.alignment = .center
    row.spacing = 8
    return row
  }

  private func button(_ icon: String, label: String, action: @escaping () -> Void) -> UIButton {
    var configuration = UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: icon)
    configuration.baseForegroundColor = .label
    let button = UIButton(configuration: configuration, primaryAction: UIAction { _ in action() })
    button.accessibilityLabel = label
    button.widthAnchor.constraint(equalToConstant: 44).isActive = true
    button.heightAnchor.constraint(equalToConstant: 44).isActive = true
    return button
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let size = pager.bounds.size
    guard size != laidOutSize else { return }
    laidOutSize = size
    layingOut = true
    pager.contentSize = CGSize(width: size.width * CGFloat(pages.count), height: size.height)
    for (page, image) in pages.enumerated() {
      image.frame = CGRect(origin: CGPoint(x: CGFloat(page) * size.width, y: 0), size: size)
    }
    pager.setContentOffset(CGPoint(x: CGFloat(index) * size.width, y: 0), animated: false)
    layingOut = false
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    becomeFirstResponder()
    if closeRequested { DispatchQueue.main.async { [weak self] in self?.close() } }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || presentingViewController == nil { onDismissed() }
  }

  func showImage(_ image: UIImage, index: Int, original: Bool) {
    pages[index].setImage(image, full: original)
    if index == self.index { updateControls() }
  }

  func showLoading(_ index: Int) { pages[index].setLoading() }

  func showFailure(_ index: Int, canRetry: Bool) {
    pages[index].setFailed(retryable: canRetry)
  }

  func release(_ index: Int) { pages[index].releaseImage() }

  func thumbnail(_ index: Int) -> UIImage? { pages[index].image }

  private func updateControls() {
    titleLabel.text = titles[index]
    pageLabel.text = "\(index + 1) / \(pages.count)"
    pageLabel.accessibilityLabel = "Image \(index + 1) of \(pages.count)"
    previousButton.isEnabled = index > 0
    nextButton.isEnabled = index + 1 < pages.count
    actionsButton.isEnabled = pages[index].isFull && original(index) != nil
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !layingOut, pager.bounds.width > 0 else { return }
    let nextIndex = Int((scrollView.contentOffset.x / pager.bounds.width).rounded())
    guard pages.indices.contains(nextIndex), nextIndex != index else { return }
    pages[index].accessibilityElementsHidden = true
    index = nextIndex
    pages[index].accessibilityElementsHidden = false
    onPageChange(index)
    updateControls()
  }

  private func move(to next: Int) -> Bool {
    guard pages.indices.contains(next), !closing else { return false }
    pager.setContentOffset(
      CGPoint(x: CGFloat(next) * pager.bounds.width, y: 0),
      animated: !UIAccessibility.isReduceMotionEnabled && !UIAccessibility.isVoiceOverRunning
    )
    return true
  }

  func reveal() {
    guard !UIAccessibility.isReduceMotionEnabled, !closing,
      let image = pages[index].image, let source = sourceView(index)
    else { return }
    view.layoutIfNeeded()
    let start = source.convert(source.bounds, to: view)
    let end = pages[index].imageFrame(in: view)
    guard !start.isEmpty, !end.isEmpty else { return }
    let transition = transitionImage(image, frame: start)
    backdrop.alpha = 0
    pager.alpha = 0
    UIView.animate(withDuration: 0.23, delay: 0, options: [.beginFromCurrentState]) {
      transition.frame = end
      transition.layer.cornerRadius = 0
      self.backdrop.alpha = 1
    } completion: { _ in
      transition.removeFromSuperview()
      if !self.closing { self.pager.alpha = 1 }
    }
  }

  func close() {
    closeRequested = true
    guard !closing, !isBeingPresented else { return }
    closing = true
    guard !UIAccessibility.isReduceMotionEnabled,
      let image = pages[index].image, let source = sourceView(index),
      !pages[index].isZoomed else {
      dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.onDismissed() }
      return
    }
    let start = pages[index].imageFrame(in: view)
    let end = source.convert(source.bounds, to: view)
    guard !start.isEmpty, !end.isEmpty else {
      dismiss(animated: true) { self.onDismissed() }
      return
    }
    let transition = transitionImage(image, frame: start)
    pager.alpha = 0
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState]) {
      transition.frame = end
      transition.layer.cornerRadius = 10
      self.backdrop.alpha = 0
    } completion: { _ in
      self.dismiss(animated: false) { self.onDismissed() }
    }
  }

  private func transitionImage(_ image: UIImage, frame: CGRect) -> UIImageView {
    let transition = UIImageView(image: image)
    transition.contentMode = .scaleAspectFill
    transition.frame = frame
    transition.layer.cornerRadius = 10
    transition.clipsToBounds = true
    transition.isUserInteractionEnabled = false
    view.addSubview(transition)
    return transition
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === dismissPan else { return true }
    let velocity = dismissPan.velocity(in: pager)
    return !closing && !pages[index].isZoomed && abs(velocity.y) > abs(velocity.x)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    var view = touch.view
    while let current = view, current !== pager {
      if current is UIControl { return false }
      view = current.superview
    }
    return true
  }

  @objc private func toggleControls() {
    guard !UIAccessibility.isVoiceOverRunning else { return }
    let visible = controls.first?.alpha == 0
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.15) {
      for control in self.controls {
        control.alpha = visible ? 1 : 0
      }
    }
  }

  @objc private func dragToClose(_ gesture: UIPanGestureRecognizer) {
    let offset = gesture.translation(in: view).y
    switch gesture.state {
    case .changed:
      if !UIAccessibility.isReduceMotionEnabled {
        pager.transform = CGAffineTransform(translationX: 0, y: offset)
        backdrop.alpha = max(0.35, 1 - abs(offset) / max(1, pager.bounds.height))
      }
    case .ended where abs(offset) > 88 || abs(gesture.velocity(in: view).y) > 720:
      close()
    case .ended, .cancelled, .failed:
      UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.18) {
        self.pager.transform = .identity
        self.backdrop.alpha = 1
      }
    default: break
    }
  }

  @objc private func doubleTap(_ gesture: UITapGestureRecognizer) {
    pages[index].toggleZoom(at: gesture.location(in: pages[index]))
  }

  private func copiedOriginal() throws -> URL? {
    guard let file = original(index) else { return nil }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("cocode-image-action-\(UUID().uuidString)")
    let copy = directory.appendingPathComponent(file.lastPathComponent)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    do {
      try FileManager.default.copyItem(at: file, to: copy)
      return copy
    } catch {
      try? FileManager.default.removeItem(at: directory)
      throw error
    }
  }

  private func share() {
    do {
      guard let copy = try copiedOriginal() else { return }
      let sheet = UIActivityViewController(activityItems: [copy], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = actionsButton
      sheet.popoverPresentationController?.sourceRect = actionsButton.bounds
      sheet.completionWithItemsHandler = { _, _, _, _ in Self.removeActionFile(copy) }
      present(sheet, animated: true)
    } catch {
      showActionError("Could not share image", error.localizedDescription)
    }
  }

  private func save() {
    do {
      guard let original = original(index), let image = pages[index].image else { return }
      let copy = original.pathExtension.lowercased() == "svg" ? nil : try copiedOriginal()
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { [weak self] status in
        guard status == .authorized || status == .limited else {
          if let copy { Self.removeActionFile(copy) }
          DispatchQueue.main.async {
            self?.showActionError("Could not save image", "Allow CoCode to add photos in Settings.")
          }
          return
        }
        PHPhotoLibrary.shared().performChanges {
          if let copy {
            PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: copy, options: nil)
          } else {
            PHAssetChangeRequest.creationRequestForAsset(from: image)
          }
        } completionHandler: { saved, error in
          if let copy { Self.removeActionFile(copy) }
          DispatchQueue.main.async {
            if saved {
              UINotificationFeedbackGenerator().notificationOccurred(.success)
              UIAccessibility.post(notification: .announcement, argument: "Saved to Photos")
            } else {
              self?.showActionError("Could not save image", error?.localizedDescription ?? "Try again.")
            }
          }
        }
      }
    } catch {
      showActionError("Could not save image", error.localizedDescription)
    }
  }

  nonisolated private static func removeActionFile(_ file: URL) {
    try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
  }

  private func showActionError(_ title: String, _ message: String) {
    guard !closing, viewIfLoaded?.window != nil else { return }
    let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    present(alert, animated: true)
  }

  override var canBecomeFirstResponder: Bool { true }

  override var keyCommands: [UIKeyCommand]? {
    [
      UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(closeWithKeyboard)),
      UIKeyCommand(input: UIKeyCommand.inputLeftArrow, modifierFlags: [], action: #selector(previousPage)),
      UIKeyCommand(input: UIKeyCommand.inputRightArrow, modifierFlags: [], action: #selector(nextPage)),
    ]
  }

  @objc private func closeWithKeyboard() { close() }
  @objc private func previousPage() { _ = move(to: index - 1) }
  @objc private func nextPage() { _ = move(to: index + 1) }

  override func accessibilityPerformEscape() -> Bool {
    close()
    return true
  }

  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    let moved: Bool
    switch direction {
    case .left: moved = move(to: index + 1)
    case .right: moved = move(to: index - 1)
    default: return false
    }
    if moved { UIAccessibility.post(notification: .pageScrolled, argument: pageLabel.accessibilityLabel) }
    return moved
  }
}
