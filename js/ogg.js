// Ogg Opus container writer/reader (RFC 7845). Opus packets are stored byte for byte.
import { opusSamples48k } from './omi.js';
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let r = i << 24; for (let j = 0; j < 8; j++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1); t[i] = r >>> 0; } return t; })();
function crc(b) { let c = 0; for (let i = 0; i < b.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ b[i]) & 0xff]) >>> 0; return c; }
export class OggOpusWriter {
  constructor(rate = 16000) {
    this.parts = []; this.seq = 0; this.granule = 0; this.packets = 0; this.pending = [];
    const head = new Uint8Array(19); head.set(new TextEncoder().encode('OpusHead')); const dv = new DataView(head.buffer);
    dv.setUint8(8, 1); dv.setUint8(9, 1); dv.setUint16(10, 0, true); dv.setUint32(12, rate, true);
    const v = new TextEncoder().encode('Suprasuta Omi Recorder (web)'); const tags = new Uint8Array(8 + 4 + v.length + 4);
    tags.set(new TextEncoder().encode('OpusTags')); new DataView(tags.buffer).setUint32(8, v.length, true); tags.set(v, 12);
    this.page([head], 0, 2); this.page([tags], 0, 0);
  }
  page(pk, gran, flags) {
    const lace = []; for (const p of pk) { let n = p.length; while (n >= 255) { lace.push(255); n -= 255; } lace.push(n); }
    const body = pk.reduce((a, p) => a + p.length, 0), b = new Uint8Array(27 + lace.length + body), dv = new DataView(b.buffer);
    b.set([0x4f, 0x67, 0x67, 0x53]); dv.setUint8(5, flags); dv.setBigUint64(6, BigInt(gran), true); dv.setUint32(14, 0x0a1b2c3d, true);
    dv.setUint32(18, this.seq++, true); b[26] = lace.length; b.set(lace, 27); let o = 27 + lace.length; for (const p of pk) { b.set(p, o); o += p.length; }
    dv.setUint32(22, crc(b), true); this.parts.push(b);
  }
  write(p) {
    if (!p.length) return;
    const segs = this.pending.reduce((a, x) => a + Math.floor(x.length / 255) + 1, 0) + Math.floor(p.length / 255) + 1;
    if (this.pending.length && (this.pending.length >= 50 || segs > 255)) { this.page(this.pending, this.granule, 0); this.pending = []; }
    this.granule += opusSamples48k(p); this.packets++; this.pending.push(p);
  }
  close() { this.page(this.pending, this.granule, 4); this.pending = []; return new Blob(this.parts, { type: 'audio/ogg' }); }
  get seconds() { return this.granule / 48000; }
}
export function readOggPackets(u8) { // used to import .ogg files
  const out = []; let o = 0, carry = [];
  while (o + 27 <= u8.length && u8[o] === 0x4f) {
    const n = u8[o + 26], lace = u8.subarray(o + 27, o + 27 + n); let p = o + 27 + n;
    for (const l of lace) { carry.push(u8.subarray(p, p + l)); p += l; if (l < 255) { const t = new Uint8Array(carry.reduce((a, c) => a + c.length, 0)); let k = 0; for (const c of carry) { t.set(c, k); k += c.length; } out.push(t); carry = []; } }
    o = p;
  }
  return out.slice(2);
}
