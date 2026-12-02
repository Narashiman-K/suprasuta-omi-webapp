// API keys are encrypted in this browser with a WebCrypto AES-GCM key that cannot be exported,
// never shown again after saving, never logged, and only sent to the provider's own address.
import { get, put, del } from './store.js';
async function masterKey() {
  let k = await get('kv', 'masterKey');
  if (!k) { k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await put('kv', k, 'masterKey'); }
  return k;
}
export async function saveKey(provider, key) {
  if (!key) return del('kv', 'key:' + provider);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await masterKey(), new TextEncoder().encode(key.trim()));
  return put('kv', { iv, ct }, 'key:' + provider);
}
export async function loadKey(provider) {
  const v = await get('kv', 'key:' + provider); if (!v) return null;
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv }, await masterKey(), v.ct));
}
export async function hasKey(provider) { return !!(await get('kv', 'key:' + provider)); }
export const hide = s => String(s).replace(/(sk-[\w-]{6,}|AIza[\w-]{10,}|AQ\.[\w.-]{10,}|gsk_\w{10,})/g, '[key hidden]');
