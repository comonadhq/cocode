import Foundation

/// iOS sends a page's loopback hosts straight to the device, so pages load under this stand-in,
/// which the proxy carries. WebKit treats `*.localhost` origins as secure (webkit.org/b/219020).
enum CoCodeLoopback {
  static let standInHost = "cocode.localhost"

  static func isLoopbackHost(_ host: String) -> Bool {
    let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host == "localhost" || host.hasSuffix(".localhost") { return true }
    var v4 = in_addr()
    if inet_pton(AF_INET, host, &v4) == 1 { return UInt32(bigEndian: v4.s_addr) >> 24 == 127 }
    var v6 = in6_addr()
    guard inet_pton(AF_INET6, host, &v6) == 1 else { return false }
    return withUnsafeBytes(of: v6) { $0.dropLast().allSatisfy { $0 == 0 } && $0.last == 1 }
  }

  static func standIn(_ url: URL) -> URL {
    guard let host = url.host(percentEncoded: false)?.lowercased(), host != standInHost,
      isLoopbackHost(host)
    else { return url }
    return replacingHost(url, with: standInHost)
  }

  static func shown(_ url: URL) -> URL {
    guard url.host(percentEncoded: false)?.lowercased() == standInHost else { return url }
    return replacingHost(url, with: "localhost")
  }

  private static func replacingHost(_ url: URL, with host: String) -> URL {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      return url
    }
    components.host = host
    return components.url ?? url
  }
}
