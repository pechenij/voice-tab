// Забирает сырой звук с микрофона кусками по 2048 отсчётов.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.pos = 0;
  }
  process(inputs, outputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      if (!this.started) {
        // время первого записанного отсчёта — чтобы совместить запись с метрономом
        this.started = true;
        this.port.postMessage({ start: currentTime });
      }
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.pos++] = ch[i];
        if (this.pos === this.buf.length) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(2048);
          this.pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('capture', CaptureProcessor);
