import Foundation
import SwiftUI

enum HomeWidgetAppGroup {
  static var suiteName: String? {
    for key in ["COCODE_APP_GROUP", "ExpoWidgetsAppGroupIdentifier"] {
      if let value = (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines),
        !value.isEmpty
      {
        return value
      }
    }
    return nil
  }

  static var urlScheme: String? {
    guard
      let value = (Bundle.main.object(forInfoDictionaryKey: "COCODE_URL_SCHEME") as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines),
      !value.isEmpty
    else { return nil }
    return value
  }

  static func defaults() -> UserDefaults? {
    suiteName.flatMap { UserDefaults(suiteName: $0) }
  }

  static func readJSON<T: Decodable>(_ type: T.Type, forKind kind: String) -> T? {
    guard
      let defaults = defaults(),
      let raw = defaults.string(forKey: "cocode.widget.\(kind)"),
      let data = raw.data(using: .utf8)
    else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func deepLinkURL(from path: String?) -> URL? {
    guard
      let scheme = urlScheme,
      let path,
      path.hasPrefix("/"),
      !path.hasPrefix("//")
    else { return nil }
    return URL(string: "\(scheme)://\(path.dropFirst())")
  }
}

struct HomeWidgetPalette: Codable, Hashable, Sendable {
  var background: String
  var foreground: String
  var secondary: String
  var track: String
  var danger: String
}

struct HomeWidgetTheme: Codable, Hashable, Sendable {
  var mode: String
  var light: HomeWidgetPalette
  var dark: HomeWidgetPalette
}

extension Color {
  init(cocodeHex hex: String) {
    let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    var int: UInt64 = 0
    Scanner(string: cleaned).scanHexInt64(&int)
    let r, g, b, a: UInt64
    switch cleaned.count {
    case 6:
      (r, g, b, a) = ((int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF, 255)
    case 8:
      (r, g, b, a) = ((int >> 24) & 0xFF, (int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF)
    default:
      (r, g, b, a) = (128, 128, 128, 255)
    }
    self.init(
      .sRGB,
      red: Double(r) / 255.0,
      green: Double(g) / 255.0,
      blue: Double(b) / 255.0,
      opacity: Double(a) / 255.0
    )
  }
}

struct HomeWidgetCoCodeMarkLogo: View {
  let height: CGFloat
  let color: Color

  var body: some View {
    Image("CoCodeMark")
      .renderingMode(.template)
      .resizable()
      .aspectRatio(contentMode: .fit)
      .frame(width: height * 1.5, height: height)
      .foregroundStyle(color)
  }
}
