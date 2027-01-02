import Foundation
import Network

/// A SOCKS5 listener on 127.0.0.1 that carries each loopback CONNECT over one WebSocket to the
/// environment's /api/preview/tunnel. It never connects anywhere on this device, so a tunnel
/// that fails is a connection error, never one of this device's own servers.
final class CoCodeSocksListener {
  typealias AccessRequest = (@escaping (String?) -> Void) -> Void

  private let queue = DispatchQueue(label: "com.cocode.preview-tunnel")
  private let requestAccess: AccessRequest
  private var listener: NWListener?
  private var afterCancellation: (() -> Void)?
  private var connections: [ObjectIdentifier: CoCodeSocksConnection] = [:]
  private var failure: CoCodeTunnelFailure?

  /// Why the latest tunnel failed, or nil once one opened. The page's error alone can't tell.
  var lastFailure: CoCodeTunnelFailure? { queue.sync { failure } }

  init(requestAccess: @escaping AccessRequest) {
    self.requestAccess = requestAccess
  }

  var isListening: Bool { listener?.state == .ready }

  /// `port` asks for a specific port, so a restarted listener keeps the address WebKit was given.
  /// `onFailed` runs when iOS tears the socket down, as it can while the app is in the background.
  func start(
    port: UInt16? = nil,
    onReady: @escaping (UInt16) -> Void,
    onFailed: @escaping () -> Void = {}
  ) {
    // Rebind only the listening socket. Existing previews keep their accepted connections.
    // The old listener owns its port until cancellation completes.
    if let listener, listener.state == .ready {
      afterCancellation = { [weak self] in
        self?.start(port: port, onReady: onReady, onFailed: onFailed)
      }
      listener.cancel()
      return
    }
    listener?.cancel()
    listener = nil
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = .hostPort(
      host: "127.0.0.1", port: port.flatMap(NWEndpoint.Port.init(rawValue:)) ?? .any
    )
    guard let listener = try? NWListener(using: parameters) else { return onFailed() }
    self.listener = listener
    listener.stateUpdateHandler = { [weak self, weak listener] state in
      DispatchQueue.main.async {
        guard let self, let listener, self.listener === listener else { return }
        if let restart = self.afterCancellation {
          guard case .cancelled = state else { return }
          self.afterCancellation = nil
          self.listener = nil
          return restart()
        }
        switch state {
        case .ready: if let port = listener.port?.rawValue { onReady(port) }
        case .failed: onFailed()
        default: break
        }
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      CoCodeTunnelDiagnostics.shared.note { $0.accepted += 1 }
      guard let self else { return connection.cancel() }
      let socks = CoCodeSocksConnection(
        connection: connection,
        queue: queue,
        requestAccess: requestAccess,
        onOutcome: { [weak self] failure in self?.failure = failure },
        onClose: { [weak self] socks in
          self?.connections.removeValue(forKey: ObjectIdentifier(socks))
        }
      )
      connections[ObjectIdentifier(socks)] = socks
      socks.start()
    }
    listener.start(queue: queue)
  }
}

enum CoCodeTunnelFailure: String {
  case environment
  case port
  case outdated
}

extension CoCodeTunnelFailure {
  /// The environment marks a dead or blocked port. A server from before the tunnel answers the
  /// route like any other page; anything else, such as a proxy's 502, means it is out of reach.
  static func classify(status: Int?, portRefused: Bool) -> CoCodeTunnelFailure {
    if portRefused { return .port }
    guard let status else { return .environment }
    return (200..<300).contains(status) || status == 404 ? .outdated : .environment
  }
}

private let replySucceeded: UInt8 = 0
private let replyFailure: UInt8 = 1
private let replyNotAllowed: UInt8 = 2
private let replyCommandNotSupported: UInt8 = 7
private let replyAddressNotSupported: UInt8 = 8

private func socksReply(_ code: UInt8) -> Data { Data([5, code, 0, 1, 0, 0, 0, 0, 0, 0]) }

private enum SocksRequest {
  case connect(port: UInt16, consumed: Int)
  case refuse(UInt8)
}

/// Nil until the whole request has arrived.
private func parseConnect(_ data: [UInt8]) -> SocksRequest? {
  guard data.count >= 5 else { return nil }
  let hostLength: Int
  switch data[3] {
  case 1: hostLength = 4
  case 4: hostLength = 16
  case 3: hostLength = 1 + Int(data[4])
  default: return .refuse(replyAddressNotSupported)
  }
  let end = 4 + hostLength + 2
  guard data.count >= end else { return nil }
  guard data[0] == 5, data[1] == 1 else { return .refuse(replyCommandNotSupported) }
  let host = Array(data[4..<(4 + hostLength)])
  let loopback: Bool
  switch data[3] {
  case 1: loopback = host[0] == 127
  case 4: loopback = IPv6Address(Data(host))?.isLoopback ?? false
  // The webview names the host as typed, so IP literals can also arrive as domain names.
  default: loopback = CoCodeLoopback.isLoopbackHost(String(decoding: host.dropFirst(), as: UTF8.self))
  }
  guard loopback else { return .refuse(replyNotAllowed) }
  let port = UInt16(data[end - 2]) << 8 | UInt16(data[end - 1])
  return .connect(port: port, consumed: end)
}

private final class CoCodeSocksConnection {
  private let connection: NWConnection
  private let queue: DispatchQueue
  private let requestAccess: CoCodeSocksListener.AccessRequest
  private let onOutcome: (CoCodeTunnelFailure?) -> Void
  private let onClose: (CoCodeSocksConnection) -> Void
  private var received: [UInt8] = []
  private var greeted = false
  private var tunnel: URLSessionWebSocketTask?
  private var closed = false
  private var rewriter = CoCodeHttpHostRewriter(standInHost: CoCodeLoopback.standInHost)

  init(
    connection: NWConnection,
    queue: DispatchQueue,
    requestAccess: @escaping CoCodeSocksListener.AccessRequest,
    onOutcome: @escaping (CoCodeTunnelFailure?) -> Void,
    onClose: @escaping (CoCodeSocksConnection) -> Void
  ) {
    self.connection = connection
    self.queue = queue
    self.requestAccess = requestAccess
    self.onOutcome = onOutcome
    self.onClose = onClose
  }

  func start() {
    connection.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .cancelled: self?.close()
      default: break
      }
    }
    connection.start(queue: queue)
    readHandshake()
  }

  func close() {
    guard !closed else { return }
    closed = true
    tunnel?.cancel(with: .normalClosure, reason: nil)
    connection.cancel()
    onClose(self)
  }

  /// Sends the final bytes, then closes once they are written.
  private func finish(_ data: Data?) {
    connection.send(
      content: data, contentContext: .finalMessage, isComplete: true,
      completion: .contentProcessed { [weak self] _ in self?.queue.async { self?.close() } }
    )
  }

  private func readHandshake() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) {
      [weak self] data, _, isComplete, error in
      guard let self, !closed else { return }
      if let data { received.append(contentsOf: data) }
      if !greeted {
        guard received.count >= 2, received.count >= 2 + Int(received[1]) else {
          return isComplete || error != nil ? close() : readHandshake()
        }
        let methods = received[2..<(2 + Int(received[1]))]
        guard received[0] == 5, methods.contains(0) else { return finish(Data([5, 0xff])) }
        connection.send(content: Data([5, 0]), completion: .idempotent)
        received.removeFirst(2 + Int(received[1]))
        greeted = true
      }
      switch parseConnect(received) {
      case nil:
        if isComplete || error != nil { close() } else { readHandshake() }
      case .refuse(let code):
        CoCodeTunnelDiagnostics.shared.note { $0.refused = "\(code)" }
        finish(socksReply(code))
      case .connect(let port, let consumed):
        received.removeFirst(consumed)
        CoCodeTunnelDiagnostics.shared.note { $0.asked += 1 }
        requestAccess { [weak self] url in
          CoCodeTunnelDiagnostics.shared.note { url == nil ? ($0.denied += 1) : ($0.granted += 1) }
          self?.queue.async { self?.openTunnel(base: url, port: port) }
        }
      }
    }
  }

  private func openTunnel(base: String?, port: UInt16) {
    guard !closed else { return }
    guard let base, var components = URLComponents(string: base) else {
      onOutcome(.environment)
      return finish(socksReply(replyFailure))
    }
    components.queryItems = (components.queryItems ?? []) + [
      URLQueryItem(name: "port", value: String(port))
    ]
    guard let url = components.url else { return finish(socksReply(replyFailure)) }
    // The same budget as the access request, so a stalled upgrade refuses the page promptly.
    let tunnel = URLSession.shared.webSocketTask(with: URLRequest(url: url, timeoutInterval: 15))
    tunnel.maximumMessageSize = 16 * 1024 * 1024
    self.tunnel = tunnel
    tunnel.resume()
    // A pong is the first sign the handshake succeeded; until then the page gets no reply.
    tunnel.sendPing { [weak self] error in
      if let error { CoCodeTunnelDiagnostics.shared.note { $0.tunnelError = error.localizedDescription } }
      self?.queue.async {
        guard let self, !self.closed else { return }
        if error != nil {
          let response = tunnel.response as? HTTPURLResponse
          self.onOutcome(
            CoCodeTunnelFailure.classify(
              status: response?.statusCode,
              portRefused: response?.value(forHTTPHeaderField: "x-cocode-tunnel-port-refused") != nil
            ))
          return self.finish(socksReply(replyFailure))
        }
        self.onOutcome(nil)
        self.connection.send(content: socksReply(replySucceeded), completion: .idempotent)
        let early = self.rewriter.toServer(Data(self.received))
        self.received = []
        if !early.isEmpty { tunnel.send(.data(early)) { _ in } }
        self.pumpToTunnel(tunnel)
        self.pumpFromTunnel(tunnel)
      }
    }
  }

  // Each direction asks for the next chunk only after the previous one is written, so a slow
  // side slows the other instead of piling up in memory.
  private func pumpToTunnel(_ tunnel: URLSessionWebSocketTask) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
      [weak self] data, _, isComplete, error in
      guard let self, !closed else { return }
      let data = data.map { self.rewriter.toServer($0) } ?? Data()
      if !data.isEmpty {
        tunnel.send(.data(data)) { [weak self] error in
          self?.queue.async {
            guard let self, !self.closed else { return }
            if error != nil { self.close() } else if isComplete { self.close() } else {
              self.pumpToTunnel(tunnel)
            }
          }
        }
      } else if isComplete || error != nil {
        close()
      } else {
        pumpToTunnel(tunnel)
      }
    }
  }

  private func pumpFromTunnel(_ tunnel: URLSessionWebSocketTask) {
    tunnel.receive { [weak self] result in
      self?.queue.async {
        guard let self, !self.closed else { return }
        switch result {
        case .failure:
          // The environment closed its side; flush what the page has not read yet.
          self.finish(nil)
        case .success(let message):
          let data: Data
          switch message {
          case .data(let bytes): data = bytes
          case .string(let text): data = Data(text.utf8)
          @unknown default: data = Data()
          }
          let page = self.rewriter.toPage(data)
          guard !page.isEmpty else { return self.pumpFromTunnel(tunnel) }
          self.connection.send(
            content: page,
            completion: .contentProcessed { [weak self] error in
              self?.queue.async {
                guard let self, !self.closed else { return }
                if error != nil { self.close() } else { self.pumpFromTunnel(tunnel) }
              }
            }
          )
        }
      }
    }
  }
}

// What the proxy saw, shown with the page error so a report carries it.
final class CoCodeTunnelDiagnostics {
  struct Counts {
    var accepted = 0
    var asked = 0
    var granted = 0
    var denied = 0
    var refused = "-"
    var tunnelError = "-"
  }

  static let shared = CoCodeTunnelDiagnostics()
  private let lock = NSLock()
  private var counts = Counts()

  func note(_ update: (inout Counts) -> Void) { lock.withLock { update(&counts) } }
  var summary: String {
    lock.withLock {
      "accepted \(counts.accepted), asked \(counts.asked), granted \(counts.granted), denied \(counts.denied), refused \(counts.refused), tunnel \(counts.tunnelError)"
    }
  }
}
