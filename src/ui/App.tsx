import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MicError, Recorder } from '../audio/recorder';
import { decodeWav, encodeWav } from '../audio/wav';
import { createSwiftF0 } from '../pitch/swiftf0';
import type { Recording, TranscribeResult } from '../pitch/types';
import { deleteTake, listTakes, requestPersistence, saveTake, type SavedTake } from '../storage';
import { noteName, noteNameRu } from '../music';
import { PitchChart } from './PitchChart';
import { GUITAR_HIGH, GUITAR_LOW, guitarTrack } from '../audio/guitar';
import { ALL_KEYS, cleanMelody, DEFAULT_MELODY, keyId, keyName, type Detail, type MelodySettings } from '../pitch/melody';

const SETTINGS_KEY = 'voice-tab-melody';
function loadMelody(): MelodySettings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { ...DEFAULT_MELODY, ...s, key: 'auto' };
  } catch {
    return { ...DEFAULT_MELODY };
  }
}

const MAX_SEC = 60;
const swift = createSwiftF0();

interface Current {
  take: SavedTake;
  rec: Recording;
  url: string;
  result?: TranscribeResult;
}

function fmtTime(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

function takeName(d: Date) {
  return `Запись ${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

export function App() {
  const recorder = useRef(new Recorder());
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<{ text: string; denied?: boolean } | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [takes, setTakes] = useState<SavedTake[]>([]);
  const [playhead, setPlayhead] = useState(0);
  const timer = useRef<number>(0);
  const startedAt = useRef(0);
  const audioEl = useRef<HTMLAudioElement>(null);
  const guitarEl = useRef<HTMLAudioElement>(null);
  const guitarUrl = useRef('');
  const [guitarMode, setGuitarMode] = useState<'solo' | 'mix' | null>(null);
  const [melody, setMelodyState] = useState<MelodySettings>(loadMelody);

  function setMelody(patch: Partial<MelodySettings>) {
    resetGuitar();
    setMelodyState((old) => {
      const m = { ...old, ...patch };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ detail: m.detail, snapToScale: m.snapToScale }));
      return m;
    });
  }

  const rawNotes = current?.result?.notes ?? [];
  const clean = useMemo(() => cleanMelody(rawNotes, melody), [rawNotes, melody]);
  const notes = clean.notes;

  function resetGuitar() {
    const el = guitarEl.current;
    if (el) { el.pause(); el.removeAttribute('src'); el.load(); }
    if (guitarUrl.current) URL.revokeObjectURL(guitarUrl.current);
    guitarUrl.current = '';
    setGuitarMode(null);
  }

  /** Считаем звук гитары и сразу играем — без ожиданий, чтобы iPhone разрешил звук по нажатию. */
  function playGuitar(mode: 'solo' | 'mix') {
    const el = guitarEl.current;
    if (!current?.result || !el) return;
    const rec = guitarTrack(notes, current.rec, mode === 'mix');
    if (guitarUrl.current) URL.revokeObjectURL(guitarUrl.current);
    guitarUrl.current = URL.createObjectURL(encodeWav(rec));
    audioEl.current?.pause();
    el.src = guitarUrl.current;
    el.play().catch(() => {});
    setGuitarMode(mode);
  }

  const refreshTakes = () => listTakes().then(setTakes).catch(() => {});
  useEffect(() => { refreshTakes(); requestPersistence(); }, []);

  // заранее подгружаем модель, пока человек готовится петь
  useEffect(() => { swift.load().catch(() => {}); }, []);

  async function analyze(c: Current) {
    setStatus('Готовлю…');
    try {
      const result = await swift.transcribe(c.rec, setStatus);
      const take = { ...c.take, results: { ...c.take.results, swiftf0: result.notes } };
      await saveTake(take);
      setCurrent((cur) => (cur && cur.take.id === c.take.id ? { ...cur, take, result } : cur));
      refreshTakes();
      setStatus('');
    } catch (e: any) {
      setStatus('');
      setError({ text: 'Ошибка распознавания: ' + (e?.message ?? e) });
    }
  }

  function open(take: SavedTake, rec: Recording) {
    if (current) URL.revokeObjectURL(current.url);
    resetGuitar();
    setMelodyState((m) => ({ ...m, key: 'auto' })); // у нового соло своя тональность
    const c: Current = { take, rec, url: URL.createObjectURL(take.wav) };
    setCurrent(c);
    setPlayhead(0);
    analyze(c);
  }

  async function startRec() {
    setError(null);
    setPhase('starting');
    const r = recorder.current;
    r.onLevel = (v) => setLevel(v);
    try {
      await r.start();
    } catch (e: any) {
      setPhase('idle');
      if (e instanceof MicError && e.kind === 'denied') setError({ text: e.message, denied: true });
      else setError({ text: e?.message ?? String(e) });
      return;
    }
    audioEl.current?.pause();
    guitarEl.current?.pause();
    startedAt.current = performance.now();
    setElapsed(0);
    setPhase('recording');
    timer.current = window.setInterval(() => {
      const s = (performance.now() - startedAt.current) / 1000;
      setElapsed(s);
      if (s >= MAX_SEC) stopRec();
    }, 100);
  }

  async function stopRec() {
    if (!recorder.current.recording) return;
    clearInterval(timer.current);
    setPhase('stopping');
    const rec = await recorder.current.stop();
    setPhase('idle');
    setLevel(0);
    const durationSec = rec.samples.length / rec.sampleRate;
    if (durationSec < 0.4) {
      setError({ text: 'Запись слишком короткая. Нажмите кнопку, спойте соло и нажмите ещё раз.' });
      return;
    }
    const now = new Date();
    const take: SavedTake = {
      id: String(now.getTime()),
      createdAt: now.getTime(),
      name: takeName(now),
      durationSec,
      wav: encodeWav(rec),
      results: {},
    };
    await saveTake(take).catch(() => {});
    refreshTakes();
    open(take, rec);
  }

  async function openSaved(t: SavedTake) {
    setError(null);
    try {
      open(t, await decodeWav(t.wav));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e: any) {
      setError({ text: 'Не удалось открыть запись: ' + (e?.message ?? e) });
    }
  }

  async function removeTake(t: SavedTake) {
    if (!confirm(`Удалить «${t.name}»? Это нельзя отменить.`)) return;
    await deleteTake(t.id);
    if (current?.take.id === t.id) { URL.revokeObjectURL(current.url); resetGuitar(); setCurrent(null); }
    refreshTakes();
  }


  async function shareTake() {
    if (!current) return;
    const fileName = current.take.name.replace(/[^\p{L}\p{N}]+/gu, '_') + '.wav';
    const file = new File([current.take.wav], fileName, { type: 'audio/wav' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: current.take.name }).catch(() => {});
    } else {
      const a = document.createElement('a');
      a.href = current.url;
      a.download = fileName;
      a.click();
    }
  }
  const recording = phase === 'recording';
  const busy = phase === 'starting' || phase === 'stopping';
  const levelPct = useMemo(() => Math.min(100, Math.round(Math.sqrt(level) * 220)), [level]);

  return (
    <div class="app">
      <header>
        <h1>ГолосТаб</h1>
        <span class="ver">этап 1 · {__BUILD_TIME__.slice(0, 16).replace('T', ' ')}</span>
      </header>

      <main>
        {error && (
          <div class="card error">
            <p>{error.text}</p>
            {error.denied && (
              <p class="small">
                Откройте «Настройки» → «Приложения» → «Safari» → «Микрофон» и выберите «Спрашивать» или
                «Разрешить». Если приложение запущено с экрана «Домой», закройте его свайпом и откройте снова.
              </p>
            )}
            <button class="btn ghost" onClick={() => setError(null)}>Понятно</button>
          </div>
        )}

        {!current && !recording && (
          <div class="card hint">
            <p><b>Как пользоваться</b></p>
            <ol>
              <li>Нажмите красную кнопку внизу.</li>
              <li>Напойте соло на слоги «та» или «да» — так ноты разделяются чётче.</li>
              <li>Нажмите кнопку ещё раз — появятся запись и список нот.</li>
            </ol>
            <p class="small">Звук никуда не отправляется: всё распознаётся на телефоне.</p>
          </div>
        )}

        {recording && (
          <div class="card rec-card">
            <div class="rec-time">{fmtTime(elapsed)}</div>
            <div class="meter"><div style={{ width: levelPct + '%' }} /></div>
            <p class="small">Пойте. Максимум {MAX_SEC} секунд.</p>
          </div>
        )}

        {current && !recording && (
          <div class="card">
            <div class="take-head">
              <div class="take-title">{current.take.name}</div>
              <button class="btn small-btn" onClick={shareTake}>Поделиться</button>
            </div>
            <audio
              ref={audioEl}
              src={current.url}
              controls
              preload="auto"
              onPlay={() => guitarEl.current?.pause()}
              onTimeUpdate={(e) => setPlayhead((e.target as HTMLAudioElement).currentTime)}
            />
            {status && <div class="status"><span class="spinner" /> {status}</div>}
            {current.result && (
              <>
                <PitchChart
                  track={current.result.track}
                  notes={notes}
                  tuningCents={current.result.tuningCents}
                  playhead={playhead}
                />
                <div class="meta">
                  SwiftF0 · нот: {notes.length}{notes.length !== rawNotes.length ? ` (распознано ${rawNotes.length})` : ''} · {current.result.ms} мс
                  {current.result.tuningCents ? ` · строй голоса ${current.result.tuningCents > 0 ? '+' : ''}${current.result.tuningCents} ц` : ''}
                </div>
                {rawNotes.length > 0 && (
                  <div class="settings">
                    <div class="seg" role="group" aria-label="Подробность">
                      {([['detailed', 'Подробно'], ['medium', 'Средне'], ['simple', 'Просто']] as [Detail, string][]).map(([v, label]) => (
                        <button class={melody.detail === v ? 'on' : ''} onClick={() => setMelody({ detail: v })}>{label}</button>
                      ))}
                    </div>
                    <label class="row">
                      <span>Тональность</span>
                      <select
                        value={melody.key === 'auto' ? 'auto' : keyId(melody.key)}
                        onChange={(e) => {
                          const v = (e.target as HTMLSelectElement).value;
                          setMelody({ key: v === 'auto' ? 'auto' : ALL_KEYS.find((k) => keyId(k) === v)! });
                        }}
                      >
                        <option value="auto">Авто: {keyName(clean.autoKey)}</option>
                        {ALL_KEYS.map((k) => <option value={keyId(k)}>{keyName(k)}</option>)}
                      </select>
                    </label>
                    <label class="row">
                      <span>Только ноты гаммы</span>
                      <input
                        type="checkbox"
                        class="switch"
                        checked={melody.snapToScale}
                        onChange={(e) => setMelody({ snapToScale: (e.target as HTMLInputElement).checked })}
                      />
                    </label>
                  </div>
                )}
                {notes.length > 0 && (
                  <div class="guitar">
                    <div class="guitar-btns">
                      <button class={'btn big' + (guitarMode === 'solo' ? ' sel' : '')} onClick={() => playGuitar('solo')}>
                        🎸 Сыграть на гитаре
                      </button>
                      <button class={'btn big' + (guitarMode === 'mix' ? ' sel' : '')} onClick={() => playGuitar('mix')}>
                        🎸 + голос
                      </button>
                    </div>
                    <audio
                      ref={guitarEl}
                      controls
                      style={{ display: guitarMode ? 'block' : 'none' }}
                      onPlay={() => audioEl.current?.pause()}
                      onTimeUpdate={(e) => setPlayhead((e.target as HTMLAudioElement).currentTime)}
                    />
                    {notes.some((n) => n.midi < GUITAR_LOW || n.midi > GUITAR_HIGH) && (
                      <p class="small">Часть нот вне диапазона гитары — они сыграны на октаву выше или ниже.</p>
                    )}
                  </div>
                )}
                {notes.length === 0 ? (
                  <p>Ноты не найдены. Попробуйте петь громче и ближе к телефону.</p>
                ) : (
                  <table class="notes">
                    <thead><tr><th>#</th><th>Нота</th><th>Начало</th><th>Длит.</th><th>Откл.</th></tr></thead>
                    <tbody>
                      {notes.map((n, i) => (
                        <tr key={i} class={playhead >= n.start && playhead < n.end ? 'now' : ''}>
                          <td>{i + 1}</td>
                          <td>
                            <b>{noteName(n.midi)}</b> <span class="ru">{noteNameRu(n.midi)}</span>
                            {n.sungMidi !== undefined && <span class="fixed"> пел {noteName(n.sungMidi)}</span>}
                          </td>
                          <td>{n.start.toFixed(2)} с</td>
                          <td>{Math.round((n.end - n.start) * 1000)} мс</td>
                          <td>{n.cents !== undefined ? `${n.cents > 0 ? '+' : ''}${n.cents} ц` : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </div>
        )}

        {takes.length > 0 && (
          <div class="card">
            <div class="section-title">Мои записи</div>
            <ul class="takes">
              {takes.map((t) => (
                <li key={t.id} class={current?.take.id === t.id ? 'active' : ''}>
                  <button class="take-open" onClick={() => openSaved(t)} disabled={recording || busy}>
                    <span>{t.name}</span>
                    <span class="small">{t.durationSec.toFixed(1)} с · нот: {t.results.swiftf0?.length ?? '—'}</span>
                  </button>
                  <button class="take-del" aria-label="Удалить" onClick={() => removeTake(t)} disabled={recording || busy}>✕</button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>

      <footer>
        <button
          class={'rec-btn' + (recording ? ' on' : '')}
          disabled={busy}
          onClick={() => (recording ? stopRec() : startRec())}
          aria-label={recording ? 'Остановить запись' : 'Начать запись'}
        >
          <span class="rec-icon" />
        </button>
        <div class="rec-label">{busy ? '…' : recording ? 'Стоп' : 'Запись'}</div>
      </footer>
    </div>
  );
}
