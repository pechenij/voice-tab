// Проверка разделения Demucs на синтетической «песне»: гитара + бас + барабаны.
// Запуск: npx tsx tests/separation-test.ts <путь к модели .onnx>
import { readFileSync } from 'node:fs';
import { demucsISpec, demucsSpec } from '../src/separation/stft';
import { getDemucs, separate, STEMS } from '../src/separation/demucs';
import { renderGuitar } from '../src/audio/guitar';

const SR = 44100;
// 1. Спектр туда-обратно должен вернуть исходный сигнал
{
  const x = Float32Array.from({ length: 171990 }, (_, i) => Math.sin(i * 0.01) * 0.5 + Math.sin(i * 0.37) * 0.2);
  const s = demucsSpec(x);
  const y = demucsISpec(s.re, s.im, s.frames, x.length);
  // по краям (~2000 отсчётов) Demucs и сам восстанавливает неточно — это компенсирует сеть; проверяем середину
  let err = 0; for (let i = 3000; i < x.length - 3000; i++) err = Math.max(err, Math.abs(x[i] - y[i]));
  console.log(`${err < 1e-4 ? 'OK ' : '!! '} спектр туда-обратно (середина): макс. ошибка ${err.toExponential(2)}, кадров ${s.frames}`);
}

// 2. Синтетическая песня
const dur = 8;
const N = dur * SR;
const melody = [64, 67, 69, 71, 69, 67, 64, 62, 64, 67, 69, 72, 71, 69, 67, 64].map((m, i) => ({ start: 0.2 + i * 0.45, end: 0.2 + i * 0.45 + 0.4, midi: m }));
const guitar = renderGuitar(melody, SR, dur).subarray(0, N);
const bass = new Float32Array(N), drums = new Float32Array(N);
const bassNotes = [40, 40, 43, 45];
let ph = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR, bar = Math.floor(t / 2) % 4;
  const f = 440 * Math.pow(2, (bassNotes[bar] - 69) / 12);
  ph += (2 * Math.PI * f) / SR;
  const beatPos = (t % 0.5) / 0.5;
  bass[i] = 0.35 * (Math.sin(ph) + 0.3 * Math.sin(2 * ph)) * Math.exp(-beatPos * 2);
}
let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 1073741824 - 1);
for (let b = 0; b < dur / 0.25; b++) {
  const s0 = Math.round(b * 0.25 * SR);
  for (let i = 0; i < 0.2 * SR && s0 + i < N; i++) {
    const t = i / SR;
    if (b % 4 === 0) drums[s0 + i] += 0.6 * Math.sin(2 * Math.PI * (50 + 120 * Math.exp(-t * 30)) * t) * Math.exp(-t * 18); // бочка
    if (b % 4 === 2) drums[s0 + i] += 0.35 * rnd() * Math.exp(-t * 25); // малый
    drums[s0 + i] += 0.08 * rnd() * Math.exp(-t * 80); // хэт
  }
}
const pan = (x: Float32Array, p: number) => ({ l: x.map((v) => v * Math.cos((p + 1) * Math.PI / 4)), r: x.map((v) => v * Math.sin((p + 1) * Math.PI / 4)) });
const g = pan(guitar.map((v) => v * 0.5), -0.4), bs = pan(bass, 0), dr = pan(drums, 0);
const mix = { left: new Float32Array(N), right: new Float32Array(N) };
for (let i = 0; i < N; i++) { mix.left[i] = g.l[i] + bs.l[i] + dr.l[i]; mix.right[i] = g.r[i] + bs.r[i] + dr.r[i]; }

const sdr = (ref: Float32Array[], est: Float32Array[]) => {
  let num = 0, den = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < N; i++) { num += ref[c][i] ** 2; den += (ref[c][i] - est[c][i]) ** 2; }
  return 10 * Math.log10(num / Math.max(den, 1e-12));
};

const t0 = Date.now();
const sess = await getDemucs(async () => readFileSync(process.argv[2]));
console.log(`модель загружена за ${Date.now() - t0} мс, память ${Math.round(process.memoryUsage().rss / 1e6)} МБ`);
let peak = 0;
const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
const t1 = Date.now();
const stems = await separate(sess, mix, (p) => process.stdout.write(`\r  ${Math.round(p * 100)}%`));
clearInterval(timer);
const secs = (Date.now() - t1) / 1000;
console.log(`\nразделено ${dur} с звука за ${secs.toFixed(1)} с (${(secs / dur).toFixed(2)} с на секунду), память ${Math.round(Math.max(peak, process.memoryUsage().rss) / 1e6)} МБ`);

// сумма всех дорожек ≈ исходная смесь
let e = 0, p = 0;
for (let i = 0; i < N; i++) {
  let sl = 0; for (const st of STEMS) sl += stems[st].left[i];
  e += (sl - mix.left[i]) ** 2; p += mix.left[i] ** 2;
}
console.log(`${10 * Math.log10(p / e) > 15 ? 'OK ' : '!! '} сумма дорожек ≈ смесь: ${(10 * Math.log10(p / e)).toFixed(1)} дБ`);
const before = sdr([g.l, g.r], [mix.left, mix.right]);
const after = sdr([g.l, g.r], [stems.guitar.left, stems.guitar.right]);
console.log(`${after > before + 3 ? 'OK ' : '!! '} гитара: SDR смеси ${before.toFixed(1)} дБ → после разделения ${after.toFixed(1)} дБ`);
for (const st of STEMS) {
  let en = 0; for (let i = 0; i < N; i++) en += stems[st].left[i] ** 2 + stems[st].right[i] ** 2;
  console.log(`   ${st}: энергия ${(10 * Math.log10(en / N + 1e-12)).toFixed(1)} дБ`);
}

// 3. Разделение по стерео: гитара слева, вторая «гитара» справа, бас в центре
{
  const { splitByPan, energyDb } = await import('../src/separation/pan');
  const g2 = renderGuitar(melody.map((n) => ({ ...n, midi: n.midi - 5 })), SR, dur).subarray(0, N);
  const a = pan(guitar.map((v) => v * 0.5), -0.8), b = pan(g2.map((v) => v * 0.5), 0.8);
  const m = { left: new Float32Array(N), right: new Float32Array(N) };
  for (let i = 0; i < N; i++) { m.left[i] = a.l[i] + b.l[i] + bs.l[i]; m.right[i] = a.r[i] + b.r[i] + bs.r[i]; }
  const t = Date.now();
  const parts = splitByPan(m);
  const s1 = sdr([a.l, a.r], [parts.left.left, parts.left.right]);
  const s0 = sdr([a.l, a.r], [m.left, m.right]);
  let rec = 0, pw = 0;
  for (let i = 0; i < N; i++) { const sum = parts.left.left[i] + parts.center.left[i] + parts.right.left[i]; rec += (sum - m.left[i]) ** 2; pw += m.left[i] ** 2; }
  console.log(`${10 * Math.log10(pw / rec) > 40 ? 'OK ' : '!! '} части по стерео в сумме дают исходник: ${(10 * Math.log10(pw / rec)).toFixed(1)} дБ (${Date.now() - t} мс на ${dur} с)`);
  console.log(`${s1 > s0 + 6 ? 'OK ' : '!! '} левая гитара: SDR смеси ${s0.toFixed(1)} дБ → после разделения ${s1.toFixed(1)} дБ; громкость частей Л/Ц/П ${energyDb(parts.left).toFixed(0)}/${energyDb(parts.center).toFixed(0)}/${energyDb(parts.right).toFixed(0)} дБ`);
}
