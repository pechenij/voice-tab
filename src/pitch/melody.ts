// Музыкальная «чистка» мелодии после распознавания (для любого модуля):
//  1. упрощение — короткие проходные ноты, которыми голос перетекает
//     в соседнюю ноту, вливаются в неё;
//  2. определение тональности по нотам (профили Крумхансла — Кесслер);
//  3. притяжка нот вне гаммы к ближайшей ноте гаммы.
import type { Note } from './types';

export type Detail = 'detailed' | 'medium' | 'simple';
export type Mode = 'major' | 'minor';

export interface Key { tonic: number; mode: Mode } // tonic — 0..11, 0 = C

export interface MelodySettings {
  detail: Detail;
  snapToScale: boolean;
  key: Key | 'auto';
}

export const DEFAULT_MELODY: MelodySettings = { detail: 'medium', snapToScale: true, key: 'auto' };

/** Короче этого (мс) связная нота считается проходной. */
const ORNAMENT_MS: Record<Detail, number> = { detailed: 0, medium: 120, simple: 200 };

const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10];
const PROFILE: Record<Mode, number[]> = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};

const TONIC_RU = ['До', 'До-диез', 'Ре', 'Ми-бемоль', 'Ми', 'Фа', 'Фа-диез', 'Соль', 'Ля-бемоль', 'Ля', 'Си-бемоль', 'Си'];
const TONIC_EN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function keyName(k: Key): string {
  return `${TONIC_RU[k.tonic]} ${k.mode === 'major' ? 'мажор' : 'минор'} (${TONIC_EN[k.tonic]}${k.mode === 'minor' ? 'm' : ''})`;
}

export const ALL_KEYS: Key[] = (['minor', 'major'] as Mode[]).flatMap((mode) =>
  Array.from({ length: 12 }, (_, i) => ({ tonic: (i + 9) % 12, mode })),
);

export const keyId = (k: Key) => `${k.tonic}-${k.mode}`;

export function scalePcs(k: Key): Set<number> {
  return new Set((k.mode === 'major' ? MAJOR_STEPS : MINOR_STEPS).map((s) => (s + k.tonic) % 12));
}

const pc = (m: number) => ((Math.round(m) % 12) + 12) % 12;
const dur = (n: Note) => n.end - n.start;

/** Вливает короткие связные ноты в соседей. */
export function simplify(notes: Note[], detail: Detail): Note[] {
  const minDur = ORNAMENT_MS[detail] / 1000;
  const out = notes.map((n) => ({ ...n }));
  if (minDur <= 0) return out;
  for (;;) {
    let k = -1;
    for (let i = 0; i < out.length; i++) {
      const n = out[i];
      const linked = n.legato || out[i + 1]?.legato;
      if (linked && dur(n) < minDur && (k < 0 || dur(n) < dur(out[k]))) k = i;
    }
    if (k < 0) break;
    const n = out[k];
    const prev = n.legato ? out[k - 1] : undefined;
    const next = out[k + 1]?.legato ? out[k + 1] : undefined;
    // в более длинного соседа (он «главный»)
    const intoPrev = prev && (!next || dur(prev) >= dur(next));
    if (intoPrev) prev!.end = n.end;
    else { next!.start = n.start; next!.legato = n.legato; }
    out.splice(k, 1);
  }
  return out;
}

/** Тональность по нотам: длинные ноты и последняя нота весят больше. */
export function detectKey(notes: Note[]): Key {
  const h = new Array(12).fill(0);
  notes.forEach((n, i) => {
    h[pc(n.midi)] += Math.sqrt(Math.max(0.05, dur(n))) * (i === notes.length - 1 ? 1.5 : 1);
  });
  if (notes.length === 0) return { tonic: 9, mode: 'minor' };
  const corr = (a: number[], b: number[]) => {
    const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return da && db ? num / Math.sqrt(da * db) : 0;
  };
  const last = pc(notes[notes.length - 1].midi);
  let best: Key = { tonic: 9, mode: 'minor' }, bestScore = -Infinity;
  for (const k of ALL_KEYS) {
    const prof = PROFILE[k.mode].map((_, i) => PROFILE[k.mode][(i - k.tonic + 12) % 12]);
    // какая доля спетого (по длительности) попадает в гамму: тональность,
    // в которую не влезают спетые ноты, — плохая (важно для пентатоники и блюза)
    const pcs = scalePcs(k);
    let inside = 0, total = 0;
    for (let i = 0; i < 12; i++) { total += h[i]; if (pcs.has(i)) inside += h[i]; }
    // соло чаще всего заканчивается на тонике
    const score = corr(h, prof) + 1.5 * (total ? inside / total : 0) + (last === k.tonic ? 0.08 : 0);
    if (score > bestScore) { bestScore = score; best = k; }
  }
  return best;
}

/** Притягивает ноты вне гаммы к ближайшей ноте гаммы. */
export function snapToKey(notes: Note[], key: Key): Note[] {
  const pcs = scalePcs(key);
  return notes.map((n, i) => {
    if (pcs.has(pc(n.midi))) return { ...n };
    const down = n.midi - 1, up = n.midi + 1; // в мажоре/миноре соседи хроматической ноты — ноты гаммы
    const cents = n.cents ?? 0;
    let target: number;
    if (Math.abs(cents) >= 10) target = cents < 0 ? down : up;
    else {
      // спето ровно посередине — выбираем направление, куда идёт мелодия
      const ref = notes[i + 1]?.midi ?? notes[i - 1]?.midi ?? n.midi;
      target = Math.abs(up - ref) < Math.abs(down - ref) ? up : down;
    }
    if (!pcs.has(pc(target))) target = target === up ? down : up;
    return { ...n, midi: target, sungMidi: n.midi, cents: cents + (n.midi - target) * 100 };
  });
}

/** Склеивает соседние связные ноты одинаковой высоты (например, после притяжки). */
function mergeSame(notes: Note[]): Note[] {
  const out: Note[] = [];
  for (const n of notes) {
    const p = out[out.length - 1];
    if (p && n.legato && p.midi === n.midi) p.end = n.end;
    else out.push({ ...n });
  }
  return out;
}

export interface CleanResult { notes: Note[]; key: Key; autoKey: Key }

export function cleanMelody(raw: Note[], s: MelodySettings): CleanResult {
  let notes = simplify(raw, s.detail);
  const autoKey = detectKey(notes);
  const key = s.key === 'auto' ? autoKey : s.key;
  if (s.snapToScale) notes = simplify(mergeSame(snapToKey(notes, key)), s.detail);
  return { notes, key, autoKey };
}
