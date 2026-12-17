// Модуль basic-pitch (Spotify, Apache-2.0, github.com/spotify/basic-pitch-ts).
// Нейросеть сразу выдаёт ноты, причём может выдать несколько одновременно —
// мы оставляем одну основную (самую громкую, без лишних перескоков).
// Работает на TensorFlow.js; загружается только когда нужен (≈1 МБ кода + 0.9 МБ модели).
import type { Note, Recording, Transcriber, TranscribeResult } from './types';
import { normalize, resample, rmsDbAt } from '../audio/dsp';

const SR = 22050;

export interface BasicPitchOptions {
  /** Своя загрузка модели (в тестах). По умолчанию — models/basic-pitch/model.json рядом с приложением. */
  modelUrl?: string | (() => Promise<unknown>);
  onsetThresh?: number;
  frameThresh?: number;
  minNoteLenFrames?: number;
}

interface PolyNote { start: number; end: number; midi: number; amp: number }

/**
 * Одноголосие из многоголосия: в каждый момент звучит самая громкая нота;
 * текущую ноту меняем, только если новая заметно громче (иначе обертоны
 * и призрачные ноты на октаву выше дёргали бы мелодию).
 */
export function toMonophonic(
  poly: PolyNote[],
  /** Есть ли между моментами провал громкости (новый слог). */
  hasDip: (t0: number, t1: number) => boolean = () => true,
  step = 0.01, switchRatio = 1.3, minDur = 0.05, mergeGap = 0.04,
): Note[] {
  if (!poly.length) return [];
  const end = Math.max(...poly.map((n) => n.end));
  const pick: number[] = [];
  let cur = -1;
  for (let t = 0; t < end; t += step) {
    let best = -1;
    poly.forEach((n, i) => {
      if (n.start <= t && t < n.end && (best < 0 || n.amp > poly[best].amp)) best = i;
    });
    const curActive = cur >= 0 && poly[cur].start <= t && t < poly[cur].end;
    if (curActive && best !== cur && best >= 0 && poly[best].amp < poly[cur].amp * switchRatio) best = cur;
    // новая нота с явным началом сменяет текущую
    if (curActive && best === cur) {
      const fresh = poly.findIndex((n, i) => i !== cur && Math.abs(n.start - t) < step / 2 && n.amp >= poly[cur].amp * 0.7);
      if (fresh >= 0) best = fresh;
    }
    cur = best;
    pick.push(cur);
  }
  const notes: Note[] = [];
  for (let k = 0; k < pick.length; ) {
    let j = k;
    while (j < pick.length && pick[j] === pick[k]) j++;
    if (pick[k] >= 0 && (j - k) * step >= minDur) {
      const prev = notes[notes.length - 1];
      const start = k * step;
      // та же нота после крошечного разрыва без нового слога (сеть «моргнула» на вибрато) — продолжение
      if (prev && prev.midi === poly[pick[k]].midi && start - prev.end <= mergeGap && !hasDip(prev.end, start)) { prev.end = j * step; k = j; continue; }
      notes.push({ start, end: j * step, midi: poly[pick[k]].midi, conf: poly[pick[k]].amp, legato: !!prev && start - prev.end < step * 1.5 });
    }
    k = j;
  }
  return notes;
}

let lib: Promise<typeof import('@spotify/basic-pitch')> | null = null;
let model: Promise<unknown> | null = null;

let backendChosen = false;

async function backendReady() {
  const tf = await import('@tensorflow/tfjs');
  if (backendChosen) return tf;
  // WebGL быстрее; но если видеокарта не умеет 32-битные числа (бывает на iPhone) — считаем на процессоре
  try {
    if (typeof document !== 'undefined' && (await tf.setBackend('webgl'))) {
      if (!tf.env().getBool('WEBGL_RENDER_FLOAT32_CAPABLE')) await tf.setBackend('cpu');
    } else {
      await tf.setBackend('cpu');
    }
  } catch {
    await tf.setBackend('cpu');
  }
  await tf.ready();
  backendChosen = true;
  return tf;
}

export function createBasicPitch(opts: BasicPitchOptions = {}): Transcriber {
  const load = async () => {
    lib ??= import('@spotify/basic-pitch');
    const tf = await backendReady();
    if (!model) {
      const src = opts.modelUrl ?? new URL('models/basic-pitch/model.json', document.baseURI).href;
      model = typeof src === 'string' ? tf.loadGraphModel(src) : src();
      model.catch(() => { model = null; });
    }
    return { bp: await lib, model: await model, tf };
  };
  return {
    id: 'basicpitch',
    name: 'basic-pitch',
    async load(onStatus) {
      onStatus?.('basic-pitch: загружаю модель…');
      await load();
    },
    async transcribe(rec: Recording, onStatus): Promise<TranscribeResult> {
      onStatus?.('basic-pitch: загружаю модель…');
      const { bp, model: m, tf } = await load();
      onStatus?.('basic-pitch: распознаю…');
      const t0 = performance.now();
      const x = normalize(resample(rec.samples, rec.sampleRate, SR));
      const frames: number[][] = [], onsets: number[][] = [], contours: number[][] = [];
      const basic = new bp.BasicPitch(Promise.resolve(m as any));
      await basic.evaluateModel(
        x,
        (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
        (p) => onStatus?.(`basic-pitch: ${Math.round(p * 100)}%`),
      );
      const events = bp.noteFramesToTime(
        bp.outputToNotesPoly(frames, onsets, opts.onsetThresh ?? 0.5, opts.frameThresh ?? 0.3, opts.minNoteLenFrames ?? 11),
      );
      const poly = events.map((e) => ({
        start: e.startTimeSeconds, end: e.startTimeSeconds + e.durationSeconds, midi: e.pitchMidi, amp: e.amplitude,
      }));
      // громкость каждые 10 мс — чтобы отличить новый слог от «моргания» сети
      const times = Float32Array.from({ length: Math.ceil(x.length / SR / 0.01) }, (_, i) => i * 0.01);
      const db = rmsDbAt(x, SR, times, 0.03);
      const hasDip = (t0: number, t1: number) => {
        const at = (t: number) => Math.max(0, Math.min(db.length - 1, Math.round(t / 0.01)));
        let lo = Infinity, before = -Infinity, after = -Infinity;
        for (let i = at(t0 - 0.03); i <= at(t1 + 0.03); i++) lo = Math.min(lo, db[i]);
        for (let i = at(t0 - 0.15); i < at(t0 - 0.03); i++) before = Math.max(before, db[i]);
        for (let i = at(t1 + 0.03) + 1; i <= at(t1 + 0.15); i++) after = Math.max(after, db[i]);
        return Math.min(before, after) - lo >= 6;
      };
      const notes = toMonophonic(poly, hasDip);
      return { notes, ms: Math.round(performance.now() - t0), backend: tf.getBackend() };
    },
  };
}
