// Generates build/icon.png (512×512): violet rounded square with white "heatmap" bars.
// Run: node build/make-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 512;
const px = Buffer.alloc(S * S * 4);
const inRounded = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const bars = [0.35, 0.55, 0.8, 1.0, 0.7, 0.45, 0.3];
const bw = 38, gap = 18, total = bars.length * bw + (bars.length - 1) * gap;
const left = (S - total) / 2, base = 380, maxH = 250;
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    // 4× supersampled coverage for smooth edges
    let bg = 0, fg = 0;
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const X = x + (sx + 0.5) / 2, Y = y + (sy + 0.5) / 2;
      if (inRounded(X, Y, 16, 16, S - 16, S - 16, 100)) {
        bg++;
        bars.forEach((h, k) => {
          const x0 = left + k * (bw + gap);
          if (inRounded(X, Y, x0, base - h * maxH, x0 + bw, base, bw / 2)) fg++;
        });
      }
    }
    const t = y / S; // vertical gradient
    const r = Math.round(124 + (155 - 124) * t), g = Math.round(92 + (130 - 92) * t), b = 255;
    const a = bg / 4, f = fg / Math.max(1, bg);
    px[i] = Math.round(r + (255 - r) * f);
    px[i + 1] = Math.round(g + (255 - g) * f);
    px[i + 2] = Math.round(b + (255 - b) * f);
    px[i + 3] = Math.round(a * 255);
  }
}
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync(new URL('./icon.png', import.meta.url), Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
]));
console.log('wrote build/icon.png');
