// Фоновый расчёт разделения, чтобы экран не зависал. После работы поток закрывается —
// так телефон сразу получает обратно всю память модели.
import { getDemucs, separate, MODEL_SHA256, type Stereo } from './demucs';
import { splitByPan } from './pan';

type Msg =
  | { type: 'demucs'; left: Float32Array; right: Float32Array; modelUrl: string }
  | { type: 'pan'; left: Float32Array; right: Float32Array };

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

async function fetchModel(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error('не удалось загрузить модель (' + r.status + ')');
  const total = Number(r.headers.get('content-length')) || 57e6;
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    post({ type: 'progress', stage: 'download', p: Math.min(1, got / total) });
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  chunks.length = 0;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== MODEL_SHA256) throw new Error('файл модели повреждён — попробуйте ещё раз');
  return buf;
}

function flat(s: Record<string, Stereo>) {
  const transfer: Transferable[] = [];
  for (const v of Object.values(s)) transfer.push(v.left.buffer, v.right.buffer);
  return transfer;
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.type === 'pan') {
      const parts = splitByPan({ left: m.left, right: m.right });
      post({ type: 'done', stems: parts }, flat(parts));
      return;
    }
    post({ type: 'progress', stage: 'download', p: 0 });
    const sess = await getDemucs(() => fetchModel(m.modelUrl));
    post({ type: 'progress', stage: 'separate', p: 0 });
    const stems = await separate(sess, { left: m.left, right: m.right }, (p) => post({ type: 'progress', stage: 'separate', p }));
    post({ type: 'done', stems }, flat(stems));
  } catch (err: any) {
    post({ type: 'error', message: String(err?.message ?? err) });
  }
};
