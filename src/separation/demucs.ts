// Разделение песни на 6 дорожек нейросетью HTDemucs 6s (Meta, MIT):
// барабаны, бас, прочее, вокал, гитара, клавишные.
// Облегчённая версия модели (окна по 3.9 с) — для телефонов; файл ~57 МБ скачивается один раз.
// Модель: huggingface.co/Andremi/audioweb-models (MIT), спектр считается здесь же (stft.ts).

import * as ort from 'onnxruntime-web/wasm';
import { demucsISpec, demucsSpec } from './stft';

export const DEMUCS_SR = 44100;
export const SEGMENT = 171990; // 3.9 с
export const STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
export type StemName = (typeof STEMS)[number];
export const STEM_RU: Record<StemName, string> = {
  drums: 'Барабаны', bass: 'Бас', other: 'Прочее', vocals: 'Вокал', guitar: 'Гитара', piano: 'Клавишные',
};

export const MODEL_URL = 'https://huggingface.co/Andremi/audioweb-models/resolve/main/demucs_htdemucs_6s_s39_fp16w_ca.onnx';
export const MODEL_SHA256 = '761501fb6448709414eb4ce13d67dbd2866de165c94770c7d893d63b9ba0c2d1';
export const MODEL_MB = 57;

export interface Stereo { left: Float32Array; right: Float32Array }
export type Stems = Record<StemName, Stereo>;

let session: Promise<ort.InferenceSession> | null = null;

export function getDemucs(load: () => Promise<ArrayBuffer | Uint8Array>): Promise<ort.InferenceSession> {
  if (!session) {
    session = (async () => {
      ort.env.wasm.numThreads = 1;
      const buf = await load();
      return ort.InferenceSession.create(buf instanceof Uint8Array ? buf : new Uint8Array(buf), {
        executionProviders: ['wasm'],
        // без оптимизации графа модель в памяти почти вдвое меньше, скорость та же (замер)
        graphOptimizationLevel: 'disabled',
        enableCpuMemArena: false,
        enableMemPattern: false,
      });
    })();
    session.catch(() => { session = null; });
  }
  return session;
}

/** Освободить память модели (на телефоне её немного). */
export async function releaseDemucs() {
  const s = session;
  session = null;
  if (s) (await s.catch(() => null))?.release();
}

/**
 * Разделяет стерео (44.1 кГц) на 6 дорожек. Куски по 3.9 с с перекрытием 25%,
 * сшиваются треугольными весами — как apply_model в Demucs.
 */
export async function separate(
  s: ort.InferenceSession,
  mix: Stereo,
  onProgress?: (p: number) => void,
): Promise<Stems> {
  const N = mix.left.length;
  // нормализация всей записи, как в demucs/separate.py
  let mean = 0;
  for (let i = 0; i < N; i++) mean += (mix.left[i] + mix.right[i]) / 2;
  mean /= N || 1;
  let v = 0;
  for (let i = 0; i < N; i++) { const m = (mix.left[i] + mix.right[i]) / 2 - mean; v += m * m; }
  const std = Math.sqrt(v / Math.max(1, N - 1)) || 1;

  const out = {} as Stems;
  for (const st of STEMS) out[st] = { left: new Float32Array(N), right: new Float32Array(N) };
  const wsum = new Float32Array(N);
  const stride = Math.round(SEGMENT * 0.75);
  const weight = new Float32Array(SEGMENT);
  for (let i = 0; i < SEGMENT; i++) weight[i] = Math.min(i + 1, SEGMENT - i); // треугольник

  const starts: number[] = [];
  for (let off = 0; off < N; off += stride) { starts.push(off); if (off + SEGMENT >= N) break; }
  const bins = 2048;
  for (let k = 0; k < starts.length; k++) {
    const off = starts[k];
    onProgress?.(k / starts.length);
    const len = Math.min(SEGMENT, N - off);
    const chans = [mix.left, mix.right].map((ch) => {
      const seg = new Float32Array(SEGMENT);
      for (let i = 0; i < len; i++) seg[i] = (ch[off + i] - mean) / std;
      return seg;
    });
    const mixData = new Float32Array(2 * SEGMENT);
    mixData.set(chans[0], 0); mixData.set(chans[1], SEGMENT);
    const specs = chans.map(demucsSpec);
    const T = specs[0].frames; // 168
    const specData = new Float32Array(2 * bins * T * 2);
    for (let c = 0; c < 2; c++) {
      const { re, im } = specs[c];
      for (let f = 0; f < bins; f++) {
        for (let t = 0; t < T; t++) {
          const o = ((c * bins + f) * T + t) * 2;
          specData[o] = re[f * T + t];
          specData[o + 1] = im[f * T + t];
        }
      }
    }
    const res = await s.run({
      mix: new ort.Tensor('float32', mixData, [1, 2, SEGMENT]),
      spec: new ort.Tensor('float32', specData, [1, 2, bins, T, 2]),
    });
    const freq = res.freq.data as Float32Array; // [1,6,4,2048,T]
    const time = res.time.data as Float32Array; // [1,6,2,SEGMENT]
    const block = bins * T;
    STEMS.forEach((st, si) => {
      for (let c = 0; c < 2; c++) {
        const re = freq.subarray((si * 4 + 2 * c) * block, (si * 4 + 2 * c + 1) * block);
        const im = freq.subarray((si * 4 + 2 * c + 1) * block, (si * 4 + 2 * c + 2) * block);
        const fx = demucsISpec(re, im, T, SEGMENT);
        const tx = time.subarray((si * 2 + c) * SEGMENT, (si * 2 + c + 1) * SEGMENT);
        const dst = c === 0 ? out[st].left : out[st].right;
        for (let i = 0; i < len; i++) dst[off + i] += (fx[i] + tx[i]) * weight[i];
      }
    });
    for (let i = 0; i < len; i++) wsum[off + i] += weight[i];
    res.freq.dispose?.(); res.time.dispose?.();
  }
  for (const st of STEMS) {
    const { left, right } = out[st];
    for (let i = 0; i < N; i++) {
      const w = wsum[i] || 1;
      left[i] = (left[i] / w) * std + mean / STEMS.length;
      right[i] = (right[i] / w) * std + mean / STEMS.length;
    }
  }
  onProgress?.(1);
  return out;
}
