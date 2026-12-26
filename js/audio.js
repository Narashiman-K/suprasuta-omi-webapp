// Decoding (WebCodecs), silence removal, MP3 (lamejs) and WAV helpers. Everything runs in the browser.
export const SR = 16000;
export const PAUSED = 'paused because the screen locked';

export async function decodeOpus(packets) {
  if (!('AudioDecoder' in window)) throw new Error('This browser cannot decode Opus (use Chrome or Edge).');
  const chunks = []; let ts = 0;
  const asleep = () => document.hidden && !globalThis.__omiKeepRunning; // the Android app keeps running with the screen off
  if (asleep()) throw new Error(PAUSED);
  let fail = null;
  const dec = new AudioDecoder({ output: d => { const a = new Float32Array(d.numberOfFrames); d.copyTo(a, { planeIndex: 0, format: 'f32-planar' }); chunks.push(a); d.close(); }, error: e => { fail = e; } });
  dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
  for (const p of packets) { if (fail) break; dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, data: p })); ts += 20000; }
  // A phone takes the decoder away when the screen locks; flush() then never finishes. Stop and try again later.
  await new Promise((res, rej) => { let t = null; const stop = e => { clearInterval(t); try { dec.close(); } catch { /* closed */ } rej(e); };
    if (fail) return stop(fail);
    dec.flush().then(() => { clearInterval(t); try { dec.close(); } catch { /* closed */ } res(); }, e => stop(asleep() ? new Error(PAUSED) : e));
    t = setInterval(() => { if (fail) stop(fail); else if (asleep()) stop(new Error(PAUSED)); }, 400); });
  const all = new Float32Array(chunks.reduce((a, c) => a + c.length, 0)); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const out = new Float32Array(Math.floor(all.length / 3)); // 48 kHz -> 16 kHz (average of 3)
  for (let i = 0; i < out.length; i++) out[i] = (all[3 * i] + all[3 * i + 1] + all[3 * i + 2]) / 3;
  return out;
}

export async function decodeFile(file) { // any audio file the browser can read -> 16 kHz mono
  const ctx = new OfflineAudioContext(1, 1, SR);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * SR), SR);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

/** Energy-based silence removal: keeps speech, cuts silences longer than minSilence seconds.
 *  Returns {speech, map:[[trimStart, origStart, dur], ...]}. */
export function removeSilence(x, minSilence = 1.0, pad = 0.2) {
  const f = 480, n = Math.floor(x.length / f), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * f; j < (i + 1) * f; j++) s += x[j] * x[j]; e[i] = Math.sqrt(s / f); }
  const sorted = Float32Array.from(e).sort(), floor = sorted[Math.floor(n * 0.2)] || 0;
  const thr = Math.max(floor * 3.5, 0.006), hang = Math.round(pad / 0.03), gap = Math.round(minSilence / 0.03);
  const on = new Uint8Array(n); for (let i = 0; i < n; i++) if (e[i] > thr) for (let k = Math.max(0, i - hang); k <= Math.min(n - 1, i + hang); k++) on[k] = 1;
  const parts = []; let i = 0;
  while (i < n) { if (!on[i]) { i++; continue; } let j = i; while (j < n && (on[j] || (j + gap < n && on.subarray(j, j + gap).some(Boolean)))) j++; parts.push([i * f, j * f]); i = j; }
  const len = parts.reduce((a, [s, t]) => a + t - s, 0), speech = new Float32Array(len), map = []; let o = 0;
  for (const [s, t] of parts) { speech.set(x.subarray(s, t), o); map.push([o / SR, s / SR, (t - s) / SR]); o += t - s; }
  return { speech, map };
}
export function toOriginal(t, map) {
  for (const [ts, os, d] of map) if (t >= ts - 1e-6 && t <= ts + d + 1e-6) return os + (t - ts);
  return map.length ? map[map.length - 1][1] + map[map.length - 1][2] : t;
}

export function mp3(samples, kbps = 64) {
  const enc = new window.lamejs.Mp3Encoder(1, SR, kbps), out = [], pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  for (let i = 0; i < pcm.length; i += 1152) { const b = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (b.length) out.push(b); }
  const e = enc.flush(); if (e.length) out.push(e);
  return new Blob(out, { type: 'audio/mpeg' });
}
/** MP3 written piece by piece, so a whole day can be merged without holding it all in memory. */
export class Mp3Stream {
  constructor(kbps = 64) { this.enc = new window.lamejs.Mp3Encoder(1, SR, kbps); this.out = []; this.n = 0; }
  add(samples) { const pcm = new Int16Array(samples.length); for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
    for (let i = 0; i < pcm.length; i += 1152) { const b = this.enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (b.length) this.out.push(b); } this.n += samples.length; }
  close() { const e = this.enc.flush(); if (e.length) this.out.push(e); return new Blob(this.out, { type: 'audio/mpeg' }); }
}
/** Calls: one clear track from both sides (each 50 ms leans to whichever side is louder) plus the loudness of each side. */
export function callMix(L, R) {
  const f = SR / 20, m = Math.floor(L.length / f), eL = new Float32Array(m), eR = new Float32Array(m), w = new Float32Array(m);
  for (let i = 0; i < m; i++) { let a = 0, b = 0; for (let j = i * f; j < (i + 1) * f; j++) { a += L[j] * L[j]; b += R[j] * R[j]; } eL[i] = Math.sqrt(a / f); eR[i] = Math.sqrt(b / f); }
  for (let i = 0; i < m; i++) { let s = 0, c = 0; for (let k = -2; k <= 2; k++) { const q = i + k; if (q >= 0 && q < m) { s += eR[q] / (eL[q] + eR[q] + 1e-6); c++; } } w[i] = s / c; }
  const x = new Float32Array(L.length); for (let i = 0; i < L.length; i++) { const v = m ? w[Math.min(m - 1, Math.floor(i / f))] : 0.5; x[i] = (1 - v) * L[i] + v * R[i]; }
  return { x, eL, eR };
}
export async function decodeStereo(blob) { // -> [left, right] at 16 kHz
  const ctx = new OfflineAudioContext(2, 1, SR), buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const off = new OfflineAudioContext(2, Math.ceil(buf.duration * SR), SR), src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const r = await off.startRendering(); return [r.getChannelData(0), r.numberOfChannels > 1 ? r.getChannelData(1) : new Float32Array(r.length)];
}
export async function blobToB64(b) { const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }
