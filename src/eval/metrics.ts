// Сравнение распознанных нот с эталоном (исправленными нотами).
import type { Note } from '../pitch/types';

export interface Score {
  precision: number; // доля найденных нот, которые верны
  recall: number;    // доля эталонных нот, которые найдены
  f1: number;
  matched: number;
  ref: number;
  est: number;
  seqAccuracy: number; // 1 − (правки по порядку нот) / число эталонных нот
}

/**
 * Нота считается угаданной, если высота совпала, а начало отличается
 * не больше чем на onsetTol секунд. Каждая нота сопоставляется один раз.
 */
export function scoreNotes(ref: Note[], est: Note[], onsetTol = 0.1): Score {
  const used = new Set<number>();
  let matched = 0;
  for (const r of ref) {
    let best = -1, bestD = Infinity;
    est.forEach((e, j) => {
      if (used.has(j) || e.midi !== r.midi) return;
      const d = Math.abs(e.start - r.start);
      if (d <= onsetTol && d < bestD) { best = j; bestD = d; }
    });
    if (best >= 0) { used.add(best); matched++; }
  }
  const precision = est.length ? matched / est.length : ref.length ? 0 : 1;
  const recall = ref.length ? matched / ref.length : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1, matched, ref: ref.length, est: est.length, seqAccuracy: seqAccuracy(ref, est) };
}

/** Точность последовательности высот без учёта времени (расстояние Левенштейна). */
export function seqAccuracy(ref: Note[], est: Note[]): number {
  const a = ref.map((n) => n.midi), b = est.map((n) => n.midi);
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return a.length ? Math.max(0, 1 - d[a.length][b.length] / a.length) : b.length ? 0 : 1;
}
