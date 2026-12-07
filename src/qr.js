// GET /api/qr.png?d=<url>  ->  PNG QR code (email apps like Gmail won't show SVG, so this is a real PNG).
// Only check-in pass and ticket links are encoded, so this can't be used as an open QR generator.
import qrcode from 'qrcode-generator';
import { CHECKIN_URL } from './lib/pass.js';

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export async function qrPng(text, scale = 10, border = 3) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), size = (n + border * 2) * scale;
  const raw = new Uint8Array(size * (size + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size + 1);
    raw[row] = 0; // no filter
    const my = Math.floor(y / scale) - border;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - border;
      const dark = my >= 0 && mx >= 0 && my < n && mx < n && q.isDark(my, mx);
      raw[row + 1 + x] = dark ? 0x0b : 0xff;
    }
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, size); dv.setUint32(4, size);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit grayscale
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array())];
  const png = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { png.set(p, o); o += p.length; }
  return png;
}

export async function onRequestGet({ request }) {
  const d = new URL(request.url).searchParams.get('d') || '';
  const ticket = /^https:\/\/[a-z0-9.-]+\.(torqevents\.com|workers\.dev)\/t\/[A-Z0-9]{10,40}$/i.test(d) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/t\/[A-Z0-9]{10,40}$/i.test(d);
  if ((!d.startsWith(CHECKIN_URL) && !ticket) || d.length > 300) return new Response('Not allowed', { status: 400 });
  const png = await qrPng(d);
  return new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' } });
}
