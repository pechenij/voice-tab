// Синтез звука электрогитары (чистый звук) по нотам.
// Метод Карплуса — Стронга: «щипок» — короткий шум в линии задержки длиной в период
// струны; при каждом обороте он немного сглаживается и затухает, как настоящая струна.
// Сэмплы не нужны, всё считается на телефоне за доли секунды.
import type { Note, Recording } from '../pitch/types';
import { midiToHz } from '../music';

/** Диапазон гитары: E2 (открытая 6-я) … D6 (22-й лад 1-й струны). */
export const GUITAR_LOW = 40;
export const GUITAR_HIGH = 86;

/** Переносит ноту на октаву, если гитара так низко или высоко не играет. */
export function toGuitarRange(midi: number): number {
  let m = midi;
  while (m < GUITAR_LOW) m += 12;
  while (m > GUITAR_HIGH) m -= 12;
  return m;
}

/** Один щипок струны, добавляется в out начиная с отсчёта start. */
function pluck(out: Float32Array, start: number, length: number, hz: number, sr: number, seed: number) {
  // задержка петли = N + 0.5 (сглаживание) + дробная часть (фазовый фильтр) — так нота строит точно
  let delay = sr / hz - 0.5;
  let N = Math.floor(delay);
  let frac = delay - N;
  if (frac < 0.1) { N -= 1; frac += 1; }
  const C = (1 - frac) / (1 + frac);
  const buf = new Float32Array(N);

  // начальный «щипок»: шум, слегка смягчённый (медиатор) и с учётом места щипка
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  let lp = 0;
  for (let i = 0; i < N; i++) { lp += 0.55 * (rand() - lp); buf[i] = lp; }
  const pickPos = Math.max(1, Math.round(N * 0.13)); // щипок ближе к подставке
  const tmp = buf.slice();
  for (let i = 0; i < N; i++) buf[i] = tmp[i] - tmp[(i - pickPos + N) % N];
  let mean = 0;
  for (let i = 0; i < N; i++) mean += buf[i];
  mean /= N;
  let peak = 1e-9;
  for (let i = 0; i < N; i++) { buf[i] -= mean; peak = Math.max(peak, Math.abs(buf[i])); }
  for (let i = 0; i < N; i++) buf[i] /= peak;

  // затухание: низкие ноты звучат дольше
  const t60 = Math.max(1.2, 6 - (hz / 1000) * 4);
  const g = Math.pow(0.001, 1 / (hz * t60));

  let ptr = 0, prev = 0, x1 = 0, y1 = 0;
  const fade = Math.round(0.025 * sr); // мягкое глушение в конце ноты
  for (let i = 0; i < length && start + i < out.length; i++) {
    const s = buf[ptr];
    const f = g * 0.5 * (s + prev);
    prev = s;
    const ap = C * f + x1 - C * y1;
    x1 = f; y1 = ap;
    buf[ptr] = ap;
    ptr = ptr + 1 === N ? 0 : ptr + 1;
    const env = i > length - fade ? (length - i) / fade : 1;
    out[start + i] += s * env;
  }
}

/** Рендер нот гитарным звуком. Каждая нота звучит до начала следующей (одноголосие). */
export function renderGuitar(notes: Note[], sr: number, totalSec?: number): Float32Array {
  const end = Math.max(totalSec ?? 0, ...notes.map((n) => n.end + 1.5), 0.5);
  const out = new Float32Array(Math.ceil(end * sr));
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  sorted.forEach((n, i) => {
    const start = Math.round(n.start * sr);
    const ring = n.end - n.start + 0.12; // чуть дольше спетого — как отпущенная струна
    const next = sorted[i + 1]?.start ?? Infinity;
    const stopSec = Math.min(n.start + ring, next);
    const len = Math.max(Math.round(0.03 * sr), Math.round((stopSec - n.start) * sr));
    pluck(out, start, len, midiToHz(toGuitarRange(n.midi)), sr, 1234 + i * 7919);
  });
  // тембр звукоснимателя: мягкий срез верхов и лёгкое насыщение
  let lp = 0;
  const a = 1 - Math.exp((-2 * Math.PI * 4500) / sr);
  for (let i = 0; i < out.length; i++) {
    lp += a * (out[i] - lp);
    out[i] = Math.tanh(lp * 1.3) / Math.tanh(1.3);
  }
  return out;
}

/** Тихие щелчки на долях (акцент на первой доле такта). */
function addClicks(out: Float32Array, sr: number, bpm: number, beat0: number, fromBeat: number) {
  const len = Math.round(0.02 * sr);
  const b = 60 / bpm;
  let seed = 5;
  for (let k = fromBeat; ; k++) {
    const t = beat0 + k * b;
    if (t < 0) continue;
    const s0 = Math.round(t * sr);
    if (s0 >= out.length) break;
    const amp = ((k % 4) + 4) % 4 === 0 ? 0.22 : 0.12;
    let lp = 0;
    for (let i = 0; i < len && s0 + i < out.length; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const n = seed / 1073741824 - 1;
      lp += 0.5 * (n - lp);
      out[s0 + i] += (n - lp) * amp * Math.exp(-i / (len / 5));
    }
  }
}

export interface ClickTrack { bpm: number; beat0: number; countIn: number }

/** Гитара отдельно или вместе с голосом, по желанию с метрономом. Пик приводится к 0.9. */
export function guitarTrack(notes: Note[], voice: Recording, withVoice: boolean, clicks?: ClickTrack): Recording {
  const sr = voice.sampleRate;
  const g = renderGuitar(notes, sr, voice.samples.length / sr);
  if (clicks) addClicks(g, sr, clicks.bpm, clicks.beat0, -clicks.countIn);
  if (withVoice) {
    let vp = 1e-9;
    for (let i = 0; i < voice.samples.length; i++) vp = Math.max(vp, Math.abs(voice.samples[i]));
    for (let i = 0; i < voice.samples.length && i < g.length; i++) g[i] = g[i] * 0.75 + (voice.samples[i] / vp) * 0.55;
  }
  let pk = 1e-9;
  for (let i = 0; i < g.length; i++) pk = Math.max(pk, Math.abs(g[i]));
  for (let i = 0; i < g.length; i++) g[i] *= 0.9 / pk;
  return { samples: g, sampleRate: sr };
}
