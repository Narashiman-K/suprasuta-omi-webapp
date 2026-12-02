# Suprasūtā Omi Recorder (web)

Record, transcribe and summarise conversations from an Omi pendant, in the browser.
Release **WEB · N-12-2026-1.2**.

## Privacy by design

- A static site: there is **no server**. Recordings, transcripts and settings live only in the visitor's browser (IndexedDB).
- API keys are encrypted in the browser with a non-exportable WebCrypto key, never shown again after saving, and sent only to the chosen provider (Google Gemini, OpenAI, Anthropic, or a local Ollama).
- Audio leaves the device only when the user presses **Transcribe**, and only to Gemini.
- Strict security headers in `vercel.json` (Content-Security-Policy limits network calls to those providers).

## What works where

| Feature | Chrome / Edge (Windows, macOS, Android) | iPhone / Safari / Firefox |
|---|---|---|
| Connect to the pendant (Web Bluetooth), live recording, pendant storage sync | Yes | No (no Web Bluetooth) |
| Import audio files, MP3s, silence removal, transcription, minutes of meeting | Yes | Yes |

Limits compared with the Windows app: the tab must stay open while recording; live recordings are cut every 15 minutes; transcription and speaker labels come from Gemini (browsers are too slow for the offline models); no voice recognition across recordings yet.

## Run locally

```
python -m http.server 5173 --bind 127.0.0.1
```
Open http://127.0.0.1:5173 in Chrome or Edge. (Web Bluetooth needs `localhost`/`127.0.0.1` or HTTPS.)

Local AI: start Ollama with `OLLAMA_ORIGINS` including the site address, e.g. `https://your-domain`.

## Deploy

**Vercel:** import this repository as a project, framework preset "Other", no build command, output directory `.` (root). Add the custom domain under Project → Settings → Domains.

**Any other host** (Azure Static Web Apps, AWS S3 + CloudFront, Google Cloud Storage, Oracle Object Storage, Netlify, GitHub Pages): upload the files as they are; there is no build step. Copy the headers from `vercel.json` into that host's header settings (for example `staticwebapp.config.json` on Azure, a CloudFront response-headers policy on AWS).

Moving to a paid tier later needs no code changes; only the hosting plan changes. A paid feature that needs a server (accounts, sync between devices) would be added as a separate API, keeping this site static.

## Files

| Path | What it is |
|---|---|
| `index.html`, `styles.css` | Page and theme |
| `js/omi.js` | Omi Bluetooth protocol: live audio, pendant storage sync with damaged-block recovery |
| `js/ogg.js` | Ogg Opus writer/reader (original audio kept byte for byte) |
| `js/audio.js` | Opus decoding (WebCodecs), silence removal, MP3 |
| `js/store.js`, `js/keys.js` | Browser storage, encrypted API keys |
| `js/ai.js`, `js/mom.js` | AI providers, minutes of meeting |
| `vendor/lame.min.js` | MP3 encoder (lamejs, LGPL-3.0, see `vendor/lamejs-LICENSE.txt`) |
