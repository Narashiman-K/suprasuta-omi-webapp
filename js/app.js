// Suprasūtā Omi Recorder, web version: everything runs and stays in this browser.
import { OmiDevice, recordTs, FrameAssembler, recordFrames } from './omi.js';
import * as disk from './disk.js';
import { OggOpusWriter, readOggPackets } from './ogg.js';
import { decodeOpus, decodeFile, removeSilence, toOriginal, mp3, blobToB64, SR } from './audio.js';
import * as store from './store.js';
import { saveKey, hasKey, hide } from './keys.js';
import { PROVIDERS, listModels, generate, parseJson, groqTranscribe } from './ai.js';
import * as mom from './mom.js';

const $ = s => document.querySelector(s);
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
const say = m => { $('#msg').textContent = m; };
setInterval(async () => { if (dev) { await dev.battery(); status(); } }, 30000);

/* ---------- pendant ---------- */
if (!OmiDevice.supported()) $('#banner').textContent = 'This browser cannot connect to the pendant over Bluetooth. Use Chrome or Edge on a laptop or an Android phone (iPhone and Safari are not supported). You can still import audio files.';
function onDisconnected() { finishLive('disconnected'); dev = null; status(); say('Pendant disconnected.'); }
$('#connBtn').onclick = async () => {
  try { showOv('scan', 'Choose your Omi pendant', 'Pick it in the browser window that opens'); dev = await new OmiDevice().pick(); }
  catch (e) { closeOv(); return say(e.name === 'NotFoundError' ? 'No pendant chosen.' : hide(e.message)); }
  closeOv(); dev.addEventListener('disconnected', onDisconnected); status(); startLive();
};
(async () => { try { const d = new OmiDevice(); if (await d.reuse()) { dev = d; dev.addEventListener('disconnected', onDisconnected); status(); startLive(); } } catch { /* chooser needed */ } })();
$('#discBtn').onclick = () => { if (confirm('Disconnect the pendant so your phone can use it?')) { finishLive('disconnected'); dev.disconnect(); } };
$('#liveBtn').onclick = () => live ? finishLive('paused') : startLive();

async function startLive() {
  if (!dev || live) return;
  if (dev.codec !== 20 && dev.codec !== 21) return say(`Codec ${dev.codec} not supported yet (Opus expected).`);
  live = newWriter('live', new Date());
  await dev.startLive((raw, frames) => { addRaw(live, raw); for (const f of frames) live.ogg.write(f);
    if (Date.now() - live.started > ROLLOVER_MIN * 60000) { finishLive('rollover'); startLive(); } });
  status();
}
function newWriter(source, started, kind = 1) { return { id: uid(source), source, kind, started: +started, ogg: new OggOpusWriter(), raw: [], batch: [], n: 0, chain: Promise.resolve(), asm: dev?.asm || { lost: 0 } }; }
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
  const r = { id, source: w.source, started: w.started, duration_s: w.ogg.seconds, frames: w.ogg.packets, status: 'saved', blobs: { ogg: id + ':ogg', raw: id + ':raw' }, ...extra };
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
  } catch (e) { closeOv(); showOv('result', 'Sync stopped, nothing deleted from the pendant: ' + hide(e.message)); }
  startLive();
};

/* ---------- import ---------- */
$('#importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const id = uid('import'); await store.put('blobs', f, id + ':file');
  const r = { id, source: 'import', name: f.name, started: f.lastModified || Date.now(), duration_s: 0, status: 'saved', blobs: { file: id + ':file' } };
  await store.put('recs', r); await toDisk(r, { [f.name]: f }); list(); await prepare(r); openRec(id);
};

/* ---------- processing: MP3s and silence removal ---------- */
async function samplesOf(r) {
  if (r.blobs.ogg) return decodeOpus(readOggPackets(new Uint8Array(await (await store.get('blobs', r.blobs.ogg)).arrayBuffer())));
  return decodeFile(await store.get('blobs', r.blobs.file));
}
async function prepare(r) {
  showOv('prep', 'Making MP3s and removing silence', r.name || '', null);
  try {
    const x = await samplesOf(r), { speech, map } = removeSilence(x);
    await store.put('blobs', mp3(x), r.id + ':full'); r.blobs.full = r.id + ':full';
    if (speech.length) { await store.put('blobs', mp3(speech), r.id + ':trim'); r.blobs.trim = r.id + ':trim'; }
    Object.assign(r, { duration_s: x.length / SR, speech_s: speech.length / SR, map, status: speech.length / SR < 0.5 ? 'no speech' : 'ready' });
    await store.put('recs', r);
    await toDisk(r, { 'review-full.mp3': await store.get('blobs', r.blobs.full), 'review-trimmed.mp3': r.blobs.trim ? await store.get('blobs', r.blobs.trim) : null });
  } finally { closeOv(); list(); }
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
    r.transcript = segs; r.status = 'transcribed'; await store.put('recs', r);
    await toDisk(r, { 'transcript.json': new Blob([JSON.stringify({ id: r.id, segments: segs }, null, 1)], { type: 'application/json' }) }); return;
  }
  for (let i = 0; i < clips.length; i += 3) {
    showOv('tr', 'Transcribing', `Part ${i + 1} of ${clips.length} · audio goes only to Gemini`, Math.round(i * 100 / clips.length));
    const part = clips.slice(i, i + 3), { text, used } = await generate(cfg, TPROMPT, { json: true, audio: part.map(c => ({ mime: 'audio/mp3', b64: c.b64 })) });
    for (const s of parseJson(text).segments || []) { const off = part[(s.clip || 1) - 1]?.off ?? 0, t0 = off + (+s.start || 0), t1 = off + (+s.end || 0);
      segs.push({ t0, t1, o0: toOriginal(t0, map), o1: toOriginal(t1, map), label: s.speaker || 'Speaker 1', lang: s.lang || '', text: s.text || '', roman: s.roman || s.text || '', engine: used }); }
  }
  r.transcript = segs.sort((a, b) => a.t0 - b.t0); r.status = 'transcribed'; await store.put('recs', r);
  await toDisk(r, { 'transcript.json': new Blob([JSON.stringify({ id: r.id, segments: r.transcript }, null, 1)], { type: 'application/json' }) });
}

/* ---------- list, detail, player ---------- */
const player = new Audio(); let pKey = null, urls = {};
player.volume = +(localStorage.vol || 1); document.querySelectorAll('.vol').forEach(v => { v.value = player.volume; v.oninput = () => { player.volume = +v.value; localStorage.vol = v.value; }; });
const pIcon = k => pKey === k && !player.paused ? '⏸' : '▶';
['play', 'pause', 'ended'].forEach(ev => player.addEventListener(ev, () => document.querySelectorAll('.pb').forEach(b => b.textContent = pIcon(b.dataset.k))));
$('#stopBtn').onclick = () => { player.pause(); player.currentTime = 0; pKey = null; };
async function url(key) { if (!urls[key]) { const b = await store.get('blobs', key); if (!b) return null; urls[key] = URL.createObjectURL(b); } return urls[key]; }
async function playRec(r) { const k = 'rec:' + r.id; if (pKey === k) return player.paused ? player.play() : player.pause(); pKey = k; player.src = await url(r.blobs.trim || r.blobs.full); player.play(); }
const display = (r, lab) => r.names?.[lab] || lab;

async function list() {
  let rs = (await store.all('recs')).sort((a, b) => b.started - a.started);
  if (localStorage.hideEmpty === undefined) localStorage.hideEmpty = 1; $('#hideEmpty').checked = !!localStorage.hideEmpty;
  if (localStorage.hideEmpty) rs = rs.filter(r => r.status !== 'no speech' || r.id === cur);
  $('#list').innerHTML = rs.length ? '' : 'None yet.';
  for (const r of rs) {
    const d = document.createElement('div'); d.className = 'rec lit' + (r.id === cur ? ' on' : '');
    d.innerHTML = `<div class="rrow"><div><b>${new Date(r.started).toLocaleString('en-GB')}</b> · ${esc(r.source)}<br><span class="mute">🗣 ${r.speech_s != null ? hms(r.speech_s) + ' speech' : '…'} <span class="small">(of ${hms(r.duration_s)})</span> · ${esc(r.status)}${r.disk ? ' · 📁' : ' · <b title="Only in this browser so far">not in folder</b>'}</span></div>
      <span class="ract"><button class="mini pb" data-k="rec:${r.id}">${pIcon('rec:' + r.id)}</button><button class="mini danger" title="Delete">🗑</button></span></div>`;
    d.onclick = () => openRec(r.id); const [pb, del] = d.querySelectorAll('button');
    pb.onclick = e => { e.stopPropagation(); playRec(r); }; del.onclick = e => { e.stopPropagation(); delRec(r); };
    $('#list').append(d);
  }
  const u = await store.usage(); if (u) $('#usage').textContent = `Browser storage used: ${(u.usage / 1e6).toFixed(1)} MB of ${(u.quota / 1e9).toFixed(1)} GB available.`;
}
$('#hideEmpty').onchange = e => { localStorage.hideEmpty = e.target.checked ? 1 : ''; list(); };
async function delRec(r) { if (!confirm('Remove this recording from this browser?\n\nIts files in your recordings folder on this computer are kept (delete them there yourself if you really want to).')) return; await store.removeRecording(r); if (cur === r.id) { cur = null; $('#detail').innerHTML = '<h2 class="hd"><b>♪</b>Recording</h2><div class="body"><p class="mute">Deleted.</p></div>'; } list(); }
function dl(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

async function openRec(id) {
  cur = id; const r = await store.get('recs', id), when = new Date(r.started).toLocaleString('en-GB'), name = `Omi ${when.replace(/[/:,]/g, '-')}`;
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
  if (r.mom) h += momHtml(r.mom);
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
  $('#bMp3').onclick = async () => dl(await store.get('blobs', r.blobs.full), name + '.mp3');
  if ($('#bMp3t')) $('#bMp3t').onclick = async () => dl(await store.get('blobs', r.blobs.trim), name + ' (silence removed).mp3');
  if ($('#bOgg')) $('#bOgg').onclick = async () => dl(await store.get('blobs', r.blobs.ogg), name + '.ogg');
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

async function dirLabel() { const n = await disk.folderName(), ok = !!(await disk.folder(false));
  $('#dirName').textContent = n ? `${ok ? 'Saving to' : 'Click to allow'}: ${n}\\recordings` : 'Not chosen: recordings stay only in this browser';
  $('#dirBtn').textContent = n && ok ? '📁 Change folder' : '📁 Choose recordings folder';
  $('#banner').textContent ||= n ? '' : 'Choose your recordings folder (📁 in the Pendant card), for example your Suprasuta-Omi-Recording-Project folder on D:. Recordings are then saved there as files.'; }
$('#dirBtn').onclick = async () => {
  if (!disk.supported()) return showOv('result', 'This browser cannot save to a folder. Use Chrome or Edge.');
  try { if (await disk.folderName() && await disk.folder(true)) { if (!confirm('Use a different folder?')) { await saveAll(); return dirLabel(); } await disk.forget(); }
    await disk.folder(true); } catch { return; }
  $('#banner').textContent = ''; await saveAll(); dirLabel();
};
async function saveAll() { // copy every recording that is still only in the browser into the folder
  const rs = (await store.all('recs')).filter(r => !r.disk); if (!rs.length) return;
  showOv('save', 'Saving recordings to your folder', `${rs.length} recording(s)`, 0);
  let i = 0;
  for (const r of rs) { const b = k => r.blobs[k] ? store.get('blobs', r.blobs[k]) : null;
    await toDisk(r, { 'original.omiraw': await b('raw'), 'original.ogg': await b('ogg'), [r.name || 'original-file']: await b('file'), 'review-full.mp3': await b('full'), 'review-trimmed.mp3': await b('trim'),
      'transcript.json': r.transcript ? new Blob([JSON.stringify({ id: r.id, segments: r.transcript }, null, 1)]) : null, 'mom.md': r.momMd ? new Blob([r.momMd]) : null });
    showOv('save', 'Saving recordings to your folder', `${++i} of ${rs.length}`, Math.round(i * 100 / rs.length)); }
  closeOv(); list();
}
applyCollapse(); status(); loadCfg(); store.persist(); recoverPending().then(list); dirLabel();
