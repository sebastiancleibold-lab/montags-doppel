// Läuft als eigener Thread: lädt das lokale Sprachmodell (WebLLM, WebGPU) und beantwortet Anfragen.
import * as webllm from './vendor/webllm/web-llm.js';

let engine = null;
let loaded = '';

self.onmessage = async ({ data: m }) => {
  const reply = o => self.postMessage({ id: m.id, ...o });
  try {
    if (m.type === 'load') {
      if (loaded !== m.model) {
        if (!engine) engine = new webllm.MLCEngine();
        else if (loaded) await engine.unload();
        loaded = '';
        engine.setInitProgressCallback(p => self.postMessage({ id: m.id, progress: p.progress, text: p.text }));
        await engine.reload(m.model, { context_window_size: m.ctx || 3072 });
        loaded = m.model;
      }
      reply({ ok: true });
    } else if (m.type === 'chat') {
      if (!engine || !loaded) throw new Error('Modell nicht geladen');
      const r = await engine.chat.completions.create(m.req);
      reply({ ok: true, content: r.choices[0].message.content || '' });
    } else if (m.type === 'stop') {
      if (engine) engine.interruptGenerate();
      reply({ ok: true });
    } else if (m.type === 'cached') {
      reply({ ok: true, value: await webllm.hasModelInCache(m.model) });
    } else if (m.type === 'delete') {
      if (engine && loaded) { await engine.unload(); loaded = ''; }
      for (const id of m.models) await webllm.deleteModelAllInfoInCache(id).catch(() => {});
      reply({ ok: true });
    }
  } catch (e) {
    reply({ ok: false, error: String((e && e.message) || e) });
  }
};
