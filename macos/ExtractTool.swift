import Foundation
import ImageIO
import PDFKit
import Vision

// Helper local offline da Deixa: extrai texto de prints (Apple Vision OCR) e PDFs (PDFKit).
// Uso: meetly-extract ocr <arquivo> | meetly-extract pdf <arquivo>
let maxChars = 40_000

func fail(_ message: String) -> Never {
    let payload: [String: Any] = ["ok": false, "error": message]
    if let data = try? JSONSerialization.data(withJSONObject: payload),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    }
    exit(1)
}

func emit(_ text: String, pages: Int) -> Never {
    let clipped = String(text.prefix(maxChars))
    let payload: [String: Any] = ["ok": true, "text": clipped, "pages": pages]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let out = String(data: data, encoding: .utf8) else {
        fail("Falha ao serializar saída.")
    }
    print(out)
    exit(0)
}

func extractPdf(_ path: String) {
    let url = URL(fileURLWithPath: path)
    guard let doc = PDFDocument(url: url) else { fail("PDF inválido ou ilegível.") }
    let count = min(doc.pageCount, 40)
    var parts: [String] = []
    for index in 0..<count {
        if let text = doc.page(at: index)?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
            parts.append(text)
        }
    }
    emit(parts.joined(separator: "\n\n"), pages: doc.pageCount)
}

func extractOcr(_ path: String) {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        fail("Imagem inválida ou não suportada.")
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["pt-BR", "en-US"]
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
    } catch {
        fail("OCR indisponível: \(error.localizedDescription)")
    }
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    emit(lines.joined(separator: "\n"), pages: 1)
}

let args = CommandLine.arguments
guard args.count == 3 else { fail("Uso: meetly-extract <ocr|pdf> <arquivo>") }
switch args[1] {
case "ocr": extractOcr(args[2])
case "pdf": extractPdf(args[2])
default: fail("Modo inválido.")
}
