// Кладёт модель basic-pitch из пакета рядом с приложением (public/models/basic-pitch).
import { copyFileSync, mkdirSync } from 'node:fs';
const src = 'node_modules/@spotify/basic-pitch/';
const dst = 'public/models/basic-pitch/';
mkdirSync(dst, { recursive: true });
for (const f of ['model/model.json', 'model/group1-shard1of1.bin', 'LICENSE']) {
  copyFileSync(src + f, dst + f.replace('model/', '').replace('LICENSE', 'BASIC-PITCH-LICENSE.txt'));
}
console.log('модель basic-pitch скопирована');
