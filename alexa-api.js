/*
 * FFF · Puente app → Alexa para la lista de compras.
 *
 *   POST /api/alexa/pair   { items: [{ name, qty, cat }] }  → { code, expiresIn }
 *        La app sube su lista pendiente y recibe un código de 6 dígitos (10 min).
 *   POST /api/alexa/claim  { code }   cabecera x-fff-skill-key  → { items }
 *        Solo la skill (con la clave compartida) canjea el código, una sola vez.
 *
 * No se guarda nada en disco: los códigos viven en memoria y caducan.
 */
const crypto = require('node:crypto');

const TTL_MS = 10 * 60 * 1000;
const MAX_ITEMS = 100;
const MAX_PENDING = 5000;

function clean(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function createAlexaApi({ skillKey = process.env.FFF_SKILL_KEY || '', now = () => Date.now() } = {}) {
  const pending = new Map(); // code → { items, exp, tries }
  const fails = new Map();   // ip → [timestamps] de canjes fallidos

  function sweep() { const t = now(); for (const [k, v] of pending) if (v.exp < t) pending.delete(k); }
  function newCode() {
    let c; do c = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); while (pending.has(c));
    return c;
  }
  function keyOk(h) {
    if (!skillKey) return false;
    const a = Buffer.from(String(h || '')), b = Buffer.from(skillKey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function handle(method, url, headers, body, ip) {
    const path = new URL(url, 'http://x').pathname;
    if (!path.startsWith('/api/alexa/')) return null;
    if (method !== 'POST') return { status: 405, body: { error: 'Método no permitido' } };
    let input; try { input = JSON.parse(body || '{}') || {}; } catch { return { status: 400, body: { error: 'JSON no válido.' } }; }
    sweep();

    if (path === '/api/alexa/pair') {
      const items = (Array.isArray(input.items) ? input.items : []).slice(0, MAX_ITEMS)
        .map((i) => ({ name: clean(i && i.name, 80), qty: clean(i && i.qty, 30) })).filter((i) => i.name);
      if (!items.length) return { status: 400, body: { error: 'Tu lista está vacía.' } };
      if (pending.size >= MAX_PENDING) return { status: 503, body: { error: 'Inténtalo en unos minutos.' } };
      const code = newCode();
      pending.set(code, { items, exp: now() + TTL_MS });
      return { status: 201, body: { code, expiresIn: TTL_MS / 1000, count: items.length } };
    }

    if (path === '/api/alexa/claim') {
      if (!keyOk(headers['x-fff-skill-key'])) return { status: 401, body: { error: 'No autorizado.' } };
      const t = now(), list = (fails.get(ip) || []).filter((x) => t - x < 10 * 60 * 1000);
      if (list.length >= 20) return { status: 429, body: { error: 'Demasiados intentos.' } };
      const code = String(input.code || '').replace(/\D/g, '').padStart(6, '0').slice(-6);
      const rec = pending.get(code);
      if (!rec) { list.push(t); fails.set(ip, list); return { status: 404, body: { error: 'Código no válido o caducado.' } }; }
      pending.delete(code); // un solo uso
      return { status: 200, body: { items: rec.items } };
    }
    return { status: 404, body: { error: 'No encontrado' } };
  }
  return { handle, _pending: pending };
}

module.exports = { createAlexaApi, TTL_MS };
