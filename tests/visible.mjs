// Reads a PNG screenshot, so that tests judge what a person would see. The
// counters inside the page keep counting even when nothing is visible.
import { inflateSync } from 'node:zlib';

export function decode(png) {
  let at = 8, width, height, channels; const parts = [];
  while (at < png.length) {
    const size = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12]) throw new Error('unsupported PNG format');
    } else if (type === 'IDAT') parts.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, data = Buffer.alloc(stride * height);
  for (let y = 0, r = 0; y < height; y++) {
    const filter = raw[r++], row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[row + x - channels] : 0, b = y ? data[row + x - stride] : 0, c = x >= channels && y ? data[row + x - stride - channels] : 0;
      let add = 0;
      if (filter === 1) add = a; else if (filter === 2) add = b; else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[row + x] = raw[r++] + add;
    }
  }
  const at2 = (x, y) => { const i = y * stride + x * channels; return (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]; };
  return { width, height, at: at2 };
}

// Share of pixels in the box that don't have its most common colour.
export function drawn(img, x0, y0, x1, y1) {
  const n = new Map(); let all = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const c = img.at(x, y); n.set(c, (n.get(c) ?? 0) + 1); all++; }
  return 1 - Math.max(...n.values()) / all;
}

// Share of pixels in the box that differ between two pictures.
export function changed(a, b, x0, y0, x1, y1) {
  let n = 0, all = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { if (a.at(x, y) !== b.at(x, y)) n++; all++; }
  return n / all;
}
