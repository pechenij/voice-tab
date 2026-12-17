// Модуль SwiftF0: нейросеть определения высоты тона (MIT, github.com/lars76/swift-f0),
// запускается через onnxruntime-web (WASM, один поток — работает в Safari на iPhone).
// Порт логики из swift_f0/core.py: 16 кГц, шаг 256 отсчётов (16 мс),
// окна по 30 с с контекстом 11 кадров слева и 10 справа.

import * as ort from 'onnxruntime-web/wasm';
import type { PitchTrack, Recording, Transcriber, TranscribeResult } from './types';
import { normalize, resample, rmsDbAt } from '../audio/dsp';
import { segmentNotes, type SegmentParams } from './segment';

const SR = 16000;
const HOP = 256;
const WINDOW_FRAMES = 1875;
const LEFT_FRAMES = 11;
const LOOKAHEAD_FRAMES = 10;
const SILENCE_PEAK = 1e-3;
export const SWIFT_FMIN = 46.875;
export const SWIFT_FMAX = 2093.75;

let session: Promise<ort.InferenceSession> | null = null;

export interface SwiftF0Options {
  /** Загрузчик модели (в тестах — чтение файла с диска). */
  loadModel?: () => Promise<ArrayBuffer | Uint8Array>;
  segment?: Partial<SegmentParams>;
}

function getSession(opts: SwiftF0Options): Promise<ort.InferenceSession> {
  if (!session) {
    session = (async () => {
      ort.env.wasm.numThreads = 1; // на GitHub Pages нет «cross-origin isolation», потоки недоступны
      // файл движка .wasm сборщик кладёт рядом с приложением сам (assets/ort-wasm-…)
      const load = opts.loadModel ?? (async () => {
        const r = await fetch(new URL('models/swift-f0.onnx', document.baseURI));
        if (!r.ok) throw new Error('Не удалось загрузить модель SwiftF0 (' + r.status + ')');
        return r.arrayBuffer();
      });
      const buf = await load();
      return ort.InferenceSession.create(buf instanceof Uint8Array ? buf : new Uint8Array(buf), {
        executionProviders: ['wasm'],
      });
    })();
    session.catch(() => { session = null; });
  }
  return session;
}

async function runChunk(s: ort.InferenceSession, audio: Float32Array, fmin: number, fmax: number) {
  const out = await s.run({
    audio: new ort.Tensor('float32', audio, [1, audio.length]),
    fmin: new ort.Tensor('float32', new Float32Array([fmin]), []),
    fmax: new ort.Tensor('float32', new Float32Array([fmax]), []),
  });
  const pitch = Float32Array.from(out.pitch.data as Float64Array | Float32Array);
  const conf = Float32Array.from(out.confidence.data as Float32Array);
  return { pitch, conf };
}

/** Кривая высоты тона SwiftF0 для сигнала 16 кГц. */
export async function swiftF0Track(signal: Float32Array, opts: SwiftF0Options = {}, fmin = SWIFT_FMIN, fmax = SWIFT_FMAX): Promise<PitchTrack> {
  const s = await getSession(opts);
  const n = Math.max(1, Math.floor(signal.length / HOP));
  const hz = new Float32Array(n);
  const conf = new Float32Array(n);
  for (let start = 0; start < n; start += WINDOW_FRAMES) {
    const end = Math.min(start + WINDOW_FRAMES, n);
    const left = Math.max(0, start - LEFT_FRAMES);
    const win = end < n ? signal.subarray(left * HOP, (end + LOOKAHEAD_FRAMES) * HOP) : signal.subarray(left * HOP);
    const r = await runChunk(s, win.slice(), fmin, fmax);
    for (let i = start; i < end; i++) {
      hz[i] = r.pitch[i - left] ?? 0;
      conf[i] = r.conf[i - left] ?? 0;
    }
  }
  // тишина: пик кадра ниже порога — уверенность 0 (как в оригинале)
  for (let i = 0; i < n; i++) {
    let pk = 0;
    for (let k = i * HOP; k < Math.min(signal.length, (i + 1) * HOP); k++) pk = Math.max(pk, Math.abs(signal[k]));
    if (pk < SILENCE_PEAK) conf[i] = 0;
  }
  const times = new Float32Array(n);
  for (let i = 0; i < n; i++) times[i] = (i * HOP) / SR;
  return { hopSec: HOP / SR, times, hz, conf, rmsDb: rmsDbAt(signal, SR, times, 0.032) };
}

export function createSwiftF0(opts: SwiftF0Options = {}): Transcriber {
  return {
    id: 'swiftf0',
    name: 'SwiftF0',
    async load(onStatus) {
      onStatus?.('Загружаю модель SwiftF0…');
      await getSession(opts);
    },
    async transcribe(rec: Recording, onStatus): Promise<TranscribeResult> {
      onStatus?.('Загружаю модель SwiftF0…');
      await getSession(opts);
      onStatus?.('Распознаю высоту тона…');
      const t0 = performance.now();
      const x = normalize(resample(rec.samples, rec.sampleRate, SR));
      const track = await swiftF0Track(x, opts);
      const seg = segmentNotes(track, opts.segment);
      return { notes: seg.notes, track, tuningCents: seg.tuningCents, ms: Math.round(performance.now() - t0) };
    },
  };
}
