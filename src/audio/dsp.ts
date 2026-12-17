// Простые операции над звуком: пересэмплирование, нормализация, громкость.

/** Пересэмплирование окном sinc (с фильтром против наложения частот). */
export function resample(x: Float32Array, srIn: number, srOut: number): Float32Array {
  if (srIn === srOut) return x.slice();
  const ratio = srOut / srIn;
  const n = Math.floor(x.length * ratio);
  const out = new Float32Array(n);
  const cutoff = Math.min(1, ratio) * 0.94; // доля от частоты Найквиста входа
  const zeroCrossings = 12;
  const half = Math.ceil(zeroCrossings / cutoff);
  for (let j = 0; j < n; j++) {
    const t = j / ratio;
    const i0 = Math.floor(t);
    let acc = 0, wsum = 0;
    for (let k = i0 - half + 1; k <= i0 + half; k++) {
      const d = t - k;
      const u = d / half;
      if (u <= -1 || u >= 1) continue;
      const win = 0.5 + 0.5 * Math.cos(Math.PI * u); // окно Ханна
      const a = Math.PI * cutoff * d;
      const s = a === 0 ? 1 : Math.sin(a) / a;
      const w = s * win;
      wsum += w;
      if (k >= 0 && k < x.length) acc += x[k] * w;
    }
    out[j] = wsum > 0 ? acc / wsum : 0;
  }
  return out;
}

/** Убирает постоянную составляющую и приводит пик к уровню peak. */
export function normalize(x: Float32Array, peak = 0.9): Float32Array {
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= x.length || 1;
  let max = 0;
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - mean));
  const g = max > 1e-6 ? peak / max : 1;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = (x[i] - mean) * g;
  return out;
}

/** Громкость (дБ) в окне вокруг каждого момента времени. */
export function rmsDbAt(x: Float32Array, sr: number, times: Float32Array, winSec = 0.032): Float32Array {
  const half = Math.max(1, Math.round((winSec * sr) / 2));
  const out = new Float32Array(times.length);
  for (let i = 0; i < times.length; i++) {
    const c = Math.round(times[i] * sr);
    const a = Math.max(0, c - half), b = Math.min(x.length, c + half);
    let s = 0;
    for (let k = a; k < b; k++) s += x[k] * x[k];
    out[i] = 10 * Math.log10(Math.max(s / Math.max(1, b - a), 1e-14));
  }
  return out;
}
