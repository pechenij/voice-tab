// Нарезка кривой высоты тона на ноты. Общая для SwiftF0 и pitchy.
//
// Шаги:
//  1. Отбираем «звучащие» кадры: уверенность детектора и громкость выше порога.
//  2. Исправляем ошибки на октаву (одиночные скачки ровно на ±12 полутонов).
//  3. Заделываем короткие провалы детектора внутри ноты.
//  4. Оцениваем общий сдвиг строя голоса (поёт на 30 центов ниже — не беда).
//  5. Делим на фразы по паузам и по провалам громкости (начало нового слога:
//     «та-та-та» на одной высоте — это разные ноты).
//  6. Внутри фразы подбираем ступенчатую мелодию алгоритмом Витерби: смена ноты
//     «стоит штраф», поэтому вибрато (качание туда-обратно) не дробит ноту,
//     а настоящая смена высоты, которая держится, — дробит.
//  7. Слишком короткие кусочки (подъезды к ноте, переходы) присоединяем
//     к соседней ноте; высоту ноты берём по её устойчивой части.

import type { Note, PitchTrack } from './types';
import { hzToMidi } from '../music';

export interface SegmentParams {
  confThreshold: number;   // минимальная уверенность детектора
  silenceDb: number;       // тише, чем (самый громкий кадр + silenceDb) — тишина
  fminHz: number;
  fmaxHz: number;
  fillGapMs: number;       // провалы детектора короче этого внутри ноты заделываем
  smoothMs: number;        // медианное сглаживание кривой
  octaveFix: boolean;
  autoTuning: boolean;     // подстраиваться под общий сдвиг строя голоса
  onsetDipDb: number;      // провал громкости, считающийся началом нового слога
  onsetWindowMs: number;   // окно поиска провала громкости
  sigma: number;           // допуск отклонения высоты внутри ноты, полутоны
  switchPenalty: number;   // «цена» смены ноты в алгоритме Витерби
  minNoteMs: number;       // короче — не самостоятельная нота
  glideMaxMs: number;      // подъезд к ноте может длиться до стольких мс
  glideRange: number;      // ...и менять высоту хотя бы на столько полутонов
}

export const DEFAULT_PARAMS: SegmentParams = {
  confThreshold: 0.5,
  silenceDb: -40,
  fminHz: 65,
  fmaxHz: 1600,
  fillGapMs: 35,
  smoothMs: 40,
  octaveFix: true,
  autoTuning: true,
  onsetDipDb: 6,
  onsetWindowMs: 120,
  sigma: 0.45,
  switchPenalty: 7,
  minNoteMs: 70,
  glideMaxMs: 160,
  glideRange: 0.7,
};

export interface SegmentResult {
  notes: Note[];
  tuningCents: number;
  /** Сглаженная кривая в полутонах (NaN — нет тона), для графика. */
  midi: Float32Array;
}

function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function segmentNotes(track: PitchTrack, params: Partial<SegmentParams> = {}): SegmentResult {
  const p = { ...DEFAULT_PARAMS, ...params };
  const n = track.hz.length;
  const hopMs = track.hopSec * 1000;
  const frames = (ms: number) => Math.max(1, Math.round(ms / hopMs));
  const midi = new Float32Array(n).fill(NaN);
  if (n === 0) return { notes: [], tuningCents: 0, midi };

  // 1. Звучащие кадры
  const sortedDb = Array.from(track.rmsDb).sort((a, b) => a - b);
  const loudDb = sortedDb[Math.floor(sortedDb.length * 0.98)] ?? 0;
  const gateDb = loudDb + p.silenceDb;
  for (let i = 0; i < n; i++) {
    const f = track.hz[i];
    if (track.conf[i] >= p.confThreshold && f >= p.fminHz && f <= p.fmaxHz && track.rmsDb[i] >= gateDb) {
      midi[i] = hzToMidi(f);
    }
  }

  // 2. Ошибки на октаву: сравниваем с медианой соседей
  if (p.octaveFix) {
    const w = frames(150);
    const fixed = midi.slice();
    for (let i = 0; i < n; i++) {
      if (isNaN(midi[i])) continue;
      const nb: number[] = [];
      for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) if (!isNaN(midi[k])) nb.push(midi[k]);
      const ref = median(nb);
      const d = midi[i] - ref;
      if (Math.abs(d - 12) < 1.5) fixed[i] = midi[i] - 12;
      else if (Math.abs(d + 12) < 1.5) fixed[i] = midi[i] + 12;
    }
    midi.set(fixed);
  }

  // 3. Заделываем короткие провалы, если высота по краям почти одна
  const maxGap = Math.max(1, Math.floor(p.fillGapMs / hopMs));
  for (let i = 1; i < n; i++) {
    if (!isNaN(midi[i]) || isNaN(midi[i - 1])) continue;
    let j = i;
    while (j < n && isNaN(midi[j])) j++;
    if (j < n && j - i <= maxGap && Math.abs(midi[j] - midi[i - 1]) < 1) {
      for (let k = i; k < j; k++) midi[k] = midi[i - 1] + ((midi[j] - midi[i - 1]) * (k - i + 1)) / (j - i + 1);
    }
    i = j;
  }

  // Медианное сглаживание внутри непрерывных участков
  {
    const half = Math.floor(frames(p.smoothMs) / 2);
    if (half > 0) {
      const src = midi.slice();
      for (let i = 0; i < n; i++) {
        if (isNaN(src[i])) continue;
        const nb: number[] = [];
        for (let k = i - 1; k >= Math.max(0, i - half) && !isNaN(src[k]); k--) nb.push(src[k]);
        for (let k = i; k <= Math.min(n - 1, i + half) && !isNaN(src[k]); k++) nb.push(src[k]);
        midi[i] = median(nb);
      }
    }
  }

  // 4. Общий сдвиг строя (круговое среднее дробной части)
  let tuning = 0;
  if (p.autoTuning) {
    let sx = 0, sy = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (isNaN(midi[i])) continue;
      const a = 2 * Math.PI * (midi[i] - Math.round(midi[i]));
      const w = track.conf[i];
      sx += w * Math.cos(a); sy += w * Math.sin(a); cnt++;
    }
    if (cnt >= 20 && Math.hypot(sx, sy) / cnt > 0.15) tuning = Math.atan2(sy, sx) / (2 * Math.PI);
  }
  const tuned = midi.map((v) => v - tuning);

  // 5. Фразы: непрерывные звучащие участки, разрезанные по провалам громкости
  const db = track.rmsDb;
  const dipW = frames(p.onsetWindowMs);
  const minLen = frames(p.minNoteMs);
  const pieces: [number, number][] = []; // [начало, конец) в кадрах
  for (let i = 0; i < n; ) {
    if (isNaN(tuned[i])) { i++; continue; }
    let j = i;
    while (j < n && !isNaN(tuned[j])) j++;
    // провалы громкости внутри [i, j)
    let start = i;
    let lastCut = i;
    for (let k = i + 1; k < j - 1; k++) {
      if (!(db[k] <= db[k - 1] && db[k] <= db[k + 1])) continue;
      let before = -Infinity, after = -Infinity;
      for (let q = Math.max(i, k - dipW); q < k; q++) before = Math.max(before, db[q]);
      for (let q = k + 1; q <= Math.min(j - 1, k + dipW); q++) after = Math.max(after, db[q]);
      const depth = Math.min(before, after) - db[k];
      if (depth >= p.onsetDipDb && k - lastCut >= minLen && j - k >= minLen) {
        pieces.push([start, k]);
        start = k;
        lastCut = k;
      }
    }
    pieces.push([start, j]);
    i = j;
  }

  // 6–7. Витерби внутри каждого куска и сборка нот
  const notes: Note[] = [];
  const wf = hopMs / 10; // стоимости нормированы на кадр 10 мс
  const cap = 8;
  for (const [a, b] of pieces) {
    const len = b - a;
    let lo = Infinity, hi = -Infinity;
    for (let i = a; i < b; i++) { lo = Math.min(lo, tuned[i]); hi = Math.max(hi, tuned[i]); }
    const s0 = Math.floor(lo) - 1, S = Math.ceil(hi) + 1 - s0 + 1;
    const cost = new Float64Array(S);
    const back = new Int32Array(len * S);
    const em = (i: number, s: number) => {
      const d = tuned[i] - (s0 + s);
      return Math.min((d * d) / (2 * p.sigma * p.sigma), cap) * wf;
    };
    for (let s = 0; s < S; s++) cost[s] = em(a, s);
    const next = new Float64Array(S);
    for (let t = 1; t < len; t++) {
      let best = 0;
      for (let s = 1; s < S; s++) if (cost[s] < cost[best]) best = s;
      for (let s = 0; s < S; s++) {
        const stay = cost[s], jump = cost[best] + p.switchPenalty;
        if (stay <= jump) { next[s] = stay; back[t * S + s] = s; } else { next[s] = jump; back[t * S + s] = best; }
        next[s] += em(a + t, s);
      }
      cost.set(next);
    }
    const path = new Int32Array(len);
    let bs = 0;
    for (let s = 1; s < S; s++) if (cost[s] < cost[bs]) bs = s;
    for (let t = len - 1; t >= 0; t--) { path[t] = bs; if (t > 0) bs = back[t * S + bs]; }

    // отрезки с одинаковой нотой
    let segs: { a: number; b: number }[] = [];
    for (let t = 0; t < len; ) {
      let u = t;
      while (u < len && path[u] === path[t]) u++;
      segs.push({ a: a + t, b: a + u });
      t = u;
    }
    const segMedian = (s: { a: number; b: number }) => {
      const v: number[] = [];
      for (let i = s.a; i < s.b; i++) v.push(tuned[i]);
      return median(v);
    };
    // короткие кусочки присоединяем к ближайшей по высоте соседней ноте
    while (segs.length > 1) {
      let k = -1;
      for (let i = 0; i < segs.length; i++) {
        const L = segs[i].b - segs[i].a;
        if (L < minLen && (k < 0 || L < segs[k].b - segs[k].a)) k = i;
      }
      if (k < 0) break;
      const m = segMedian(segs[k]);
      const left = k > 0 ? Math.abs(segMedian(segs[k - 1]) - m) : Infinity;
      const right = k < segs.length - 1 ? Math.abs(segMedian(segs[k + 1]) - m) : Infinity;
      if (left <= right) segs[k - 1].b = segs[k].b; else segs[k + 1].a = segs[k].a;
      segs.splice(k, 1);
    }
    // подъезды и съезды: короткий кусок, где высота заметно «плывёт»,
    // и он ведёт к соседней ноте, — часть этой ноты, а не отдельная нота
    const glideLen = frames(p.glideMaxMs);
    for (let changed = true; changed && segs.length > 1; ) {
      changed = false;
      for (let k = 0; k < segs.length; k++) {
        const s = segs[k];
        if (s.b - s.a > glideLen) continue;
        let lo2 = Infinity, hi2 = -Infinity;
        for (let i = s.a; i < s.b; i++) { lo2 = Math.min(lo2, tuned[i]); hi2 = Math.max(hi2, tuned[i]); }
        if (hi2 - lo2 < p.glideRange) continue;
        const dNext = k < segs.length - 1 ? Math.abs(tuned[s.b - 1] - segMedian(segs[k + 1])) : Infinity;
        const dPrev = k > 0 ? Math.abs(tuned[s.a] - segMedian(segs[k - 1])) : Infinity;
        if (Math.min(dNext, dPrev) > 1) continue;
        if (dNext <= dPrev) segs[k + 1].a = s.a; else segs[k - 1].b = s.b;
        segs.splice(k, 1);
        changed = true;
        break;
      }
    }
    if (segs.length === 1 && len < minLen) segs = [];

    // высота по устойчивой части: без начала (подъезд) и самого конца
    let prev: Note | null = null;
    for (const s of segs) {
      const L = s.b - s.a;
      const ca = s.a + Math.floor(L * 0.25), cb = s.b - Math.floor(L * 0.1);
      const v: number[] = [];
      for (let i = ca; i < Math.max(cb, ca + 1); i++) v.push(tuned[i]);
      const m = median(v);
      const r = Math.round(m);
      let c = 0;
      for (let i = s.a; i < s.b; i++) c += track.conf[i];
      const note: Note = {
        start: track.times[s.a] - track.hopSec / 2,
        end: track.times[s.b - 1] + track.hopSec / 2,
        midi: r,
        cents: Math.round((m - r) * 100),
        conf: c / L,
        legato: prev !== null, // продолжение без паузы и без нового слога
      };
      if (prev && prev.midi === note.midi && Math.abs(prev.end - note.start) < 1e-6) {
        prev.end = note.end; // после округления высоты оказались одной нотой
      } else {
        notes.push(note);
        prev = note;
      }
    }
  }
  for (const nt of notes) nt.start = Math.max(0, nt.start);
  return { notes, tuningCents: Math.round(tuning * 100), midi };
}
