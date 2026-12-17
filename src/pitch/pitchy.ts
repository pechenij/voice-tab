// Модуль pitchy: классический алгоритм McLeod Pitch Method (MIT, github.com/ianprime0509/pitchy).
// Чистый JavaScript, без моделей. Кривая высоты режется на ноты тем же алгоритмом, что и SwiftF0.
import { PitchDetector } from 'pitchy';
import type { PitchTrack, Recording, Transcriber, TranscribeResult } from './types';
import { normalize, resample, rmsDbAt } from '../audio/dsp';
import { segmentNotes, type SegmentParams } from './segment';

const SR = 16000;
const WIN = 1024; // 64 мс — хватает на два периода самой низкой мужской ноты
const HOP = 160;  // 10 мс

/** У pitchy «ясность» (clarity) голоса обычно 0.9+, у шума ниже — поэтому порог выше, чем у SwiftF0. */
export const PITCHY_SEGMENT: Partial<SegmentParams> = { confThreshold: 0.85 };

export function pitchyTrack(signal: Float32Array, fmin = 65, fmax = 1600): PitchTrack {
  const det = PitchDetector.forFloat32Array(WIN);
  det.minVolumeDecibels = -60;
  const n = Math.max(0, Math.floor((signal.length - WIN) / HOP) + 1);
  const hz = new Float32Array(n), conf = new Float32Array(n), times = new Float32Array(n);
  const buf = new Float32Array(WIN);
  for (let i = 0; i < n; i++) {
    buf.set(signal.subarray(i * HOP, i * HOP + WIN));
    const [f, c] = det.findPitch(buf, SR);
    const ok = f >= fmin && f <= fmax;
    hz[i] = ok ? f : 0;
    conf[i] = ok ? c : 0;
    times[i] = (i * HOP + WIN / 2) / SR;
  }
  return { hopSec: HOP / SR, times, hz, conf, rmsDb: rmsDbAt(signal, SR, times, 0.032) };
}

export function createPitchy(segment: Partial<SegmentParams> = {}): Transcriber {
  return {
    id: 'pitchy',
    name: 'pitchy',
    async load() {},
    async transcribe(rec: Recording, onStatus): Promise<TranscribeResult> {
      onStatus?.('pitchy: распознаю…');
      const t0 = performance.now();
      const x = normalize(resample(rec.samples, rec.sampleRate, SR));
      const track = pitchyTrack(x);
      const seg = segmentNotes(track, { ...PITCHY_SEGMENT, ...segment });
      return { notes: seg.notes, track, tuningCents: seg.tuningCents, ms: Math.round(performance.now() - t0) };
    },
  };
}
