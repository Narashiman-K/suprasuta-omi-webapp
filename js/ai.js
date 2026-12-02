// AI providers, called straight from this browser. Keys go only to each provider's own HTTPS address.
import { loadKey, hide } from './keys.js';
export const PROVIDERS = { gemini: 'Gemini', openai: 'ChatGPT', anthropic: 'Claude', ollama: 'Local (Ollama)' };
export const GEMINI_MODELS = ['gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-3.1-flash-lite'];

export async function listModels(p, ollamaUrl) {
  if (p === 'ollama') { const r = await fetch(`${ollamaUrl}/api/tags`); if (!r.ok) throw new Error('Ollama not reachable'); return (await r.json()).models.map(m => m.name); }
  const key = await loadKey(p); if (!key) throw new Error('No key saved');
  if (p === 'gemini') { const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key } }); if (!r.ok) throw new Error('Key not accepted');
    return (await r.json()).models.filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && !/tts|image|embedding|live|audio/.test(m.name)).map(m => m.name.split('/')[1]); }
  if (p === 'openai') { const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` } }); if (!r.ok) throw new Error('Key not accepted');
    return (await r.json()).data.map(m => m.id).filter(id => /^(gpt-|o\d)/.test(id) && !/audio|realtime|tts|image|transcribe|search/.test(id)).sort(); }
  if (p === 'anthropic') { const r = await fetch('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } }); if (!r.ok) throw new Error('Key not accepted');
    return (await r.json()).data.map(m => m.id); }
}

/** text prompt (+ optional audio parts for Gemini) -> {text, used} */
export async function generate(cfg, prompt, { json = false, audio = [] } = {}) {
  const p = cfg.provider, model = cfg.models?.[p] || '';
  if (audio.length && p !== 'gemini') return generate({ ...cfg, provider: 'gemini' }, prompt, { json, audio });
  if (p === 'ollama') {
    const r = await fetch(`${cfg.ollamaUrl}/api/generate`, { method: 'POST', body: JSON.stringify({ model: model || 'gemma4:12b', prompt, stream: false, think: false, format: json ? 'json' : undefined, options: { temperature: 0.1, num_ctx: 32768 } }) });
    if (!r.ok) throw new Error('Ollama error ' + r.status); return { text: (await r.json()).response.replace(/<think>[\s\S]*?<\/think>/g, ''), used: `Local (${model || 'gemma4:12b'})` };
  }
  const key = await loadKey(p); if (!key) throw new Error(`No ${PROVIDERS[p]} key saved. Open "Connect to AI".`);
  if (p === 'gemini') {
    const parts = [...audio.flatMap((a, i) => [{ text: `Clip ${i + 1}:` }, { inline_data: { mime_type: a.mime, data: a.b64 } }]), { text: prompt }];
    for (const m of model ? [model] : GEMINI_MODELS) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1, ...(json ? { responseMimeType: 'application/json' } : {}) } }) });
      if (r.ok) return { text: (await r.json()).candidates[0].content.parts.map(x => x.text || '').join(''), used: `Gemini (${m})` };
      if (r.status === 401 || r.status === 403) throw new Error('Gemini key not accepted');
    }
    throw new Error('Gemini is busy or the free quota is used up. Try again later or switch AI.');
  }
  if (!model) throw new Error(`Choose a ${PROVIDERS[p]} model in "Connect to AI".`);
  if (p === 'openai') {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], ...(json ? { response_format: { type: 'json_object' } } : {}) }) });
    if (!r.ok) throw new Error(hide(`ChatGPT error ${r.status}: ${(await r.text()).slice(0, 200)}`)); return { text: (await r.json()).choices[0].message.content, used: `ChatGPT (${model})` };
  }
  if (p === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 8000, temperature: 0.1, messages: [{ role: 'user', content: prompt + (json ? '\n\nReply with the JSON only.' : '') }] }) });
    if (!r.ok) throw new Error(hide(`Claude error ${r.status}: ${(await r.text()).slice(0, 200)}`)); return { text: (await r.json()).content.map(b => b.text || '').join(''), used: `Claude (${model})` };
  }
  throw new Error('Unknown AI');
}
/** Groq Whisper large-v3: fast, free tier, many languages; no speaker labels. */
export async function groqTranscribe(mp3Blob) {
  const key = await loadKey('groq'); if (!key) throw new Error('No Groq key saved.');
  const f = new FormData(); f.append('file', mp3Blob, 'clip.mp3'); f.append('model', 'whisper-large-v3'); f.append('response_format', 'verbose_json');
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: f });
  if (!r.ok) throw new Error(hide(`Groq error ${r.status}: ${(await r.text()).slice(0, 200)}`));
  return r.json();
}
export const parseJson = t => JSON.parse(t.trim().replace(/^```(?:json)?|```$/gm, ''));
