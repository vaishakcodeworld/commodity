/**
 * Pure Node.js PNG Icon Generator (zero external image dependencies)
 * Generates crisp 192x192, 512x512, and 72x72 PNG icons for Chrome PWA install & notifications.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ICONS_DIR = path.join(__dirname, '..', 'public', 'icons');
if (!fs.existsSync(ICONS_DIR)) {
  fs.mkdirSync(ICONS_DIR, { recursive: true });
}

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function createPng(size, drawPixel) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);

  for (let y = 0; y < size; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = drawPixel(x, y, size);
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function drawAppIcon(x, y, size) {
  const nx = x / size;
  const ny = y / size;

  // Deep obsidian background with subtle golden radial glow
  const cx = nx - 0.5;
  const cy = ny - 0.45;
  const distCenter = Math.hypot(cx, cy);
  const glow = Math.max(0, 1 - distCenter * 1.6);

  let r = Math.round(11 + glow * 26);
  let g = Math.round(16 + glow * 22);
  let b = Math.round(28 + glow * 14);
  const a = 255;

  // Gold circular ring border
  const ringDist = Math.abs(Math.hypot(nx - 0.5, ny - 0.5) - 0.38);
  if (ringDist < 0.028) {
    return [245, 196, 81, 255];
  }

  // Rising bull candle / chart line inside circle
  const pts = [
    [0.24, 0.64],
    [0.39, 0.53],
    [0.51, 0.59],
    [0.74, 0.32]
  ];
  let minLine = 999;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToSegment(nx, ny, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (d < minLine) minLine = d;
  }

  // Arrow head at (0.74, 0.32)
  const dArr1 = distToSegment(nx, ny, 0.74, 0.32, 0.62, 0.33);
  const dArr2 = distToSegment(nx, ny, 0.74, 0.32, 0.72, 0.44);
  minLine = Math.min(minLine, dArr1, dArr2);

  if (minLine < 0.032) {
    // Emerald bullish peak near top-right, gold on left
    if (nx > 0.54 && ny < 0.5) {
      return [34, 211, 154, 255];
    }
    return [245, 196, 81, 255];
  }

  // Three golden bullion bars / candles at bottom
  const bars = [
    { x1: 0.31, x2: 0.37, y1: 0.65, y2: 0.74 },
    { x1: 0.47, x2: 0.53, y1: 0.63, y2: 0.74 },
    { x1: 0.63, x2: 0.69, y1: 0.52, y2: 0.74 }
  ];
  for (const bar of bars) {
    if (nx >= bar.x1 && nx <= bar.x2 && ny >= bar.y1 && ny <= bar.y2) {
      return [245, 196, 81, 255];
    }
  }

  return [r, g, b, a];
}

function drawBadge(x, y, size) {
  const nx = x / size;
  const ny = y / size;
  const d = Math.hypot(nx - 0.5, ny - 0.5);
  if (d > 0.46) return [0, 0, 0, 0];
  const d1 = distToSegment(nx, ny, 0.25, 0.64, 0.46, 0.48);
  const d2 = distToSegment(nx, ny, 0.46, 0.48, 0.56, 0.56);
  const d3 = distToSegment(nx, ny, 0.56, 0.56, 0.76, 0.32);
  if (Math.min(d1, d2, d3) < 0.055) return [255, 255, 255, 255];
  if (Math.abs(d - 0.42) < 0.04) return [255, 255, 255, 255];
  return [0, 0, 0, 0];
}

fs.writeFileSync(path.join(ICONS_DIR, 'icon-192.png'), createPng(192, drawAppIcon));
fs.writeFileSync(path.join(ICONS_DIR, 'icon-512.png'), createPng(512, drawAppIcon));
fs.writeFileSync(path.join(ICONS_DIR, 'badge-72.png'), createPng(72, drawBadge));

console.log('Generated PWA icons in public/icons/');
