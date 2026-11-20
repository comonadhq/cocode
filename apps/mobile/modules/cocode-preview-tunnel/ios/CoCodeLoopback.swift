import Foundation

/// iOS sends a page's loopback hosts straight to the device, so pages load under this stand-in,
/// which the proxy carries. WebKit treats `*.localhost` origins as secure (webkit.org/b/219020).
enum CoCodeLoopback {
  static let standInHost = "cocode.localhost"
  static let messageHandlerName = "cocodeLoopback"

  static func pageScript(standIn: String = standInHost) -> String {
    #"""
    (() => {
      const standIn = "\#(standIn)";
      const isLoopback = (hostname) => {
        const host = hostname.replace(/\.$/, "");
        return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" ||
          /^127\.\d+\.\d+\.\d+$/.test(host) || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host);
      };
      const route = (value) => {
        let url;
        try {
          url = new URL(String(value), document.baseURI);
        } catch {
          return value;
        }
        const routable = /^(https?|wss?):$/.test(url.protocol) && url.hostname !== standIn;
        if (!routable || !isLoopback(url.hostname)) return value;
        url.hostname = standIn;
        return url.href;
      };

      const fetch = window.fetch;
      window.fetch = async function (input, init) {
        if (!(input instanceof Request)) return fetch.call(this, route(input), init);
        const routed = route(input.url);
        if (routed === input.url) return fetch.call(this, input, init);
        // WebKit cannot upload a ReadableStream, which `new Request(routed, input)` takes as the body.
        const hasBody = input.method !== "GET" && input.method !== "HEAD";
        const request = new Request(routed, {
          method: input.method, headers: input.headers,
          body: hasBody ? await input.arrayBuffer() : undefined,
          credentials: input.credentials, mode: input.mode, cache: input.cache,
          redirect: input.redirect, referrer: input.referrer, referrerPolicy: input.referrerPolicy,
          integrity: input.integrity, keepalive: input.keepalive, signal: input.signal,
        });
        return fetch.call(this, request, init);
      };
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        return open.call(this, method, route(url), ...rest);
      };
      for (const name of ["WebSocket", "EventSource"]) {
        window[name] = new Proxy(window[name], {
          construct: (target, [url, ...rest], newTarget) =>
            Reflect.construct(target, [route(url), ...rest], newTarget),
        });
      }

      const routedAttribute = {
        IFRAME: "src", FRAME: "src", IMG: "src", SCRIPT: "src", LINK: "href", SOURCE: "src",
        VIDEO: "src", AUDIO: "src", TRACK: "src", EMBED: "src",
      };
      for (const element of [
        HTMLIFrameElement, HTMLFrameElement, HTMLImageElement, HTMLScriptElement, HTMLLinkElement,
        HTMLSourceElement, HTMLMediaElement, HTMLTrackElement, HTMLEmbedElement,
      ]) {
        const name = element === HTMLLinkElement ? "href" : "src";
        const property = Object.getOwnPropertyDescriptor(element.prototype, name);
        if (!property?.set) continue;
        Object.defineProperty(element.prototype, name, {
          ...property,
          set(value) { property.set.call(this, route(value)); },
        });
      }
      const setAttribute = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (name, value) {
        const routes = routedAttribute[this.tagName] === String(name).toLowerCase();
        return setAttribute.call(this, name, routes ? route(value) : value);
      };

      const reported = new Set();
      const report = (reason, url) => {
        if (reported.has(`${reason} ${url}`)) return;
        reported.add(`${reason} ${url}`);
        window.webkit?.messageHandlers?.\#(messageHandlerName)?.postMessage({ reason, url });
      };
      addEventListener("error", (event) => {
        const element = event.target;
        const url = element instanceof Element && (element.currentSrc || element.src || element.href);
        if (typeof url === "string" && route(url) !== url) report("loopback", url);
      }, true);
      if (!isSecureContext && location.hostname === standIn) {
        for (const [owner, name] of [
          [Crypto.prototype, "subtle"], [Crypto.prototype, "randomUUID"],
          [Navigator.prototype, "clipboard"], [Navigator.prototype, "serviceWorker"],
        ]) {
          if (name in owner) continue;
          Object.defineProperty(owner, name, {
            configurable: true,
            get() {
              report("insecure", location.href);
              return undefined;
            },
          });
        }
      }
    })();
    """#
  }

  static let blockingRules: String = {
    let standIn = standInHost.replacingOccurrences(of: ".", with: #"\\."#)
    let authority = #"^[a-z]+://([^/?#@]*@)?"#
    let block = [
      #"localhost\\.?[:/?#]"#, #"[-a-z0-9.]*\\.localhost\\.?[:/?#]"#,
      #"127\\.[0-9]+\\.[0-9]+\\.[0-9]+[:/?#]"#, #"\\[::1\\][:/?#]"#,
      #"\\[::ffff:7f[0-9a-f][0-9a-f]:[0-9a-f]+\\][:/?#]"#,
    ].map { #"{"trigger": {"url-filter": "\#(authority)\#($0)"}, "action": {"type": "block"}}"# }
    let allowStandIn =
      #"{"trigger": {"url-filter": "\#(authority)\#(standIn)[:/?#]"}, "action": {"type": "ignore-previous-rules"}}"#
    return "[" + (block + [allowStandIn]).joined(separator: ",") + "]"
  }()

  private static let ipv4MappedPrefix: [UInt8] = Array(repeating: 0, count: 10) + [0xff, 0xff]

  static func isLoopbackHost(_ host: String) -> Bool {
    var host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host.hasSuffix(".") { host.removeLast() }
    if host == "localhost" || host.hasSuffix(".localhost") { return true }
    var v4 = in_addr()
    if inet_pton(AF_INET, host, &v4) == 1 { return UInt32(bigEndian: v4.s_addr) >> 24 == 127 }
    var v6 = in6_addr()
    guard inet_pton(AF_INET6, host, &v6) == 1 else { return false }
    return withUnsafeBytes(of: v6) { bytes in
      bytes.dropLast().allSatisfy { $0 == 0 } && bytes.last == 1
        || bytes.prefix(12).elementsEqual(ipv4MappedPrefix) && bytes[12] == 127
    }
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
