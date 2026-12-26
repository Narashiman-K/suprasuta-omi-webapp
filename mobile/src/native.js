// Android app only: gives the web app the two browser features an Android WebView lacks,
// Web Bluetooth (through the Bluetooth LE plugin) and a recordings folder (Documents/Suprasuta Omi on the phone),
// and a foreground service that keeps the app working with the screen locked. Loaded before js/app.js.
import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Capacitor, registerPlugin } from '@capacitor/core';

if (Capacitor.isNativePlatform()) {
  const KeepAlive = registerPlugin('KeepAlive');
  if (!localStorage.lockMode) localStorage.lockMode = 'android';

  /* ---------- Bluetooth ---------- */
  const NAMED = { battery_service: 0x180f, battery_level: 0x2a19, device_information: 0x180a, firmware_revision_string: 0x2a26, model_number_string: 0x2a24 };
  const U = u => typeof u === 'number' ? numberToUUID(u) : NAMED[u] != null ? numberToUUID(NAMED[u]) : String(u).toLowerCase();
  const dv = v => v instanceof DataView ? v : ArrayBuffer.isView(v) ? new DataView(v.buffer, v.byteOffset, v.byteLength) : new DataView(v);
  let ready = null;
  const init = () => ready ||= BleClient.initialize({ androidNeverForLocation: true });
  const saved = () => { try { return JSON.parse(localStorage.nativePendants || '[]'); } catch { return []; } };
  const remember = (id, name) => { localStorage.nativePendants = JSON.stringify([{ id, name }, ...saved().filter(x => x.id !== id)].slice(0, 8)); };

  class Char extends EventTarget {
    constructor(d, s, u) { super(); this.d = d; this.s = s; this.uuid = u; this.value = null; }
    readValue() { return BleClient.read(this.d.id, this.s, this.uuid, { timeout: 10000 }); }
    writeValueWithResponse(v) { return BleClient.write(this.d.id, this.s, this.uuid, dv(v), { timeout: 10000 }); }
    writeValueWithoutResponse(v) { return BleClient.writeWithoutResponse(this.d.id, this.s, this.uuid, dv(v)); }
    writeValue(v) { return this.writeValueWithResponse(v); }
    async startNotifications() {
      await BleClient.startNotifications(this.d.id, this.s, this.uuid, v => { this.value = v; this.dispatchEvent(new Event('characteristicvaluechanged')); });
      return this;
    }
    stopNotifications() { return BleClient.stopNotifications(this.d.id, this.s, this.uuid); }
  }
  class Gatt {
    constructor(d) { this.device = d; this.connected = false; this.services = []; this.chars = {}; }
    async connect() {
      await init();
      await BleClient.connect(this.device.id, () => { this.connected = false; this.device.dispatchEvent(new Event('gattserverdisconnected')); }, { timeout: 20000 });
      this.connected = true;
      try { await BleClient.requestConnectionPriority(this.device.id, 1); } catch { /* not offered */ } // high priority: faster pendant sync
      this.services = await BleClient.getServices(this.device.id);
      return this;
    }
    disconnect() { BleClient.disconnect(this.device.id).catch(() => {}); }
    async getPrimaryService(u) {
      const s = U(u);
      if (!this.services.some(x => x.uuid.toLowerCase() === s)) throw new DOMException('Service not found', 'NotFoundError');
      return { uuid: s, getCharacteristic: async c => { const k = s + '/' + U(c); return this.chars[k] ||= new Char(this.device, s, U(c)); } };
    }
  }
  class Device extends EventTarget {
    constructor(id, name) { super(); this.id = id; this.name = name || 'Omi'; this.gatt = new Gatt(this); }
    async forget() { try { await BleClient.disconnect(this.id); } catch { /* not connected */ }
      localStorage.nativePendants = JSON.stringify(saved().filter(x => x.id !== this.id)); }
  }
  const bluetooth = {
    async requestDevice(o = {}) {
      await init();
      const f = (o.filters || [])[0] || {};
      let d;
      try { d = await BleClient.requestDevice({ ...(f.name ? { name: f.name } : { namePrefix: 'Omi' }), optionalServices: (o.optionalServices || []).map(U) }); }
      catch (e) { const x = new Error(/cancel/i.test(e.message) ? 'No pendant chosen.' : e.message); x.name = /cancel/i.test(e.message) ? 'NotFoundError' : 'Error'; throw x; }
      remember(d.deviceId, d.name || f.name);
      return new Device(d.deviceId, d.name || f.name);
    },
    async getDevices() {
      const s = saved(); if (!s.length) return [];
      await init();
      return s.map(x => new Device(x.id, x.name)); // Android connects by address: no scan, no chooser
    },
  };
  Object.defineProperty(navigator, 'bluetooth', { value: bluetooth, configurable: true });

  /* ---------- recordings folder: Documents/Suprasuta Omi on the phone ---------- */
  const DIR = Directory.Documents, BASE = 'Suprasuta Omi';
  const notFound = () => new DOMException('Not found', 'NotFoundError');
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  async function writeBlob(path, blob) { // in pieces, so large recordings do not pass through the bridge in one go
    const CH = 3 * 512 * 1024, u8 = new Uint8Array(await blob.arrayBuffer());
    await Filesystem.writeFile({ path, directory: DIR, recursive: true, data: b64(u8.subarray(0, CH)) });
    for (let o = CH; o < u8.length; o += CH) await Filesystem.appendFile({ path, directory: DIR, data: b64(u8.subarray(o, o + CH)) });
  }
  let permOk = null;
  const perm = () => permOk ||= Filesystem.requestPermissions().catch(() => null);
  class FFile {
    constructor(path, name) { this.kind = 'file'; this.path = path; this.name = name; }
    async size() { return (await Filesystem.stat({ path: this.path, directory: DIR })).size; }
    async getFile() {
      const st = await Filesystem.stat({ path: this.path, directory: DIR }), r = await Filesystem.readFile({ path: this.path, directory: DIR });
      const bytes = typeof r.data === 'string' ? unb64(r.data) : new Uint8Array(await r.data.arrayBuffer());
      return new File([bytes], this.name, { lastModified: +st.mtime || Date.now() });
    }
    async createWritable() { const parts = [], p = this.path; return { write: async b => { parts.push(b); }, close: async () => writeBlob(p, new Blob(parts)) }; }
  }
  class FDir {
    constructor(path, name) { this.kind = 'directory'; this.path = path; this.name = name; this.label = 'Documents/' + BASE; }
    async queryPermission() { return 'granted'; }
    async requestPermission() { await perm(); return 'granted'; }
    async getDirectoryHandle(n, o = {}) {
      const p = this.path + '/' + n;
      try { const st = await Filesystem.stat({ path: p, directory: DIR }); if (st.type !== 'directory') throw notFound(); }
      catch { if (!o.create) throw notFound(); await perm(); await Filesystem.mkdir({ path: p, directory: DIR, recursive: true }).catch(() => {}); }
      return new FDir(p, n);
    }
    async getFileHandle(n, o = {}) {
      const p = this.path + '/' + n;
      if (!o.create) { try { await Filesystem.stat({ path: p, directory: DIR }); } catch { throw notFound(); } }
      return new FFile(p, n);
    }
    async *entries() {
      let r; try { r = await Filesystem.readdir({ path: this.path, directory: DIR }); } catch { return; }
      for (const f of r.files) yield [f.name, f.type === 'directory' ? new FDir(this.path + '/' + f.name, f.name) : new FFile(this.path + '/' + f.name, f.name)];
    }
  }
  const root = new FDir(BASE, BASE);
  window.__omiNative = {
    root,
    keepAlive: (on, text) => on ? KeepAlive.start({ text: text || 'Connected to your Omi pendant' }) : KeepAlive.stop(),
  };
}
