import Foundation
import Network
import WebKit

let standIn = CoCodeLoopback.standInHost

enum Leg {
  case fromPage([UInt8])
  case fromServer([UInt8])
}

struct Exchange: Equatable {
  var toServer: [UInt8] = []
  var toPage: [UInt8] = []
}

struct Case {
  let name: String
  let legs: [Leg]
  let expected: Exchange
}

func bytes(_ text: String) -> [UInt8] { Array(text.utf8) }

func run(_ legs: [Leg], pieceSize: Int?) -> Exchange {
  var rewriter = CoCodeHttpHostRewriter(standInHost: standIn)
  var exchange = Exchange()
  for leg in legs {
    switch leg {
    case .fromPage(let input):
      for piece in pieces(input, pieceSize) { exchange.toServer += rewriter.toServer(Data(piece)) }
    case .fromServer(let input):
      for piece in pieces(input, pieceSize) { exchange.toPage += rewriter.toPage(Data(piece)) }
    }
  }
  return exchange
}

func pieces(_ input: [UInt8], _ size: Int?) -> [ArraySlice<UInt8>] {
  guard let size else { return [input[...]] }
  return stride(from: 0, to: input.count, by: size).map { input[$0..<min($0 + size, input.count)] }
}

func shown(_ value: [UInt8]) -> String {
  value.map { byte in
    switch byte {
    case 0x0d: "\\r"
    case 0x0a: "\\n"
    case 0x20..<0x7f: String(UnicodeScalar(byte))
    default: String(format: "\\x%02x", byte)
    }
  }.joined()
}

let gzipBody: [UInt8] =
  [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x13, 0x01, 0x1a, 0x00, 0xe5, 0xff]
  + bytes("see http://localhost:5173/")
  + [0xd2, 0xed, 0x75, 0xf5, 0x1a, 0x00, 0x00, 0x00]

let redirect = "HTTP/1.1 302 Found\r\nLocation: http://localhost:5173/x\r\nContent-Length: 0\r\n\r\n"
let redirectShown =
  "HTTP/1.1 302 Found\r\nLocation: http://\(standIn):5173/x\r\nContent-Length: 0\r\n\r\n"
let get = "GET /a HTTP/1.1\r\nHost: \(standIn):5173\r\n\r\n"
let getSent = "GET /a HTTP/1.1\r\nHost: localhost:5173\r\n\r\n"
let head = "HEAD /a HTTP/1.1\r\nHost: \(standIn):5173\r\n\r\n"
let headSent = "HEAD /a HTTP/1.1\r\nHost: localhost:5173\r\n\r\n"
let chunkData = "Location: http://localhost:1/\r\n"
let chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
  + String(chunkData.utf8.count, radix: 16) + "\r\n" + chunkData + "\r\n0\r\nX-Trailer: localhost\r\n\r\n"
func frame(_ payload: String) -> [UInt8] { [0x81, UInt8(payload.utf8.count)] + bytes(payload) }
let oversizeHead = "GET / HTTP/1.1\r\nX-Big: " + String(repeating: "a", count: CoCodeHttpHostRewriter.headLimit)
  + "\r\nHost: \(standIn)\r\n\r\n"

let cases = [
  Case(
    name: "[control:tunnel-body-untouched] a gzip body passes byte for byte while Host is rewritten",
    legs: [
      .fromPage(bytes(get)),
      .fromServer(bytes("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 49\r\n\r\n") + gzipBody),
    ],
    expected: Exchange(
      toServer: bytes(getSent),
      toPage: bytes("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 49\r\n\r\n") + gzipBody
    )
  ),
  Case(
    name: "a chunked body split inside a chunk ends at its last chunk and trailer",
    legs: [
      .fromPage(bytes(get + get)),
      .fromServer(Array(bytes(chunked).prefix(60))),
      .fromServer(Array(bytes(chunked).dropFirst(60)) + bytes(redirect)),
    ],
    expected: Exchange(toServer: bytes(getSent + getSent), toPage: bytes(chunked + redirectShown))
  ),
  Case(
    name: "a HEAD response has no body even with a Content-Length",
    legs: [.fromPage(bytes(head + get)), .fromServer(bytes("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n" + redirect))],
    expected: Exchange(
      toServer: bytes(headSent + getSent),
      toPage: bytes("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n" + redirectShown)
    )
  ),
  Case(
    name: "a 204 response has no body",
    legs: [.fromPage(bytes(get + get)), .fromServer(bytes("HTTP/1.1 204 No Content\r\n\r\n" + redirect))],
    expected: Exchange(
      toServer: bytes(getSent + getSent),
      toPage: bytes("HTTP/1.1 204 No Content\r\n\r\n" + redirectShown)
    )
  ),
  Case(
    name: "an interim 103 response leaves the request it answers waiting",
    legs: [
      .fromPage(bytes(head + get)),
      .fromServer(bytes("HTTP/1.1 103 Early Hints\r\nLink: </a.css>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n" + redirect)),
    ],
    expected: Exchange(
      toServer: bytes(headSent + getSent),
      toPage: bytes("HTTP/1.1 103 Early Hints\r\nLink: </a.css>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n" + redirectShown)
    )
  ),
  Case(
    name: "[control:tunnel-upgrade-raw] WebSocket frames after a 101 pass untouched both ways",
    legs: [
      .fromPage(bytes("GET /hmr HTTP/1.1\r\nHost: \(standIn):5173\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n") + frame("Host: \(standIn)")),
      .fromServer(bytes("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n") + frame(redirect)),
      .fromPage(frame("Host: \(standIn)")),
    ],
    expected: Exchange(
      toServer: bytes("GET /hmr HTTP/1.1\r\nHost: localhost:5173\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n") + frame("Host: \(standIn)") + frame("Host: \(standIn)"),
      toPage: bytes("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n") + frame(redirect)
    )
  ),
  Case(
    name: "[control:tunnel-header-rewrite] heads name localhost to the server and the stand-in to the page",
    legs: [
      .fromPage(bytes(
        "POST http://\(standIn):5173/form HTTP/1.1\r\nHost: \(standIn):5173\r\nOrigin: http://\(standIn):5173\r\nReferer: http://\(standIn):5173/page?q=1\r\nContent-Length: \(standIn.utf8.count)\r\n\r\n\(standIn)"
      )),
      .fromServer(bytes(
        "HTTP/1.1 303 See Other\r\nLocation: http://127.0.0.1:5173/done\r\nContent-Location: http://[::1]:5173/form\r\nAccess-Control-Allow-Origin: http://localhost:5173\r\nSet-Cookie: sid=1; Domain=localhost; Path=/; HttpOnly\r\nSet-Cookie: other=2; Domain=example.com\r\nContent-Length: 0\r\n\r\n"
      )),
    ],
    expected: Exchange(
      toServer: bytes(
        "POST http://localhost:5173/form HTTP/1.1\r\nHost: localhost:5173\r\nOrigin: http://localhost:5173\r\nReferer: http://localhost:5173/page?q=1\r\nContent-Length: \(standIn.utf8.count)\r\n\r\n\(standIn)"
      ),
      toPage: bytes(
        "HTTP/1.1 303 See Other\r\nLocation: http://\(standIn):5173/done\r\nContent-Location: http://\(standIn):5173/form\r\nAccess-Control-Allow-Origin: http://\(standIn):5173\r\nSet-Cookie: sid=1; Path=/; HttpOnly\r\nSet-Cookie: other=2; Domain=example.com\r\nContent-Length: 0\r\n\r\n"
      )
    )
  ),
  Case(
    name: "a TLS hello passes raw both ways",
    legs: [.fromPage([0x16, 0x03, 0x01] + bytes(get)), .fromServer([0x16, 0x03, 0x03] + bytes(redirect))],
    expected: Exchange(toServer: [0x16, 0x03, 0x01] + bytes(get), toPage: [0x16, 0x03, 0x03] + bytes(redirect))
  ),
  Case(
    name: "[control:tunnel-head-cap] a head over the 64 KiB cap passes unchanged",
    legs: [.fromPage(bytes(oversizeHead)), .fromServer(bytes(redirect))],
    expected: Exchange(toServer: bytes(oversizeHead), toPage: bytes(redirect))
  ),
]

var passes = 0
var failures = 0
func report(_ name: String, _ problems: [String]) {
  if problems.isEmpty {
    passes += 1
    print("ok - \(name)")
  } else {
    failures += 1
    print("not ok - \(name)")
    for problem in problems { print("  \(problem)") }
  }
}

for testCase in cases {
  for (feed, pieceSize) in [("whole", nil), ("[control:tunnel-split-feed] byte by byte", 1)] as [(String, Int?)] {
    let actual = run(testCase.legs, pieceSize: pieceSize)
    report(
      "\(testCase.name) (\(feed))",
      [
        ("to server", actual.toServer, testCase.expected.toServer),
        ("to page", actual.toPage, testCase.expected.toPage),
      ].filter { $0.1 != $0.2 }.map { direction, got, want in
        "\(direction) expected: \(shown(want).prefix(400))\n  \(direction) actual:   \(shown(got).prefix(400))"
      }
    )
  }
}

let shownAsLocalhost = [
  "http://localhost:5173/a?b=1#c": "http://localhost:5173/a?b=1#c",
  "http://127.0.0.1:3000/": "http://localhost:3000/",
  "http://[::1]:3000/x": "http://localhost:3000/x",
  "http://app.localhost:3000/": "http://localhost:3000/",
  "http://localhost.:3000/": "http://localhost:3000/",
  "http://[::ffff:7f00:1]:3000/": "http://localhost:3000/",
]
for (page, shownUrl) in shownAsLocalhost.sorted(by: { $0.key < $1.key }) {
  let loaded = CoCodeLoopback.standIn(URL(string: page) ?? URL(fileURLWithPath: "/"))
  report(
    "\(page) loads under the stand-in once and shows as localhost",
    [
      loaded.host(percentEncoded: false) == standIn ? nil : "loaded at \(loaded)",
      CoCodeLoopback.standIn(loaded) == loaded ? nil : "a second pass moved \(loaded) again",
      CoCodeLoopback.shown(loaded).absoluteString == shownUrl ? nil : "shown as \(CoCodeLoopback.shown(loaded))",
    ].compactMap { $0 }
  )
}
let outside = URL(string: "https://example.com/a") ?? URL(fileURLWithPath: "/")
report(
  "a page outside loopback keeps its host",
  CoCodeLoopback.standIn(outside) == outside ? [] : ["moved to \(CoCodeLoopback.standIn(outside))"]
)

let closedPort = 59321

@MainActor
final class Page: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  let webView: WKWebView
  private(set) var messages: [String] = []
  private var loading: CheckedContinuation<NSError?, Never>?

  init(scripts: [String] = [], rules: WKContentRuleList? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    for source in scripts {
      configuration.userContentController.addUserScript(
        WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
      )
    }
    if let rules { configuration.userContentController.add(rules) }
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    webView.navigationDelegate = self
    configuration.userContentController.add(self, name: CoCodeLoopback.messageHandlerName)
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    let body = message.body as? [String: Any]
    messages.append("\(body?["reason"] ?? "-") \(body?["url"] ?? "-")")
  }

  func load(html: String, at base: String) async -> NSError? {
    await withCheckedContinuation { continuation in
      loading = continuation
      webView.loadHTMLString(html, baseURL: URL(string: base))
    }
  }

  func open(_ url: String) async -> NSError? {
    guard let url = URL(string: url) else { return NSError(domain: "test", code: 0) }
    return await withCheckedContinuation { continuation in
      loading = continuation
      webView.load(URLRequest(url: url))
    }
  }

  func evaluate(_ body: String) async -> String {
    do {
      return "\(try await webView.callAsyncJavaScript(body, contentWorld: .page) ?? "undefined")"
    } catch {
      return "threw \(error)"
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { settle(nil) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    settle(error as NSError)
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
  ) { settle(error as NSError) }

  private func settle(_ error: NSError?) {
    loading?.resume(returning: error)
    loading = nil
  }
}

let securePage = Page()
_ = await securePage.load(html: "<p></p>", at: "http://\(standIn):\(closedPort)/")
let secureContext = await securePage.evaluate(
  "return JSON.stringify([isSecureContext, typeof crypto.randomUUID])")
report(
  "[control:tunnel-stand-in-trustworthy] a page at the stand-in is a secure context with crypto.randomUUID",
  secureContext == #"[true,"function"]"# ? [] : ["\(standIn) gave \(secureContext)"]
)

let recorder = """
  window.recorded = [];
  window.fetch = (input) => {
    recorded.push(["fetch", typeof input === "string" ? input : input.url]);
    return Promise.resolve(new Response(""));
  };
  XMLHttpRequest.prototype.open = function (method, url) { recorded.push(["xhr", String(url)]); };
  window.WebSocket = function (url) { recorded.push(["websocket", String(url)]); };
  window.EventSource = function (url) { recorded.push(["eventsource", String(url)]); };
  """
let routingPage = Page(scripts: [recorder, CoCodeLoopback.pageScript()])
_ = await routingPage.load(html: "<p></p>", at: "http://\(standIn):\(closedPort)/")
let routed = await routingPage.evaluate(
  """
  const port = \(closedPort);
  const iframe = document.createElement("iframe");
  iframe.src = `http://127.0.0.1:${port}/frame`;
  const image = document.createElement("img");
  image.setAttribute("src", `http://[::1]:${port}/a.png`);
  const link = document.createElement("link");
  link.href = `http://localhost:${port}/style.css`;
  fetch(`http://127.0.0.1:${port}/api`);
  await fetch(new Request(`http://[::1]:${port}/api`, { method: "POST", body: "x" }));
  fetch(`http://app.localhost.:${port}/dot`);
  fetch(`http://[::ffff:127.0.0.1]:${port}/mapped`);
  fetch("/relative");
  fetch("https://example.com/x");
  new XMLHttpRequest().open("GET", `http://localhost:${port}/xhr`);
  new WebSocket(`ws://[::1]:${port}/hmr`);
  new EventSource(`http://app.localhost:${port}/events`);
  return JSON.stringify([
    ...recorded,
    ["iframe", iframe.getAttribute("src")],
    ["img", image.getAttribute("src")],
    ["link", link.getAttribute("href")],
  ]);
  """
)
func startEcho() async -> Int? {
  guard let listener = try? NWListener(using: .tcp) else { return nil }
  listener.newConnectionHandler = { connection in
    connection.start(queue: .main)
    echo(connection, received: Data())
  }
  return await withCheckedContinuation { continuation in
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready: continuation.resume(returning: listener.port.map { Int($0.rawValue) })
      case .failed: continuation.resume(returning: nil)
      default: return
      }
      listener.stateUpdateHandler = nil
    }
    listener.start(queue: .main)
  }
}

func echo(_ connection: NWConnection, received: Data) {
  connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, isComplete, _ in
    let received = received + (data ?? Data())
    if let reply = echoReply(to: received) {
      connection.send(content: reply, completion: .contentProcessed { _ in connection.cancel() })
    } else if isComplete || data == nil {
      connection.cancel()
    } else {
      echo(connection, received: received)
    }
  }
}

func echoReply(to request: Data) -> Data? {
  guard let headEnd = request.range(of: Data("\r\n\r\n".utf8)) else { return nil }
  let lines = String(decoding: request[..<headEnd.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
  let field = { (name: String) in
    lines.dropFirst().first { $0.lowercased().hasPrefix(name + ":") }?.dropFirst(name.count + 1)
      .trimmingCharacters(in: .whitespaces)
  }
  let length = field("content-length").flatMap { Int($0) } ?? 0
  let body = request[headEnd.upperBound...]
  guard body.count >= length else { return nil }
  let echoed = [lines.first ?? "", field("host") ?? "", String(decoding: body.prefix(length), as: UTF8.self)]
    .joined(separator: "|")
  return Data("HTTP/1.1 200 OK\r\nContent-Length: \(echoed.utf8.count)\r\nConnection: close\r\n\r\n\(echoed)".utf8)
}

let echoPort = await startEcho() ?? closedPort
let nativePage = Page(scripts: [CoCodeLoopback.pageScript()])
_ = await nativePage.load(html: "<p></p>", at: "http://\(standIn):\(echoPort)/")
let nativeRouted = await nativePage.evaluate(
  """
  const sent = await fetch(new Request("http://127.0.0.1:\(echoPort)/echo", { method: "POST", body: "payload" }));
  return await sent.text();
  """
)
let expectedNative = "POST /echo HTTP/1.1|\(standIn):\(echoPort)|payload"

let routedOrigin = "http://\(standIn):\(closedPort)"
let expectedRoutes = [
  ["fetch", "\(routedOrigin)/api"], ["fetch", "\(routedOrigin)/api"],
  ["fetch", "\(routedOrigin)/dot"], ["fetch", "\(routedOrigin)/mapped"], ["fetch", "/relative"],
  ["fetch", "https://example.com/x"], ["xhr", "\(routedOrigin)/xhr"],
  ["websocket", "ws://\(standIn):\(closedPort)/hmr"], ["eventsource", "\(routedOrigin)/events"],
  ["iframe", "\(routedOrigin)/frame"], ["img", "\(routedOrigin)/a.png"], ["link", "\(routedOrigin)/style.css"],
]
let expectedRouted = String(decoding: (try? JSONEncoder().encode(expectedRoutes)) ?? Data(), as: UTF8.self)
  .replacingOccurrences(of: "\\/", with: "/")
report(
  "[control:tunnel-loopback-routed] fetch, XHR, WebSocket, EventSource and element URLs to loopback go to the stand-in",
  (routed == expectedRouted ? [] : ["expected \(expectedRouted)", "actual   \(routed)"])
    + (nativeRouted == expectedNative ? [] : ["a Request with a body sent \(nativeRouted), not \(expectedNative)"])
)

let rules: WKContentRuleList? = await withCheckedContinuation { continuation in
  WKContentRuleListStore.default().compileContentRuleList(
    forIdentifier: "cocode-loopback-test", encodedContentRuleList: CoCodeLoopback.blockingRules
  ) { list, error in
    if let error { print("  rule list: \(error)") }
    continuation.resume(returning: list)
  }
}
let blockingPage = Page(rules: rules)
var blockProblems: [String] = []
for (url, blocked) in [
  ("http://127.0.0.1:\(closedPort)/", true), ("http://[::1]:\(closedPort)/", true),
  ("http://localhost:\(closedPort)/", true), ("http://app.localhost:\(closedPort)/", true),
  ("http://localhost.:\(closedPort)/", true), ("http://app.localhost.:\(closedPort)/", true),
  ("http://[::ffff:127.0.0.1]:\(closedPort)/", true), ("http://user@127.0.0.1:\(closedPort)/", true),
  ("http://\(standIn):\(closedPort)/", false), ("http://user@\(standIn):\(closedPort)/", false),
] {
  let error = await blockingPage.open(url)
  let wasBlocked = error?.domain == "WebKitErrorDomain" && error?.code == 104
  if wasBlocked != blocked {
    blockProblems.append("\(url) \(blocked ? "loaded" : "was blocked"): \(error?.localizedDescription ?? "finished")")
  }
}
report(
  "[control:tunnel-loopback-blocked] a direct loopback load is blocked and the stand-in is not",
  blockProblems
)

let reportingPage = Page(scripts: [CoCodeLoopback.pageScript()], rules: rules)
_ = await reportingPage.load(
  html: #"<img src="http://127.0.0.1:\#(closedPort)/a.png"><img src="/b.png">"#,
  at: "http://\(standIn):\(closedPort)/")
_ = await reportingPage.evaluate("return typeof crypto.subtle")
let untrustedPage = Page(scripts: [CoCodeLoopback.pageScript(standIn: "untrusted.test")])
_ = await untrustedPage.load(html: "<p></p>", at: "http://untrusted.test:\(closedPort)/")
_ = await untrustedPage.evaluate("return [typeof crypto.subtle, typeof navigator.clipboard].join()")
let reported = reportingPage.messages + untrustedPage.messages
let expectedReports = [
  "loopback http://127.0.0.1:\(closedPort)/a.png", "insecure http://untrusted.test:\(closedPort)/",
]
report(
  "[control:tunnel-unroutable-reported] a static loopback load and secure-context use on an untrusted stand-in reach the app",
  reported == expectedReports ? [] : ["expected \(expectedReports)", "actual   \(reported)"]
)

print("\(passes) passed, \(failures) failed")
exit(failures == 0 ? 0 : 1)
