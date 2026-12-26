// After `cap add android`: our foreground service and plugin, permissions, version, and the test signing key.
import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
const A = new URL('../android/', import.meta.url), at = p => new URL(p, A);
const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const release = (html.match(/WEB · (\d{7})\.(\d+)/) || []); if (!release[0]) throw new Error('release not found in index.html');
const versionName = `${release[1]}.${release[2]}`, versionCode = Number(release[1].slice(0, 6) + String(release[1].slice(6)).padStart(2, '0') + String(release[2]).padStart(1, '0'));
// 2026122.1 -> 202612 + 02 + 1 = 202612021

const pkgDir = at('app/src/main/java/com/suprasuta/omirecorder/'); mkdirSync(pkgDir, { recursive: true });
for (const f of ['MainActivity.java', 'KeepAlivePlugin.java', 'KeepAliveService.java']) copyFileSync(new URL('../native-src/' + f, import.meta.url), new URL(f, pkgDir));

const mPath = at('app/src/main/AndroidManifest.xml'); let m = readFileSync(mPath, 'utf8');
const perms = ['android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE', 'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK']
  .filter(p => !m.includes(`"${p}"`)).map(p => `    <uses-permission android:name="${p}" />`).join('\n');
m = m.replace(/(\s*)<application/, `\n${perms}\n$1<application`);
if (!m.includes('requestLegacyExternalStorage')) m = m.replace('<application', '<application android:requestLegacyExternalStorage="true"');
if (!m.includes('KeepAliveService')) m = m.replace('</application>', '        <service android:name=".KeepAliveService" android:exported="false" android:foregroundServiceType="connectedDevice" />\n    </application>');
writeFileSync(mPath, m);

const kts = existsSync(at('app/build.gradle.kts')), gPath = at(kts ? 'app/build.gradle.kts' : 'app/build.gradle'); let g = readFileSync(gPath, 'utf8');
if (kts) {
  g = g.replace(/versionCode\s*=\s*\d+/, `versionCode = ${versionCode}`).replace(/versionName\s*=\s*"[^"]*"/, `versionName = "${versionName}"`);
  g = g.replace(/android\s*\{/, `android {\n    signingConfigs { getByName("debug") { storeFile = file("../../keystore/omi-test.keystore"); storePassword = "omitest"; keyAlias = "omitest"; keyPassword = "omitest" } }`);
} else {
  g = g.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`).replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
  g = g.replace(/android\s*\{/, `android {\n    signingConfigs { debug { storeFile file('../../keystore/omi-test.keystore'); storePassword 'omitest'; keyAlias 'omitest'; keyPassword 'omitest' } }`);
}
writeFileSync(gPath, g);
console.log(`android patched: ${versionName} (${versionCode})`);
