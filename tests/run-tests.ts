// Проверка нарезки на ноты на синтетическом «пении»: вибрато, подъезды к ноте,
// паузы, повтор одной ноты с новым слогом, общий сдвиг строя, шум.
// Запуск: npm test
import { readFileSync } from 'node:fs';
import { createSwiftF0 } from '../src/pitch/swiftf0';
import { scoreNotes } from '../src/eval/metrics';
import { noteName } from '../src/music';
import type { Note } from '../src/pitch/types';

const SR = 48000;

interface SynthNote { midi: number; dur: number; gap?: number; vib?: number; scoop?: number; legato?: boolean }

/** Голосоподобный сигнал: гармоники, вибрато, подъезд, огибающая, шум. */
function synth(notes: SynthNote[], detuneCents = 0, noise = 0.003, seed = 1) {
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  const total = notes.reduce((s, n) => s + n.dur + (n.gap ?? 0), 0.3) + 0.3;
  const x = new Float32Array(Math.ceil(total * SR));
  const ref: Note[] = [];
  let t = 0.3, phase = 0;
  for (const n of notes) {
    const N = Math.round(n.dur * SR), s0 = Math.round(t * SR);
    ref.push({ start: t, end: t + n.dur, midi: n.midi });
    for (let i = 0; i < N; i++) {
      const tt = i / SR;
      let m = n.midi + detuneCents / 100;
      if (n.scoop && tt < 0.08) m -= n.scoop * (1 - tt / 0.08);
      if (n.vib && tt > 0.15) m += n.vib * Math.sin(2 * Math.PI * 5.5 * (tt - 0.15));
      const f = 440 * Math.pow(2, (m - 69) / 12);
      phase += (2 * Math.PI * f) / SR;
      const att = n.legato ? Math.min(1, 0.6 + tt / 0.03 * 0.4) : Math.min(1, tt / 0.02);
      const rel = Math.min(1, (n.dur - tt) / 0.03);
      const env = att * (n.legato ? Math.max(0.6, rel) : rel) * 0.3;
      let v = 0;
      for (let k = 1; k <= 8; k++) v += Math.sin(k * phase) / (k * k * 0.5 + 0.5);
      x[s0 + i] += v * env;
    }
    t += n.dur + (n.gap ?? 0);
  }
  for (let i = 0; i < x.length; i++) x[i] += noise * rand();
  return { x, ref };
}

const cases: { name: string; notes: SynthNote[]; detune?: number }[] = [
  { name: 'простая гамма с паузами', notes: [60, 62, 64, 65, 67].map((m) => ({ midi: m, dur: 0.3, gap: 0.08 })) },
  { name: 'вибрато ±0.6 полутона', notes: [{ midi: 64, dur: 0.9, vib: 0.6, gap: 0.1 }, { midi: 67, dur: 0.8, vib: 0.5, gap: 0.1 }, { midi: 65, dur: 0.6, vib: 0.6 }] },
  { name: 'подъезды снизу', notes: [{ midi: 57, dur: 0.35, scoop: 2, gap: 0.06 }, { midi: 60, dur: 0.35, scoop: 1.5, gap: 0.06 }, { midi: 62, dur: 0.5, scoop: 2 }] },
  { name: 'легато без пауз', notes: [{ midi: 64, dur: 0.25 }, { midi: 66, dur: 0.25 }, { midi: 67, dur: 0.25 }, { midi: 69, dur: 0.25 }, { midi: 71, dur: 0.5 }] },
  { name: 'одна нота, три слога (та-та-та)', notes: [{ midi: 62, dur: 0.2, gap: 0.05 }, { midi: 62, dur: 0.2, gap: 0.05 }, { midi: 62, dur: 0.3 }] },
  { name: 'поёт на 35 центов ниже', detune: -35, notes: [55, 57, 59, 60, 62, 59].map((m) => ({ midi: m, dur: 0.25, gap: 0.05 })) },
  { name: 'быстрые шестнадцатые 130 мс', notes: [64, 62, 60, 62, 64, 64, 67, 69].map((m) => ({ midi: m, dur: 0.13, gap: 0.02 })) },
];

const t = createSwiftF0({ loadModel: async () => readFileSync('public/models/swift-f0.onnx') });
let sumF1 = 0;
for (const c of cases) {
  const { x, ref } = synth(c.notes, c.detune ?? 0);
  const r = await t.transcribe({ samples: x, sampleRate: SR });
  const s = scoreNotes(ref, r.notes);
  sumF1 += s.f1;
  const fmt = (ns: Note[]) => ns.map((n) => noteName(n.midi)).join(' ');
  console.log(`${s.f1 === 1 ? 'OK ' : '!! '} ${c.name}: F1=${s.f1.toFixed(2)} (${r.ms} мс, строй ${r.tuningCents} ц)`);
  if (s.f1 < 1) console.log(`     эталон: ${fmt(ref)}\n     найдено: ${fmt(r.notes)}  ${r.notes.map((n) => n.start.toFixed(2)).join(' ')}`);
}
console.log(`\nСредняя F1: ${(sumF1 / cases.length).toFixed(3)}`);

// Гитарный синтез: строит ли нота точно и распознаётся ли обратно
{
  const { renderGuitar } = await import('../src/audio/guitar');
  const { swiftF0Track } = await import('../src/pitch/swiftf0');
  const { resample } = await import('../src/audio/dsp');
  const { hzToMidi } = await import('../src/music');
  let worst = 0;
  for (const m of [40, 45, 52, 57, 64, 69, 76, 81, 86]) {
    const x = renderGuitar([{ start: 0.1, end: 0.6, midi: m }], SR, 0.8);
    const tr = await swiftF0Track(resample(x, SR, 16000));
    const v: number[] = [];
    for (let i = 0; i < tr.hz.length; i++) if (tr.conf[i] > 0.5 && tr.times[i] > 0.15 && tr.times[i] < 0.55) v.push(hzToMidi(tr.hz[i]) - m);
    v.sort((a, b) => a - b);
    const dev = v.length ? v[v.length >> 1] * 100 : NaN;
    worst = Math.max(worst, Math.abs(dev));
    console.log(`${Math.abs(dev) < 15 ? 'OK ' : '!! '} гитара ${noteName(m)}: отклонение ${dev.toFixed(1)} ц`);
  }
  const notes = [57, 60, 62, 64, 62, 60, 57].map((m, i) => ({ start: 0.3 + i * 0.3, end: 0.3 + i * 0.3 + 0.28, midi: m }));
  const g = renderGuitar(notes, SR);
  const r = await t.transcribe({ samples: g, sampleRate: SR });
  const s = scoreNotes(notes, r.notes);
  console.log(`${s.f1 === 1 ? 'OK ' : '!! '} гитарная фраза распознаётся обратно: F1=${s.f1.toFixed(2)} (${r.notes.map((n) => noteName(n.midi)).join(' ')})`);
}

// Тональность, притяжка к гамме, упрощение
{
  const { cleanMelody, detectKey, keyName, scalePcs } = await import('../src/pitch/melody');
  const mk = (ms: number[], d = 0.3, legato = false) => ms.map((m, i) => ({ start: i * d, end: i * d + d * 0.9, midi: m, cents: 0, legato: legato && i > 0 }));
  const check = (ok: boolean, text: string) => console.log(`${ok ? 'OK ' : '!! '} ${text}`);

  const am = mk([57, 60, 62, 64, 65, 64, 62, 60, 57]);
  const k1 = detectKey(am);
  check([...scalePcs(k1)].sort().join() === [...scalePcs({ tonic: 9, mode: 'minor' })].sort().join() && k1.tonic === 9, `тональность ля-минорной фразы: ${keyName(k1)}`);
  const g = mk([67, 71, 74, 72, 71, 69, 67]);
  check(detectKey(g).tonic === 7 && detectKey(g).mode === 'major', `тональность соль-мажорной фразы: ${keyName(detectKey(g))}`);

  const penta = mk([64, 67, 69, 67, 69, 67, 64, 62, 64, 57]); // ля-минорная пентатоника без C
  const kp = detectKey(penta);
  check(scalePcs(kp).has(7) && kp.tonic === 9, `тональность пентатоники без ноты C: ${keyName(kp)}`);

  const wrong = mk([57, 60, 62, 64, 66, 64, 62, 60, 57]);
  wrong[4].cents = -30; // спел F# заниженно — имел в виду F
  const c1 = cleanMelody(wrong, { detail: 'medium', snapToScale: true, key: { tonic: 9, mode: 'minor' } });
  check(c1.notes[4].midi === 65 && c1.notes[4].sungMidi === 66, `F# (−30 ц) в ля миноре притянута к ${noteName(c1.notes[4].midi)}`);
  const c2 = cleanMelody(wrong, { detail: 'medium', snapToScale: false, key: 'auto' });
  check(c2.notes[4].midi === 66, 'без притяжки нота остаётся как спета');

  // связная проходная нота 80 мс между E4 и G4
  const orn = [
    { start: 0, end: 0.4, midi: 64, legato: false },
    { start: 0.4, end: 0.48, midi: 65, legato: true },
    { start: 0.48, end: 0.9, midi: 67, legato: true },
    { start: 1.0, end: 1.08, midi: 69, legato: false }, // короткий, но отдельный слог — остаётся
    { start: 1.1, end: 1.5, midi: 67, legato: false },
  ];
  const s1 = cleanMelody(orn, { detail: 'medium', snapToScale: false, key: 'auto' });
  check(s1.notes.map((n) => noteName(n.midi)).join(' ') === 'E4 G4 A4 G4', `«Средне» убирает проходную ноту: ${s1.notes.map((n) => noteName(n.midi)).join(' ')}`);
  const s0 = cleanMelody(orn, { detail: 'detailed', snapToScale: false, key: 'auto' });
  check(s0.notes.length === 5, '«Подробно» оставляет все ноты');

  // на синтетическом пении: голос задерживается на промежуточной ноте 90 мс
  const { x, ref } = synth([{ midi: 64, dur: 0.4 }, { midi: 65, dur: 0.09, legato: true }, { midi: 67, dur: 0.5, legato: true, gap: 0.1 }, { midi: 64, dur: 0.4 }]);
  const r = await t.transcribe({ samples: x, sampleRate: SR });
  const c = cleanMelody(r.notes, { detail: 'medium', snapToScale: true, key: 'auto' });
  check(c.notes.map((n) => noteName(n.midi)).join(' ') === 'E4 G4 E4', `пение с «проездом» через F4: сырые ${r.notes.map((n) => noteName(n.midi)).join(' ')} → чистые ${c.notes.map((n) => noteName(n.midi)).join(' ')} (эталон без проходной: E4 G4 E4; всего спето ${ref.length})`);
}

// Ритм: притяжка к сетке и оценка темпа
{
  const { quantize, estimateTempo, refinePhase, positionLabel, valueLabel } = await import('../src/pitch/rhythm');
  const check = (ok: boolean, text: string) => console.log(`${ok ? 'OK ' : '!! '} ${text}`);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  // ритм в тиках (12 на долю): [начало, длительность]
  const make = (bpm: number, pattern: [number, number][], beat0: number, jitter: number) => {
    const b = 60 / bpm;
    return pattern.map(([tk, d], i) => {
      const s = beat0 + (tk / 12) * b + rnd() * 2 * jitter;
      return { start: s, end: s + (d / 12) * b * 0.85, midi: 60 + i, legato: false };
    });
  };
  const straight: [number, number][] = [[0, 6], [6, 6], [12, 12], [24, 3], [27, 3], [30, 6], [36, 12], [48, 18], [66, 6], [72, 24]];
  const trip: [number, number][] = [[0, 12], [12, 4], [16, 4], [20, 4], [24, 6], [30, 6], [36, 12]];
  for (const bpm of [80, 100, 130]) {
    const ns = make(bpm, straight, 1.0, 0.02);
    const q = quantize(ns, refinePhase(ns, { bpm, beat0: 1.0 + 0.03, fromMetronome: true }), 'auto');
    const ok = q.length === straight.length && q.every((n, i) => n.tick === straight[i][0] && n.ticks === straight[i][1]);
    check(ok, `${bpm} уд/мин, разброс ±20 мс, метроном со сдвигом 30 мс: ${q.map((n) => positionLabel(n.tick) + ' ' + valueLabel(n.ticks)).join(', ')}`);
  }
  {
    const ns = make(90, trip, 0.5, 0.015);
    const q = quantize(ns, { bpm: 90, beat0: 0.5, fromMetronome: true }, 'auto');
    check(q.every((n, i) => n.tick === trip[i][0] && n.ticks === trip[i][1]), `триоли в «Авто»: ${q.map((n) => positionLabel(n.tick) + ' ' + valueLabel(n.ticks)).join(', ')}`);
  }
  for (const bpm of [75, 96, 120, 140]) {
    const ns = make(bpm, straight, 0.7, 0.015);
    const t = estimateTempo(ns);
    check(!!t && Math.abs(t.bpm - bpm) <= 2, `темп без метронома: спето ${bpm}, найдено ${t?.bpm}`);
  }
}

// Модули pitchy и basic-pitch на тех же синтетических примерах
{
  const { createPitchy } = await import('../src/pitch/pitchy');
  const { createBasicPitch, toMonophonic } = await import('../src/pitch/basicpitch');
  const tf = await import('@tensorflow/tfjs');
  const json = JSON.parse(readFileSync('public/models/basic-pitch/model.json', 'utf8'));
  const weights = readFileSync('public/models/basic-pitch/group1-shard1of1.bin');
  const handler = {
    load: async () => ({
      modelTopology: json.modelTopology, format: json.format, generatedBy: json.generatedBy, convertedBy: json.convertedBy,
      weightSpecs: json.weightsManifest[0].weights,
      weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength),
      signature: json.signature, userDefinedMetadata: json.userDefinedMetadata,
    }),
  };
  const check = (ok: boolean, text: string) => console.log(`${ok ? 'OK ' : '!! '} ${text}`);
  const mono = toMonophonic([
    { start: 0, end: 1, midi: 60, amp: 0.8 },
    { start: 0.1, end: 0.9, midi: 72, amp: 0.5 }, // обертон на октаву выше, тише
    { start: 1, end: 1.5, midi: 62, amp: 0.7 },
  ]);
  check(mono.map((n) => noteName(n.midi)).join(' ') === 'C4 D4', `одноголосие из многоголосия: ${mono.map((n) => noteName(n.midi)).join(' ')}`);

  const modules = [createPitchy(), createBasicPitch({ modelUrl: () => tf.loadGraphModel(handler as any) })];
  for (const mod of modules) {
    let sum = 0, ms = 0;
    for (const c of cases) {
      const { x, ref } = synth(c.notes, c.detune ?? 0);
      const r = await mod.transcribe({ samples: x, sampleRate: SR });
      const s = scoreNotes(ref, r.notes);
      sum += s.f1; ms += r.ms;
      if (s.f1 < 1) console.log(`     ${mod.name} · ${c.name}: F1=${s.f1.toFixed(2)} эталон ${ref.map((n) => noteName(n.midi)).join(' ')} / найдено ${r.notes.map((n) => noteName(n.midi)).join(' ')}`);
    }
    console.log(`${sum / cases.length > 0.85 ? 'OK ' : '!! '} ${mod.name}: средняя F1 на синтетике ${(sum / cases.length).toFixed(3)}, в среднем ${Math.round(ms / cases.length)} мс на пример`);
  }
}
