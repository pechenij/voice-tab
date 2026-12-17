// График: кривая высоты голоса и найденные ноты поверх неё.
import { useEffect, useRef } from 'preact/hooks';
import type { Note, PitchTrack } from '../pitch/types';
import type { Tempo } from '../pitch/rhythm';
import { hzToMidi, noteName } from '../music';

interface Props {
  track?: PitchTrack;
  notes: Note[];
  tuningCents?: number;
  confThreshold?: number;
  playhead?: number; // секунды
  beats?: Tempo;     // сетка долей и тактов
  duration?: number; // общая шкала времени (для сравнения модулей)
  small?: boolean;
}

export function PitchChart({ track, notes, tuningCents = 0, confThreshold = 0.5, playhead, beats, duration, small }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    const shift = tuningCents / 100;
    const pts: { t: number; m: number }[] = [];
    if (track) {
      for (let i = 0; i < track.hz.length; i++) {
        if (track.conf[i] >= confThreshold && track.hz[i] > 0) pts.push({ t: track.times[i], m: hzToMidi(track.hz[i]) - shift });
      }
    }
    const ms = notes.map((n) => n.midi);
    let lo = Math.min(...ms, ...(ms.length ? [] : pts.map((p) => p.m)));
    let hi = Math.max(...ms, ...(ms.length ? [] : pts.map((p) => p.m)));
    if (!isFinite(lo)) { lo = 55; hi = 67; }
    lo = Math.floor(lo) - 3; hi = Math.ceil(hi) + 3;
    const dur = duration ?? Math.max(track ? track.times[track.times.length - 1] ?? 1 : 1, ...notes.map((n) => n.end), 0.5);
    const L = 34, R = W - 6;
    const x = (t: number) => L + (t / dur) * (R - L);
    const y = (m: number) => H - 6 - ((m - lo) / (hi - lo)) * (H - 12);

    // сетка полутонов
    g.font = '11px -apple-system, system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (let m = lo; m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      const black = [1, 3, 6, 8, 10].includes(pc);
      g.fillStyle = black ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.0)';
      g.fillRect(L, y(m + 0.5), R - L, y(m - 0.5) - y(m + 0.5));
      if (pc === 0 || pc === 4 || pc === 9) {
        g.fillStyle = '#8b93a7';
        g.fillText(noteName(m), 2, y(m));
        g.strokeStyle = 'rgba(255,255,255,0.08)';
        g.beginPath(); g.moveTo(L, y(m)); g.lineTo(R, y(m)); g.stroke();
      }
    }
    // доли и такты
    if (beats) {
      const b = 60 / beats.bpm;
      const k0 = Math.ceil(-beats.beat0 / b);
      for (let k = k0; beats.beat0 + k * b <= dur; k++) {
        const bar = ((k % 4) + 4) % 4 === 0;
        g.strokeStyle = bar ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.09)';
        const xx = x(beats.beat0 + k * b);
        g.beginPath(); g.moveTo(xx, 0); g.lineTo(xx, H); g.stroke();
      }
    }
    // ноты
    for (const n of notes) {
      g.fillStyle = 'rgba(251,191,36,0.35)';
      g.strokeStyle = '#fbbf24';
      const h = Math.max(4, y(n.midi - 0.45) - y(n.midi + 0.45));
      g.fillRect(x(n.start), y(n.midi + 0.45), Math.max(2, x(n.end) - x(n.start)), h);
      g.strokeRect(x(n.start), y(n.midi + 0.45), Math.max(2, x(n.end) - x(n.start)), h);
    }
    // кривая голоса
    g.strokeStyle = '#60a5fa';
    g.lineWidth = 1.5;
    g.beginPath();
    let prev: { t: number; m: number } | null = null;
    const gap = track ? track.hopSec * 1.5 : 0.05;
    for (const p of pts) {
      if (prev && p.t - prev.t <= gap) g.lineTo(x(p.t), y(p.m)); else g.moveTo(x(p.t), y(p.m));
      prev = p;
    }
    g.stroke();
    if (playhead !== undefined && playhead > 0) {
      g.strokeStyle = '#f87171';
      g.beginPath(); g.moveTo(x(playhead), 0); g.lineTo(x(playhead), H); g.stroke();
    }
  }, [track, notes, tuningCents, confThreshold, playhead, beats, duration]);

  return <canvas ref={ref} class={small ? "chart small" : "chart"} />;
}
