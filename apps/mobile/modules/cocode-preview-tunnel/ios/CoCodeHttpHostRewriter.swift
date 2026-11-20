import Foundation

struct CoCodeHttpHostRewriter {
  static let headLimit = 64 * 1024

  private let standInHost: String
  private var requests = Direction(isRequest: true)
  private var responses = Direction(isRequest: false)
  private var pendingMethods: [String] = []

  init(standInHost: String) {
    self.standInHost = standInHost.lowercased()
  }

  mutating func toServer(_ data: Data) -> Data {
    if case .raw = requests.stage { return data }
    let input = [UInt8](data)
    var output: [UInt8] = []
    output.reserveCapacity(input.count)
    var index = 0
    while index < input.count {
      guard let head = requests.passUntilHead(input, from: &index, into: &output) else { continue }
      requests.stage = afterRequest(head, into: &output)
    }
    return Data(output)
  }

  mutating func toPage(_ data: Data) -> Data {
    if case .raw = responses.stage { return data }
    let input = [UInt8](data)
    var output: [UInt8] = []
    output.reserveCapacity(input.count)
    var index = 0
    while index < input.count {
      if case .raw = requests.stage, case .head = responses.stage, pendingMethods.isEmpty {
        responses.becomeRaw(into: &output)
      }
      guard let head = responses.passUntilHead(input, from: &index, into: &output) else { continue }
      responses.stage = afterResponse(head, into: &output)
    }
    return Data(output)
  }

  static func isLoopbackHost(_ host: String) -> Bool {
    let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host == "localhost" || host.hasSuffix(".localhost") { return true }
    var v4 = in_addr()
    if inet_pton(AF_INET, host, &v4) == 1 { return UInt32(bigEndian: v4.s_addr) >> 24 == 127 }
    var v6 = in6_addr()
    guard inet_pton(AF_INET6, host, &v6) == 1 else { return false }
    return withUnsafeBytes(of: v6) { $0.dropLast().allSatisfy { $0 == 0 } && $0.last == 1 }
  }

  private mutating func afterRequest(_ bytes: [UInt8], into output: inout [UInt8]) -> Stage {
    var head = Head(bytes)
    let words = head.startWords
    guard words.count == 3, let method = words.first, words[2].hasPrefix("HTTP/1."),
      let framing = head.bodyStageUnlessContradictory(isResponse: false)
    else {
      output += bytes
      return .raw
    }
    let standInHost = standInHost
    let isStandIn = { (host: String) in host.lowercased() == standInHost }
    if let target = Self.replacingHost(inURL: words[1], where: isStandIn, with: "localhost") {
      head.setStartLine("\(method) \(target) \(words[2])")
    }
    head.rewrite(["host"]) { Self.replacingHost(inAuthority: $0, where: isStandIn, with: "localhost") }
    head.rewrite(["origin", "referer"]) {
      Self.replacingHost(inURL: $0, where: isStandIn, with: "localhost")
    }
    output += head.bytes
    if case .raw = responses.stage {} else { pendingMethods.append(method) }
    return head.values("upgrade").isEmpty ? framing : .raw
  }

  private mutating func afterResponse(_ bytes: [UInt8], into output: inout [UInt8]) -> Stage {
    var head = Head(bytes)
    let words = head.startWords
    guard words.count >= 2, words[0].hasPrefix("HTTP/1."), words[1].utf8.count == 3,
      let status = Int(words[1])
    else {
      output += bytes
      return .raw
    }
    let standInHost = standInHost
    head.rewrite(["location", "content-location", "access-control-allow-origin"]) {
      Self.replacingHost(inURL: $0, where: Self.isLoopbackHost, with: standInHost)
    }
    head.rewrite(["set-cookie"], Self.withoutLoopbackDomain)
    if (100..<200).contains(status) && status != 101 {
      output += head.bytes
      return .head
    }
    let method = pendingMethods.isEmpty ? "GET" : pendingMethods.removeFirst()
    if status == 101 || (method == "CONNECT" && (200..<300).contains(status)) {
      output += head.bytes
      return .raw
    }
    if method == "HEAD" || status == 204 || status == 304 {
      output += head.bytes
      return .head
    }
    guard let framing = head.bodyStageUnlessContradictory(isResponse: true) else {
      output += bytes
      return .raw
    }
    output += head.bytes
    return framing
  }

  private static func replacingHost(
    inURL value: String, where matches: (String) -> Bool, with host: String
  ) -> String? {
    guard let separator = value.range(of: "://"),
      value[..<separator.lowerBound].allSatisfy(\.isLetter), separator.lowerBound > value.startIndex
    else { return nil }
    let rest = value[separator.upperBound...]
    let authorityEnd = rest.firstIndex { "/?#".contains($0) } ?? rest.endIndex
    guard
      let authority = replacingHost(
        inAuthority: String(rest[..<authorityEnd]), where: matches, with: host)
    else { return nil }
    return value[..<separator.upperBound] + authority + rest[authorityEnd...]
  }

  private static func replacingHost(
    inAuthority authority: String, where matches: (String) -> Bool, with host: String
  ) -> String? {
    guard !authority.contains("@") else { return nil }
    let hostEnd: String.Index
    if authority.hasPrefix("[") {
      guard let close = authority.firstIndex(of: "]") else { return nil }
      hostEnd = authority.index(after: close)
    } else {
      hostEnd = authority.firstIndex(of: ":") ?? authority.endIndex
    }
    guard matches(String(authority[..<hostEnd])) else { return nil }
    return host + authority[hostEnd...]
  }

  private static func withoutLoopbackDomain(_ cookie: String) -> String? {
    let attributes = cookie.split(separator: ";", omittingEmptySubsequences: false)
    let kept = attributes.enumerated().filter { offset, attribute in
      let pair = attribute.split(separator: "=", maxSplits: 1)
      guard offset > 0, pair.count == 2,
        pair[0].trimmingCharacters(in: .whitespaces).lowercased() == "domain"
      else { return true }
      let domain = pair[1].trimmingCharacters(in: .whitespaces)
      return !isLoopbackHost(domain.hasPrefix(".") ? String(domain.dropFirst()) : domain)
    }
    guard kept.count < attributes.count else { return nil }
    return kept.map { String($0.element) }.joined(separator: ";")
  }
}

private enum Stage {
  case head
  case length(Int)
  case chunkSize(value: Int, digits: Int, inExtension: Bool)
  case chunkData(Int)
  case chunkEnd
  case trailer(lineLength: Int)
  case raw
}

private let cr = UInt8(ascii: "\r")
private let lf = UInt8(ascii: "\n")
private let space = UInt8(ascii: " ")
private let responsePrefix = Array("HTTP/1.".utf8)

private struct Direction {
  let isRequest: Bool
  var stage = Stage.head
  private var head: [UInt8] = []

  init(isRequest: Bool) {
    self.isRequest = isRequest
  }

  mutating func becomeRaw(into output: inout [UInt8]) {
    output += head
    head = []
    stage = .raw
  }

  mutating func passUntilHead(_ input: [UInt8], from index: inout Int, into output: inout [UInt8])
    -> [UInt8]?
  {
    switch stage {
    case .raw:
      output += input[index...]
      index = input.count
    case .head:
      while index < input.count {
        head.append(input[index])
        index += 1
        if head.count > CoCodeHttpHostRewriter.headLimit || !startIsPlausible {
          becomeRaw(into: &output)
          return nil
        }
        if endsHead {
          let complete = head
          head = []
          return complete
        }
      }
    case .length(let remaining):
      let count = min(remaining, input.count - index)
      output += input[index..<(index + count)]
      index += count
      stage = count == remaining ? .head : .length(remaining - count)
    case .chunkData(let remaining):
      let count = min(remaining, input.count - index)
      output += input[index..<(index + count)]
      index += count
      stage = count == remaining ? .chunkEnd : .chunkData(remaining - count)
    case .chunkSize(let value, let digits, let inExtension):
      let byte = take(input, &index, &output)
      stage = Self.afterSizeByte(byte, value: value, digits: digits, inExtension: inExtension)
    case .chunkEnd:
      let byte = take(input, &index, &output)
      stage =
        byte == cr ? .chunkEnd : byte == lf ? .chunkSize(value: 0, digits: 0, inExtension: false) : .raw
    case .trailer(let lineLength):
      let byte = take(input, &index, &output)
      stage =
        byte == cr
        ? .trailer(lineLength: lineLength)
        : byte == lf
          ? (lineLength == 0 ? .head : .trailer(lineLength: 0)) : .trailer(lineLength: lineLength + 1)
    }
    return nil
  }

  private func take(_ input: [UInt8], _ index: inout Int, _ output: inout [UInt8]) -> UInt8 {
    let byte = input[index]
    output.append(byte)
    index += 1
    return byte
  }

  private static func afterSizeByte(_ byte: UInt8, value: Int, digits: Int, inExtension: Bool)
    -> Stage
  {
    if byte == lf {
      return digits == 0 ? .raw : value == 0 ? .trailer(lineLength: 0) : .chunkData(value)
    }
    if byte == cr || inExtension {
      return .chunkSize(value: value, digits: digits, inExtension: inExtension)
    }
    if let digit = Int(String(UnicodeScalar(byte)), radix: 16) {
      return digits < 15 ? .chunkSize(value: value * 16 + digit, digits: digits + 1, inExtension: false) : .raw
    }
    let endsDigits = byte == UInt8(ascii: ";") || byte == space || byte == UInt8(ascii: "\t")
    return endsDigits && digits > 0 ? .chunkSize(value: value, digits: digits, inExtension: true) : .raw
  }

  private var startIsPlausible: Bool {
    let position = head.count - 1
    let byte = head[position]
    guard isRequest else {
      return position >= responsePrefix.count || responsePrefix[position] == byte
    }
    guard position < 16, !head[..<position].contains(space) else { return true }
    let isMethodByte = (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte) || byte == UInt8(ascii: "-")
    return isMethodByte || (position > 0 && byte == space)
  }

  private var endsHead: Bool {
    let count = head.count
    guard count >= 2, head[count - 1] == lf else { return false }
    return head[count - 2] == lf || (count >= 3 && head[count - 2] == cr && head[count - 3] == lf)
  }
}

private struct Head {
  private struct Line {
    var content: [UInt8]
    let terminator: [UInt8]
  }

  private var lines: [Line] = []

  init(_ bytes: [UInt8]) {
    var start = 0
    for (index, byte) in bytes.enumerated() where byte == lf {
      let end = index > start && bytes[index - 1] == cr ? index - 1 : index
      lines.append(Line(content: Array(bytes[start..<end]), terminator: Array(bytes[end...index])))
      start = index + 1
    }
  }

  var bytes: [UInt8] { lines.flatMap { $0.content + $0.terminator } }

  var startWords: [String] {
    guard let first = lines.first, let text = String(bytes: first.content, encoding: .utf8) else {
      return []
    }
    return text.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
  }

  mutating func setStartLine(_ text: String) {
    guard !lines.isEmpty else { return }
    lines[0].content = Array(text.utf8)
  }

  func values(_ name: String) -> [String] {
    lines.dropFirst().compactMap { line in
      Self.field(line.content).flatMap { $0.name == name ? $0.value : nil }
    }
  }

  mutating func rewrite(_ names: Set<String>, _ replacementOrNil: (String) -> String?) {
    for index in lines.indices.dropFirst() {
      guard let field = Self.field(lines[index].content), names.contains(field.name),
        let value = replacementOrNil(field.value), let colon = lines[index].content.firstIndex(of: UInt8(ascii: ":"))
      else { continue }
      lines[index].content = Array(lines[index].content[..<colon]) + Array(": \(value)".utf8)
    }
  }

  func bodyStageUnlessContradictory(isResponse: Bool) -> Stage? {
    let codings = values("transfer-encoding").flatMap { $0.split(separator: ",") }
      .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
    if let last = codings.last {
      return last == "chunked" ? .chunkSize(value: 0, digits: 0, inExtension: false) : isResponse ? .raw : nil
    }
    let lengths = Set(
      values("content-length").flatMap { $0.split(separator: ",") }
        .map { $0.trimmingCharacters(in: .whitespaces) })
    guard let text = lengths.first else { return isResponse ? .raw : .head }
    guard lengths.count == 1, !text.isEmpty, text.utf8.allSatisfy({ (0x30...0x39).contains($0) }),
      let length = Int(text)
    else { return nil }
    return length == 0 ? .head : .length(length)
  }

  private static func field(_ content: [UInt8]) -> (name: String, value: String)? {
    guard let colon = content.firstIndex(of: UInt8(ascii: ":")),
      let value = String(bytes: content[(colon + 1)...], encoding: .utf8)
    else { return nil }
    let name = String(decoding: content[..<colon], as: UTF8.self).lowercased()
    return (name, value.trimmingCharacters(in: CharacterSet(charactersIn: " \t")))
  }
}
