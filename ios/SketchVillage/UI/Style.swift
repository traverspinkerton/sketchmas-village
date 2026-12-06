import SwiftUI

/// The web palette (src/style.css :root) and the frosted pill look.
enum SV {
    static let ink = Color(hex: "#2a2c48")
    static let inkSoft = Color(hex: "#5b5e82")
    static let cream = Color(hex: "#fffaf4")
    static let berry = Color(hex: "#e63946")
    static let pine = Color(hex: "#2f7d5b")
    static let gold = Color(hex: "#ffd54a")

    static func font(_ size: CGFloat, _ weight: Font.Weight = .bold) -> Font {
        .system(size: size, weight: weight, design: .rounded)
    }
}

extension Color {
    init(hex: String) {
        let c = SVColor.srgb(hex)
        self.init(.sRGB, red: Double(c.x), green: Double(c.y), blue: Double(c.z), opacity: 1)
    }
}

/// Frosted white pill (backdrop-filter blur on the web).
struct Frosted: ViewModifier {
    var radius: CGFloat = 22
    func body(content: Content) -> some View {
        content
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .background(Color.white.opacity(0.55), in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(Color.white.opacity(0.9), lineWidth: 1.5))
            .shadow(color: SV.ink.opacity(0.16), radius: 10, y: 4)
    }
}

extension View {
    func frosted(_ radius: CGFloat = 22) -> some View { modifier(Frosted(radius: radius)) }
}

/// The chunky "3D" buttons (Draw!, Wave!, Jump, Play!): colour face with a darker base.
struct ChunkyButtonStyle: ButtonStyle {
    var color: Color
    var base: Color
    var foreground: Color = .white
    var radius: CGFloat = 26

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(foreground)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: radius, style: .continuous).fill(base).offset(y: configuration.isPressed ? 2 : 6)
                    RoundedRectangle(cornerRadius: radius, style: .continuous).fill(color)
                        .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(Color.white.opacity(0.85), lineWidth: 3))
                }
            )
            .offset(y: configuration.isPressed ? 4 : 0)
            .shadow(color: .black.opacity(0.18), radius: 8, y: 6)
            .animation(.spring(response: 0.18, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

struct PillButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(SV.ink)
            .frosted()
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
    }
}
