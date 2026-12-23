import Foundation

struct Swatch: Codable {
    let name, hex, hsl: String
    var fields: [String: String] { ["name": name, "hex": hex, "hsl": hsl] }
    var rgb: RGB {
        let n = Int(hex.dropFirst(), radix: 16) ?? 0x808080
        return RGB(n >> 16, n >> 8 & 255, n & 255)
    }

    func harmony(_ other: Swatch) -> (title: String, detail: String, points: Int) {
        let a = rgb, b = other.rgb
        let delta = abs(a.light - b.light)
        if a.saturation < 0.12 && b.saturation < 0.12 {
            if delta < 0.15 { return ("同色系", "深浅接近，视觉统一", 26) }
            return delta <= 0.5 ? ("协调", "灰阶过渡自然", 20) : ("反差", "黑白对比鲜明", 12)
        }
        if min(a.saturation, b.saturation) < 0.12 {
            let c = a.saturation < 0.12 ? b : a
            return c.saturation > 0.65 && c.light > 0.55
                ? ("反差", "亮色在中性色衬托下更醒目", 12) : ("协调", "中性色让搭配更柔和", 20)
        }
        let gap = abs(a.hue - b.hue)
        let angle = min(gap, 360 - gap)
        if angle <= 30 { return ("同色系", delta > 0.25 ? "深浅搭配，有层次" : "色调一致，简洁自然", 26) }
        if angle <= 120 { return ("协调", angle <= 60 ? "邻近色搭配，协调耐看" : "色相有变化，整体平衡", 20) }
        return ("反差", "对比色搭配，个性鲜明", 12)
    }
}

struct RGB {
    let r, g, b: Int
    init(_ red: Int, _ green: Int, _ blue: Int) { r = red; g = green; b = blue }
    var high: Int { max(r, g, b) }
    var low: Int { min(r, g, b) }
    var light: Double { Double(high + low) / 510 }
    var saturation: Double { high == low ? 0 : Double(high - low) / Double(255 - abs(high + low - 255)) }
    var hue: Double {
        let d = Double(high - low)
        if d == 0 { return 0 }
        if high == r { return 60 * (Double(g - b) / d + (g < b ? 6 : 0)) }
        if high == g { return 60 * (Double(b - r) / d + 2) }
        return 60 * (Double(r - g) / d + 4)
    }

    var swatch: Swatch {
        Swatch(name: name, hex: String(format: "#%02X%02X%02X", r, g, b),
               hsl: "hsl(\(Int(hue.rounded())),\(Int((saturation * 100).rounded())),\(Int((light * 100).rounded()))%)")
    }

    var name: String {
        let h = hue, s = saturation, l = light
        if s < 0.12 || (s < 0.15 && l >= 0.7) || (s < 0.22 && l >= 0.82) || l >= 0.9 {
            if l < 0.18 { return "黑色" }
            if l < 0.42 { return "深灰" }
            if l < 0.66 { return "灰色" }
            if l < 0.88 { return "浅灰" }
            return (20...70).contains(h) ? "米白" : "白色"
        }
        if l < 0.16 && s < 0.45 { return "黑色" }
        if (38..<62).contains(h) && s < 0.5 && l >= 0.8 { return "浅黄" }
        if (195..<255).contains(h) {
            if l < 0.21 { return s < 0.38 ? "黑色" : "墨蓝" }
            if l < 0.32 { return s >= 0.52 ? "深蓝" : "藏青" }
            if l < 0.62 {
                if s < 0.26 { return "灰蓝" }
                if h >= 250 { return "蓝紫" }
                if l < 0.45 && s >= 0.52 { return "深蓝" }
                return s < 0.62 ? "牛仔蓝" : "宝蓝"
            }
            if l < 0.8 { return s < 0.55 ? "雾霾蓝" : "天蓝" }
            return "浅蓝"
        }
        if h < 12 && s < 0.6 && l < 0.4 { return "酒红" }
        if (12..<38).contains(h) && s >= 0.3 && l < 0.35 { return "深咖" }
        if (30..<58).contains(h) && (0.2..<0.5).contains(s) && (0.45..<0.75).contains(l) {
            return l >= 0.62 ? "卡其" : "驼色"
        }
        switch h {
        case ..<12: return s < 0.35 ? "酒红" : s < 0.55 ? "砖红" : "正红"
        case ..<38: return s < 0.3 ? "深咖" : s < 0.45 ? "驼色" : s < 0.6 ? "卡其" : "棕"
        case ..<62: return s < 0.7 ? "姜黄" : s < 1 ? "黄色" : "黄"
        case ..<95: return s < 0.35 ? "橄榄绿" : s < 0.55 ? "草绿" : s < 1 ? "绿色" : "绿"
        case ..<195: return s < 0.3 ? "墨绿" : s < 0.55 ? "湖绿" : s < 1 ? "青绿" : h < 150 ? "绿" : "青"
        case ..<285: return s < 0.35 ? "香芋紫" : s < 0.6 ? "紫色" : "紫"
        case ..<315: return (0.35..<0.6).contains(s) ? "玫红" : "紫红"
        case ..<346: return s < 0.5 ? "粉色" : s < 1 ? "玫粉" : "粉"
        default: return "玫粉"
        }
    }
}

struct Pixels {
    let rgba: [UInt8]
    let width, height: Int

    private struct Bin {
        var r = 0, g = 0, b = 0, n = 0
        mutating func add(_ c: RGB) { r += c.r; g += c.g; b += c.b; n += 1 }
        var mean: RGB {
            guard n > 0 else { return RGB(128,128,128) }
            return RGB((r+n/2)/n, (g+n/2)/n, (b+n/2)/n)
        }
    }

    private func sample(_ x: Int, _ y: Int) -> RGB {
        let i = 4 * (y * width + x)
        return RGB(Int(rgba[i]), Int(rgba[i+1]), Int(rgba[i+2]))
    }

    func pick(x: Double, y: Double) -> Swatch {
        let cx = Int((x * Double(width)).rounded()), cy = Int((y * Double(height)).rounded())
        var bin = Bin()
        for j in max(0, cy-3)...min(height-1, cy+3) {
            for i in max(0, cx-3)...min(width-1, cx+3) { bin.add(sample(i,j)) }
        }
        return bin.mean.swatch
    }

    private func dominant(_ xs: Range<Int>, _ ys: Range<Int>, background: RGB? = nil, threshold: Int = 46) -> RGB {
        var bins = [Int: Bin](), order = [Int]()
        for y in ys {
            for x in xs {
                let c = sample(x, y)
                let key: Int
                if let bg = background {
                    let dr = c.r - bg.r, dg = c.g - bg.g, db = c.b - bg.b
                    if dr*dr + dg*dg + db*db < threshold*threshold { continue }
                    let h = c.hue, s = Double(c.high - c.low) / Double(max(1, c.high)), v = Double(c.high)/255
                    if (5...40).contains(h) && (0.1...0.68).contains(s) && v >= 0.35 { continue }
                    key = Int(h/20)*64 + Int(s*4)*8 + Int(v*4)
                } else {
                    if x >= 4 && x < width-4 && y >= 4 && y < height-4 { continue }
                    key = (c.r/32)*64 + (c.g/32)*8 + c.b/32
                }
                if bins[key] == nil { order.append(key) }
                bins[key, default: Bin()].add(c)
            }
        }
        var best = Bin()
        for key in order {
            if let bin = bins[key], bin.n > best.n { best = bin }
        }
        if background != nil && threshold == 46 && best.n * 20 < xs.count * ys.count {
            return dominant(xs, ys, background: background, threshold: 18)
        }
        return best.mean
    }

    private func span(_ length: Int, _ a: Double, _ b: Double) -> Range<Int> {
        Int(Double(length)*a)..<Int(Double(length)*b)
    }

    func analyze(_ line: Double) -> (Swatch, Swatch) {
        let bg = dominant(0..<width, 0..<height)
        let xs = span(width, 0.24, 0.76)
        let top = dominant(xs, span(height, 0.22, max(0.28, line-0.04)), background: bg)
        let bottom = dominant(xs, span(height, min(0.82, line+0.04), 0.88), background: bg)
        return (top.swatch, bottom.swatch)
    }

    func item() -> Swatch {
        dominant(span(width, 0.12, 0.88), span(height, 0.06, 0.94),
                 background: dominant(0..<width, 0..<height)).swatch
    }
}
