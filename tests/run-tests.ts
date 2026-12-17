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
