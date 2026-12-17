// Общая обработка нот любого модуля: чистка мелодии (тональность, упрощение) и ритм.
import type { Note } from './types';
import { cleanMelody, type CleanResult, type MelodySettings } from './melody';
import { estimateTempo, quantize, refinePhase, type Grid, type RhythmNote, type Tempo } from './rhythm';

export interface Processed {
  clean: CleanResult;
  tempo: Tempo | null;
  rhythmNotes: RhythmNote[] | null;
  shown: Note[];
}

export function processNotes(raw: Note[], melody: MelodySettings, grid: Grid, takeTempo?: Tempo): Processed {
  const clean = cleanMelody(raw, melody);
  const notes = clean.notes;
  let tempo: Tempo | null = null;
  if (notes.length) tempo = takeTempo?.fromMetronome ? refinePhase(notes, takeTempo) : takeTempo ?? estimateTempo(notes);
  const rhythmNotes = grid !== 'off' && tempo ? quantize(notes, tempo, grid) : null;
  return { clean, tempo, rhythmNotes, shown: rhythmNotes ?? notes };
}
