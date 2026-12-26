// Copies the web app (one folder up) into www/ for the Android app, and loads the Android bridge before the app.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const src = new URL('../../', import.meta.url), out = new URL('../www/', import.meta.url);
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
for (const p of ['js', 'assets', 'vendor', 'styles.css']) cpSync(new URL(p, src), new URL(p, out), { recursive: true });
let html = readFileSync(new URL('index.html', src), 'utf8');
const tag = '<script type="module" src="js/app.js"></script>';
if (!html.includes(tag)) throw new Error('index.html: app.js tag not found');
html = html.replace(tag, '<script type="module" src="js/native.js"></script>' + tag).replace('WEB · ', 'ANDROID · ');
writeFileSync(new URL('index.html', out), html);
console.log('web app copied to www/');
