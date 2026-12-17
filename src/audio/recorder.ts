// Запись с микрофона в «сыром» виде (без сжатия), работает в Safari
// и в приложении с экрана «Домой». AudioContext создаётся прямо в нажатии кнопки —
// иначе iOS не даст ему зазвучать.
import type { Recording } from '../pitch/types';

export class MicError extends Error {
  constructor(public kind: 'denied' | 'unsupported' | 'other', msg: string) { super(msg); }
}

export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private nodes: AudioNode[] = [];
  private chunks: Float32Array[] = [];
  /** Время AudioContext, когда записан первый отсчёт. */
  startTime = NaN;
  onLevel?: (rms: number) => void;

  /** Вызывать прямо из обработчика нажатия. */
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new MicError('unsupported', 'Браузер не даёт доступ к микрофону. Откройте приложение в Safari по адресу https://…');
    }
    const AC: typeof AudioContext = window.AudioContext ?? (window as any).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    const resumed = ctx.resume();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
    } catch (e: any) {
      await ctx.close().catch(() => {});
      this.ctx = null;
      if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
        throw new MicError('denied', 'Нет доступа к микрофону.');
      }
      throw new MicError('other', 'Не удалось включить микрофон: ' + (e?.message ?? e));
    }
    await resumed;
    this.chunks = [];
    this.startTime = NaN;
    const src = ctx.createMediaStreamSource(this.stream);
    const push = (data: Float32Array) => {
      this.chunks.push(data);
      if (this.onLevel) {
        let s = 0;
        for (let i = 0; i < data.length; i++) s += data[i] * data[i];
        this.onLevel(Math.sqrt(s / data.length));
      }
    };
    let node: AudioNode;
    try {
      await ctx.audioWorklet.addModule(new URL('capture-worklet.js', document.baseURI).href);
      const w = new AudioWorkletNode(ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      w.port.onmessage = (e) => {
        if (e.data instanceof Float32Array) push(e.data);
        else if (typeof e.data?.start === 'number') this.startTime = e.data.start;
      };
      node = w;
    } catch {
      // запасной путь для старых версий Safari
      const sp = ctx.createScriptProcessor(4096, 1, 1);
      sp.onaudioprocess = (e) => {
        if (isNaN(this.startTime)) this.startTime = ctx.currentTime - e.inputBuffer.duration;
        push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      node = sp;
    }
    // выход узла молчит, но подключение нужно, чтобы обработка шла
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    this.nodes = [src, node, mute];
  }

  get recording() { return this.ctx !== null; }
  get context() { return this.ctx; }
  /** Задержка вывода звука: щелчок слышен на столько позже, чем запланирован. */
  get outputLatency() {
    const c = this.ctx as (AudioContext & { outputLatency?: number }) | null;
    return (c?.outputLatency || 0) + (c?.baseLatency || 0);
  }

  /** Останавливает запись и полностью отпускает микрофон. */
  async stop(): Promise<Recording> {
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    // ждём последний кусок из обработчика
    await new Promise((r) => setTimeout(r, 120));
    this.nodes.forEach((n) => n.disconnect());
    this.nodes = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    const total = this.chunks.reduce((s, c) => s + c.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const c of this.chunks) { samples.set(c, o); o += c.length; }
    this.chunks = [];
    return { samples, sampleRate };
  }
}
