// Ритм: притяжка начал и длительностей нот к сетке (размер 4/4).
// Время внутри доли считается в «тиках»: 12 тиков на долю — так ровно
// делятся и шестнадцатые (3 тика), и триоли восьмыми (4 тика).
import type { Note } from './types';

export const TPB = 12;          // тиков на долю (четверть)
export const TICKS_PER_BAR = 48; // 4/4

export type Grid = 'off' | '8' | '16' | 'auto';

export interface Tempo {
  bpm: number;
  /** Время (с, от начала записи) первой доли первого такта. */
  beat0: number;
  /** Записано под метроном: темп и доли известны точно. */
  fromMetronome: boolean;
}

export interface RhythmNote extends Note {
  tick: number;   // начало от beat0, тики
  ticks: number;  // длительность, тики
}

const beatSec = (bpm: number) => 60 / bpm;

/** Средняя квадратичная ошибка начал нот относительно сетки шагом stepSec. */
function gridError(onsets: number[], beat0: number, stepSec: number): number {
  let e = 0;
  for (const t of onsets) {
    const x = (t - beat0) / stepSec;
    const d = (x - Math.round(x)) * stepSec;
    e += Math.min(d * d, 0.06 * 0.06);
  }
  return onsets.length ? e / onsets.length : 0;
}

/** Уточняет фазу сетки (задержки микрофона, привычка петь чуть раньше/позже). */
export function refinePhase(notes: Note[], tempo: Tempo, range = 0.07): Tempo {
  const onsets = notes.map((n) => n.start);
  if (onsets.length < 2) return tempo;
  const step = beatSec(tempo.bpm) / 4;
  let best = tempo.beat0, bestE = Infinity;
  for (let d = -range; d <= range + 1e-9; d += 0.004) {
    const e = gridError(onsets, tempo.beat0 + d, step) + d * d * 0.02; // небольшое предпочтение «как есть»
    if (e < bestE) { bestE = e; best = tempo.beat0 + d; }
  }
  return { ...tempo, beat0: best };
}

/**
 * Оценка темпа без метронома. Ищем темп 60–180, при котором начала нот
 * лучше всего ложатся на сетку шестнадцатых. Ошибка считается в долях шага сетки,
 * поэтому из двух подходящих темпов (например, 75 и 150) выигрывает более медленный.
 * Неоднозначность «вдвое быстрее/медленнее» неустранима — в интерфейсе есть кнопки ×2 и ÷2.
 */
export function estimateTempo(notes: Note[]): Tempo | null {
  const onsets = notes.map((n) => n.start);
  if (onsets.length < 4) return null;
  let best: Tempo | null = null, bestScore = Infinity;
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const step = beatSec(bpm) / 4; // шестнадцатые
    for (let ph = 0; ph < step; ph += step / 24) {
      const e = gridError(onsets, onsets[0] - ph, step);
      // относительная ошибка (в долях шага) + мягкое предпочтение темпов около 100
      const score = Math.sqrt(e) / step + 0.04 * Math.log2(bpm / 100) ** 2;
      if (score < bestScore) { bestScore = score; best = { bpm, beat0: onsets[0] - ph, fromMetronome: false }; }
    }
  }
  if (!best) return null;
  // первый такт начинается с ближайшей к первой ноте доли
  const b = beatSec(best.bpm);
  const k = Math.round((onsets[0] - best.beat0) / b);
  return { ...best, bpm: Math.round(best.bpm), beat0: best.beat0 + k * b };
}

const NICE = [3, 6, 9, 12, 18, 24, 36, 48];

/** Притягивает ноты к сетке. Ноты, которым не осталось места, вливаются в соседнюю. */
export function quantize(notes: Note[], tempo: Tempo, grid: Grid): RhythmNote[] {
  const b = beatSec(tempo.bpm);
  const toTick = (t: number) => ((t - tempo.beat0) / b) * TPB;
  const toSec = (tick: number) => tempo.beat0 + (tick / TPB) * b;
  const xs = notes.map((n) => toTick(n.start));

  // шаг сетки для каждой доли
  const stepFor = new Map<number, number>();
  const baseStep = grid === '8' ? 6 : 3;
  if (grid === 'auto') {
    const byBeat = new Map<number, number[]>();
    xs.forEach((x) => {
      const beat = Math.floor((x + 1.5) / TPB);
      byBeat.set(beat, [...(byBeat.get(beat) ?? []), x]);
    });
    for (const [beat, list] of byBeat) {
      const err = (step: number) => list.reduce((s, x) => s + (x - Math.round(x / step) * step) ** 2, 0);
      // триоли — только если внутри доли хотя бы две ноты и они явно лучше ложатся на триоли
      if (list.length >= 2 && err(4) < err(3) * 0.5 && err(4) < err(6)) stepFor.set(beat, 4);
    }
  }
  const step = (x: number) => (grid === 'auto' ? stepFor.get(Math.floor((x + 1.5) / TPB)) ?? baseStep : baseStep);
  const snap = (x: number) => { const s = step(x); return Math.round(x / s) * s; };

  const out: RhythmNote[] = [];
  notes.forEach((n, i) => {
    let tick = snap(xs[i]);
    const prev = out[out.length - 1];
    if (prev && tick <= prev.tick) {
      const pushed = prev.tick + step(xs[i]);
      if (pushed < toTick(n.end)) tick = pushed;
      else { prev.end = Math.max(prev.end, n.end); return; } // нота слишком короткая для сетки
    }
    out.push({ ...n, tick, ticks: 0 });
  });
  out.forEach((n, i) => {
    const s = step(n.tick);
    // спетые ноты обычно короче записанных: длительность берём ближайшую «нотную»
    // (1/16, 1/8, 1/8., 1/4, …) с запасом вверх
    const raw = (toTick(n.end) - n.tick) * 1.12;
    const dur = NICE.reduce((best, c) => (Math.abs(Math.log(c / raw)) < Math.abs(Math.log(best / raw)) ? c : best), NICE[0]);
    let endTick = n.tick + Math.max(s, dur);
    const next = out[i + 1];
    if (next) {
      // короткий зазор (меньше половины восьмой) — это не пауза, а смена слога
      const gapSec = next.start - n.end;
      if (gapSec < beatSec(tempo.bpm) / 4 || next.tick - endTick < s) endTick = next.tick;
      endTick = Math.min(endTick, next.tick);
    }
    n.ticks = Math.max(1, endTick - n.tick);
    n.start = toSec(n.tick);
    n.end = toSec(n.tick + n.ticks);
  });
  return out;
}

const SUB16 = ['', ' е', ' и', ' а'];
/** «2.3 и» — такт 2, доля 3, вторая восьмая. */
export function positionLabel(tick: number): string {
  const bar = Math.floor(tick / TICKS_PER_BAR) + 1;
  const inBar = tick - (bar - 1) * TICKS_PER_BAR;
  const beat = Math.floor(inBar / TPB) + 1;
  const sub = inBar - (beat - 1) * TPB;
  let s = '';
  if (sub % 3 === 0) s = SUB16[sub / 3];
  else if (sub % 4 === 0) s = sub === 4 ? ' ⅓' : ' ⅔';
  else s = ` +${sub}`;
  return `${bar}.${beat}${s}`;
}

const VALUES: [number, string][] = [
  [48, '1'], [36, '1/2.'], [24, '1/2'], [18, '1/4.'], [12, '1/4'], [9, '1/8.'], [8, '1/4т'],
  [6, '1/8'], [4, '1/8т'], [3, '1/16'],
];
/** Длительность нотами: «1/8», «1/4.», «1/8т» (триоль). */
export function valueLabel(ticks: number): string {
  const exact = VALUES.find(([t]) => t === ticks);
  if (exact) return exact[1];
  const parts: string[] = [];
  let rest = ticks;
  for (const [t, name] of VALUES) {
    if (name.endsWith('.') || name.endsWith('т')) continue;
    while (rest >= t) { parts.push(name); rest -= t; }
  }
  return parts.join('+') || `${ticks}/48`;
}

/** Темп задан (человеком), ищем только положение долей. */
export function tempoForBpm(notes: Note[], bpm: number): Tempo | null {
  const onsets = notes.map((n) => n.start);
  if (!onsets.length) return null;
  const step = beatSec(bpm) / 4;
  let best = 0, bestE = Infinity;
  for (let ph = 0; ph < step; ph += step / 24) {
    const e = gridError(onsets, onsets[0] - ph, step);
    if (e < bestE) { bestE = e; best = ph; }
  }
  const b = beatSec(bpm);
  const beat0 = onsets[0] - best;
  return { bpm, beat0: beat0 + Math.round((onsets[0] - beat0) / b) * b, fromMetronome: false };
}
