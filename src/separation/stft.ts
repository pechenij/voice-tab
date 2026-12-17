// Спектр (STFT) и обратное преобразование ровно так, как в Demucs (htdemucs.py: _spec/_ispec,
// spec.py: spectro/ispectro → torch.stft/istft с normalized=True, center=True, окно Ханна).

export class FFT {
  private rev: Uint32Array;
  private cos: Float64Array;
  private sin: Float64Array;
  constructor(public n: number) {
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / n); this.sin[i] = Math.sin((2 * Math.PI * i) / n); }
  }
  /** Прямое (sign=-1) или обратное (sign=+1, без деления на n) БПФ на месте. */
  transform(re: Float64Array, im: Float64Array, sign: -1 | 1) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * step], s = sign * this.sin[k * step];
          const a = start + k, b = a + half;
          const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

export const NFFT = 4096;
export const HOP = 1024;
const fft = new FFT(NFFT);
const WINDOW = Float64Array.from({ length: NFFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT)); // периодическое окно Ханна

/** Отражение без повтора крайнего отсчёта (как mode="reflect" в torch). */
function reflectPad(x: Float32Array, left: number, right: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n + left + right);
  for (let i = 0; i < out.length; i++) {
    let j = i - left;
    while (j < 0 || j >= n) j = j < 0 ? -j : 2 * (n - 1) - j;
    out[i] = x[j];
  }
  return out;
}

/**
 * Спектр одного канала по правилам HTDemucs._spec: длина le = ceil(N/1024) кадров, 2048 частот.
 * Возвращает [re, im] размером [2048 * le], индекс = f * le + t.
 */
export function demucsSpec(x: Float32Array): { re: Float32Array; im: Float32Array; frames: number } {
  const le = Math.ceil(x.length / HOP);
  const pad = (HOP / 2) * 3;
  const padded = reflectPad(x, pad, pad + le * HOP - x.length);
  const centered = reflectPad(padded, NFFT / 2, NFFT / 2); // center=True
  const bins = NFFT / 2;
  const re = new Float32Array(bins * le), im = new Float32Array(bins * le);
  const fr = new Float64Array(NFFT), fi = new Float64Array(NFFT);
  const norm = 1 / Math.sqrt(NFFT); // normalized=True
  for (let t = 0; t < le; t++) {
    const start = (t + 2) * HOP; // в Demucs берутся кадры 2..2+le
    for (let i = 0; i < NFFT; i++) { fr[i] = centered[start + i] * WINDOW[i]; fi[i] = 0; }
    fft.transform(fr, fi, -1);
    for (let f = 0; f < bins; f++) { re[f * le + t] = fr[f] * norm; im[f * le + t] = fi[f] * norm; }
  }
  return { re, im, frames: le };
}

/** Обратное преобразование по правилам HTDemucs._ispec (вход — 2048 частот × le кадров). */
export function demucsISpec(re: Float32Array, im: Float32Array, frames: number, length: number): Float32Array {
  // добавляем нулевую последнюю частоту и по 2 пустых кадра с каждой стороны
  const le = frames;
  const T = le + 4;
  const pad = (HOP / 2) * 3;
  const olaLen = NFFT + HOP * (T - 1);
  const y = new Float64Array(olaLen), env = new Float64Array(olaLen);
  const fr = new Float64Array(NFFT), fi = new Float64Array(NFFT);
  const scale = Math.sqrt(NFFT) / NFFT; // normalized=True и деление обратного БПФ на n
  const bins = NFFT / 2;
  for (let t = 0; t < T; t++) {
    const src = t - 2;
    fr.fill(0); fi.fill(0);
    if (src >= 0 && src < le) {
      for (let f = 0; f < bins; f++) {
        const k = f * le + src;
        fr[f] = re[k]; fi[f] = im[k];
      }
      // сопряжённая симметрия для вещественного сигнала (частота 2048 = 0)
      fi[0] = 0;
      for (let f = 1; f < bins; f++) { fr[NFFT - f] = fr[f]; fi[NFFT - f] = -fi[f]; }
      fft.transform(fr, fi, 1);
    }
    const off = t * HOP;
    for (let i = 0; i < NFFT; i++) {
      y[off + i] += fr[i] * scale * WINDOW[i];
      env[off + i] += WINDOW[i] * WINDOW[i];
    }
  }
  const out = new Float32Array(length);
  const start = NFFT / 2 + pad; // center=True обрезает NFFT/2, затем срез [pad : pad+length]
  for (let i = 0; i < length; i++) {
    const k = start + i;
    out[i] = env[k] > 1e-11 ? y[k] / env[k] : 0;
  }
  return out;
}
