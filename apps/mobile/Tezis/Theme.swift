import SwiftUI

extension Color {
    init(hex: String) {
        let clean = hex.trimmingCharacters(in: .alphanumerics.inverted)
        var value: UInt64 = 0
        Scanner(string: clean).scanHexInt64(&value)
        let r = Double((value >> 16) & 0xFF) / 255
        let g = Double((value >> 8) & 0xFF) / 255
        let b = Double(value & 0xFF) / 255
        self.init(.sRGB, red: r, green: g, blue: b, opacity: 1)
    }
}

enum Theme {
    static func bg(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "191918" : "f4f3f0")
    }
    static func surface(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "222221" : "fffefa")
    }
    static func raised(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "2c2b29" : "efede8")
    }
    static func border(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "40403b" : "dcd9d2")
    }
    static func text(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "eeede7" : "232323")
    }
    static func secondary(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "cbc9c3" : "51514e")
    }
    static func muted(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "aaa79f" : "64635e")
    }
    static func accent(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "c9aef2" : "5b3f8a")
    }
    static func accentText(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "211530" : "ffffff")
    }
    static func danger(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "ffb2a7" : "982b24")
    }
    static func positive(_ scheme: ColorScheme) -> Color {
        Color(hex: scheme == .dark ? "9fd6ae" : "2f6b3f")
    }
}
