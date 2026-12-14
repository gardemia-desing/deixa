// Gera o ícone da Deixa (original, sem marcas de terceiros): quadrado arredondado escuro com
// aspas de abertura na cor de ação e um cursor logo depois (a deixa para a próxima fala).
//
// Uso (a partir da raiz do repositório):
//   bash macos/make-icon.sh        # gera macos/AppIcon.icns
//
// Cores = tokens de DESIGN.md (fundo #0e1116 / #161b22, ação #4c9aff, texto #e6edf3).
import AppKit

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

/// Uma aspa de abertura (como em “): bulbo redondo embaixo e cauda curva subindo à direita (quadrado 0...1, y para cima).
func quoteMark(in rect: NSRect) -> [NSBezierPath] {
    func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: rect.minX + x * rect.width, y: rect.minY + y * rect.height) }
    // Bulbo e cauda são desenhados separados: sentidos opostos no mesmo caminho abririam um furo.
    let bulb = NSBezierPath(ovalIn: NSRect(x: rect.minX + 0.04 * rect.width, y: rect.minY, width: 0.62 * rect.width, height: 0.62 * rect.height))
    let path = NSBezierPath()
    path.move(to: point(0.04, 0.31))
    path.curve(to: point(0.80, 1.00), controlPoint1: point(0.04, 0.66), controlPoint2: point(0.38, 0.94))
    path.curve(to: point(0.66, 0.31), controlPoint1: point(0.60, 0.84), controlPoint2: point(0.66, 0.56))
    path.close()
    return [bulb, path]
}

func render(size: Int) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let s = CGFloat(size)
    // Margem de 100/1024 como nos ícones do macOS; raio ~22%.
    let body = NSRect(x: s * 0.0977, y: s * 0.0977, width: s * 0.8046, height: s * 0.8046)
    let shape = NSBezierPath(roundedRect: body, xRadius: body.width * 0.2237, yRadius: body.width * 0.2237)
    NSGradient(colors: [color(0x161b22), color(0x0e1116)])!.draw(in: shape, angle: -90)
    color(0x6b7788, 0.55).setStroke()
    shape.lineWidth = max(1, s * 0.004)
    shape.stroke()

    // Duas aspas de abertura na cor de ação e o cursor logo depois, o conjunto centrado no quadrado.
    let mark = body.width * 0.24
    let pairGap = mark * 0.16
    let caretWidth = body.width * 0.062
    let caretGap = body.width * 0.07
    let total = mark * 2 + pairGap + caretGap + caretWidth
    let startX = body.midX - total / 2
    let baseY = body.midY - mark / 2
    color(0x4c9aff).setFill()
    for index in 0..<2 {
        for part in quoteMark(in: NSRect(x: startX + CGFloat(index) * (mark + pairGap), y: baseY, width: mark, height: mark)) { part.fill() }
    }
    let caret = NSRect(x: startX + mark * 2 + pairGap + caretGap, y: baseY - mark * 0.16, width: caretWidth, height: mark * 1.32)
    color(0xe6edf3).setFill()
    NSBezierPath(roundedRect: caret, xRadius: caretWidth / 2, yRadius: caretWidth / 2).fill()
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("uso: make-icon <pasta.iconset>\n".utf8))
    exit(2)
}
let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let rep = render(size: base * scale)
        let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
        try rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
    }
}
