import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MicError, Recorder } from '../audio/recorder';
import { decodeWav, encodeWav } from '../audio/wav';
import { createSwiftF0 } from '../pitch/swiftf0';
import { createPitchy } from '../pitch/pitchy';
import { createBasicPitch } from '../pitch/basicpitch';
import { processNotes, type Processed } from '../pitch/pipeline';
import type { ModuleId, Recording, Transcriber, TranscribeResult } from '../pitch/types';
import { deleteTake, getTake, listTakes, requestPersistence, saveTake, type SavedTake } from '../storage';
import { noteName, noteNameRu } from '../music';
import { PitchChart } from './PitchChart';
import { SongView } from './SongView';
import { GUITAR_HIGH, GUITAR_LOW, guitarTrack } from '../audio/guitar';
import { Metronome } from '../audio/metronome';
import { positionLabel, tempoForBpm, valueLabel, type Grid, type Tempo } from '../pitch/rhythm';
import { ALL_KEYS, DEFAULT_MELODY, keyId, keyName, type Detail, type MelodySettings } from '../pitch/melody';

const SETTINGS_KEY = 'voice-tab-melody';
function loadMelody(): MelodySettings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { ...DEFAULT_MELODY, ...s, key: 'auto' };
  } catch {
    return { ...DEFAULT_MELODY };
  }
}

interface RecSettings { metronome: boolean; bpm: number; clickSound: boolean; grid: Grid }
const REC_KEY = 'voice-tab-rec';
const DEFAULT_REC: RecSettings = { metronome: true, bpm: 90, clickSound: true, grid: 'auto' };
function loadRec(): RecSettings {
  try { return { ...DEFAULT_REC, ...JSON.parse(localStorage.getItem(REC_KEY) ?? '{}') }; } catch { return { ...DEFAULT_REC }; }
}
const COUNT_IN = 4;
const clampBpm = (b: number) => Math.max(40, Math.min(220, Math.round(b)));

const MAX_SEC = 60;
const MODULES: Record<ModuleId, Transcriber> = {
  swiftf0: createSwiftF0(),
  pitchy: createPitchy(),
  basicpitch: createBasicPitch(),
};
/** Порядок на экране и при распознавании: быстрые — первыми. */
const ORDER: ModuleId[] = ['swiftf0', 'pitchy', 'basicpitch'];
const MODULE_KEY = 'voice-tab-module';

interface Current {
  take: SavedTake;
  rec: Recording;
  url: string;
  results: Partial<Record<ModuleId, TranscribeResult>>;
  errors: Partial<Record<ModuleId, string>>;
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
  const [guitarMode, setGuitarMode] = useState<string | null>(null);
  const [melody, setMelodyState] = useState<MelodySettings>(loadMelody);
  const [recSet, setRecSetState] = useState<RecSettings>(loadRec);
  const [sheet, setSheet] = useState(false);
  const [beat, setBeat] = useState<number | null>(null);
  const metro = useRef<Metronome | null>(null);
  const ctxFallbackStart = useRef(0);
  const taps = useRef<number[]>([]);

  function setRecSet(patch: Partial<RecSettings>) {
    setRecSetState((old) => {
      const m = { ...old, ...patch };
      localStorage.setItem(REC_KEY, JSON.stringify(m));
      return m;
    });
  }

  function tapTempo() {
    const now = performance.now();
    const t = taps.current.filter((x) => now - x < 2500);
    t.push(now);
    taps.current = t.slice(-6);
    if (taps.current.length >= 3) {
      const iv = (taps.current[taps.current.length - 1] - taps.current[0]) / (taps.current.length - 1);
      setRecSet({ bpm: clampBpm(60000 / iv) });
    }
  }

  function setMelody(patch: Partial<MelodySettings>) {
    resetGuitar();
    setMelodyState((old) => {
      const m = { ...old, ...patch };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ detail: m.detail, snapToScale: m.snapToScale }));
      return m;
    });
  }

  const [moduleId, setModuleIdState] = useState<ModuleId>(() => (localStorage.getItem(MODULE_KEY) as ModuleId) || 'swiftf0');
  function setModuleId(id: ModuleId) {
    resetGuitar();
    setModuleIdState(id);
    localStorage.setItem(MODULE_KEY, id);
  }
  const result = current?.results[moduleId];
  const rawNotes = result?.notes ?? [];
  const takeTempo = current?.take.tempo;

  // одинаковая обработка (гамма, упрощение, ритм) для всех модулей — честное сравнение
  const processed = useMemo(() => {
    const out: Partial<Record<ModuleId, Processed>> = {};
    for (const id of ORDER) {
      const r = current?.results[id];
      if (r) out[id] = processNotes(r.notes, melody, recSet.grid, takeTempo);
    }
    return out;
  }, [current?.results, melody, recSet.grid, takeTempo]);
  const empty = useMemo(() => processNotes([], melody, recSet.grid), [melody, recSet.grid]);
  const { clean, tempo, rhythmNotes, shown } = processed[moduleId] ?? empty;
  const notes = clean.notes;

  async function changeBpm(bpm: number) {
    if (!current || !tempo) return;
    resetGuitar();
    const b = clampBpm(bpm);
    const t: Tempo | null = takeTempo?.fromMetronome ? { ...takeTempo, bpm: b } : tempoForBpm(notes, b);
    if (!t) return;
    const take = { ...current.take, tempo: t };
    setCurrent({ ...current, take });
    await saveTake(take).catch(() => {});
  }

  function resetGuitar() {
    const el = guitarEl.current;
    if (el) { el.pause(); el.removeAttribute('src'); el.load(); }
    if (guitarUrl.current) URL.revokeObjectURL(guitarUrl.current);
    guitarUrl.current = '';
    setGuitarMode(null);
  }

  /** Считаем звук гитары и сразу играем — без ожиданий, чтобы iPhone разрешил звук по нажатию. */
  function playGuitar(mode: string, p: Processed | undefined = processed[moduleId]) {
    const el = guitarEl.current;
    if (!current || !p || !el) return;
    if (guitarMode === mode && !el.paused) { el.pause(); return; } // повторное нажатие — пауза
    const clicks = p.rhythmNotes && p.tempo ? { bpm: p.tempo.bpm, beat0: p.tempo.beat0, countIn: current.take.countIn ?? 0 } : undefined;
    const rec = guitarTrack(p.shown, current.rec, mode.endsWith('mix'), clicks);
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
  useEffect(() => { MODULES.swiftf0.load().catch(() => {}); }, []);

  /** Прогоняем запись через все три модуля по очереди. */
  async function analyze(c: Current) {
    const id = c.take.id;
    for (const mid of ORDER) {
      setStatus('Готовлю…');
      try {
        const res = await MODULES[mid].transcribe(c.rec, setStatus);
        setCurrent((cur) => (cur && cur.take.id === id ? { ...cur, results: { ...cur.results, [mid]: res } } : cur));
        const latest = (await getTake(id).catch(() => undefined)) ?? c.take;
        await saveTake({ ...latest, results: { ...latest.results, [mid]: res.notes } }).catch(() => {});
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        setCurrent((cur) => (cur && cur.take.id === id ? { ...cur, errors: { ...cur.errors, [mid]: msg } } : cur));
      }
    }
    setStatus('');
    refreshTakes();
  }

  function open(take: SavedTake, rec: Recording) {
    if (current) URL.revokeObjectURL(current.url);
    resetGuitar();
    setMelodyState((m) => ({ ...m, key: 'auto' })); // у нового соло своя тональность
    const c: Current = { take, rec, url: URL.createObjectURL(take.wav), results: {}, errors: {} };
    setCurrent(c);
    setPlayhead(0);
    analyze(c);
  }

  async function startRec() {
    setError(null);
    setSheet(false);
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
    const ctx = r.context!;
    ctxFallbackStart.current = ctx.currentTime;
    metro.current = null;
    if (recSet.metronome) {
      const m = new Metronome(ctx, recSet.bpm, recSet.clickSound);
      m.start(ctx.currentTime + 0.4);
      metro.current = m;
    }
    startedAt.current = performance.now();
    setElapsed(0);
    setBeat(null);
    setPhase('recording');
    timer.current = window.setInterval(() => {
      const s = (performance.now() - startedAt.current) / 1000;
      setElapsed(s);
      const m = metro.current;
      if (m) setBeat(m.beatAt(ctx.currentTime - r.outputLatency));
      if (s >= MAX_SEC) stopRec();
    }, 40);
  }

  async function stopRec() {
    if (!recorder.current.recording) return;
    clearInterval(timer.current);
    setPhase('stopping');
    const r = recorder.current;
    const m = metro.current;
    m?.stop();
    metro.current = null;
    setBeat(null);
    let tempoInfo: Tempo | undefined;
    if (m) {
      // момент первой доли после счёта, в секундах от начала записи:
      // щелчок слышен с задержкой вывода, голос записывается с задержкой ввода (~10 мс)
      const recStart = isNaN(r.startTime) ? ctxFallbackStart.current : r.startTime;
      const beat0 = m.firstBeat + COUNT_IN * m.beatSec - recStart + r.outputLatency + 0.01;
      tempoInfo = { bpm: m.bpm, beat0, fromMetronome: true };
    }
    const rec = await r.stop();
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
      tempo: tempoInfo,
      countIn: tempoInfo ? COUNT_IN : 0,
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
  const [mode, setMode] = useState<'voice' | 'song'>(() => (localStorage.getItem('voice-tab-mode') === 'song' ? 'song' : 'voice'));
  const setModeSaved = (m: 'voice' | 'song') => { audioEl.current?.pause(); guitarEl.current?.pause(); setMode(m); localStorage.setItem('voice-tab-mode', m); };
  const busy = phase === 'starting' || phase === 'stopping';
  const levelPct = useMemo(() => Math.min(100, Math.round(Math.sqrt(level) * 220)), [level]);

  return (
    <div class="app">
      <header>
        <h1>ГолосТаб</h1>
        <span class="ver">{__BUILD_TIME__.slice(0, 16).replace('T', ' ')}</span>
      </header>
      <div class="seg mode-tabs" role="tablist">
        <button class={mode === 'voice' ? 'on' : ''} disabled={recording || busy} onClick={() => setModeSaved('voice')}>🎤 Напеть соло</button>
        <button class={mode === 'song' ? 'on' : ''} disabled={recording || busy} onClick={() => setModeSaved('song')}>🎵 Разбор песни</button>
      </div>

      {mode === 'song' ? <main><SongView /></main> : <>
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
              <li>Слева внизу выберите темп. Метроном отсчитает 4 щелчка — потом начинайте петь.</li>
              <li>Нажмите красную кнопку.</li>
              <li>Напойте соло на слоги «та» или «да» — так ноты разделяются чётче.</li>
              <li>Нажмите кнопку ещё раз — появятся запись и список нот.</li>
            </ol>
            <p class="small">Звук никуда не отправляется: всё распознаётся на телефоне.</p>
          </div>
        )}

        {recording && (
          <div class="card rec-card">
            {beat !== null && (
              beat < COUNT_IN ? (
                <div class="beat count">{beat < 0 ? 'Приготовьтесь' : <>Счёт: <b>{Math.floor(beat) + 1}</b></>}</div>
              ) : (
                <div class="beat">
                  {[0, 1, 2, 3].map((i) => (
                    <span class={'dot' + (Math.floor(beat) % 4 === i ? ' on' : '') + (i === 0 ? ' first' : '')} />
                  ))}
                  <span class="bar">такт {Math.floor((beat - COUNT_IN) / 4) + 1}</span>
                </div>
              )
            )}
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
            <div class="seg modules" role="group" aria-label="Модуль">
              {ORDER.map((id) => (
                <button class={moduleId === id ? 'on' : ''} onClick={() => setModuleId(id)}>
                  {MODULES[id].name}
                  {!current.results[id] && !current.errors[id] && <span class="spinner tiny" />}
                </button>
              ))}
            </div>
            {current.errors[moduleId] && (
              <p class="small err">{MODULES[moduleId].name} не сработал: {current.errors[moduleId]}</p>
            )}
            {result && (
              <>
                <PitchChart
                  track={result.track ?? current.results.swiftf0?.track}
                  notes={shown}
                  tuningCents={result.tuningCents ?? current.results.swiftf0?.tuningCents}
                  playhead={playhead}
                  beats={rhythmNotes && tempo ? tempo : undefined}
                />
                <div class="meta">
                  {MODULES[moduleId].name} · нот: {shown.length}{shown.length !== rawNotes.length ? ` (распознано ${rawNotes.length})` : ''} · {result.ms} мс
                  {result.backend ? ` · ${result.backend === 'webgl' ? 'видеокарта' : 'процессор'}` : ''}
                  {result.tuningCents ? ` · строй голоса ${result.tuningCents > 0 ? '+' : ''}${result.tuningCents} ц` : ''}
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
                    <div class="row col">
                      <span>Ритм</span>
                      <div class="seg" role="group" aria-label="Ритм">
                        {([['off', 'Как спето'], ['8', '1/8'], ['16', '1/16'], ['auto', 'Авто']] as [Grid, string][]).map(([v, label]) => (
                          <button class={recSet.grid === v ? 'on' : ''} onClick={() => { resetGuitar(); setRecSet({ grid: v }); }}>{label}</button>
                        ))}
                      </div>
                    </div>
                    {recSet.grid !== 'off' && tempo && (
                      <div class="row">
                        <span>
                          Темп ♩={tempo.bpm}
                          <span class="small"> {tempo.fromMetronome ? '(метроном)' : takeTempo ? '(вручную)' : '(определён)'}</span>
                        </span>
                        <span class="tempo-btns">
                          <button class="btn mini" onClick={() => changeBpm(tempo.bpm / 2)}>÷2</button>
                          <button class="btn mini" onClick={() => changeBpm(tempo.bpm - 2)}>−</button>
                          <button class="btn mini" onClick={() => changeBpm(tempo.bpm + 2)}>+</button>
                          <button class="btn mini" onClick={() => changeBpm(tempo.bpm * 2)}>×2</button>
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {shown.length > 0 && (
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
                    {shown.some((n) => n.midi < GUITAR_LOW || n.midi > GUITAR_HIGH) && (
                      <p class="small">Часть нот вне диапазона гитары — они сыграны на октаву выше или ниже.</p>
                    )}
                  </div>
                )}
                {shown.length === 0 ? (
                  <p>Ноты не найдены. Попробуйте петь громче и ближе к телефону.</p>
                ) : (
                  <table class="notes">
                    <thead><tr><th>#</th><th>Нота</th><th>{rhythmNotes ? 'Доля' : 'Начало'}</th><th>Длит.</th><th>Откл.</th></tr></thead>
                    <tbody>
                      {shown.map((n, i) => (
                        <tr key={i} class={playhead >= n.start && playhead < n.end ? 'now' : ''}>
                          <td>{i + 1}</td>
                          <td>
                            <b>{noteName(n.midi)}</b> <span class="ru">{noteNameRu(n.midi)}</span>
                            {n.sungMidi !== undefined && <span class="fixed"> пел {noteName(n.sungMidi)}</span>}
                          </td>
                          {rhythmNotes ? (
                            <>
                              <td>{positionLabel(rhythmNotes[i].tick)}</td>
                              <td>{valueLabel(rhythmNotes[i].ticks)}</td>
                            </>
                          ) : (
                            <>
                              <td>{n.start.toFixed(2)} с</td>
                              <td>{Math.round((n.end - n.start) * 1000)} мс</td>
                            </>
                          )}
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

        {current && !recording && (
          <div class="card">
            <div class="section-title">Сравнение модулей</div>
            <p class="small">
              Одна запись — три распознавателя, обработка одинаковая (гамма, упрощение, ритм).
              Нажмите на название, чтобы сделать модуль основным.
            </p>
            {ORDER.map((id) => {
              const r = current.results[id];
              const p = processed[id];
              const err = current.errors[id];
              return (
                <div class={'cmp' + (id === moduleId ? ' sel' : '')}>
                  <div class="cmp-head">
                    <button class="cmp-name" onClick={() => setModuleId(id)}>
                      <b>{MODULES[id].name}</b>
                      <span class="small">
                        {r && p ? ` · нот: ${p.shown.length} · ${(r.ms / 1000).toFixed(1)} с` : err ? ' · ошибка' : ' · распознаю…'}
                      </span>
                    </button>
                    {p && p.shown.length > 0 && (
                      <button class="btn small-btn" onClick={() => playGuitar('cmp-' + id, p)}>
                        {guitarMode === 'cmp-' + id ? '⏯' : '🎸'}
                      </button>
                    )}
                  </div>
                  {p && (
                    <PitchChart
                      notes={p.shown}
                      small
                      duration={current.take.durationSec}
                      beats={p.rhythmNotes && p.tempo ? p.tempo : undefined}
                      playhead={playhead}
                    />
                  )}
                  {p && <div class="cmp-notes">{p.shown.map((n) => <span>{noteName(n.midi)}</span>)}</div>}
                  {err && <p class="small err">{err}</p>}
                </div>
              );
            })}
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
        {sheet && !recording && (
          <div class="sheet">
            <label class="row">
              <span>Метроном</span>
              <input type="checkbox" class="switch" checked={recSet.metronome} onChange={(e) => setRecSet({ metronome: (e.target as HTMLInputElement).checked })} />
            </label>
            <div class="tempo-big">
              <button class="btn" onClick={() => setRecSet({ bpm: clampBpm(recSet.bpm - 5) })}>−5</button>
              <button class="btn" onClick={() => setRecSet({ bpm: clampBpm(recSet.bpm - 1) })}>−1</button>
              <div class="bpm"><b>{recSet.bpm}</b><span class="small">уд/мин</span></div>
              <button class="btn" onClick={() => setRecSet({ bpm: clampBpm(recSet.bpm + 1) })}>+1</button>
              <button class="btn" onClick={() => setRecSet({ bpm: clampBpm(recSet.bpm + 5) })}>+5</button>
            </div>
            <button class="btn tap" onClick={tapTempo}>Отстучать темп (нажимайте в такт)</button>
            <label class="row">
              <span>Щелчки слышно</span>
              <input type="checkbox" class="switch" checked={recSet.clickSound} onChange={(e) => setRecSet({ clickSound: (e.target as HTMLInputElement).checked })} />
            </label>
            <p class="small">
              Перед пением — счёт на 4 щелчка. Лучше петь в наушниках: без них щелчки попадут в запись.
              Если выключить звук щелчков, доли будут только мигать на экране.
            </p>
            <button class="btn done" onClick={() => setSheet(false)}>Готово</button>
          </div>
        )}
        <div class="footer-row">
          <button class="chip" onClick={() => setSheet(!sheet)} disabled={recording || busy}>
            {recSet.metronome ? <>♩ {recSet.bpm}</> : 'Без метронома'}
          </button>
        <button
          class={'rec-btn' + (recording ? ' on' : '')}
          disabled={busy}
          onClick={() => (recording ? stopRec() : startRec())}
          aria-label={recording ? 'Остановить запись' : 'Начать запись'}
        >
          <span class="rec-icon" />
        </button>
          <button class={'chip' + (recSet.metronome ? ' on' : '')} onClick={() => setRecSet({ metronome: !recSet.metronome })} disabled={recording || busy}>
            Метроном<br />{recSet.metronome ? 'вкл' : 'выкл'}
          </button>
        </div>
        <div class="rec-label">{busy ? '…' : recording ? 'Стоп' : 'Запись'}</div>
      </footer>
      </>}
    </div>
  );
}
