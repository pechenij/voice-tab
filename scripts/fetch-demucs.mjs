// Кладёт модель Demucs (htdemucs_6s, окна 3.9 с, MIT) в public/models/demucs/, проверяя контрольную сумму.
// Источник: huggingface.co/Andremi/audioweb-models. В git модель не хранится (57 МБ), её скачивает сборка.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';

const URL_MODEL = 'https://huggingface.co/Andremi/audioweb-models/resolve/main/demucs_htdemucs_6s_s39_fp16w_ca.onnx';
const SHA = '761501fb6448709414eb4ce13d67dbd2866de165c94770c7d893d63b9ba0c2d1';
const DIR = 'public/models/demucs/';
const FILE = DIR + 'htdemucs_6s_s39.onnx';
const LOCAL = '.downloads/demucs/model.onnx';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
mkdirSync(DIR, { recursive: true });
if (existsSync(FILE) && sha(readFileSync(FILE)) === SHA) {
  console.log('модель Demucs на месте');
} else {
  if (existsSync(LOCAL) && sha(readFileSync(LOCAL)) === SHA) {
    copyFileSync(LOCAL, FILE);
  } else {
    console.log('скачиваю модель Demucs (57 МБ)…');
    const r = await fetch(URL_MODEL);
    if (!r.ok) throw new Error('не удалось скачать модель: ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (sha(buf) !== SHA) throw new Error('контрольная сумма модели не совпала');
    writeFileSync(FILE, buf);
  }
  console.log('модель Demucs готова');
}
writeFileSync(DIR + 'LICENSE.txt', `HTDemucs 6s (htdemucs_6s), Meta AI — Alexandre Défossez, Simon Rouard and contributors.
MIT License, https://github.com/facebookresearch/demucs
ONNX export (fp16 weights, chunked attention, 3.9 s window): https://huggingface.co/Andremi/audioweb-models (MIT).
`);
