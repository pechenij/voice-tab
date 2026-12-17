// Метроном: щелчки планируются заранее по часам AudioContext — точно, без «плавания».
// Щелчок — короткий шумовой удар без высоты тона, чтобы распознаватель не принял его за ноту.

export class Metronome {
  private timer = 0;
  private next = 0;
  private noise: AudioBuffer;
  firstBeat = 0; // время первого щелчка (часы AudioContext)

  constructor(private ctx: BaseAudioContext, public bpm: number, public sound: boolean, public volume = 0.5) {
    const len = Math.round(ctx.sampleRate * 0.03);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let seed = 99;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      d[i] = (seed / 1073741824 - 1) * Math.exp(-i / (len / 6));
    }
  }

  get beatSec() { return 60 / this.bpm; }

  /** Номер доли (дробный) в момент time; отрицательный — до первого щелчка. */
  beatAt(time: number) { return (time - this.firstBeat) / this.beatSec; }

  click(time: number, accent: boolean) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accent ? 3200 : 2200;
    bp.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.value = this.volume * (accent ? 1 : 0.6);
    src.connect(bp); bp.connect(g); g.connect(this.ctx.destination);
    src.start(time);
  }

  start(at: number) {
    this.firstBeat = at;
    this.next = 0;
    const tick = () => {
      while (this.firstBeat + this.next * this.beatSec < this.ctx.currentTime + 0.15) {
        if (this.sound) this.click(this.firstBeat + this.next * this.beatSec, this.next % 4 === 0);
        this.next++;
      }
    };
    tick();
    this.timer = window.setInterval(tick, 25);
  }

  stop() { clearInterval(this.timer); }
}
