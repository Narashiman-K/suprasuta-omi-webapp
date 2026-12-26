// Suprasūtā Omi Recorder, web version: everything runs and stays in this browser.
import { OmiDevice, recordTs, FrameAssembler, recordFrames, sha1 } from './omi.js';
import * as disk from './disk.js';
import { OggOpusWriter, readOggPackets } from './ogg.js';
import { decodeOpus, decodeFile, removeSilence, toOriginal, mp3, blobToB64, SR, Mp3Stream, callMix, decodeStereo, PAUSED } from './audio.js';
import * as store from './store.js';
import { saveKey, hasKey, hide } from './keys.js';
import { PROVIDERS, listModels, generate, parseJson, groqTranscribe } from './ai.js';
import * as mom from './mom.js';

const $ = s => document.querySelector(s);
/** Audio kept in this browser, or (key "disk:<path>") a file in the recordings folder, for recordings found there. */
async function getB(key) { if (!key) return null; if (!key.startsWith('disk:')) return store.get('blobs', key);
  const root = await disk.folder(false); if (!root) throw new Error('Allow the recordings folder first (tap the 📁 button).'); return disk.readFile(root, key.slice(5)); }
const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hms = mom.hms, uid = p => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + '-' + p + '-' + Math.random().toString(16).slice(2, 8);
const ROLLOVER_MIN = 15; // browsers process long audio in memory, so live recordings are cut every 15 minutes
let dev = null, live = null, cur = null, ovMode = null;
const cfg = { provider: 'gemini', models: {}, ollamaUrl: 'http://127.0.0.1:11434' };

/* ---------- overlay ---------- */
function showOv(mode, msg, sub = '', pct = null) { ovMode = mode; $('#ov').classList.add('show'); $('#ovMsg').textContent = msg; $('#ovSub').textContent = sub;
  const p = pct != null && mode !== 'result'; $('#ovBarWrap').style.display = p ? '' : 'none'; if (p) { $('#ovBar').style.width = pct + '%'; $('#ovPct').textContent = pct + '%'; }
  $('#ovOk').style.display = mode === 'result' ? '' : 'none'; $('#ovImg').style.display = mode === 'result' ? 'none' : ''; }
const closeOv = () => { ovMode = null; $('#ov').classList.remove('show'); };
$('#ovOk').onclick = closeOv;
window.addEventListener('beforeunload', e => { if (live || ovMode === 'sync') { e.preventDefault(); e.returnValue = ''; } });
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => { $('#ovImg').src = `assets/loader-${dark.matches ? 'dark' : 'light'}.svg`; $('#logo').src = `assets/logo${dark.matches ? '-dark' : ''}.png`; };
dark.addEventListener('change', theme); theme();
document.addEventListener('pointermove', e => { const c = e.target.closest('.lit'); if (!c) return; const r = c.getBoundingClientRect(); c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px'); });
function applyCollapse() { document.querySelectorAll('.card[data-k]').forEach(c => c.classList.toggle('collapsed', !!localStorage['col_' + c.dataset.k])); }
document.addEventListener('click', e => { const h = e.target.closest('h2.hd'); if (!h || e.target.closest('button,input,select,a,label')) return; const c = h.closest('.card'); c.classList.toggle('collapsed'); localStorage['col_' + c.dataset.k] = c.classList.contains('collapsed') ? 1 : ''; });

/* ---------- status ---------- */
function status() {
  const c = live ? '#dc2626' : dev ? '#2563eb' : '#888';
  $('#pill').style.setProperty('--st', c);
  $('#pill span').textContent = (live ? 'Recording' : dev ? 'Connected' : 'Not connected') + (dev?.batteryPct != null ? ` · battery ${dev.batteryPct}%` : '');
  $('#devMeta').innerHTML = dev ? `${esc(dev.model)} · ${esc(dev.dev.name)}<br>Firmware ${esc(dev.firmware)}${live ? ' · lost packets ' + live.asm.lost : ''}` : '';
  $('#dev').innerHTML = dev ? `Connected to <b>${esc(dev.dev.name)}</b>` : 'Not connected. Close the Omi phone app (or switch off phone Bluetooth) first.';
  $('#fw').textContent = dev ? `Firmware ${dev.firmware}` : 'Firmware';
  $('#connBtn').disabled = !!dev; $('#liveBtn').disabled = $('#syncBtn').disabled = $('#discBtn').disabled = !dev;
  $('#liveBtn').textContent = live ? 'Pause recording' : 'Start recording';
}
const say = m => { $('#msg').textContent = m; $('#msg').title = m; };
setInterval(async () => { if (dev) { await dev.battery(); status(); } }, 30000);

/* ---------- pendant ---------- */
const BROWSER = navigator.brave ? 'brave' : /Edg[A]?\//.test(navigator.userAgent) ? 'edge' : 'chrome';
if (!OmiDevice.supported()) $('#banner').textContent = BROWSER === 'brave'
  ? 'Brave has Bluetooth switched off. Open brave://flags, turn on "Web Bluetooth API", tap Relaunch, then open this page again.'
  : 'This browser cannot connect to the pendant over Bluetooth. Use Chrome, Edge or Brave on a laptop or an Android phone (iPhone and Safari are not supported). You can still import audio files.';
let lastDev = null, userDisc = false, backoff = 3000, retryT = null, resumeSync = false, syncing = false;
const savedPendant = () => localStorage.pendantName || '';
function attach(d) {
  dev = d; lastDev = d; backoff = 3000; clearTimeout(retryT); localStorage.pendantName = d.dev.name || '';
  d.onDisc ||= () => onDisconnected(d); d.addEventListener('disconnected', d.onDisc);
  recon(false); status(); startLive();
  if (resumeSync) { resumeSync = false; setTimeout(() => $('#syncBtn').click(), 1000); }
}
function onDisconnected(d) {
  if (dev !== d) return; finishLive('disconnected'); dev = null; status();
  if (userDisc) { userDisc = false; lastDev = null; return say('Pendant disconnected.'); }
  say('Pendant disconnected. Reconnecting by itself…'); tryReconnect();
}
async function tryReconnect() { // same pendant as before: no chooser needed while this page stays open
  clearTimeout(retryT); if (dev || !lastDev) return;
  if (asleep()) return; // a browser stops Bluetooth for hidden pages; carries on when you come back
  try { await lastDev.connect(); attach(lastDev); say('Pendant reconnected.'); }
  catch { recon(true); retryT = setTimeout(tryReconnect, backoff); backoff = Math.min(60000, backoff * 2); }
}
function recon(show) { // one-tap reconnect bar
  $('#recon').style.display = show && !dev ? '' : 'none'; if (!show) return;
  $('#reconTxt').textContent = `${savedPendant() || 'Your pendant'} is not connected.`;
  $('#btTip').style.display = OmiDevice.canRemember() ? 'none' : '';
}
$('#reconBtn').onclick = async () => {
  try { if (lastDev) { await lastDev.connect(); return attach(lastDev); } } catch { /* chooser below */ }
  try { const d = new OmiDevice(); await d.pick(savedPendant() || null); attach(d); }
  catch (e) { say(e.name === 'NotFoundError' ? 'Pendant not found. Is it switched on and close by?' : hide(e.message)); }
};
$('#btTip').onclick = () => showOv('result', `To reconnect after a refresh without choosing the pendant again:\n\n1. Open a new tab and go to ${BROWSER}://flags/#enable-web-bluetooth-new-permissions-backend\n2. Set "Use the new permissions backend for Web Bluetooth" to Enabled.\n3. Tap Relaunch, come back here and connect once.\n\nIf your browser does not show that setting, one tap on "Reconnect" is all that is needed.`);
$('#connBtn').onclick = async () => {
  try { showOv('scan', 'Choose your Omi pendant', 'Pick it in the browser window that opens'); const d = await new OmiDevice().pick(); closeOv(); attach(d); }
  catch (e) { closeOv(); return say(e.name === 'NotFoundError' ? 'No pendant chosen.' : hide(e.message)); }
};
(async () => { try { const d = new OmiDevice(); if (await d.reuse(savedPendant())) return attach(d); } catch { /* chooser needed */ }
  if (savedPendant() && OmiDevice.supported()) recon(true); })();
$('#discBtn').onclick = () => { if (confirm('Disconnect the pendant so your phone can use it?')) { userDisc = true; finishLive('disconnected'); dev.disconnect(); } };

/* ---------- screen lock: keep awake, or let it lock and reconnect afterwards ---------- */
const inAndroidApp = () => !!window.Capacitor?.isNativePlatform?.();
const lockMode = () => { const m = localStorage.lockMode || 'awake'; return m === 'android' && !inAndroidApp() ? 'reconnect' : m; };
let wl = null, fgOn = false;
const asleep = () => document.hidden && !fgOn; // hidden page in a browser; the Android app carries on in the background
async function keepAwake() {
  if (inAndroidApp() && window.__omiNative) { const on = lockMode() === 'android' && !!(dev || lastDev || live || syncing || call || prepBusy);
    if (on !== fgOn) { fgOn = on; globalThis.__omiKeepRunning = on; window.__omiNative.keepAlive(on, syncing ? 'Copying recordings from the pendant' : live ? 'Recording from your Omi pendant' : 'Connected to your Omi pendant').catch(() => { fgOn = false; globalThis.__omiKeepRunning = false; }); } }
  const want = lockMode() === 'awake' && !document.hidden && !!(live || syncing || call || prepBusy);
  try { if (want && !wl && 'wakeLock' in navigator) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => { wl = null; }); }
    else if (!want && wl) { const w = wl; wl = null; await w.release(); } } catch { /* not allowed right now */ }
}
setInterval(keepAwake, 3000);
document.addEventListener('visibilitychange', () => { if (document.hidden) return; keepAwake(); tryReconnect(); folderNeedsTap(); runPrep(); });
function lockUI() {
  const m = localStorage.lockMode || 'awake';
  document.querySelectorAll('[name=lockMode]').forEach(x => x.checked = x.value === m);
  $('#lockNote').textContent = m === 'awake' ? (('wakeLock' in navigator) ? 'The screen stays on while recording, syncing or processing.' : 'This browser cannot keep the screen on; it will reconnect when you come back.')
    : m === 'reconnect' ? 'When the screen locks the phone stops Bluetooth for this page. It reconnects and carries on when you open it again; nothing is lost.'
    : inAndroidApp() ? 'Running in the Android app: keeps working with the screen locked.' : 'Install the Android app to keep working with the screen locked. Until then this page reconnects when you come back.';
  $('#apkLink').style.display = m === 'android' && !inAndroidApp() ? '' : 'none';
}
document.querySelectorAll('[name=lockMode]').forEach(x => x.onchange = () => { localStorage.lockMode = x.value; lockUI(); keepAwake(); });
$('#liveBtn').onclick = () => live ? finishLive('paused') : startLive();

async function startLive() {
  if (!dev || live) return;
  if (dev.codec !== 20 && dev.codec !== 21) return say(`Codec ${dev.codec} not supported yet (Opus expected).`);
  live = newWriter('live', new Date());
  await dev.startLive((raw, frames) => { addRaw(live, raw); for (const f of frames) live.ogg.write(f);
    if (Date.now() - live.started > ROLLOVER_MIN * 60000) { finishLive('rollover'); startLive(); } });
  status();
}
function newWriter(source, started, kind = 1) { return { id: uid(source), source, device: dev?.dev?.name || undefined, kind, started: +started, ogg: new OggOpusWriter(), raw: [], batch: [], n: 0, chain: Promise.resolve(), asm: dev?.asm || { lost: 0 } }; }
/** Firmware 3.0.21 frees pendant storage as soon as a block is sent, so blocks are committed to browser
 *  storage every 100 as they arrive; anything interrupted is finished on the next visit (recoverPending). */
function addRaw(w, d) { const it = { t: Date.now(), d }; w.raw.push(it); w.batch.push(it); if (w.batch.length >= 100) flushPending(w); }
function flushPending(w) { if (!w.batch.length) return w.chain; const items = w.batch; w.batch = [];
  const key = `${w.id}:${String(w.n++).padStart(6, '0')}`, v = { id: w.id, source: w.source, kind: w.kind, started: w.started, items };
  return (w.chain = w.chain.then(() => store.put('pending', v, key))); }
async function finishLive(reason) {
  const w = live; live = null; status(); if (!w) return;
  await dev?.stopLive(); for (const f of dev?.asm?.flush() || []) w.ogg.write(f);
  if (w.ogg.packets) await saveWriter(w, { closed_because: reason, lost_notifications: dev?.asm?.lost || 0 });
}
function rawBlob(items, kind) { // same format as the Windows app: "OMIRAW1\n" then [kind u8][time ms u64][length u16][bytes] per block
  const parts = [new TextEncoder().encode('OMIRAW1\n')];
  for (const { t, d } of items) { const h = new DataView(new ArrayBuffer(11)); h.setUint8(0, kind); h.setBigUint64(1, BigInt(t), true); h.setUint16(9, d.length, true); parts.push(new Uint8Array(h.buffer), d); }
  return new Blob(parts, { type: 'application/octet-stream' });
}
async function saveWriter(w, extra = {}) {
  await flushPending(w);
  const ogg = w.ogg.close(), id = w.id, raw = rawBlob(w.raw, w.kind);
  await store.put('blobs', ogg, id + ':ogg'); await store.put('blobs', raw, id + ':raw');
  const r = { id, source: w.source, device: w.device, started: w.started, duration_s: w.ogg.seconds, frames: w.ogg.packets, status: 'saved', blobs: { ogg: id + ':ogg', raw: id + ':raw' }, ...extra };
  await store.put('recs', r);
  await toDisk(r, { 'original.omiraw': raw, 'original.ogg': ogg });
  for (const k of await store.keys('pending')) if (k.startsWith(id + ':')) await store.del('pending', k); // safe now: saved in two places
  list(); prepare(r).catch(e => say(hide(e.message)));
  return r;
}
async function toDisk(r, files) { // files on this computer; quietly waits if no folder is chosen yet
  try { const root = await disk.folder(false); if (!root) { r.diskPending = true; await store.put('recs', r); return false; }
    const meta = new Blob([JSON.stringify({ id: r.id, source: r.source, started: new Date(r.started).toISOString(), duration_s: r.duration_s, frames: r.frames }, null, 1)], { type: 'application/json' });
    await disk.save(root, r, { ...files, 'meta.json': meta }); delete r.diskPending; await store.put('recs', r); return true; }
  catch (e) { say('Could not save to the folder: ' + e.message); return false; }
}
async function recoverPending() { // finish recordings that were interrupted (tab closed, crash) before saving
  const ks = (await store.keys('pending')).sort(), groups = {};
  for (const k of ks) (groups[k.split(':')[0]] ||= []).push(k);
  for (const [id, keys] of Object.entries(groups)) {
    const parts = []; for (const k of keys) parts.push(await store.get('pending', k));
    if (parts[0]?.call) { await saveCall(id, parts[0].started, parts[0].mime, true); continue; }
    const p0 = parts[0], w = { ...newWriter(p0.source, p0.started, p0.kind), id }, asm = new FrameAssembler();
    for (const it of parts.flatMap(p => p.items)) { w.raw.push(it); for (const f of (p0.kind === 2 ? recordFrames(it.d) : asm.push(it.d))) w.ogg.write(f); }
    for (const f of asm.flush()) w.ogg.write(f);
    if (w.ogg.packets) await saveWriter(w, { recovered: true }); else for (const k of keys) await store.del('pending', k);
    say(`Recovered an interrupted ${p0.source} recording.`);
  }
}

$('#syncBtn').onclick = async () => {
  if (!dev) return;
  let root = null; try { root = await disk.folder(true); } catch { /* chooser closed */ }
  if (!root) return showOv('result', 'Choose your recordings folder first (📁 button). The pendant frees its storage as soon as it sends audio, so every copy must land in a folder on this computer.');
  dirLabel(); finishLive('sync');
  const seen = new Set(await store.keys('seen')); const writers = []; let w = null, lastTs = 0;
  syncing = true; keepAwake();
  if (fgOn) window.__omiNative.keepAlive(true, 'Copying recordings from the pendant').catch(() => {});
  showOv('sync', 'Copying recordings from the pendant', 'Keep the pendant close', 0);
  try {
    const res = await dev.syncRing({ seen,
      progress: (p, m) => showOv('sync', 'Copying recordings from the pendant', m, p),
      onRecord: async (rec, frames, key, rtc) => {
        const ts = recordTs(rec);
        if (!w || (ts && lastTs && ts - lastTs > 600)) { w = newWriter('pendant', ts && rtc ? new Date(ts * 1000) : new Date(), 2); w.keys = []; writers.push(w); }
        if (ts) lastTs = ts; addRaw(w, rec); for (const f of frames) w.ogg.write(f); w.keys.push(key);
      },
      commit: async () => { for (const x of writers) { if (!x.ogg.packets) continue; await saveWriter(x, { pendant: true }); for (const k of x.keys) await store.put('seen', 1, k); } return true; } });
    closeOv(); showOv('result', res.message);
  } catch (e) { closeOv();
    if (asleep() || !dev) { resumeSync = true; say('Sync paused (screen locked or pendant out of reach). Nothing was lost: the pendant keeps everything until it is saved. It carries on by itself when it reconnects.'); }
    else showOv('result', 'Sync stopped, nothing deleted from the pendant: ' + hide(e.message)); }
  finally { syncing = false; }
  startLive();
};

/* ---------- import ---------- */
$('#importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const id = uid('import'); await store.put('blobs', f, id + ':file');
  const r = { id, source: 'import', name: f.name, started: f.lastModified || Date.now(), duration_s: 0, status: 'saved', blobs: { file: id + ':file' } };
  await store.put('recs', r); await toDisk(r, { [f.name]: f }); list(); await prepare(r).catch(e => say(hide(e.message))); openRec(id);
};

/* ---------- processing: MP3s and silence removal ---------- */
async function samplesOf(r) {
  if (r.blobs.orig) { const [L, R] = await decodeStereo(await getB(r.blobs.orig)); return callMix(L, R).x; }
  if (r.blobs.ogg) return decodeOpus(readOggPackets(new Uint8Array(await (await getB(r.blobs.ogg)).arrayBuffer())));
  return decodeFile(await getB(r.blobs.file));
}
const prepQ = []; let prepBusy = false;
/** Queue a recording for MP3s and silence removal. The original is always saved before this runs. */
function prepare(r) { return new Promise((res, rej) => { if (prepQ.some(q => q.r.id === r.id)) return res(); prepQ.push({ r, res, rej, n: 0 }); runPrep(); }); }
const whenVisible = () => new Promise(res => { if (!asleep()) return res(); const f = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', f); res(); } }; document.addEventListener('visibilitychange', f); });
async function runPrep() {
  if (prepBusy) return; prepBusy = true;
  try {
    while (prepQ.length) {
      await whenVisible(); const q = prepQ[0];
      say(`Making MP3s and removing silence${prepQ.length > 1 ? ` · ${prepQ.length - 1} more waiting` : ''}…`);
      try { q.r.status = 'processing'; await store.put('recs', q.r); list(); await prepOne(q.r); prepQ.shift(); q.res(); }
      catch (e) {
        if ((e.message === PAUSED || asleep()) && ++q.n < 30) { q.r.status = 'waiting to process'; await store.put('recs', q.r); list(); continue; }
        prepQ.shift(); q.r.status = 'could not process'; q.r.error = e.message; await store.put('recs', q.r); q.rej(e);
      }
      list();
    }
    say('');
  } finally { prepBusy = false; }
}
async function prepOne(r) {
  {
    const x = await samplesOf(r), { speech, map } = removeSilence(x);
    await store.put('blobs', mp3(x), r.id + ':full'); r.blobs.full = r.id + ':full';
    if (speech.length) { await store.put('blobs', mp3(speech), r.id + ':trim'); r.blobs.trim = r.id + ':trim'; }
    Object.assign(r, { duration_s: x.length / SR, speech_s: speech.length / SR, map, status: speech.length / SR < 0.5 ? 'no speech' : 'ready' });
    await store.put('recs', r);
    await toDisk(r, { 'review-full.mp3': await getB(r.blobs.full), 'review-trimmed.mp3': r.blobs.trim ? await getB(r.blobs.trim) : null });
  }
}

/* ---------- transcription (Gemini listens to the audio) ---------- */
const TPROMPT = `Transcribe these audio clips from one conversation in India, verbatim: do not translate, correct, summarise or add words. Speakers often mix English with Indian languages inside one sentence. Write every word in the script of the language it was spoken in (English in Latin letters, Kannada in Kannada script, Hindi in Devanagari, Tamil in Tamil script, and so on). Label speakers "Speaker 1", "Speaker 2"... consistently across all clips (same voice, same label). Give each line its start and end in seconds from the start of its clip.
Return JSON only: {"segments":[{"clip":1,"start":0.0,"end":3.2,"speaker":"Speaker 1","lang":"en","text":"...","roman":"same words in English letters"}]}`;
async function transcribe(r) {
  const x = await samplesOf(r), { speech, map } = removeSilence(x);
  if (!speech.length) return say('No speech in this recording.');
  const CH = 8 * 60 * SR, clips = [];
  for (let o = 0; o < speech.length; o += CH) clips.push({ off: o / SR, b64: await blobToB64(mp3(speech.subarray(o, o + CH))) });
  const segs = [], useGemini = cfg.transcriber !== 'groq' && await hasKey('gemini'), useGroq = !useGemini && await hasKey('groq');
  if (!useGemini && !useGroq) throw new Error('Transcription needs an AI that can listen to audio. Local Ollama models only read text (they are used for the minutes). Open "Connect to AI" and save a free Gemini key (gives speaker labels) or a free Groq key (fast, no speaker labels).');
  if (useGroq) {
    for (let i = 0; i < clips.length; i++) {
      showOv('tr', 'Transcribing with Groq Whisper', `Part ${i + 1} of ${clips.length} · audio goes only to Groq`, Math.round(i * 100 / clips.length));
      const j = await groqTranscribe(mp3(speech.subarray(clips[i].off * SR, clips[i].off * SR + CH)));
      for (const s of j.segments || []) { const t0 = clips[i].off + s.start, t1 = clips[i].off + s.end;
        segs.push({ t0, t1, o0: toOriginal(t0, map), o1: toOriginal(t1, map), label: 'Speaker 1', lang: j.language || '', text: s.text.trim(), roman: s.text.trim(), engine: 'Groq (whisper-large-v3)' }); }
    }
    r.transcript = segs; callSides(r); r.status = 'transcribed'; await store.put('recs', r);
    await toDisk(r, { 'transcript.json': new Blob([JSON.stringify({ id: r.id, segments: segs }, null, 1)], { type: 'application/json' }) }); return;
  }
  for (let i = 0; i < clips.length; i += 3) {
    showOv('tr', 'Transcribing', `Part ${i + 1} of ${clips.length} · audio goes only to Gemini`, Math.round(i * 100 / clips.length));
    const part = clips.slice(i, i + 3), { text, used } = await generate(cfg, TPROMPT, { json: true, audio: part.map(c => ({ mime: 'audio/mp3', b64: c.b64 })) });
    for (const s of parseJson(text).segments || []) { const off = part[(s.clip || 1) - 1]?.off ?? 0, t0 = off + (+s.start || 0), t1 = off + (+s.end || 0);
      segs.push({ t0, t1, o0: toOriginal(t0, map), o1: toOriginal(t1, map), label: s.speaker || 'Speaker 1', lang: s.lang || '', text: s.text || '', roman: s.roman || s.text || '', engine: used }); }
  }
  r.transcript = segs.sort((a, b) => a.t0 - b.t0); callSides(r); r.status = 'transcribed'; await store.put('recs', r);
  await toDisk(r, { 'transcript.json': new Blob([JSON.stringify({ id: r.id, segments: r.transcript }, null, 1)], { type: 'application/json' }) });
}

/* ---------- list, detail, player ---------- */
const player = new Audio(); let pKey = null, urls = {};
player.volume = +(localStorage.vol || 1); document.querySelectorAll('.vol').forEach(v => { v.value = player.volume; v.oninput = () => { player.volume = +v.value; localStorage.vol = v.value; }; });
const pIcon = k => pKey === k && !player.paused ? '⏸' : '▶';
['play', 'pause', 'ended'].forEach(ev => player.addEventListener(ev, () => document.querySelectorAll('.pb').forEach(b => b.textContent = pIcon(b.dataset.k))));
$('#stopBtn').onclick = () => { player.pause(); player.currentTime = 0; pKey = null; };
async function url(key) { if (!urls[key]) { const b = await getB(key); if (!b) return null; urls[key] = URL.createObjectURL(b); } return urls[key]; }
async function playRec(r) { const k = 'rec:' + r.id; if (pKey === k) return player.paused ? player.play() : player.pause(); pKey = k; player.src = await url(r.blobs.trim || r.blobs.full); player.play(); }
const display = (r, lab) => r.names?.[lab] || lab;

let curDay = null;
async function list() {
  const everything = await store.all('recs'), M = everything.filter(r => r.merged), today = isoDay(new Date());
  let rs = everything.filter(r => !r.merged).sort((a, b) => b.started - a.started);
  curDay ||= today;
  const days = [...new Set([today, ...rs.map(r => isoDay(new Date(r.started)))])].sort().reverse(), cnt = d => rs.filter(r => isoDay(new Date(r.started)) === d).length;
  $('#daySel').innerHTML = days.map(d => `<option value="${d}">${esc(disk.dayName(new Date(d + 'T12:00')))}${d === today ? ' (today)' : ''} · ${cnt(d)}</option>`).join('') + '<option value="all">All days</option>';
  $('#daySel').value = curDay; const all = curDay === 'all';
  if (!all) rs = rs.filter(r => isoDay(new Date(r.started)) === curDay);
  const n = rs.length;
  if (localStorage.hideEmpty === undefined) localStorage.hideEmpty = 1; $('#hideEmpty').checked = !!localStorage.hideEmpty;
  if (localStorage.hideEmpty) rs = rs.filter(r => r.status !== 'no speech' || r.id === cur);
  $('#listMeta').textContent = (all ? `${n} in all` : `${n} recording${n === 1 ? '' : 's'}`) + (n > rs.length ? ` · ${n - rs.length} silent hidden` : '');
  $('#dmBtn').style.display = all ? 'none' : '';
  $('#list').innerHTML = '';
  if (!all) for (const m of M.filter(m => m.dayKey === curDay).sort((a, b) => (a.merged === 'master' ? -1 : 1))) $('#list').append(mergedRow(m));
  let lastDay = '';
  for (const r of rs) {
    const dk = isoDay(new Date(r.started)), when = new Date(r.started);
    if (all && dk !== lastDay) { lastDay = dk;
      const h = document.createElement('div'); h.className = 'dayhdr';
      h.innerHTML = `<b>${esc(disk.dayName(when))}</b><span class="mute">${rs.filter(y => isoDay(new Date(y.started)) === dk).length}</span><button class="mini" title="Merge all of this day's speech into one file">🎧 Day master</button>`;
      h.querySelector('button').onclick = () => makeMerged(null, dk); $('#list').append(h);
      for (const m of M.filter(m => m.dayKey === dk).sort((a, b) => (a.merged === 'master' ? -1 : 1))) $('#list').append(mergedRow(m));
    }
    const d = document.createElement('div'); d.className = 'rec lit' + (r.id === cur ? ' on' : '');
    d.innerHTML = `<div class="rrow"><input type="checkbox" class="sel" ${sel.has(r.id) ? 'checked' : ''} title="Select for merging"><div class="rinfo"><div class="l1"><b>${all ? when.toLocaleString('en-GB').slice(0, 17) : when.toTimeString().slice(0, 8)}</b> <span class="chip">${esc(r.source)}${r.device ? ' · ' + esc(r.device) : ''}</span></div><div class="l2 mute">🗣 ${r.speech_s != null ? hms(r.speech_s) : '…'} of ${hms(r.duration_s)} · ${esc(r.status)}${r.disk ? ' · 📁' : ' · <b title="Only in this browser so far">not in folder</b>'}</div></div>
      <span class="ract"><button class="mini pb" data-k="rec:${r.id}">${pIcon('rec:' + r.id)}</button><button class="mini danger" title="Remove from this browser">🗑</button></span></div>`;
    d.onclick = () => openRec(r.id); const [pb, del] = d.querySelectorAll('button'), cb = d.querySelector('.sel');
    cb.onclick = e => { e.stopPropagation(); pick(r.id, cb.checked); };
    pb.onclick = e => { e.stopPropagation(); playRec(r); }; del.onclick = e => { e.stopPropagation(); delRec(r); };
    $('#list').append(d);
  }
  if (!$('#list').children.length) $('#list').innerHTML = `<p class="mute">No recordings ${curDay === today ? 'today' : 'on ' + esc(disk.dayName(new Date(curDay + 'T12:00')))}${n ? ' with speech (silent ones are hidden)' : ''}. Choose another day above.</p>`;
  const u = await store.usage(); if (u) $('#usage').textContent = `Browser storage used: ${(u.usage / 1e6).toFixed(1)} MB of ${(u.quota / 1e9).toFixed(1)} GB available.`;
}
$('#hideEmpty').onchange = e => { localStorage.hideEmpty = e.target.checked ? 1 : ''; list(); };
const pickDay = d => { curDay = d; sel.clear(); pick('', false); list(); };
$('#daySel').onchange = e => pickDay(e.target.value);
const dayStep = k => { const o = [...$('#daySel').options].map(x => x.value).filter(v => v !== 'all'), i = o.indexOf(curDay); if (curDay !== 'all' && o[i + k]) pickDay(o[i + k]); };
$('#dayPrev').onclick = () => dayStep(1); $('#dayNext').onclick = () => dayStep(-1);
$('#dmBtn').onclick = () => makeMerged(null, curDay).catch(e => { closeOv(); showOv('result', e.message); });
async function delRec(r) { if (!confirm('Remove this recording from this browser?\n\nIts files in your recordings folder on this computer are kept (delete them there yourself if you really want to).')) return; await store.removeRecording(r); if (cur === r.id) { cur = null; $('#detail').innerHTML = '<h2 class="hd"><b>♪</b>Recording</h2><div class="body"><p class="mute">Deleted.</p></div>'; } list(); }
function dl(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

async function openRec(id) {
  cur = id; const r = await store.get('recs', id);
  if (r.fromFolder && ((r.hasTranscript && !r.transcript) || (r.hasMom && !r.momMd))) { try { const root = await disk.folder(false); if (root) {
    if (r.hasTranscript && !r.transcript) r.transcript = JSON.parse(await (await disk.readFile(root, r.disk + '/transcript.json')).text()).segments || [];
    if (r.hasMom && !r.momMd) r.momMd = await (await disk.readFile(root, r.disk + '/mom.md')).text();
    await store.put('recs', r); } } catch (e) { say('Could not read the transcript from the folder: ' + e.message); } }
  const when = new Date(r.started).toLocaleString('en-GB'), name = `Omi ${when.replace(/[/:,]/g, '-')}`;
  let h = `<h2 class="hd"><b>♪</b>${esc(when)} · ${esc(r.source)}<span class="corner">${esc(r.status)}${r.name ? '<br>' + esc(r.name) : ''}</span><i class="chev">▾</i></h2><div class="body">`;
  if (r.blobs.full) h += `<div class="alab">Full recording</div><audio id="full" controls preload="none" src="${await url(r.blobs.full)}"></audio>`;
  if (r.blobs.trim) h += `<div class="alab">Silence removed</div><audio id="trim" controls preload="none" src="${await url(r.blobs.trim)}"></audio>`;
  h += `<div class="row"><button class="p" id="bTr">Transcribe</button>${r.transcript ? `<button id="bMom">📝 Minutes of meeting</button><input id="momLang" value="English" size="8">` : ''}
   <select id="view"><option value="native">Own script</option><option value="roman">English letters</option><option value="both">Both</option></select></div>
   <div class="row"><button id="bMp3">⬇ MP3 (full)</button>${r.blobs.trim ? '<button id="bMp3t">⬇ MP3 (silence removed)</button>' : ''}${r.blobs.ogg ? '<button id="bOgg">⬇ Original (Opus)</button>' : ''}<button class="danger" id="bDel">🗑 Delete</button></div>`;
  if (r.transcript) {
    const view = localStorage.view || 'native', labs = [...new Set(r.transcript.map(s => s.label))];
    h += `<div class="row">${labs.map(l => `<button class="mini" data-ren="${esc(l)}">✎ ${esc(display(r, l))}</button>`).join('')}<span class="small">rename voices</span></div>`;
    h += r.transcript.map((s, i) => `<div class="seg" data-i="${i}"><span class="mute">${hms(s.o0)}</span><span class="who">${esc(display(r, s.label))}</span><span>${view === 'roman' ? esc(s.roman) : view === 'both' && s.roman !== s.text ? esc(s.text) + '<br><span class="mute">' + esc(s.roman) + '</span>' : esc(s.text)}<div class="mute">${esc(s.lang)} · ${esc(s.engine)}</div></span></div>`).join('');
  } else h += '<p class="mute">Not transcribed yet. Transcription uses Gemini (your key), as browsers are too slow to run the offline models.</p>';
  if (r.mom) h += momHtml(r.mom); else if (r.momMd) h += `<section class="card c-fw lit" style="margin-top:14px"><h2><b>📝</b>Minutes of meeting</h2><pre class="md">${esc(r.momMd)}</pre></section>`;
  $('#detail').innerHTML = h + '</div>'; applyCollapse();
  if ($('#view')) { $('#view').value = localStorage.view || 'native'; $('#view').onchange = e => { localStorage.view = e.target.value; openRec(id); }; }
  $('#bTr').onclick = async () => { try { await transcribe(r); closeOv(); openRec(id); list(); } catch (e) { closeOv(); showOv('result', 'Could not transcribe: ' + hide(e.message)); } };
  if ($('#bMom')) $('#bMom').onclick = async () => {
    const named = r.transcript.map(s => ({ ...s, label: display(r, s.label) }));
    showOv('mom', 'Writing the minutes of meeting', 'Reading the whole conversation');
    try { const p = mom.prompt(r, named, $('#momLang').value || 'English'), { text, used } = await generate(cfg, p.text, { json: true });
      r.mom = { ...mom.clean(parseJson(text), p.attendees, named), engine: used, created: new Date().toISOString() }; r.momMd = mom.markdown(r.mom, r); await store.put('recs', r);
      await toDisk(r, { 'mom.md': new Blob([r.momMd], { type: 'text/markdown' }) }); closeOv(); openRec(id); }
    catch (e) { closeOv(); showOv('result', 'Could not write the minutes: ' + hide(e.message)); } };
  $('#bMp3').onclick = async () => dl(await getB(r.blobs.full), name + '.mp3');
  if ($('#bMp3t')) $('#bMp3t').onclick = async () => dl(await getB(r.blobs.trim), name + ' (silence removed).mp3');
  if ($('#bOgg')) $('#bOgg').onclick = async () => dl(await getB(r.blobs.ogg), name + '.ogg');
  $('#bDel').onclick = () => delRec(r);
  document.querySelectorAll('[data-ren]').forEach(b => b.onclick = async () => { const n = prompt('Name for this voice (in this recording):', display(r, b.dataset.ren)); if (n === null) return; r.names = { ...(r.names || {}), [b.dataset.ren]: n.trim() || b.dataset.ren }; await store.put('recs', r); openRec(id); });
  document.querySelectorAll('.seg').forEach(s => s.onclick = () => { const a = $('#full'); if (a) { a.currentTime = r.transcript[+s.dataset.i].o0; a.play(); } });
  if ($('#momCopy')) $('#momCopy').onclick = async () => { await navigator.clipboard.writeText(r.momMd); say('Minutes copied.'); };
  if ($('#momDl')) $('#momDl').onclick = () => dl(new Blob([r.momMd], { type: 'text/markdown' }), `Minutes ${r.mom.title}.md`);
  list();
}
function momHtml(m) {
  const li = a => a.map(x => `<li>${esc(x)}</li>`).join(''), tl = x => (x.times || []).join(' ');
  return `<section class="card c-fw lit" style="margin-top:14px"><h2><b>📝</b>Minutes of meeting</h2><div class="row"><button id="momCopy">Copy for email</button><button id="momDl">⬇ Download</button><span class="mute">${esc(m.engine)}</span></div>
  ${m.unnamed?.length ? `<div class="note">Some voices are not named yet (${esc(m.unnamed.join(', '))}). Rename them above and write the minutes again.</div>` : ''}
  <h3>${esc(m.title)}</h3><p><b>Purpose:</b> ${esc(m.purpose)} · <b>Venue:</b> ${esc(m.venue)}<br><b>Present:</b> ${esc((m.attendees_present || []).join(', '))}</p>
  <h4>Summary</h4><p>${esc(m.summary)}</p><h4>Topics discussed</h4>${m.topics.map((t, i) => `<p><b>${i + 1}. ${esc(t.topic)}</b> <span class="mute">${tl(t)}</span></p><ul>${li(t.points || [])}</ul>`).join('') || '<p>Not stated</p>'}
  <h4>Decisions</h4><ol>${m.decisions.map(x => `<li>${esc(x.decision)} <span class="mute">${tl(x)}</span></li>`).join('') || '<li>Not stated</li>'}</ol>
  <h4>Action items</h4><table class="mom"><tr><th>#</th><th>Action</th><th>Owner</th><th>Due</th><th>How / tracking</th><th>Reports to</th></tr>${m.actions.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.action)}</td><td><b>${esc(x.owner)}</b></td><td>${esc(x.due)}</td><td>${esc(x.how)}</td><td>${esc(x.report_to)}</td></tr>`).join('') || '<tr><td colspan=6>Not stated</td></tr>'}</table>
  <h4>Open issues and risks</h4><ul>${m.open_issues.map(x => `<li>${esc(x.issue)} (owner: ${esc(x.owner)})</li>`).join('') || '<li>Not stated</li>'}</ul>
  ${m.parking_lot.length ? `<h4>Parking lot</h4><ul>${li(m.parking_lot)}</ul>` : ''}<h4>Next meeting</h4><p>When: ${esc(m.next_meeting.when)} · Where: ${esc(m.next_meeting.where)}</p><h4>Conclusion</h4><p>${esc(m.conclusion)}</p></section>`;
}

/* ---------- Connect to AI ---------- */
async function loadCfg() { Object.assign(cfg, (await store.setting('ai')) || {}); $('#aiBtn').textContent = '🤖 ' + PROVIDERS[cfg.provider] + (cfg.models[cfg.provider] ? ' · ' + cfg.models[cfg.provider] : ''); }
$('#aiBtn').onclick = async () => { $('#aiDlg').classList.add('show'); drawAI(); };
$('#aiClose').onclick = () => { $('#aiDlg').classList.remove('show'); loadCfg(); };
async function drawAI(msg = '') {
  let h = '';
  for (const [id, title] of Object.entries(PROVIDERS)) {
    const has = id === 'ollama' || await hasKey(id);
    h += `<div class="prov ${cfg.provider === id ? 'on' : ''}"><h3><input type="radio" name="aip" value="${id}" ${cfg.provider === id ? 'checked' : ''}> ${title}<span class="dot ${has ? 'g' : 'r'}"></span><span class="mute">${id === 'ollama' ? 'needs Ollama on this computer, started with OLLAMA_ORIGINS set to this site' : has ? 'key saved' : 'no key'}</span></h3>
      <div class="row">${id === 'ollama' ? `<input id="olUrl" value="${esc(cfg.ollamaUrl)}" size="24">` : `<input type="password" id="k_${id}" placeholder="${has ? '•••••••• (saved, hidden)' : 'Paste API key'}" autocomplete="off" size="26"><button data-save="${id}">Save key</button>${has ? `<button class="danger" data-rm="${id}">Remove</button>` : ''}`}</div>
      <div class="row"><select id="m_${id}"><option value="">${esc(cfg.models[id] || (id === 'gemini' ? 'Automatic (best free model)' : 'Choose a model…'))}</option></select><button data-list="${id}">List models</button><button data-use="${id}">Use this</button></div></div>`;
  }
  const g = await hasKey('groq');
  h += `<div class="prov"><h3>🎙 Groq (transcription only)<span class="dot ${g ? 'g' : 'r'}"></span><span class="mute">${g ? 'key saved' : 'no key'} · Whisper large-v3, fast, no speaker labels</span></h3>
    <div class="row"><input type="password" id="k_groq" placeholder="${g ? '•••••••• (saved, hidden)' : 'Paste Groq API key gsk_…'}" autocomplete="off" size="26"><button data-save="groq">Save key</button>${g ? '<button class="danger" data-rm="groq">Remove</button>' : ''}</div></div>
    <div class="row"><b>Transcribe with:</b><label class="chk"><input type="radio" name="trx" value="gemini" ${cfg.transcriber !== 'groq' ? 'checked' : ''}> Gemini (speaker labels, own script)</label><label class="chk"><input type="radio" name="trx" value="groq" ${cfg.transcriber === 'groq' ? 'checked' : ''}> Groq Whisper (fastest)</label></div>`;
  $('#aiBody').innerHTML = h + `<div class="row between"><span class="mute" id="aiMsg">${esc(msg)}</span><button class="p" id="aiTest">Test current AI</button></div>`;
  $('#aiBody').querySelectorAll('[data-save]').forEach(b => b.onclick = async () => { const p = b.dataset.save, k = $('#k_' + p).value.trim(); if (!k) return; await saveKey(p, k); $('#k_' + p).value = '';
    let m; try { m = p === 'groq' ? 'Groq key saved.' : `Key saved and working (${(await listModels(p)).length} models).`; } catch (e) { m = 'Key saved, but the check failed: ' + hide(e.message); } drawAI(m); });
  $('#aiBody').querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { if (confirm('Remove the saved key?')) { await saveKey(b.dataset.rm, null); drawAI('Key removed.'); } });
  $('#aiBody').querySelectorAll('[data-list]').forEach(b => b.onclick = async () => { const p = b.dataset.list, sel = $('#m_' + p);
    if (p === 'ollama') cfg.ollamaUrl = $('#olUrl').value.replace(/\/$/, '');
    try { const ms = await listModels(p, cfg.ollamaUrl); sel.innerHTML = (p === 'gemini' ? '<option value="">Automatic (best free model)</option>' : '') + ms.map(x => `<option ${x === cfg.models[p] ? 'selected' : ''}>${esc(x)}</option>`).join(''); }
    catch (e) { sel.innerHTML = `<option value="">${esc(hide(e.message))}</option>`; } });
  $('#aiBody').querySelectorAll('[data-use]').forEach(b => b.onclick = async () => { const p = b.dataset.use; cfg.provider = p; cfg.models[p] = $('#m_' + p).value || cfg.models[p] || '';
    if (p === 'ollama') cfg.ollamaUrl = $('#olUrl').value.replace(/\/$/, ''); await store.setting('ai', cfg); drawAI('Now using ' + PROVIDERS[p]); });
  $('#aiBody').querySelectorAll('[name=trx]').forEach(x => x.onchange = async () => { cfg.transcriber = x.value; await store.setting('ai', cfg); drawAI('Transcription will use ' + (x.value === 'groq' ? 'Groq Whisper' : 'Gemini')); });
  $('#aiTest').onclick = async () => { $('#aiMsg').textContent = 'Testing…'; try { const r = await generate(cfg, 'Reply with exactly: OK'); $('#aiMsg').textContent = `✓ ${r.used} answered: ${r.text.trim().slice(0, 30)}`; } catch (e) { $('#aiMsg').textContent = '✗ ' + hide(e.message); } };
}

let tapArmed = false;
async function folderNeedsTap() { // browsers ask again after a refresh (installed apps remember); the first tap on the page allows it
  if (await disk.state() !== 'prompt' || tapArmed) return; tapArmed = true; dirLabel();
  const f = async e => { if (e.target.closest('button,a,input,select,label,audio,textarea')) return;
    document.removeEventListener('click', f, true); tapArmed = false;
    try { if (await disk.folder(true)) await afterFolder(); } catch { /* refused */ } dirLabel(); };
  document.addEventListener('click', f, true);
}
async function afterFolder() { await saveAll(); await scanFolder(); }
let scanning = false;
const hashStr = async s => (await sha1(new TextEncoder().encode(s))).slice(0, 16);
async function scanFolder() { // recordings already in the folder (from another session, another browser or the Windows app)
  const root = await disk.folder(false); if (!root || scanning) return; scanning = true;
  try {
    const recs = await store.all('recs'), known = new Set(recs.map(r => r.disk).filter(Boolean)), ids = new Set(recs.map(r => r.id)); let added = 0, looked = 0;
    for await (const e of disk.scan(root)) {
      if (++looked % 40 === 0) say(`Reading your recordings folder… ${looked} looked at, ${added} new`);
      if (e.merged) {
        for (const [fn, fh] of Object.entries(e.files)) { const p = `${e.path}/${fn}`; if (known.has(p) || !/\.(mp3|m4a)$/i.test(fn)) continue;
          const d = disk.parseDay(e.day) || new Date((await fh.getFile()).lastModified);
          await store.put('recs', { id: 'f-' + await hashStr(p), merged: /master/i.test(fn) ? 'master' : 'selection', fromFolder: true, parts: [], fileName: fn, dayKey: isoDay(d), source: 'merged', started: +d, ended: +d, duration_s: 0, status: 'merged', blobs: { full: 'disk:' + p }, disk: p }); added++; }
        continue;
      }
      if (known.has(e.path)) continue;
      const F = e.files, has = n => !!F[n], txt = async n => F[n] ? (await F[n].getFile()).text() : null, at = n => 'disk:' + e.path + '/' + n;
      let meta = {}; try { meta = JSON.parse(await txt('meta.json') || '{}'); } catch { /* no meta */ }
      if (meta.id && ids.has(meta.id)) continue;
      const b = {};
      if (has('review-full.mp3')) b.full = at('review-full.mp3');
      if (has('review-trimmed.mp3')) b.trim = at('review-trimmed.mp3');
      if (has('original.ogg')) b.ogg = at('original.ogg');
      const orig = ['original.flac', 'original.webm', 'original.m4a', 'original.wav', 'original.mp3'].find(has) || (!b.ogg && Object.keys(F).find(n => /\.(mp3|m4a|ogg|opus|webm|wav|flac)$/i.test(n) && !n.startsWith('review-')));
      if (orig) b.file = at(orig);
      if (!Object.keys(b).length) continue;
      const m = e.name.match(/(\d{1,2})-(\d{2})-(\d{2})\s+(\S+)/), day = disk.parseDay(e.day);
      let started = meta.started ? Date.parse(meta.started) : NaN;
      if (isNaN(started) && day && m) { day.setHours(+m[1], +m[2], +m[3]); started = +day; }
      if (isNaN(started)) started = (await Object.values(F)[0].getFile()).lastModified;
      let map = null; try { map = JSON.parse(await txt('speech-map.json') || 'null'); } catch { /* none */ }
      const speech = Array.isArray(map) ? map.reduce((a, x) => a + (+x[2] || 0), 0) : null;
      const r = { id: meta.id || 'f-' + await hashStr(e.path), source: meta.source || m?.[4] || 'folder', device: meta.device?.name || undefined, started, duration_s: meta.duration_s || 0,
        speech_s: speech, map, blobs: b, disk: e.path, diskName: e.name, diskDay: e.day, fromFolder: true, hasTranscript: has('transcript.json'), hasMom: has('mom.md'), call: /call/.test(meta.source || m?.[4] || ''),
        status: has('transcript.json') ? 'transcribed' : b.full ? (speech != null && speech < 0.5 ? 'no speech' : 'ready') : 'saved' };
      await store.put('recs', r); ids.add(r.id); added++;
      if (r.status === 'saved') prepare(r).catch(() => {});
    }
    say(added ? `Found ${added} recording${added === 1 ? '' : 's'} in your folder.` : ''); if (added) list();
  } catch (e) { say('Could not read the recordings folder: ' + e.message); }
  finally { scanning = false; }
}
async function dirLabel() { const n = await disk.folderName(), ok = !!(await disk.folder(false));
  $('#dirName').textContent = n ? `${ok ? 'Saving to' : 'Tap anywhere to allow'}: ${n}\\recordings` : 'Not chosen: recordings stay only in this browser';
  $('#appMode').innerHTML = matchMedia('(display-mode: standalone)').matches ? 'Installed app: the folder permission is remembered.'
    : 'Browser tab: after a refresh, one tap on the page allows the folder again.' + (instEvt ? ' Install the app (⤓ at the top) to skip that.' : '');
  $('#dirBtn').textContent = n && ok ? '📁 Change folder' : '📁 Choose recordings folder';
  $('#banner').textContent ||= n ? '' : 'Choose your recordings folder (📁 in the Pendant card), for example your Suprasuta-Omi-Recording-Project folder on D:. Recordings are then saved there as files.'; }
$('#dirBtn').onclick = async () => {
  if (!disk.supported()) return showOv('result', 'This browser cannot save to a folder. Use Chrome or Edge.');
  try { if (await disk.folderName() && await disk.folder(true)) { if (!confirm('Use a different folder?')) { await saveAll(); return dirLabel(); } await disk.forget(); }
    await disk.folder(true); } catch { return; }
  $('#banner').textContent = ''; await afterFolder(); dirLabel();
};
async function saveAll() { // copy every recording that is still only in the browser into the folder
  const rs = (await store.all('recs')).filter(r => !r.disk && !r.merged); if (!rs.length) return;
  showOv('save', 'Saving recordings to your folder', `${rs.length} recording(s)`, 0);
  let i = 0;
  for (const r of rs) { const b = k => r.blobs[k] ? getB(r.blobs[k]) : null;
    await toDisk(r, { 'original.omiraw': await b('raw'), 'original.ogg': await b('ogg'), 'original.webm': await b('orig'), [r.name || 'original-file']: await b('file'), 'review-full.mp3': await b('full'), 'review-trimmed.mp3': await b('trim'),
      'transcript.json': r.transcript ? new Blob([JSON.stringify({ id: r.id, segments: r.transcript }, null, 1)]) : null, 'mom.md': r.momMd ? new Blob([r.momMd]) : null });
    showOv('save', 'Saving recordings to your folder', `${++i} of ${rs.length}`, Math.round(i * 100 / rs.length)); }
  closeOv(); list();
}
/* ---------- merging: silence-removed audio, oldest first; merged files are extra copies ---------- */
const sel = new Set(), pad2 = n => String(n).padStart(2, '0');
function isoDay(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function pick(id, on) { on ? sel.add(id) : sel.delete(id); $('#selN').textContent = sel.size; $('#mergeBar').style.display = sel.size ? '' : 'none'; }
$('#mergeBtn').onclick = async () => { try { await makeMerged([...sel]); sel.clear(); pick('', false); list(); } catch (e) { closeOv(); showOv('result', 'Could not merge: ' + e.message); } };
function mergedRow(m) {
  const d = document.createElement('div'); d.className = 'rec lit merged';
  d.innerHTML = `<div class="rrow"><input type="checkbox" class="sel" ${sel.has(m.id) ? 'checked' : ''} title="Select to add more recordings to it"><div style="flex:1"><b>${m.merged === 'master' ? '🎧 Day master' : `⧉ Merged ${new Date(m.started).toTimeString().slice(0, 5)} to ${new Date(m.ended).toTimeString().slice(0, 5)}`}</b> · ${m.fromFolder ? 'from your folder' : m.parts.length + ' recordings'}<br><span class="mute">${m.duration_s ? hms(m.duration_s) + ' · ' : ''}${esc((m.fileName || '').split('.').pop().toUpperCase())}${m.disk ? ' · 📁' : ''}</span></div>
    <span class="ract"><button class="mini pb" data-k="m:${m.id}">${pIcon('m:' + m.id)}</button><button class="mini" title="Download">⬇</button><button class="mini danger" title="Delete">🗑</button></span></div>`;
  const [pb, dlb, del] = d.querySelectorAll('button'), cb = d.querySelector('.sel');
  cb.onclick = () => pick(m.id, cb.checked);
  pb.onclick = async () => { const k = 'm:' + m.id; if (pKey === k) return player.paused ? player.play() : player.pause(); pKey = k; player.src = await url(m.blobs.full); player.play(); };
  dlb.onclick = async () => dl(await getB(m.blobs.full), m.fileName);
  del.onclick = async () => { if (!confirm('Delete this merged copy from this browser? The recordings themselves stay.')) return; await store.removeRecording(m); sel.delete(m.id); pick('', false); list(); };
  return d;
}
async function makeMerged(ids, day = null) {
  const all = await store.all('recs'), byId = Object.fromEntries(all.map(r => [r.id, r])), kind = day ? 'master' : 'selection';
  let partIds = [], replaced = [];
  if (day) partIds = all.filter(r => !r.merged && isoDay(new Date(r.started)) === day).map(r => r.id);
  else for (const id of ids) { const r = byId[id]; if (!r) continue; if (r.merged) { partIds.push(...r.parts); if (r.merged === 'selection') replaced.push(r); } else partIds.push(id); }
  const parts = [...new Set(partIds)].map(i => byId[i]).filter(r => r && r.blobs?.trim && (r.speech_s ?? 1) >= 0.5).sort((a, b) => a.started - b.started);
  if (!parts.length) throw new Error(day ? 'No speech recorded on that day yet.' : 'None of these recordings has audio ready yet.');
  if (!day && parts.length < 2) throw new Error('Choose at least two recordings (or a merged file and more recordings).');
  const out = new Mp3Stream(), gap = new Float32Array(Math.round(0.8 * SR));
  for (let i = 0; i < parts.length; i++) { showOv('merge', day ? 'Making the day master copy' : 'Merging the selected recordings', `${i + 1} of ${parts.length} · silence removed, oldest first`, Math.round(i * 100 / parts.length));
    out.add(await decodeFile(await getB(parts[i].blobs.trim))); if (i < parts.length - 1) out.add(gap); }
  const blob = out.close(), a = new Date(parts[0].started), b = new Date(parts.at(-1).started), hm = d => `${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
  const fileName = day ? `${disk.dayName(a)} master.mp3` : `${disk.dayName(a)} ${hm(a)} to ${hm(b)} (${parts.length} recordings).mp3`, dayKey = isoDay(a);
  const old = all.find(r => r.merged && r.dayKey === dayKey && r.fileName === fileName), id = old?.id || 'm-' + Math.random().toString(16).slice(2, 12);
  await store.put('blobs', blob, id + ':full');
  const m = { id, merged: kind, parts: parts.map(p => p.id), fileName, dayKey, source: kind, started: parts[0].started, ended: parts.at(-1).started, duration_s: out.n / SR, status: 'merged', blobs: { full: id + ':full' }, created: Date.now() };
  try { const root = await disk.folder(false); if (root) m.disk = await disk.saveMerged(root, a, fileName, blob); } catch (e) { say('Could not save the merged file to the folder: ' + e.message); }
  await store.put('recs', m);
  for (const r of replaced) if (r.id !== id) await store.removeRecording(r);
  closeOv(); showOv('result', `${day ? 'Day master' : 'Merged file'} ready: ${fileName}${m.disk ? '\nSaved in ' + m.disk : '\n(Choose a recordings folder to keep a copy on this computer.)'}`); list(); return m;
}
async function autoMasters() { // earlier days: make the day master, or re-make it when that day has new recordings
  if (localStorage.autoMaster === '0' || call) return;
  const all = await store.all('recs'), today = isoDay(new Date()), days = {};
  for (const r of all) if (!r.merged && r.blobs?.trim && (r.speech_s ?? 0) >= 0.5) (days[isoDay(new Date(r.started))] ||= []).push(r.id);
  for (const [d, ids] of Object.entries(days)) { if (d >= today) continue;
    if (ids.every(i => all.find(r => r.id === i)?.fromFolder)) continue; // days found in the folder keep their own master
    const m = all.find(r => r.merged === 'master' && r.dayKey === d);
    if (!m || m.parts.length !== ids.length || ids.some(i => !m.parts.includes(i))) { try { await makeMerged(null, d); closeOv(); } catch { closeOv(); } } }
}

/* ---------- calls: a call taken in this browser (your microphone + the shared tab or screen sound) ---------- */
let call = null;
const lvl = an => { const a = new Float32Array(an.fftSize); an.getFloatTimeDomainData(a); let s = 0; for (const v of a) s += v * v; return Math.sqrt(s / a.length); };
function callUI() {
  const c = call; $('#callBtn').textContent = c ? '■ Stop call recording' : '● Record a call'; $('#callLv').style.display = c ? '' : 'none';
  $('#callMeta').textContent = c ? 'recording' : 'manual';
  if (c) { $('#callNow').innerHTML = `<b style="color:#9333ea">● Recording the call</b> · ${hms((Date.now() - c.started) / 1000)}`;
    $('#lvMic').style.width = Math.min(100, Math.sqrt(lvl(c.am)) * 250) + '%'; $('#lvApp').style.width = Math.min(100, Math.sqrt(lvl(c.ad)) * 250) + '%'; }
  $('#pill').style.setProperty('--st', c ? '#9333ea' : live ? '#dc2626' : dev ? '#2563eb' : '#888');
}
async function startCall() {
  if (call) return;
  let disp, mic;
  try { disp = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }); }
  catch { return say('Call recording not started: nothing was shared.'); }
  if (!disp.getAudioTracks().length) { disp.getTracks().forEach(t => t.stop()); return showOv('result', 'No sound was shared. Start again, choose the call\'s tab and tick "Also share tab audio" (or, for the whole screen, "Also share system audio").'); }
  try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { disp.getTracks().forEach(t => t.stop()); return showOv('result', 'The microphone is blocked for this site. Allow it from the icon in the address bar, then try again.'); }
  disp.getVideoTracks().forEach(t => t.stop()); // only the sound is kept
  const ac = new AudioContext({ sampleRate: 48000 }), mg = ac.createChannelMerger(2), dest = ac.createMediaStreamDestination(), am = ac.createAnalyser(), ad = ac.createAnalyser();
  const sm = ac.createMediaStreamSource(mic), sd = ac.createMediaStreamSource(new MediaStream(disp.getAudioTracks()));
  sm.connect(mg, 0, 0); sd.connect(mg, 0, 1); sm.connect(am); sd.connect(ad); mg.connect(dest);
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 56000 }), id = uid('call-web'), started = Date.now(), puts = [];
  let n = 0; // each second goes into browser storage at once, so a closed tab or crash loses at most a second
  rec.ondataavailable = e => { if (e.data.size) puts.push(store.put('pending', { call: true, started, mime, blob: e.data }, `${id}:c:${String(n++).padStart(6, '0')}`)); };
  rec.onstop = () => finishCall();
  call = { id, started, rec, ac, am, ad, disp, mic, mime, puts };
  disp.getAudioTracks()[0].onended = () => stopCall(); // sharing stopped from the browser's own bar
  rec.start(1000);
  if (live && localStorage.callPause !== '0') { call.pausedPendant = true; await finishLive('call started'); }
  call.timer = setInterval(callUI, 400); callUI();
}
function stopCall() { if (call && call.rec.state !== 'inactive') call.rec.stop(); }
async function finishCall() {
  const c = call; call = null; if (!c) return; clearInterval(c.timer);
  c.disp.getTracks().forEach(t => t.stop()); c.mic.getTracks().forEach(t => t.stop()); c.ac.close();
  await Promise.all(c.puts); callUI(); $('#callNow').textContent = 'Saving the call…';
  await saveCall(c.id, c.started, c.mime);
  if (c.pausedPendant && dev) startLive();
}
async function saveCall(id, started, mime, recovered = false) {
  const ks = (await store.keys('pending')).filter(k => k.startsWith(id + ':c:')).sort();
  if (!ks.length) return;
  const blob = new Blob(await Promise.all(ks.map(async k => (await store.get('pending', k)).blob)), { type: mime }), ext = mime.includes('ogg') ? 'ogg' : 'webm';
  let L, R; try { [L, R] = await decodeStereo(blob); } catch (e) { $('#callNow').textContent = ''; return say('Could not read the call recording (kept for another try): ' + e.message); }
  const dur = L.length / SR, min = +(localStorage.callMinS ?? 15);
  if (dur < min) { for (const k of ks) await store.del('pending', k); $('#callNow').textContent = `Call shorter than ${min} s, discarded.`; return; }
  const { eL, eR } = callMix(L, R);
  await store.put('blobs', blob, id + ':orig');
  const r = { id, source: 'call-web', started, duration_s: dur, status: 'saved', call: true, recovered, owner: (localStorage.ownerName || '').trim() || 'You', chan: { l: eL, r: eR }, blobs: { orig: id + ':orig' } };
  await store.put('recs', r);
  await toDisk(r, { ['original.' + ext]: blob });
  for (const k of ks) await store.del('pending', k); // safe now: saved in the browser (and the folder, if chosen)
  $('#callNow').textContent = `Last call: ${hms(dur)}, ${new Date(started).toTimeString().slice(0, 5)}`;
  list(); prepare(r).catch(e => say(hide(e.message)));
}
function callSides(r) { // lines where your microphone is clearly louder are yours
  if (!r.call || !r.chan) return;
  const { l, r: rr } = r.chan, avg = (a, i0, i1) => { let s = 0, c = 0; for (let i = i0; i < i1 && i < a.length; i++) { s += a[i]; c++; } return c ? s / c : 0; };
  for (const s of r.transcript) { const i0 = Math.floor(s.o0 / 0.05), i1 = Math.max(i0 + 1, Math.ceil(s.o1 / 0.05));
    if (avg(l, i0, i1) > 2 * avg(rr, i0, i1)) s.label = r.owner || 'You'; }
}
if (!navigator.mediaDevices?.getDisplayMedia) { $('#callBtn').disabled = true; $('#callNow').textContent = 'This browser cannot record calls (use Chrome or Edge on a laptop).'; }
$('#callBtn').onclick = () => call ? stopCall() : startCall().catch(e => showOv('result', 'Could not start: ' + e.message));
$('#callOptBtn').onclick = () => { const o = $('#callOpts'); o.style.display = o.style.display === 'none' ? '' : 'none'; };
$('#callPause').checked = localStorage.callPause !== '0'; $('#callPause').onchange = e => localStorage.callPause = e.target.checked ? '1' : '0';
$('#autoMaster').checked = localStorage.autoMaster !== '0'; $('#autoMaster').onchange = e => localStorage.autoMaster = e.target.checked ? '1' : '0';
$('#callMin').value = localStorage.callMinS ?? 15; $('#callMin').onchange = e => localStorage.callMinS = +e.target.value || 0;
$('#ownerName').value = localStorage.ownerName || ''; $('#ownerName').onchange = e => localStorage.ownerName = e.target.value.trim();
window.addEventListener('beforeunload', e => { if (call) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- install as an app (remembers the folder permission) ---------- */
let instEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); instEvt = e; $('#instBtn').style.display = ''; dirLabel(); });
$('#instBtn').onclick = async () => { if (!instEvt) return; instEvt.prompt(); await instEvt.userChoice.catch(() => {}); instEvt = null; $('#instBtn').style.display = 'none'; dirLabel(); };
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});

/* ---------- new session: forget the pendant, folder and settings (files in the folder are never touched) ---------- */
$('#newSess').onclick = async () => { const only = (await store.all('recs')).filter(r => !r.disk).length;
  $('#nsOnlyN').textContent = only; $('#nsOnlyRow').style.display = only ? '' : 'none'; $('#nsOnly').checked = false; $('#nsDlg').classList.add('show'); };
$('#nsClose').onclick = () => $('#nsDlg').classList.remove('show');
$('#nsGo').onclick = async () => {
  const c = id => $('#' + id).checked;
  if (c('nsOnly') && !confirm('Recordings that are only in this browser will be deleted for good. Continue?')) return;
  if (!confirm('Start a new session now? Files in your recordings folder are not touched.')) return;
  showOv('ns', 'Starting a new session');
  if (call) stopCall(); if (live) await finishLive('new session');
  if (c('nsPendant')) { userDisc = true; lastDev = null; await dev?.forget();
    try { for (const d of await navigator.bluetooth?.getDevices?.() || []) await d.forget?.(); } catch { /* not supported */ } localStorage.removeItem('pendantName'); }
  for (const r of await store.all('recs')) if (r.disk ? c('nsSaved') : c('nsOnly')) await store.removeRecording(r);
  if (c('nsFolder')) await disk.forget();
  if (c('nsKeys')) for (const p of [...Object.keys(PROVIDERS), 'groq']) await saveKey(p, null).catch(() => {});
  if (c('nsSettings')) { localStorage.clear(); await store.setting('ai', null); }
  location.reload();
};

applyCollapse(); status(); loadCfg(); lockUI(); store.persist(); recoverPending().then(list).then(autoMasters); dirLabel(); setInterval(autoMasters, 3600000);
(async () => { const st = await disk.state(); if (st === 'granted') { await saveAll(); scanFolder(); } else if (st === 'prompt') folderNeedsTap();
  for (const r of await store.all('recs')) if (!r.merged && ['saved', 'waiting to process', 'processing'].includes(r.status) && !r.blobs?.full) prepare(r).catch(() => {}); })();
