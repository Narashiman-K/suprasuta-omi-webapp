// Omi pendant over Web Bluetooth: protocol helpers (ported from the Windows app) and the device class.
export const UUID = {
  omi: '19b10000-e8f2-537e-4f6c-d104768a1214', audio: '19b10001-e8f2-537e-4f6c-d104768a1214',
  codec: '19b10002-e8f2-537e-4f6c-d104768a1214', storage: '30295780-4301-eabd-2904-2849adfeae43',
  storageData: '30295781-4301-eabd-2904-2849adfeae43', storageCtl: '30295782-4301-eabd-2904-2849adfeae43',
  battery: 'battery_service', batteryLevel: 'battery_level', info: 'device_information',
  firmware: 'firmware_revision_string', model: 'model_number_string',
};
export const RECORD = 444, EARLIEST_TS = 1704067200, UPTIME = 0x80000000;

export function opusSamples48k(p) {
  const toc = p[0], cfg = toc >> 3;
  const frame = cfg < 12 ? [480, 960, 1920, 2880][cfg % 4] : cfg < 16 ? [480, 960][cfg % 2] : [120, 240, 480, 960][cfg % 4];
  const c = toc & 3;
  return frame * (c === 0 ? 1 : c < 3 ? 2 : (p[1] & 0x3f));
}

export class FrameAssembler { // live notifications -> Opus frames
  constructor() { this.last = null; this.lost = 0; this.buf = null; }
  push(d) {
    const pkt = d[0] | (d[1] << 8), idx = d[2], pay = d.subarray(3), out = [];
    let cont = true;
    if (this.last !== null) { const exp = (this.last + 1) & 0xffff; if (pkt !== exp) { cont = false; this.lost += (pkt - exp) & 0xffff; } }
    this.last = pkt;
    if (idx === 0) { if (this.buf) out.push(this.buf); this.buf = pay.slice(); }
    else if (this.buf && cont) { const b = new Uint8Array(this.buf.length + pay.length); b.set(this.buf); b.set(pay, this.buf.length); this.buf = b; }
    else { if (this.buf) out.push(this.buf); this.buf = null; }
    return out;
  }
  flush() { const o = this.buf ? [this.buf] : []; this.buf = null; return o; }
}

export function recordTs(r) { const v = ((r[0] << 24) >>> 0) + (r[1] << 16) + (r[2] << 8) + r[3]; return v & UPTIME ? 0 : v; }
export function recordFrames(r) {
  const a = r.subarray(4), out = []; let o = 0;
  while (o < a.length - 1) { const n = a[o]; if (!n) { o++; continue; } if (o + 1 + n >= a.length) break; out.push(a.slice(o + 1, o + 1 + n)); o += n + 1; }
  return out;
}
export function recordOk(r, toc, now) {
  const raw = ((r[0] << 24) >>> 0) + (r[1] << 16) + (r[2] << 8) + r[3];
  if (!(raw & UPTIME) && !(raw >= EARLIEST_TS && raw <= now + 86400)) return [false, []];
  const f = recordFrames(r);
  if (!f.length) return [r.subarray(4).every(x => x === 0), []];
  if (toc !== null && f.some(x => x[0] !== toc)) return [false, []];
  return [true, f];
}
export class RobustReassembler { // rebuilds records; recovers if a Bluetooth chunk went missing
  constructor(now, size = RECORD) { this.now = now; this.size = size; this.buf = new Uint8Array(0); this.toc = null; this.resyncs = 0; }
  ok(o) { return recordOk(this.buf.subarray(o, o + this.size), this.toc, this.now); }
  append(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length); this.buf = b;
    const out = [], n = this.size;
    while (this.buf.length >= n) {
      const [ok, fr] = this.ok(0);
      if (ok) { if (this.toc === null && fr.length) this.toc = fr[0][0]; out.push([this.buf.slice(0, n), fr]); this.buf = this.buf.subarray(n); continue; }
      if (this.buf.length < 3 * n) break;
      let k = 1; for (; k <= this.buf.length - 2 * n; k++) if (this.ok(k)[0] && this.ok(k + n)[0]) break;
      this.resyncs++; this.buf = this.buf.subarray(k);
    }
    return out;
  }
}
const be64 = (v, o) => Number(new DataView(v.buffer, v.byteOffset).getBigUint64(o));
const cmdRead = seq => { const b = new DataView(new ArrayBuffer(9)); b.setUint8(0, 0x11); b.setBigUint64(1, BigInt(seq)); return b.buffer; };
const cmdAdvance = seq => { const b = new DataView(new ArrayBuffer(9)); b.setUint8(0, 0x12); b.setBigUint64(1, BigInt(seq)); return b.buffer; };

export class OmiDevice extends EventTarget {
  static supported() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }
  async pick(name = null) { // name: show only this pendant in the chooser (one tap after a refresh)
    this.dev = await navigator.bluetooth.requestDevice({ filters: name ? [{ name }] : [{ namePrefix: 'Omi' }, { services: [UUID.omi] }],
      optionalServices: [UUID.omi, UUID.storage, UUID.battery, UUID.info] });
    return this.connect();
  }
  static canRemember() { return !!navigator.bluetooth?.getDevices; }
  async reuse(name = null) { // reconnect to a pendant chosen before, without the chooser (where the browser allows it)
    if (!navigator.bluetooth?.getDevices) return false;
    const list = await navigator.bluetooth.getDevices();
    this.dev = (name && list.find(d => d.name === name)) || list.find(d => (d.name || '').startsWith('Omi'));
    if (!this.dev) return false;
    await this.connect(); return true;
  }
  async connect() { // also used to reconnect after the screen locked: same pendant, no chooser
    if (this._lis !== this.dev) { this._lis = this.dev; this.dev.addEventListener('gattserverdisconnected', () => this.dispatchEvent(new Event('disconnected'))); }
    this.gatt = await this.dev.gatt.connect();
    const omi = await this.gatt.getPrimaryService(UUID.omi);
    this.codec = (await (await omi.getCharacteristic(UUID.codec)).readValue()).getUint8(0);
    this.audio = await omi.getCharacteristic(UUID.audio);
    try { const i = await this.gatt.getPrimaryService(UUID.info); const dec = new TextDecoder();
      this.firmware = dec.decode(await (await i.getCharacteristic(UUID.firmware)).readValue());
      this.model = dec.decode(await (await i.getCharacteristic(UUID.model)).readValue()); } catch { this.firmware = '?'; this.model = 'Omi'; }
    await this.battery();
    return this;
  }
  async battery() { try { const b = await (await this.gatt.getPrimaryService(UUID.battery)).getCharacteristic(UUID.batteryLevel);
    this.batteryPct = (await b.readValue()).getUint8(0); } catch { /* not offered */ } return this.batteryPct; }
  async startLive(onFrame) {
    this.asm = new FrameAssembler();
    this._onAudio = e => { const d = new Uint8Array(e.target.value.buffer); onFrame(d, this.asm.push(d)); };
    this.audio.addEventListener('characteristicvaluechanged', this._onAudio);
    await this.audio.startNotifications();
  }
  async stopLive() { if (this._onAudio) { this.audio.removeEventListener('characteristicvaluechanged', this._onAudio); await this.audio.stopNotifications().catch(() => {}); } }
  disconnect() { this.dev?.gatt?.disconnect(); }
  async forget() { try { this.disconnect(); await this.dev?.forget?.(); } catch { /* not supported */ } }

  /** Offline storage (firmware 3.0.20+). onRecord(rec, frames, key) for each new block; returns a summary.
   *  The pendant is freed only if every block arrived intact and `commit()` (saving) succeeded. */
  async syncRing({ seen, onRecord, commit, progress }) {
    const st = await this.gatt.getPrimaryService(UUID.storage);
    const data = await st.getCharacteristic(UUID.storageData), ctl = await st.getCharacteristic(UUID.storageCtl);
    const status = new DataView((await ctl.readValue()).buffer);
    const unread = status.getUint32(4, true), rtcValid = status.getUint32(12, true);
    if (!unread) return { message: 'Pendant storage: nothing new to sync' };
    const q = []; let wake = null;
    const onN = e => { q.push(new Uint8Array(e.target.value.buffer.slice(0))); wake && wake(); };
    data.addEventListener('characteristicvaluechanged', onN); await data.startNotifications();
    const next = async (ms) => { const end = Date.now() + ms; while (!q.length) { if (Date.now() > end) return null; await new Promise(r => { wake = r; setTimeout(r, 250); }); } return q.shift(); };
    try {
      await data.writeValueWithResponse(new Uint8Array([0x10]));
      let info = null; for (let i = 0; i < 20 && !info; i++) { const v = await next(4000); if (!v) break; if (v[0] === 2 && v.length >= 31) info = v; }
      if (!info) throw new Error('pendant did not answer the storage INFO command');
      const readSeq = be64(info, 1); let expected = be64(info, 9) - readSeq;
      const covered = new Set(); let done = null, resyncs = 0;
      for (const pass of [1, 2]) {
        await data.writeValueWithResponse(cmdRead(readSeq));
        const asm = new RobustReassembler(Date.now() / 1000), dup = {}; let n = 0;
        for (;;) {
          const v = await next(20000); if (!v) throw new Error('transfer stalled (no data for 20 s)');
          if (v[0] === 5) { if (be64(v, 1) !== readSeq) throw new Error('pendant started at an unexpected position'); continue; }
          if (v[0] === 1) { if (v[1]) throw new Error('pendant rejected the read'); continue; }
          if (v[0] === 4) { done = { status: v[1], next: be64(v, 2) }; break; }
          if (v[0] !== 3) continue;
          for (const [rec, frames] of asm.append(v.subarray(1))) {
            n++; const h = await sha1(rec); dup[h] = (dup[h] || 0) + 1; const key = `${h}#${dup[h]}`;
            covered.add(key); if (!seen.has(key)) await onRecord(rec, frames, key, rtcValid);
            if (n % 200 === 0) progress?.(Math.min(99, Math.floor(n * 100 / expected)), `Downloaded ${n} of ${expected} blocks`);
          }
        }
        resyncs += asm.resyncs;
        if (!done || done.status) throw new Error('pendant reported an incomplete transfer');
        expected = done.next - readSeq;
        if (covered.size >= expected || !asm.resyncs) break;
      }
      const saved = await commit();
      if (covered.size < expected || !saved) return { message: `Copied what arrived; ${expected - covered.size} damaged blocks stay on the pendant`, cleared: false };
      await data.writeValueWithResponse(cmdAdvance(done.next));
      const ack = await next(5000);
      const cleared = !!(ack && ack[0] === 1 && ack[1] === 0);
      return { message: `Synced ${covered.size} blocks. ${cleared ? 'Pendant space freed.' : 'Pendant did not confirm freeing space; audio stays on it.'}`, cleared, resyncs };
    } finally { data.removeEventListener('characteristicvaluechanged', onN); await data.stopNotifications().catch(() => {}); }
  }
}
export async function sha1(u8) { const h = await crypto.subtle.digest('SHA-1', u8); return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''); }
