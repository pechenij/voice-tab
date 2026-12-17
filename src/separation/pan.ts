// Разделение по стерео: в роковых миксах гитары часто разведены влево и вправо.
// Для каждой частоты в каждый момент смотрим, в каком канале она громче, и раскладываем
// звук на «слева», «центр», «справа» мягкими масками. Считается быстро и почти без памяти.
import { FFT } from './stft';
import type { Stereo } from './demucs';

const N = 2048, H = 512;
const fft = new FFT(N);
// корень из окна Ханна для анализа и синтеза — сумма даёт точное восстановление при шаге N/4
const WIN = Float64Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
const OLA = 1 / 2; // сумма квадратов окна при шаге N/4 равна 2

export type PanPart = 'left' | 'center' | 'right';

/** Положение в стерео 0 (слева) … 1 (справа) → вес каждой части. */
function weights(pos: number): [number, number, number] {
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const right = smooth(0.58, 0.72, pos);
  const left = smooth(0.42, 0.28, pos);
  return [left, Math.max(0, 1 - left - right), right];
}

export function splitByPan(x: Stereo): Record<PanPart, Stereo> {
  const len = x.left.length;
  const parts: Record<PanPart, Stereo> = {
    left: { left: new Float32Array(len), right: new Float32Array(len) },
    center: { left: new Float32Array(len), right: new Float32Array(len) },
    right: { left: new Float32Array(len), right: new Float32Array(len) },
  };
  const names: PanPart[] = ['left', 'center', 'right'];
  const lr = new Float64Array(N), li = new Float64Array(N), rr = new Float64Array(N), ri = new Float64Array(N);
  const br = new Float64Array(N), bi = new Float64Array(N);
  for (let start = -N + H; start < len; start += H) {
    for (let i = 0; i < N; i++) {
      const k = start + i;
      lr[i] = k >= 0 && k < len ? x.left[k] * WIN[i] : 0; li[i] = 0;
      rr[i] = k >= 0 && k < len ? x.right[k] * WIN[i] : 0; ri[i] = 0;
    }
    fft.transform(lr, li, -1);
    fft.transform(rr, ri, -1);
    const w = new Float64Array(3 * (N / 2 + 1));
    for (let f = 0; f <= N / 2; f++) {
      const ml = Math.hypot(lr[f], li[f]), mr = Math.hypot(rr[f], ri[f]);
      const pos = ml + mr > 1e-9 ? mr / (ml + mr) : 0.5;
      const [a, b, c] = weights(pos);
      w[f * 3] = a; w[f * 3 + 1] = b; w[f * 3 + 2] = c;
    }
    for (let p = 0; p < 3; p++) {
      for (const [sr, si, dst] of [[lr, li, parts[names[p]].left], [rr, ri, parts[names[p]].right]] as const) {
        for (let f = 0; f <= N / 2; f++) { const g = w[f * 3 + p]; br[f] = sr[f] * g; bi[f] = si[f] * g; }
        for (let f = 1; f < N / 2; f++) { br[N - f] = br[f]; bi[N - f] = -bi[f]; }
        fft.transform(br, bi, 1);
        for (let i = 0; i < N; i++) {
          const k = start + i;
          if (k >= 0 && k < len) dst[k] += (br[i] / N) * WIN[i] * OLA;
        }
      }
    }
  }
  return parts;
}

/** Громкость дорожки, дБ (для решения, показывать ли часть). */
export function energyDb(x: Stereo): number {
  let e = 0;
  for (let i = 0; i < x.left.length; i++) e += x.left[i] * x.left[i] + x.right[i] * x.right[i];
  return 10 * Math.log10(e / Math.max(1, x.left.length) + 1e-12);
}
