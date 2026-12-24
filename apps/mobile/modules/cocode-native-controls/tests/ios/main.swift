import QuickLook
import UniformTypeIdentifiers

let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("cocode-viewer-tests-\(UUID().uuidString)")

func check<Value: Equatable>(_ actual: Value, _ expected: Value, _ message: String) {
  guard actual != expected else { return }
  try? FileManager.default.removeItem(at: scratch)
  FileHandle.standardError.write(Data("\(message): got \(actual), expected \(expected)\n".utf8))
  exit(1)
}

final class OriginalServer: URLProtocol {
  static let picture = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).pngData { context in
    UIColor.red.setFill()
    context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
  }
  private static let lock = NSLock()
  private static var asked: [Int] = []
  static let halfSent = AsyncStream.makeStream(of: Void.self)

  static func takeAsked() -> [Int] {
    lock.withLock {
      defer { asked = [] }
      return asked.sorted()
    }
  }

  override static func canInit(with request: URLRequest) -> Bool { request.url?.host == "originals.test" }
  override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    guard let url = request.url, let page = Int(url.lastPathComponent),
      let response = HTTPURLResponse(url: url, statusCode: url.query == "expired" ? 403 : 200,
                                     httpVersion: nil, headerFields: nil)
    else { return }
    Self.lock.withLock { Self.asked.append(page) }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    guard url.query != "stalled" else {
      client?.urlProtocol(self, didLoad: Self.picture.prefix(20))
      Self.halfSent.continuation.yield()
      return
    }
    client?.urlProtocol(self, didLoad: Self.picture)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

final class ViewerProbe {
  let sources = CoCodePresentationSources()
  var actions: [String] = []
  var closed = false
  private var waiter: CheckedContinuation<Void, Never>?
  private(set) lazy var viewer = CoCodeNativeImageViewer(
    identifier: "test", sources: sources, sourceIdentifiers: urls.map { _ in "" },
    actions: labels, onAction: { [weak self] index, action in self?.record(action, index) },
    onFinish: { [weak self] in
      self?.closed = true
      self?.waiter?.resume()
    }, completion: { _ in })
  private let urls: [URL?]
  private let labels: CoCodeImageViewerActionLabels?

  init(urls: [URL?], at selected: Int, actions: CoCodeImageViewerActionLabels? = nil, subtitles: [String] = []) {
    self.urls = urls
    labels = actions
    viewer.present(
      urls: urls, titles: urls.indices.map { "Picture \($0)" }, subtitles: subtitles, selectedIndex: selected,
      from: UIViewController())
  }

  convenience init(pictures: Int, at selected: Int, actions: CoCodeImageViewerActionLabels? = nil, links: String = "") {
    self.init(urls: (0..<pictures).map { URL(string: "https://originals.test/\($0)\(links)") }, at: selected,
              actions: actions)
  }

  private func record(_ action: CoCodeImageViewerAction, _ index: Int) {
    guard case .markedUp(let copy) = action else { actions.append("\(action) \(index)"); return }
    actions.append("markedUp \(copy.name) \(index)")
    CoCodeMarkedImage.remove(copy.file)
  }

  @MainActor
  func close() async {
    await viewer.settle()
    viewer.finishImmediately()
  }

  @MainActor
  func finished() async {
    if !closed { await withCheckedContinuation { waiter = $0 } }
  }
}

extension CoCodeNativeImageViewer {
  var screen: CoCodeImageViewerController {
    guard let controller else { fatalError("The viewer is closed") }
    return controller
  }

  var downloadedPages: [Int] { files.indices.filter { files[$0] != nil } }

  @MainActor
  func settle() async {
    while let task = loads.values.first ?? decodes.values.first { await task.value }
  }

  func original(_ index: Int) -> URL? { files[index] }

  func turn(to position: Int) { screen.turn(to: position) }

  func delivered() async { await markup?.delivery?.value }

  func saveDrawing(_ file: URL) {
    markup?.previewController(QLPreviewController(), didSaveEditedCopyOf: FilePreviewItem(), at: file)
    markup?.didClose()
  }
}

extension CoCodeImageViewerController {
  var isClosing: Bool { closing }
  var heading: [String?] { [titleLabel.text, subtitleLabel.text] }
  var toolbarTitles: [String] { (toolbarItems ?? []).filter { !$0.isHidden }.compactMap(\.title) }
  var menuTitles: [String] { (navigationItem.rightBarButtonItem?.menu?.children ?? []).map(\.title) }

  func press(_ title: String) {
    let buttons = (toolbarItems ?? []).filter { $0.title == title }.compactMap(\.primaryAction)
    let entries = (navigationItem.rightBarButtonItem?.menu?.children ?? []).compactMap { $0 as? UIAction }
    (buttons + entries.filter { $0.title == title }).first?.performWithSender(nil, target: nil)
  }

  func turn(to position: Int) {
    transitioning = false
    view.frame = CGRect(x: 0, y: 0, width: 400, height: 800)
    view.layoutIfNeeded()
    pager.contentOffset = CGPoint(x: CGFloat(position) * pager.bounds.width, y: 0)
  }
}

let allActions = CoCodeImageViewerActionLabels(
  addToChat: "Add to chat", delete: "Delete", markUp: "Draw", openThread: "Open thread")

func pictureFile(_ name: String, type: UTType, frames: Int = 1, color: UIColor = .red) -> URL {
  let directory = scratch.appendingPathComponent(UUID().uuidString)
  let file = directory.appendingPathComponent(name)
  do {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  } catch {
    fatalError("\(error)")
  }
  let image = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { context in
    color.setFill()
    context.fill(CGRect(x: 0, y: 0, width: 16, height: 16))
  }
  guard let bitmap = image.cgImage,
    let destination = CGImageDestinationCreateWithURL(file as CFURL, type.identifier as CFString, frames, nil)
  else { fatalError("No encoder for \(type)") }
  for _ in 0..<frames { CGImageDestinationAddImage(destination, bitmap, nil) }
  guard CGImageDestinationFinalize(destination) else { fatalError("Could not write \(name)") }
  return file
}

func file(_ name: String, holding data: Data) -> URL {
  let file = scratch.appendingPathComponent("\(UUID().uuidString)-\(name)")
  guard FileManager.default.createFile(atPath: file.path, contents: data) else { fatalError("Could not write \(name)") }
  return file
}

@MainActor
func opensOnlyNearOriginals() async {
  let probe = ViewerProbe(pictures: 60, at: 30)
  await probe.viewer.settle()
  check(OriginalServer.takeAsked(), [29, 30, 31], "60 pictures ask for the open page and its two neighbours")

  probe.viewer.turn(to: 31)
  await probe.viewer.settle()
  check(OriginalServer.takeAsked(), [32], "the next page asks for one more original")

  probe.viewer.turn(to: 30)
  await probe.viewer.settle()
  check(OriginalServer.takeAsked(), [], "the way back asks for nothing")

  probe.viewer.turn(to: 10)
  probe.viewer.turn(to: 30)
  probe.viewer.turn(to: 10)
  await probe.viewer.settle()
  check(probe.viewer.downloadedPages, [9, 10, 11, 29, 30, 31, 32],
        "a page that was left and reached again during its download still loads")
  await probe.close()
  _ = OriginalServer.takeAsked()
}

@MainActor
func asksOnlyForNearLinks() async {
  func address(_ index: Int) -> URL? { URL(string: "https://originals.test/\(index)") }
  let probe = ViewerProbe(urls: (0..<60).map { $0 == 30 ? address($0) : nil }, at: 30)
  await probe.viewer.settle()
  check(probe.actions.sorted(), ["reload 29", "reload 31"], "60 pictures ask for the links of the two neighbours")

  probe.viewer.update(index: 31, url: address(31))
  probe.viewer.turn(to: 31)
  await probe.viewer.settle()
  check(probe.viewer.downloadedPages, [30, 31], "a link that comes later loads its picture")
  check(probe.actions.sorted(), ["reload 29", "reload 31", "reload 32"], "the next page asks for one more link")

  probe.viewer.update(index: 32, url: nil)
  probe.viewer.turn(to: 32)
  probe.viewer.screen.onRetry(32)
  check(probe.actions.filter { $0 == "reload 32" }.count, 2, "Try Again asks for a link that did not come")
  probe.viewer.update(index: 32, url: address(32))
  await probe.viewer.settle()
  check(probe.viewer.downloadedPages, [30, 31, 32], "the second answer loads the picture")
  await probe.close()
  _ = OriginalServer.takeAsked()
}

func leavesNoPartOfACancelledDownload() async {
  guard let stalled = URL(string: "https://originals.test/0?stalled") else { fatalError("Bad link") }
  let downloads = { temporaryFiles("CFNetworkDownload").union(temporaryFiles("cocode-preview")) }
  let before = downloads()
  let load = Task { try await CoCodeNativeFilePresentation.prepareFile(url: stalled, title: "a.png") }
  for await _ in OriginalServer.halfSent.stream { break }
  load.cancel()
  _ = await load.result
  check(downloads().subtracting(before), [], "a cancelled download leaves no file")
}

@MainActor
func loadsWithANewLinkAfterTheOldOneExpired() async {
  for oldLinkFailsFirst in [true, false] {
    let probe = ViewerProbe(pictures: 1, at: 0, links: "?expired")
    await probe.viewer.settle()
    check(probe.viewer.downloadedPages, [], "an expired link gives no picture")

    probe.viewer.screen.onRetry(0)
    check(probe.actions, ["reload 0"], "Try Again asks JavaScript for a new link")
    if oldLinkFailsFirst { await probe.viewer.settle() }
    probe.viewer.update(index: 0, url: URL(string: "https://originals.test/0"))
    await probe.viewer.settle()
    check(probe.viewer.downloadedPages, [0], "the new link loads the picture")

    _ = OriginalServer.takeAsked()
    probe.viewer.update(index: 0, url: URL(string: "https://originals.test/0?expired"))
    await probe.viewer.settle()
    check(OriginalServer.takeAsked(), [], "a loaded picture ignores a later link")
    await probe.close()
  }
}

@MainActor
func keepsItsPlaceAfterDelete() async {
  let probe = ViewerProbe(pictures: 3, at: 1)
  await probe.viewer.settle()
  check(probe.viewer.screen.heading, ["Picture 1", "2 of 3"], "the second picture opens")

  let deleted = probe.viewer.original(1)
  check(deleted.flatMap(bytes(of:)), OriginalServer.picture, "the open picture has its original on the disk")
  probe.viewer.remove(index: 1)
  check(deleted.flatMap(bytes(of:)), nil, "the original of a deleted picture does not stay")
  check(probe.viewer.screen.heading, ["Picture 2", "2 of 2"], "a delete of page 2 of 3 shows page 3")
  probe.viewer.remove(index: 1)
  check(probe.viewer.screen.heading, ["Picture 2", "2 of 2"], "a second delete of one picture changes nothing")
  probe.viewer.remove(index: 0)
  check(probe.viewer.screen.heading, ["Picture 2", nil], "one picture shows no count")
  check(probe.closed, false, "the viewer stays while a picture is left")

  let earlier = ViewerProbe(pictures: 3, at: 1)
  earlier.viewer.remove(index: 0)
  check(earlier.viewer.screen.heading, ["Picture 1", "1 of 2"], "a delete of an earlier page keeps the open picture")

  let atEnd = ViewerProbe(pictures: 3, at: 2)
  atEnd.viewer.remove(index: 2)
  check(atEnd.viewer.screen.heading, ["Picture 1", "2 of 2"], "a delete of the last page shows the one before it")

  let far = ViewerProbe(pictures: 6, at: 1)
  await far.viewer.settle()
  _ = OriginalServer.takeAsked()
  far.viewer.remove(index: 2)
  await far.viewer.settle()
  check(OriginalServer.takeAsked(), [3], "a delete asks only for the new neighbour")

  let last = ViewerProbe(pictures: 1, at: 0)
  last.viewer.turn(to: 0)
  last.viewer.remove(index: 0)
  check(last.viewer.screen.isClosing, true, "the viewer closes when the last picture goes")
  for viewer in [probe, earlier, atEnd, far, last] { await viewer.close() }
}

@MainActor
func showsTheGivenSubtitleOfEachPicture() async {
  let probe = ViewerProbe(urls: [nil, nil], at: 0, subtitles: ["web-check, 14:02", "ios-walk, 14:05"])
  check(probe.viewer.screen.heading, ["Picture 0", "web-check, 14:02"], "the subtitle stands in place of the count")
  probe.viewer.remove(index: 0)
  check(probe.viewer.screen.heading, ["Picture 1", "ios-walk, 14:05"], "a delete shows the subtitle of the next one")
  await probe.close()
}

@MainActor
func offersOnlyTheGivenActions() async {
  let plain = ViewerProbe(pictures: 1, at: 0)
  await plain.viewer.settle()
  check(plain.viewer.screen.toolbarTitles, ["Save to Photos"], "a caller with no actions sees the toolbar of today")
  check(plain.viewer.screen.navigationItem.rightBarButtonItem == nil, true, "a caller with no actions sees no menu")

  let all = ViewerProbe(pictures: 1, at: 0, actions: allActions)
  check(all.viewer.screen.toolbarTitles, ["Add to chat", "Delete"], "the pencil waits for the original")
  await all.viewer.settle()
  check(all.viewer.screen.toolbarTitles, ["Draw", "Add to chat", "Delete"], "each action has its label")
  check(all.viewer.screen.menuTitles, ["Save to Photos", "Open thread"], "the menu holds the other actions")

  let three = ViewerProbe(pictures: 3, at: 0, actions: allActions)
  three.viewer.turn(to: 2)
  for title in ["Add to chat", "Delete", "Open thread"] { three.viewer.screen.press(title) }
  three.viewer.remove(index: 2)
  three.viewer.screen.press("Add to chat")
  check(three.actions, ["addToChat 2", "delete 2", "openThread 2", "addToChat 1"], "each action names its picture")

  var timeline = CoCodeImageViewerActionLabels()
  timeline.addToChat = "Add to chat"
  let two = ViewerProbe(pictures: 1, at: 0, actions: timeline)
  await two.viewer.settle()
  check(two.viewer.screen.toolbarTitles, ["Add to chat"], "an action with no label is not offered")
  check(two.viewer.screen.menuTitles, ["Save to Photos"], "the menu keeps Save to Photos")
  for viewer in [plain, all, three, two] { await viewer.close() }
}

let svg = Data("<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>".utf8)

@MainActor
func drawsOnlyOnAPictureThatQuickLookCanMark() async {
  let pictures = [
    pictureFile("moving.gif", type: .gif, frames: 2), pictureFile("still.png", type: .png), file("a.svg", holding: svg),
  ]
  let probe = ViewerProbe(urls: pictures, at: 0, actions: allActions)
  probe.viewer.screen.animateIn()
  for (page, expected) in [(0, false), (1, true), (2, false)] {
    probe.viewer.turn(to: page)
    await probe.viewer.settle()
    check(probe.viewer.screen.toolbarTitles.contains("Draw"), expected, "the pencil of \(pictures[page].pathExtension)")
  }

  probe.viewer.turn(to: 1)
  probe.viewer.screen.press("Draw")
  probe.viewer.saveDrawing(pictureFile("drawn.png", type: .png))
  await probe.viewer.delivered()
  check(probe.actions, ["markedUp Picture 1.png 1"], "a marked copy names the picture that a person drew on")
  await probe.close()
}

func marksUpOnlyProvenTypes() {
  guard let stillWebP = Data(base64Encoded: "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
  else { fatalError("The WebP is damaged") }
  let cases: KeyValuePairs = [
    "a PNG": (pictureFile("a.png", type: .png), true),
    "a JPEG": (pictureFile("a.jpg", type: .jpeg), true),
    "a HEIC": (pictureFile("a.heic", type: .heic), true),
    "a still GIF": (pictureFile("a.gif", type: .gif), true),
    "a still WebP": (file("a.webp", holding: stillWebP), true),
    "an animated GIF": (pictureFile("a.gif", type: .gif, frames: 2), false),
    "an animated GIF with the name of a PNG": (pictureFile("a.png", type: .gif, frames: 2), false),
    "an animated PNG": (pictureFile("a.png", type: .png, frames: 2), false),
    "a TIFF, which the probe did not prove": (pictureFile("a.tiff", type: .tiff), false),
    "an SVG": (file("a.svg", holding: svg), false),
    "an SVG with the name of a PNG": (file("a.png", holding: svg), false),
    "a file that is gone": (URL(fileURLWithPath: "/nowhere/a.png"), false),
  ]
  for (name, (file, expected)) in cases {
    check(CoCodeNativeImageMarkup.supports(file), expected, name)
  }
}

final class PresentedScreen: UINavigationController {
  let presenter = Presenter()
  override var presentingViewController: UIViewController? { presenter }

  final class Presenter: UIViewController {
    var closes = 0
    override func dismiss(animated flag: Bool, completion: (() -> Void)? = nil) { closes += 1 }
  }
}

final class MarkupProbe {
  let quickLook = QLPreviewController()
  let original = pictureFile("a.png", type: .png)
  var copies: [CoCodeMarkedImage] = []
  var closes: Int { screen.presenter.closes }
  private lazy var screen = PresentedScreen(rootViewController: quickLook)
  private(set) lazy var markup = CoCodeNativeImageMarkup(file: original, title: "Sign in.png") { [weak self] copy in
    self?.copies.append(copy)
  }

  init() { screen.loadViewIfNeeded() }

  deinit { copies.map(\.file).forEach(CoCodeMarkedImage.remove) }

  func save(_ file: URL) {
    markup.previewController(quickLook, didSaveEditedCopyOf: FilePreviewItem(), at: file)
  }

  var copyBytes: [Data?] { copies.map { bytes(of: $0.file) } }
}

func temporaryFiles(_ prefix: String) -> Set<String> {
  let names = (try? FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path)) ?? []
  return Set(names.filter { $0.hasPrefix(prefix) })
}

func bytes(of file: URL) -> Data? { FileManager.default.contents(atPath: file.path) }

@MainActor
func givesTheCopyOfTheFirstSaveOnce() async {
  let twice = MarkupProbe()
  let originalBytes = bytes(of: twice.original)
  check(twice.markup.previewController(twice.quickLook, editingModeFor: FilePreviewItem()), .createCopy,
        "Quick Look edits a copy")
  let first = pictureFile("first.png", type: .jpeg, color: .green)
  let firstBytes = bytes(of: first)
  twice.save(first)
  check(twice.closes, 1, "the first save closes Quick Look, because a later drawing would be missing in its file")
  check(twice.copies.count, 0, "no copy leaves before Quick Look closes")
  let second = pictureFile("second.png", type: .png, color: .blue)
  twice.save(second)
  check(twice.closes, 1, "a second save does not close the screen below Quick Look")
  twice.markup.didClose()
  await twice.markup.delivery?.value
  check(twice.copyBytes, [firstBytes], "two saves give the first copy, once")
  check(twice.copies.map(\.name), ["Sign in.jpeg"], "the name follows the type of the bytes")
  check(twice.copies.map(\.mimeType), ["image/jpeg"], "the type comes from the bytes and not from the name")
  check(twice.copies.map(\.sizeBytes), [firstBytes?.count], "the size is the size of the copy")
  check(bytes(of: twice.original), originalBytes, "the original keeps its bytes")
  check([first, second].map(bytes(of:)), [nil, nil], "Quick Look's own files do not stay")

  let untouched = MarkupProbe()
  untouched.markup.didClose()
  check(untouched.markup.delivery == nil, true, "no drawing gives no copy")

  let late = MarkupProbe()
  let lateFile = pictureFile("late.png", type: .png, color: .green)
  let lateBytes = bytes(of: lateFile)
  late.markup.didClose()
  late.save(lateFile)
  let again = pictureFile("again.png", type: .png, color: .green)
  late.save(again)
  await late.markup.delivery?.value
  check(late.copyBytes, [lateBytes], "a save that comes after the close still gives one copy")
  check(bytes(of: again), nil, "a save after the copy left does not stay")

  for closesFirst in [true, false] {
    let unfinished = MarkupProbe()
    let written = file("written.png", holding: Data())
    if closesFirst { unfinished.markup.didClose() }
    unfinished.save(written)
    check(unfinished.copies, [], "a file that Quick Look still writes gives no copy")
    check(unfinished.closes, 0, "a file that Quick Look still writes does not close it")
    guard FileManager.default.createFile(atPath: written.path, contents: firstBytes) else { fatalError("No disk") }
    unfinished.save(written)
    unfinished.markup.didClose()
    await unfinished.markup.delivery?.value
    check(unfinished.copyBytes, [firstBytes], "the written file gives one copy")
  }

  for closesFirst in [true, false] {
    let cancelled = MarkupProbe()
    let copiesBefore = temporaryFiles("cocode-marked-")
    let lost = pictureFile("lost.png", type: .png)
    let lostLate = pictureFile("late.png", type: .png)
    cancelled.save(lost)
    if closesFirst { cancelled.markup.didClose() }
    cancelled.markup.cancel()
    cancelled.markup.didClose()
    cancelled.save(lostLate)
    await cancelled.markup.delivery?.value
    check(cancelled.copies, [], "a viewer that JavaScript closed gives no copy")
    check([lost, lostLate].map(bytes(of:)), [nil, nil], "a viewer that JavaScript closed keeps no save")
    check(temporaryFiles("cocode-marked-").subtracting(copiesBefore), [], "a viewer that JavaScript closed keeps no copy")
  }
}

func pictureWithEditingModel(_ name: String, type: UTType) -> URL {
  let plain = pictureFile(name, type: type)
  let marked = plain.deletingLastPathComponent().appendingPathComponent("marked-\(name)")
  let model = String((0..<20_000).map { _ in "abcdefghijklmnopqrstuvwxyz".randomElement() ?? "a" }) as CFString
  let metadata = CGImageMetadataCreateMutable()
  guard let source = CGImageSourceCreateWithURL(plain as CFURL, nil),
    let bitmap = CGImageSourceCreateImageAtIndex(source, 0, nil),
    CGImageMetadataRegisterNamespaceForPrefix(
      metadata, "http://ns.apple.com/PaperKit/1.0/" as CFString, "apple_ppk" as CFString, nil),
    CGImageMetadataSetValueWithPath(metadata, nil, "apple_ppk:enc_model" as CFString, model),
    let destination = CGImageDestinationCreateWithURL(marked as CFURL, type.identifier as CFString, 1, nil)
  else { fatalError("Could not mark \(name)") }
  CGImageDestinationAddImageAndMetadata(destination, bitmap, metadata, nil)
  guard CGImageDestinationFinalize(destination) else { fatalError("Could not write \(name)") }
  return marked
}

func pixels(of file: URL) -> Data? {
  CGImageSourceCreateWithURL(file as CFURL, nil)
    .flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) }?.dataProvider?.data as Data?
}

func holdsEditingModel(_ file: URL) -> Bool? { bytes(of: file)?.range(of: Data("enc_model".utf8)) != nil }

@MainActor
func leavesTheEditingModelOut() async {
  for type in [UTType.png, .jpeg, .heic] {
    let probe = MarkupProbe()
    let saved = pictureWithEditingModel("a.\(type.preferredFilenameExtension ?? "")", type: type)
    let savedPixels = pixels(of: saved)
    check(holdsEditingModel(saved), true, "the saved \(type) holds an editing model")
    probe.save(saved)
    probe.markup.didClose()
    await probe.markup.delivery?.value
    guard let copy = probe.copies.first else { check(probe.copies.count, 1, "a \(type) gives one copy"); return }
    check(holdsEditingModel(copy.file), false, "the copy of a \(type) holds no editing model")
    check(pixels(of: copy.file), savedPixels, "the copy of a \(type) has the same pixels")
    check(copy.sizeBytes, bytes(of: copy.file)?.count, "the size of a \(type) is the size of the copy")
  }
}

@MainActor
func deliversADrawingBeforeTheViewerFinishes() async {
  let probe = ViewerProbe(pictures: 3, at: 1, actions: allActions)
  await probe.viewer.settle()
  probe.viewer.screen.press("Draw")
  probe.viewer.saveDrawing(pictureWithEditingModel("drawn.png", type: .png))
  probe.viewer.screen.onDismissed()
  check(probe.actions, [], "the copy is still on its way when the viewer closes")
  check(probe.closed, false, "the viewer waits for the copy")
  await probe.finished()
  check(probe.actions.count, 1, "the viewer gives the copy before it finishes")
  check(probe.closed, true, "the viewer finishes after the copy")
}

@MainActor
func runTests() async {
  URLProtocol.registerClass(OriginalServer.self)
  try? FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
  let viewerFiles = { temporaryFiles("cocode-preview-").union(temporaryFiles("cocode-marked-")) }
  let before = viewerFiles()
  marksUpOnlyProvenTypes()
  await givesTheCopyOfTheFirstSaveOnce()
  await leavesTheEditingModelOut()
  await opensOnlyNearOriginals()
  await asksOnlyForNearLinks()
  await leavesNoPartOfACancelledDownload()
  await loadsWithANewLinkAfterTheOldOneExpired()
  await keepsItsPlaceAfterDelete()
  await showsTheGivenSubtitleOfEachPicture()
  await offersOnlyTheGivenActions()
  await drawsOnlyOnAPictureThatQuickLookCanMark()
  await deliversADrawingBeforeTheViewerFinishes()
  check(viewerFiles().subtracting(before), [], "closed viewers leave no file")
  try? FileManager.default.removeItem(at: scratch)
}

Task { @MainActor in
  await runTests()
  print("native image viewer: all checks passed")
  exit(0)
}
RunLoop.main.run()
