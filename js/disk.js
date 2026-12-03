// Saving recordings as real files in a folder on this computer (File System Access API, Chrome/Edge).
// Layout matches the Windows app: <folder>/recordings/3rd Dec 2026/3rd Dec 2026 14-31-05 live/...
import { get, put } from './store.js';
export const supported = () => 'showDirectoryPicker' in window;
export async function folder(ask = false) {
  let h = await get('kv', 'dirHandle');
  if (!h && ask) { h = await window.showDirectoryPicker({ id: 'omi-recordings', mode: 'readwrite' }); await put('kv', h, 'dirHandle'); }
  if (!h) return null;
  if (await h.queryPermission({ mode: 'readwrite' }) === 'granted') return h;
  if (ask && await h.requestPermission({ mode: 'readwrite' }) === 'granted') return h;
  return null;
}
/** Merged copies (a selection or the day master) go in <day>/Merged/, like the Windows app. */
export async function saveMerged(root, d, name, blob) {
  const rec = await root.getDirectoryHandle('recordings', { create: true }), day = await rec.getDirectoryHandle(dayName(d), { create: true });
  const m = await day.getDirectoryHandle('Merged', { create: true }), fh = await m.getFileHandle(name, { create: true }), w = await fh.createWritable();
  await w.write(blob); await w.close();
  if ((await fh.getFile()).size !== blob.size) throw new Error(`${name} was not written completely`);
  return `recordings/${dayName(d)}/Merged/${name}`;
}
export async function folderName() { const h = await get('kv', 'dirHandle'); return h ? h.name : null; }
export async function forget() { await put('kv', null, 'dirHandle'); }
export function dayName(d) { const n = d.getDate(), s = (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${s} ${d.toLocaleString('en-GB', { month: 'short' })} ${d.getFullYear()}`; }
const pad = n => String(n).padStart(2, '0');
async function exists(dir, name) { try { await dir.getDirectoryHandle(name); return true; } catch { return false; } }
/** Writes `files` ({name: Blob}) into the recording's folder and reads each back to check its size. Returns the relative path. */
export async function save(root, r, files) {
  const d = new Date(r.started), rec = await root.getDirectoryHandle('recordings', { create: true });
  const day = await rec.getDirectoryHandle(dayName(d), { create: true });
  let name = r.diskName;
  if (!name) { const base = `${dayName(d)} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())} ${r.source}`; name = base;
    for (let i = 2; await exists(day, name); i++) name = `${base} (${i})`; }
  const dir = await day.getDirectoryHandle(name, { create: true });
  for (const [fn, blob] of Object.entries(files)) {
    if (!blob) continue;
    const fh = await dir.getFileHandle(fn, { create: true }), w = await fh.createWritable();
    await w.write(blob); await w.close();
    if ((await fh.getFile()).size !== blob.size) throw new Error(`${fn} was not written completely`);
  }
  r.diskName = name; r.disk = `recordings/${dayName(d)}/${name}`;
  return r.disk;
}
