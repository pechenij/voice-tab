// Режим «Песня»: загрузка файла, выбор отрезка, проигрывание по кругу, разделение на дорожки.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { resample } from '../audio/dsp';
import { encodeWavStereo } from '../audio/wav';
import { DEMUCS_SR, MODEL_MB, STEM_RU, type StemName, type Stereo } from '../separation/demucs';
import { energyDb, splitByPan, type PanPart } from '../separation/pan';

const MAX_SEL = 60;
const RUN_FLAG = 'voice-tab-separation-running';
const MODEL_CACHED = 'voice-tab-demucs-cached';

interface Song { name: string; buffer: AudioBuffer; peaks: Float32Array }
interface Track { id: string; label: string; data: Stereo; note?: string }

function fmt(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

function computePeaks(b: AudioBuffer, n = 600): Float32Array {
  const ch = [b.getChannelData(0), b.getChannelData(Math.min(1, b.numberOfChannels - 1))];
  const out = new Float32Array(n);
  const step = Math.max(1, Math.floor(b.length / n));
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = i * step; k < Math.min(b.length, (i + 1) * step); k += 4) m = Math.max(m, Math.abs(ch[0][k]), Math.abs(ch[1][k]));
    out[i] = m;
  }
  return out;
}

export function SongView() {
  const [song, setSong] = useState<Song | null>(null);
  const [sel, setSel] = useState<[number, number]>([0, 20]);
  const [error, setError] = useState('');
  const [crashNote, setCrashNote] = useState(false);
  const [busy, setBusy] = useState<{ text: string; p: number } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playing, setPlaying] = useState<string | null>(null);
  const [rate, setRate] = useState(1);
  const [pos, setPos] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const url = useRef('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<0 | 1 | null>(null);
  const worker = useRef<Worker | null>(null);

  // прошлое разделение оборвалось — значит, iPhone закрыл страницу из-за памяти
  useEffect(() => {
    const t = Number(localStorage.getItem(RUN_FLAG));
    if (t && Date.now() - t < 30 * 60 * 1000) setCrashNote(true);
    localStorage.removeItem(RUN_FLAG);
  }, []);

  async function openFile(f: File) {
    setError('');
    setTracks([]);
    stop();
    setBusy({ text: 'Читаю файл…', p: 0 });
    try {
      const ctx = new (window.AudioContext ?? (window as any).webkitAudioContext)();
      const buffer = await ctx.decodeAudioData(await f.arrayBuffer());
      ctx.close().catch(() => {});
      setSong({ name: f.name, buffer, peaks: computePeaks(buffer) });
      setSel([0, Math.min(20, buffer.duration)]);
    } catch {
      setError('Не удалось прочитать файл. Подойдут mp3, m4a, wav, aac. Песни из Apple Music и Spotify защищены и не откроются.');
    }
    setBusy(null);
  }

  /** Выбранный отрезок, стерео. */
  function excerpt(sr?: number): Stereo | null {
    if (!song) return null;
    const b = song.buffer;
    const a = Math.floor(sel[0] * b.sampleRate), z = Math.floor(sel[1] * b.sampleRate);
    const l = b.getChannelData(0).slice(a, z);
    const r = (b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)).slice(a, z);
    if (!sr || sr === b.sampleRate) return { left: l, right: r };
    return { left: resample(l, b.sampleRate, sr), right: resample(r, b.sampleRate, sr) };
  }

  function stop() {
    audio.current?.pause();
    setPlaying(null);
  }

  /** Играет по кругу; запускается прямо по нажатию (иначе iPhone не даст звук). */
  function play(id: string, data: Stereo, sr: number) {
    const el = audio.current;
    if (!el) return;
    if (playing === id && !el.paused) { stop(); return; }
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = URL.createObjectURL(encodeWavStereo(data.left, data.right, sr));
    el.src = url.current;
    el.loop = true;
    el.playbackRate = rate;
    (el as any).preservesPitch = true;
    (el as any).webkitPreservesPitch = true;
    el.play().catch(() => {});
    setPlaying(id);
  }

  function playSelection() {
    const x = excerpt();
    if (x && song) play('mix', x, song.buffer.sampleRate);
  }

  useEffect(() => { if (audio.current) audio.current.playbackRate = rate; }, [rate]);

  function setSelection(a: number, b: number) {
    if (!song) return;
    const d = song.buffer.duration;
    a = Math.max(0, Math.min(a, d - 0.5));
    b = Math.max(a + 0.5, Math.min(b, d, a + MAX_SEL));
    setSel([Math.round(a * 10) / 10, Math.round(b * 10) / 10]);
    if (tracks.length) setTracks([]);
    stop();
  }

  function run(kind: 'demucs' | 'pan') {
    if (!song) return;
    stop();
    setError('');
    setTracks([]);
    const sr = kind === 'demucs' ? DEMUCS_SR : song.buffer.sampleRate;
    const x = excerpt(sr)!;
    const keep = kind === 'demucs' ? { left: x.left.slice(), right: x.right.slice() } : null;
    const w = new Worker(new URL('../separation/worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    if (kind === 'demucs') localStorage.setItem(RUN_FLAG, String(Date.now()));
    setBusy({ text: kind === 'demucs' ? 'Готовлю нейросеть…' : 'Разделяю по стерео…', p: 0 });
    const finish = () => { localStorage.removeItem(RUN_FLAG); w.terminate(); worker.current = null; setBusy(null); };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        if (m.stage === 'download') setBusy({ text: localStorage.getItem(MODEL_CACHED) ? 'Загружаю нейросеть…' : `Скачиваю нейросеть (${MODEL_MB} МБ, один раз)…`, p: m.p });
        else setBusy({ text: 'Выделяю инструменты…', p: m.p });
      } else if (m.type === 'error') {
        finish();
        setError('Не получилось: ' + m.message);
      } else if (m.type === 'done') {
        finish();
        if (kind === 'demucs') localStorage.setItem(MODEL_CACHED, '1');
        setTracks(kind === 'demucs' ? demucsTracks(m.stems, keep!) : panTracks(m.stems));
      }
    };
    w.onerror = () => { finish(); setError('Расчёт прервался. Попробуйте отрезок короче.'); };
    w.postMessage({ type: kind, left: x.left, right: x.right, modelUrl: new URL('models/demucs/htdemucs_6s_s39.onnx', document.baseURI).href }, [x.left.buffer, x.right.buffer]);
  }

  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    localStorage.removeItem(RUN_FLAG);
    setBusy(null);
  }

  // рисуем звуковую дорожку и выделение
  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !song) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d')!;
    g.scale(dpr, dpr);
    const d = song.buffer.duration;
    const x = (t: number) => (t / d) * W;
    g.fillStyle = 'rgba(251,191,36,0.15)';
    g.fillRect(x(sel[0]), 0, x(sel[1]) - x(sel[0]), H);
    const n = song.peaks.length;
    for (let i = 0; i < n; i++) {
      const t = (i / n) * d;
      const h = Math.max(1, song.peaks[i] * (H - 8));
      g.fillStyle = t >= sel[0] && t <= sel[1] ? '#fbbf24' : '#4b5263';
      g.fillRect((i / n) * W, (H - h) / 2, Math.max(1, W / n - 0.5), h);
    }
    for (const t of sel) {
      g.fillStyle = '#fff';
      g.fillRect(x(t) - 1.5, 0, 3, H);
      g.beginPath(); g.arc(x(t), H / 2, 9, 0, Math.PI * 2); g.fill();
    }
    if (playing === 'mix' && pos > 0) {
      g.fillStyle = '#f87171';
      g.fillRect(x(sel[0] + pos) - 1, 0, 2, H);
    }
  }, [song, sel, pos, playing]);

  function pointerTime(e: PointerEvent) {
    const r = canvas.current!.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * song!.buffer.duration;
  }
  function onDown(e: PointerEvent) {
    if (!song) return;
    const t = pointerTime(e);
    drag.current = Math.abs(t - sel[0]) <= Math.abs(t - sel[1]) ? 0 : 1;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    onMove(e);
  }
  function onMove(e: PointerEvent) {
    if (drag.current === null || !song) return;
    const t = pointerTime(e);
    if (drag.current === 0) setSelection(t, Math.max(sel[1], t + 0.5));
    else setSelection(Math.min(sel[0], t - 0.5), t);
  }

  const selLen = sel[1] - sel[0];
  const estimate = useMemo(() => {
    const lo = Math.max(1, Math.round((selLen * 2) / 60)), hi = Math.max(2, Math.round((selLen * 5) / 60));
    return `${lo}–${hi} мин`;
  }, [selLen]);

  return (
    <>
      {crashNote && (
        <div class="card error">
          <p>В прошлый раз выделение гитары не закончилось — похоже, iPhone закрыл страницу из-за нехватки памяти.</p>
          <p class="small">Попробуйте отрезок короче (10–15 с), закройте другие вкладки и приложения — или используйте разделение по стерео.</p>
          <button class="btn ghost" onClick={() => setCrashNote(false)}>Понятно</button>
        </div>
      )}

      <div class="card">
        <label class="btn big file-btn">
          {song ? 'Выбрать другую песню' : 'Выбрать песню'}
          <input type="file" accept="audio/*,.mp3,.m4a,.wav,.aac,.flac,.ogg" onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) openFile(f); }} />
        </label>
        {!song && (
          <p class="small">
            Файл из «Файлов», Telegram или почты: mp3, m4a, wav. Звук обрабатывается только на телефоне.
            Песни из Apple Music и Spotify защищены и не откроются.
          </p>
        )}
        {error && <p class="small err">{error}</p>}
      </div>

      {song && (
        <div class="card">
          <div class="take-title">{song.name}</div>
          <canvas
            ref={canvas}
            class="wave"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
          />
          <div class="sel-row">
            <div class="sel-edge">
              <span class="small">Начало</span>
              <b>{fmt(sel[0])}</b>
              <span class="nudge">
                <button class="btn mini" onClick={() => setSelection(sel[0] - 0.5, sel[1])}>−</button>
                <button class="btn mini" onClick={() => setSelection(sel[0] + 0.5, sel[1])}>+</button>
              </span>
            </div>
            <div class="sel-len">{selLen.toFixed(1)} с</div>
            <div class="sel-edge">
              <span class="small">Конец</span>
              <b>{fmt(sel[1])}</b>
              <span class="nudge">
                <button class="btn mini" onClick={() => setSelection(sel[0], sel[1] - 0.5)}>−</button>
                <button class="btn mini" onClick={() => setSelection(sel[0], sel[1] + 0.5)}>+</button>
              </span>
            </div>
          </div>
          <button class={'btn big play-sel' + (playing === 'mix' ? ' on' : '')} onClick={playSelection}>
            {playing === 'mix' ? '❚❚ Пауза' : '▶ Слушать отрезок'}
          </button>
          <div class="seg" role="group" aria-label="Скорость">
            {[1, 0.75, 0.5].map((r) => (
              <button class={rate === r ? 'on' : ''} onClick={() => setRate(r)}>{r === 1 ? 'Обычно' : `${Math.round(r * 100)}%`}</button>
            ))}
          </div>
          <audio
            ref={audio}
            onTimeUpdate={(e) => setPos((e.target as HTMLAudioElement).currentTime)}
            onPause={() => setPlaying((p) => (audio.current?.paused ? null : p))}
          />

          <div class="sep-btns">
            <button class="btn big" disabled={!!busy} onClick={() => run('demucs')}>
              🎸 Выделить гитару
              <span class="small">нейросеть · {estimate}</span>
            </button>
            <button class="btn big" disabled={!!busy} onClick={() => run('pan')}>
              ↔ По стерео
              <span class="small">быстро</span>
            </button>
          </div>
          {busy && (
            <div class="progress">
              <div class="status"><span class="spinner" /> {busy.text}</div>
              <div class="meter"><div style={{ width: Math.round(busy.p * 100) + '%' }} /></div>
              <button class="btn ghost" onClick={cancel}>Отменить</button>
            </div>
          )}
          {tracks.length > 0 && (
            <ul class="tracks">
              {tracks.map((t) => (
                <li class={playing === t.id ? 'on' : ''}>
                  <button class="track-play" onClick={() => play(t.id, t.data, t.id.startsWith('pan') ? song.buffer.sampleRate : DEMUCS_SR)}>
                    <span class="icon">{playing === t.id ? '❚❚' : '▶'}</span>
                    <span>
                      {t.label}
                      {t.note && <span class="small"> · {t.note}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tracks.length > 0 && (
            <p class="small">Всё играет по кругу, скорость — переключателем выше. Чтобы сменить отрезок, передвиньте ползунки — дорожки посчитаются заново.</p>
          )}
        </div>
      )}
    </>
  );
}

const ORDER: StemName[] = ['guitar', 'vocals', 'bass', 'drums', 'piano', 'other'];

function demucsTracks(stems: Record<StemName, Stereo>, mix: Stereo): Track[] {
  const out: Track[] = [];
  const g = stems.guitar;
  const gDb = energyDb(g);
  const mixDb = energyDb(mix);
  out.push({ id: 'guitar', label: STEM_RU.guitar, data: g, note: gDb < mixDb - 25 ? 'почти пусто — послушайте «Прочее»' : undefined });
  // гитары разведены по сторонам? показываем каждую отдельно
  const lr = splitGuitarByPan(g);
  for (const p of lr) out.push(p);
  const n = mix.left.length;
  const without = { left: new Float32Array(n), right: new Float32Array(n) };
  for (let i = 0; i < n; i++) { without.left[i] = mix.left[i] - g.left[i]; without.right[i] = mix.right[i] - g.right[i]; }
  out.push({ id: 'noguitar', label: 'Без гитары', data: without });
  for (const st of ORDER.slice(1)) {
    if (energyDb(stems[st]) > mixDb - 30) out.push({ id: st, label: STEM_RU[st], data: stems[st], note: st === 'other' ? 'синтезаторы, иногда и гитары' : undefined });
  }
  out.push({ id: 'origmix', label: 'Оригинал', data: mix });
  return out;
}

/** Если в дорожке гитары есть разные партии слева и справа — показать их по отдельности. */
function splitGuitarByPan(g: Stereo): Track[] {
  // разделение по стерео считаем прямо здесь: дорожка короткая, это доли секунды
  const parts = splitByPan(g);
  const gDb = energyDb(g);
  const labels: Record<PanPart, string> = { left: 'Гитара слева', center: 'Гитара по центру', right: 'Гитара справа' };
  const loud = (Object.keys(parts) as PanPart[]).filter((p) => energyDb(parts[p]) > gDb - 9);
  if (loud.length < 2) return [];
  return loud.map((p) => ({ id: 'g-' + p, label: labels[p], data: parts[p] }));
}

function panTracks(parts: Record<PanPart, Stereo>): Track[] {
  const labels: Record<PanPart, string> = { left: 'Слева', center: 'По центру', right: 'Справа' };
  return (['left', 'center', 'right'] as PanPart[]).map((p) => ({
    id: 'pan-' + p, label: labels[p], data: parts[p],
    note: p === 'center' ? 'обычно вокал, бас, барабаны' : undefined,
  }));
}
