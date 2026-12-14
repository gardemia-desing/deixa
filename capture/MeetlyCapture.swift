// MeetlyCapture — captura áudio do sistema (a outra ponta da chamada) e do
// microfone (Paulo) via ScreenCaptureKit, converte para PCM 16 kHz mono e
// escreve em stdout com framing binário que marca a origem de cada bloco.
//
// Framing (little-endian):
//   'M' 'T' 'L' 'Y' | uint8 source (0 = system, 1 = mic) | uint32 length | payload int16
//
// Requer permissão de Gravação de Tela (ScreenCaptureKit) e de Microfone.
// O macOS pede as duas na primeira execução.

import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit

let targetSampleRate = 16_000.0
let captureSampleRate = 48_000

enum Source: UInt8 {
    case system = 0
    case mic = 1
}

/// Serializa a escrita em stdout: as duas fontes chegam em filas distintas.
final class FrameWriter {
    private let queue = DispatchQueue(label: "meetly.capture.stdout")
    private let handle = FileHandle.standardOutput

    func write(source: Source, samples: [Int16]) {
        guard !samples.isEmpty else { return }
        var frame = Data(capacity: samples.count * 2 + 9)
        frame.append(contentsOf: [0x4D, 0x54, 0x4C, 0x59]) // "MTLY"
        frame.append(source.rawValue)
        var byteCount = UInt32(samples.count * 2).littleEndian
        withUnsafeBytes(of: &byteCount) { frame.append(contentsOf: $0) }
        samples.withUnsafeBufferPointer { buffer in
            frame.append(UnsafeRawBufferPointer(buffer).bindMemory(to: UInt8.self))
        }
        queue.async { [handle] in
            do {
                try handle.write(contentsOf: frame)
            } catch {
                // stdout fechou (servidor caiu): encerra em vez de vazar CPU.
                exit(0)
            }
        }
    }
}

/// Downmix para mono + resample por média de blocos (decimação com box filter,
/// suficiente para fala em 16 kHz e barato o bastante para tempo real).
final class MonoResampler {
    private let ratio: Double
    private var accumulator = 0.0
    private var accumulated = 0.0

    init(inputSampleRate: Double) {
        ratio = max(1.0, inputSampleRate / targetSampleRate)
    }

    func process(_ frames: [Float]) -> [Int16] {
        var out: [Int16] = []
        out.reserveCapacity(Int(Double(frames.count) / ratio) + 2)
        for sample in frames {
            accumulator += Double(sample)
            accumulated += 1
            if accumulated >= ratio {
                let mean = accumulator / accumulated
                let clamped = max(-1.0, min(1.0, mean))
                out.append(Int16(clamped * 32767.0))
                accumulator = 0
                accumulated = 0
            }
        }
        return out
    }
}

final class AudioTap: NSObject, SCStreamOutput, SCStreamDelegate {
    private let writer: FrameWriter
    private var resamplers: [Source: MonoResampler] = [:]
    private let lock = NSLock()

    init(writer: FrameWriter) {
        self.writer = writer
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        let source: Source
        switch type {
        case .audio: source = .system
        case .microphone: source = .mic
        default: return
        }
        guard sampleBuffer.isValid, CMSampleBufferGetNumSamples(sampleBuffer) > 0 else { return }
        guard let formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(formatDescription)?.pointee
        else { return }

        var mono: [Float] = []
        do {
            try sampleBuffer.withAudioBufferList { audioBufferList, _ in
                let buffers = Array(audioBufferList)
                guard let first = buffers.first, let firstData = first.mData else { return }
                let frameCount = Int(first.mDataByteSize) / MemoryLayout<Float>.size
                guard frameCount > 0 else { return }
                mono = Array(UnsafeBufferPointer(start: firstData.assumingMemoryBound(to: Float.self), count: frameCount))
                // Canais adicionais chegam em buffers separados (não-interleaved).
                for extra in buffers.dropFirst() {
                    guard let data = extra.mData else { continue }
                    let pointer = UnsafeBufferPointer(
                        start: data.assumingMemoryBound(to: Float.self),
                        count: min(frameCount, Int(extra.mDataByteSize) / MemoryLayout<Float>.size)
                    )
                    for index in 0..<pointer.count { mono[index] += pointer[index] }
                }
                if buffers.count > 1 {
                    let divisor = Float(buffers.count)
                    for index in 0..<mono.count { mono[index] /= divisor }
                }
            }
        } catch {
            return
        }
        guard !mono.isEmpty else { return }

        lock.lock()
        let resampler = resamplers[source] ?? MonoResampler(inputSampleRate: asbd.mSampleRate)
        resamplers[source] = resampler
        let converted = resampler.process(mono)
        lock.unlock()

        writer.write(source: source, samples: converted)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        FileHandle.standardError.write(Data("[meetly-capture] stream parou: \(error.localizedDescription)\n".utf8))
        exit(3)
    }
}

func fail(_ message: String, code: Int32) -> Never {
    FileHandle.standardError.write(Data("[meetly-capture] \(message)\n".utf8))
    exit(code)
}

@main
struct MeetlyCapture {
    static func main() async {
        let arguments = Set(CommandLine.arguments.dropFirst())
        let wantsSystem = !arguments.contains("--no-system")
        let wantsMic = !arguments.contains("--no-mic")
        guard wantsSystem || wantsMic else { fail("nada para capturar", code: 2) }

        // O pedido implicito do ScreenCaptureKit nao re-prompta quando existe
        // decisao TCC negada ou orfa; o pedido formal cria a entrada correta
        // keyed a assinatura deste binario.
        if wantsMic {
            let granted = await withCheckedContinuation { continuation in
                AVAudioApplication.requestRecordPermission { granted in
                    continuation.resume(returning: granted)
                }
            }
            guard granted else {
                fail("sem permissão de Microfone — libere em Ajustes > Privacidade e Segurança > Microfone", code: 7)
            }
        }

        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        } catch {
            fail("sem permissão de Gravação de Tela — libere em Ajustes > Privacidade e Segurança > Gravação de Tela (\(error.localizedDescription))", code: 4)
        }
        guard let display = content.displays.first else { fail("nenhum display disponível", code: 5) }

        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = wantsSystem
        configuration.sampleRate = captureSampleRate
        configuration.channelCount = 2
        configuration.excludesCurrentProcessAudio = true
        configuration.captureMicrophone = wantsMic
        // O vídeo é obrigatório no SCStream; mantemos o mínimo possível.
        configuration.width = 2
        configuration.height = 2
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        configuration.queueDepth = 6

        let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        let writer = FrameWriter()
        let tap = AudioTap(writer: writer)
        let stream = SCStream(filter: filter, configuration: configuration, delegate: tap)
        let queue = DispatchQueue(label: "meetly.capture.samples", qos: .userInitiated)

        do {
            if wantsSystem { try stream.addStreamOutput(tap, type: .audio, sampleHandlerQueue: queue) }
            if wantsMic { try stream.addStreamOutput(tap, type: .microphone, sampleHandlerQueue: queue) }
            try await stream.startCapture()
        } catch {
            fail("falha ao iniciar captura: \(error.localizedDescription)", code: 6)
        }

        FileHandle.standardError.write(Data("[meetly-capture] capturando (sistema=\(wantsSystem) microfone=\(wantsMic))\n".utf8))

        let stop: @Sendable () -> Void = {
            Task { try? await stream.stopCapture(); exit(0) }
        }
        signal(SIGINT, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        let sigint = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        let sigterm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        sigint.setEventHandler(handler: stop)
        sigterm.setEventHandler(handler: stop)
        sigint.resume()
        sigterm.resume()

        while true { try? await Task.sleep(nanoseconds: 1_000_000_000) }
    }
}
