/**
 * Corte de fala por energia com piso de ruido adaptativo.
 *
 * O fluxo de PCM chega continuo; cada utterance vira um segmento fechado que
 * segue para o ASR. Sem isso o whisper receberia blocos cortados no meio da
 * palavra ou audio demais por requisicao.
 */
export class SpeechChunker {
  /**
   * @param {object} options
   * @param {(segment: {samples: Int16Array, startedAt: number, durationMs: number}) => void} onSegment
   */
  constructor(options, onSegment) {
    this.sampleRate = options.sampleRate;
    this.frameSize = Math.round((options.frameMs / 1000) * options.sampleRate);
    this.silenceFrames = Math.ceil(options.silenceMs / options.frameMs);
    this.minSpeechFrames = Math.ceil(options.minSpeechMs / options.frameMs);
    this.maxFrames = Math.ceil(options.maxSegmentMs / options.frameMs);
    // Corte suave: depois de softSegmentMs, uma pausa curta ja fecha o trecho
    // (fala corrida tem micro-pausas entre frases). O teto rigido fica como rede.
    this.softFrames = options.softSegmentMs ? Math.ceil(options.softSegmentMs / options.frameMs) : Infinity;
    this.softSilenceFrames = Math.ceil((options.softSilenceMs ?? options.silenceMs) / options.frameMs);
    this.preRollFrames = Math.ceil(options.preRollMs / options.frameMs);
    this.noiseFloorMultiplier = options.noiseFloorMultiplier;
    this.absoluteFloor = options.absoluteFloor;
    this.onSegment = onSegment;

    this.pending = new Int16Array(0);
    this.preRoll = [];
    this.active = null;
    this.noiseFloor = options.absoluteFloor;
  }

  /** @param {Int16Array} chunk */
  push(chunk) {
    if (chunk.length === 0) return;
    const merged = new Int16Array(this.pending.length + chunk.length);
    merged.set(this.pending, 0);
    merged.set(chunk, this.pending.length);

    let offset = 0;
    while (merged.length - offset >= this.frameSize) {
      this.#handleFrame(merged.subarray(offset, offset + this.frameSize));
      offset += this.frameSize;
    }
    this.pending = merged.slice(offset);
  }

  /**
   * Copia do trecho em andamento, para texto parcial. Null sem fala aberta
   * ou com menos de `minMs` de audio.
   */
  snapshot(minMs = 0) {
    if (!this.active) return null;
    const total = this.active.frames.reduce((sum, frame) => sum + frame.length, 0);
    const durationMs = Math.round((total / this.sampleRate) * 1000);
    if (durationMs < minMs) return null;
    const samples = new Int16Array(total);
    let offset = 0;
    for (const frame of this.active.frames) {
      samples.set(frame, offset);
      offset += frame.length;
    }
    return { samples, startedAt: this.active.startedAt, durationMs };
  }

  /** Fecha um segmento em aberto (fim da captura). */
  flush() {
    if (this.active && this.active.frames.length >= this.minSpeechFrames) {
      this.#emit();
    }
    this.active = null;
    this.preRoll = [];
  }

  #handleFrame(frame) {
    const energy = rms(frame);
    const threshold = Math.max(this.absoluteFloor, this.noiseFloor * this.noiseFloorMultiplier);
    const isSpeech = energy > threshold;

    if (!this.active) {
      // Piso de ruido so aprende no silencio, senao a propria fala o eleva.
      this.noiseFloor = this.noiseFloor * 0.95 + energy * 0.05;
      this.preRoll.push(Int16Array.from(frame));
      if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
      if (isSpeech) {
        this.active = { frames: [...this.preRoll, Int16Array.from(frame)], silence: 0, startedAt: Date.now() };
        this.preRoll = [];
      }
      return;
    }

    this.active.frames.push(Int16Array.from(frame));
    this.active.silence = isSpeech ? 0 : this.active.silence + 1;

    const silenceNeeded = this.active.frames.length >= this.softFrames ? this.softSilenceFrames : this.silenceFrames;
    const hitSilence = this.active.silence >= silenceNeeded;
    const hitCeiling = this.active.frames.length >= this.maxFrames;
    if (!hitSilence && !hitCeiling) return;

    if (this.active.frames.length - this.active.silence >= this.minSpeechFrames) {
      this.#emit();
    }
    this.active = null;
  }

  #emit() {
    const frames = this.active.frames;
    const total = frames.reduce((sum, frame) => sum + frame.length, 0);
    const samples = new Int16Array(total);
    let offset = 0;
    for (const frame of frames) {
      samples.set(frame, offset);
      offset += frame.length;
    }
    this.onSegment({
      samples,
      startedAt: this.active.startedAt,
      durationMs: Math.round((total / this.sampleRate) * 1000),
    });
  }
}

/** @param {Int16Array} frame */
export function rms(frame) {
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const normalized = frame[index] / 32768;
    sum += normalized * normalized;
  }
  return Math.sqrt(sum / frame.length);
}
