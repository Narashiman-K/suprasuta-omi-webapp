// Saving recordings as real files in a folder on this computer (File System Access API, Chrome/Edge).
// Layout matches the Windows app: <folder>/recordings/3rd Dec 2026/3rd Dec 2026 14-31-05 live/...
import { get, put } from './store.js';
const N = () => window.__omiNative?.root; // the Android app saves to Documents/Suprasuta Omi on the phone
const sizeOf = async fh => fh.size ? fh.size() : (await fh.getFile()).size;
export const supported = () => !!N() || 'showDirectoryPicker' in window;
export async function folder(ask = false) {
  if (N()) return N();
  let h = await get('kv', 'dirHandle');
  if (!h && ask) { h = await window.showDirectoryPicker({ id: 'omi-recordings', mode: 'readwrite' }); await put('kv', h, 'dirHandle'); }
  if (!h) return null;
  if (await h.queryPermission({ mode: 'readwrite' }) === 'granted') return h;
  if (ask && await h.requestPermission({ mode: 'readwrite' }) === 'granted') return h;
  return null;
}
/** 'granted', 'prompt' (one tap needed) or null (no folder chosen). */
export async function state() { if (N()) return 'granted'; const h = await get('kv', 'dirHandle'); if (!h) return null; try { return await h.queryPermission({ mode: 'readwrite' }); } catch { return null; } }
export async function readFile(root, rel) { const p = rel.split('/'); let d = root; for (const x of p.slice(0, -1)) d = await d.getDirectoryHandle(x); return (await d.getFileHandle(p.at(-1))).getFile(); }
/** Every recording folder under recordings/<day>/ (the Windows app's layout too), and the day's Merged files. */
export async function* scan(root) {
  let rec; try { rec = await root.getDirectoryHandle('recordings'); } catch { return; }
  for await (const [dn, dh] of rec.entries()) { if (dh.kind !== 'directory') continue;
    for await (const [rn, rh] of dh.entries()) {
      if (rh.kind !== 'directory') continue;
      const files = {}; for await (const [fn, fh] of rh.entries()) if (fh.kind === 'file') files[fn] = fh;
      yield { day: dn, name: rn, path: `recordings/${dn}/${rn}`, files, merged: rn === 'Merged' };
    } }
}
/** "3rd Dec 2026" -> Date at noon, or null. */
export function parseDay(s) { const d = new Date(s.replace(/^(\d+)(st|nd|rd|th)/, '$1') + ' 12:00'); return isNaN(d) ? null : d; }
const safe = s => (s || '').replace(/[\\/:*?"<>|]+/g, '-').trim();
/** Merged copies (a selection or the day master) go in <day>/Merged/, like the Windows app. */
export async function saveMerged(root, d, name, blob) {
  const rec = await root.getDirectoryHandle('recordings', { create: true }), day = await rec.getDirectoryHandle(dayName(d), { create: true });
  const m = await day.getDirectoryHandle('Merged', { create: true }), fh = await m.getFileHandle(name, { create: true }), w = await fh.createWritable();
  await w.write(blob); await w.close();
  if ((await sizeOf(fh)) !== blob.size) throw new Error(`${name} was not written completely`);
  return `recordings/${dayName(d)}/Merged/${name}`;
}
export async function folderName() { if (N()) return N().label; const h = await get('kv', 'dirHandle'); return h ? h.name : null; }
export async function forget() { await put('kv', null, 'dirHandle'); }
export function dayName(d) { const n = d.getDate(), s = (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${s} ${d.toLocaleString('en-GB', { month: 'short' })} ${d.getFullYear()}`; }
const pad = n => String(n).padStart(2, '0');
async function exists(dir, name) { try { await dir.getDirectoryHandle(name); return true; } catch { return false; } }
/** Writes `files` ({name: Blob}) into the recording's folder and reads each back to check its size. Returns the relative path. */
export async function save(root, r, files) {
  const d = new Date(r.started), rec = await root.getDirectoryHandle('recordings', { create: true });
  const dn = r.diskDay || dayName(d), day = await rec.getDirectoryHandle(dn, { create: true });
  let name = r.diskName;
  if (!name) { const base = `${dayName(d)} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())} ${r.source}${r.device ? ' ' + safe(r.device) : ''}`; name = base;
    for (let i = 2; await exists(day, name); i++) name = `${base} (${i})`; }
  const dir = await day.getDirectoryHandle(name, { create: true });
  for (const [fn, blob] of Object.entries(files)) {
    if (!blob) continue;
    const fh = await dir.getFileHandle(fn, { create: true }), w = await fh.createWritable();
    await w.write(blob); await w.close();
    if ((await sizeOf(fh)) !== blob.size) throw new Error(`${fn} was not written completely`);
  }
  r.diskName = name; r.diskDay = dn; r.disk = `recordings/${dn}/${name}`;
  return r.disk;
}
