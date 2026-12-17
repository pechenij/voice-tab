// Рисует иконку приложения (6 струн и цифры-лады) и сохраняет PNG разных размеров.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = px(x / size, y / size);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const bg = [15, 17, 21], line = [120, 128, 145], amber = [251, 191, 36], red = [239, 68, 68];
const dots = [[0.3, 4], [0.45, 2], [0.6, 3], [0.75, 1]]; // (x, струна)
function pixel(u, v) {
  const strY = (s) => 0.27 + s * 0.092;
  for (const [dx, s] of dots) {
    if (Math.hypot(u - dx, v - strY(s)) < 0.045) return amber;
  }
  if (u > 0.14 && u < 0.86) for (let s = 0; s < 6; s++) if (Math.abs(v - strY(s)) < 0.008) return line;
  // волна голоса сверху
  const wave = 0.15 + 0.03 * Math.sin(u * 22);
  if (u > 0.14 && u < 0.86 && Math.abs(v - wave) < 0.012) return red;
  return bg;
}
for (const s of [180, 192, 512]) writeFileSync(`public/icons/icon-${s}.png`, png(s, pixel));
console.log('иконки готовы');
