/*
 * FFF · API de grupos de amigos (leaderboard semanal).
 *
 * Privacidad por diseño: el servidor SOLO recibe un alias, una inicial y los
 * puntos de actividad de la semana (minutos, sesiones, días con agua).
 * Nunca peso, medidas, antecedentes ni comidas.
 *
 *   POST /api/groups                     { name, alias }            → crea grupo
 *   POST /api/groups/:code/join          { alias }                  → se une
 *   GET  /api/groups/:code?week=YYYY-MM-DD  (cabecera x-fff-member)  → ranking
 *   POST /api/groups/:code/score         { week, points, mins, sessions, waterDays }
 *   POST /api/groups/:code/leave                                    → sale y borra su fila
 *   POST /api/groups/:code/cheer         { to, message?, gift? }   → ánimo o regalo a un miembro
 *   POST /api/groups/:code/seen          { ids: [...] }            → marca ánimos como vistos
 *
 * El ranking incluye el ávatar (solo ids de prendas) y, para quien consulta,
 * su bandeja de ánimos recibidos («inbox»).
 *
 * Autenticación: al crear/unirse, el servidor devuelve { memberId, token }.
 * Las llamadas posteriores envían «x-fff-member: <memberId>.<token>».
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
const CODE_LEN = 6;
const MAX_MEMBERS = 30;
const MAX_GROUPS = 50000;
const MAX_BODY = 2048;
const WEEKS_KEPT = 8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const AVATAR_SLOTS = ['color', 'face', 'hat', 'eyes', 'top', 'acc'];
const GIFT_IDS = { agua: 5, fresa: 5, cinco: 10, fuego: 15, trofeo: 25 };
const INBOX_MAX = 30;
const CHEERS_PER_DAY = 20;

function cleanAvatar(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of AVATAR_SLOTS) if (typeof raw[k] === 'string' && /^[a-z]{2,12}$/.test(raw[k])) out[k] = raw[k];
  return Object.keys(out).length ? out : null;
}

function normalizeCode(raw) {
  const c = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== CODE_LEN) return null;
  for (const ch of c) if (!CODE_ALPHABET.includes(ch)) return null;
  return c;
}
function cleanText(raw, max) {
  return String(raw || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function randomCode() {
  const bytes = crypto.randomBytes(CODE_LEN);
  let out = '';
  for (let i = 0; i < CODE_LEN; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

function createStore(file) {
  let data = { groups: {} };
  if (file) {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* primer arranque */ }
    if (!data || typeof data.groups !== 'object') data = { groups: {} };
  }
  let timer = null;
  function persist() {
    if (!file || timer) return;
    timer = setTimeout(() => {
      timer = null;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file); // escritura atómica
    }, 200);
  }
  return { data, persist };
}

function createGroupsApi({ file = null, now = () => Date.now() } = {}) {
  const store = createStore(file);
  const G = store.data.groups;
  const hits = new Map(); // límite simple por IP: 60 escrituras / 10 min

  function limited(ip) {
    const t = now(), w = 10 * 60 * 1000;
    const list = (hits.get(ip) || []).filter((x) => t - x < w);
    list.push(t); hits.set(ip, list);
    if (hits.size > 10000) hits.clear();
    return list.length > 60;
  }
  function auth(group, header) {
    const [id, token] = String(header || '').split('.');
    const m = group && group.members[id];
    if (!m || !token) return null;
    const a = Buffer.from(m.tokenHash), b = Buffer.from(hashToken(token));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? { id, m } : null;
  }
  function newMember(alias) {
    const id = crypto.randomBytes(6).toString('hex');
    const token = crypto.randomBytes(18).toString('base64url');
    return { id, token, rec: { alias, tokenHash: hashToken(token), joined: new Date(now()).toISOString(), scores: {} } };
  }
  function view(code, group, week, meId) {
    const rows = Object.entries(group.members).map(([id, m]) => {
      const s = m.scores[week] || { points: 0, mins: 0, sessions: 0, waterDays: 0 };
      return { id, alias: m.alias, initial: (m.alias[0] || '?').toUpperCase(), avatar: m.avatar || null, points: s.points, mins: s.mins, sessions: s.sessions, waterDays: s.waterDays, me: id === meId };
    }).sort((a, b) => b.points - a.points || b.sessions - a.sessions || a.alias.localeCompare(b.alias, 'es'));
    let rank = 0, last = null;
    rows.forEach((r, i) => { if (r.points !== last) { rank = i + 1; last = r.points; } r.rank = rank; });
    const me = group.members[meId];
    return { code, name: group.name, week, members: rows, size: rows.length, max: MAX_MEMBERS, inbox: me && me.inbox ? me.inbox : [] };
  }
  function prune(m) {
    const weeks = Object.keys(m.scores).sort();
    while (weeks.length > WEEKS_KEPT) delete m.scores[weeks.shift()];
  }

  /** Devuelve { status, body } o null si la ruta no es de la API. */
  function handle(method, url, headers, body, ip) {
    const u = new URL(url, 'http://x');
    const parts = u.pathname.split('/').filter(Boolean); // api, groups, :code, action
    if (parts[0] !== 'api' || parts[1] !== 'groups') return null;
    if (method !== 'GET' && limited(ip || '?')) return { status: 429, body: { error: 'Demasiados intentos. Espera unos minutos.' } };
    let input = {};
    if (method === 'POST') {
      if (body && body.length > MAX_BODY) return { status: 413, body: { error: 'Solicitud demasiado grande.' } };
      try { input = body ? JSON.parse(body) : {}; } catch { return { status: 400, body: { error: 'JSON no válido.' } }; }
      if (!input || typeof input !== 'object') input = {};
    }

    // Crear grupo
    if (parts.length === 2 && method === 'POST') {
      const name = cleanText(input.name, 40), alias = cleanText(input.alias, 20);
      if (name.length < 2) return { status: 400, body: { error: 'Ponle un nombre al grupo (mínimo 2 letras).' } };
      if (alias.length < 2) return { status: 400, body: { error: 'Elige un alias de al menos 2 letras.' } };
      if (Object.keys(G).length >= MAX_GROUPS) return { status: 503, body: { error: 'No se pueden crear más grupos ahora.' } };
      let code; do code = randomCode(); while (G[code]);
      const nm = newMember(alias);
      G[code] = { name, created: new Date(now()).toISOString(), owner: nm.id, members: { [nm.id]: nm.rec } };
      store.persist();
      return { status: 201, body: { code, memberId: nm.id, token: nm.token, group: view(code, G[code], null, nm.id) } };
    }

    const code = normalizeCode(parts[2]);
    if (!code) return { status: 400, body: { error: 'El código debe tener 6 caracteres.' } };
    const group = G[code];
    if (!group) return { status: 404, body: { error: 'No encontramos ningún grupo con ese código.' } };
    const action = parts[3] || '';

    if (action === 'join' && method === 'POST') {
      const alias = cleanText(input.alias, 20);
      if (alias.length < 2) return { status: 400, body: { error: 'Elige un alias de al menos 2 letras.' } };
      if (Object.keys(group.members).length >= MAX_MEMBERS) return { status: 409, body: { error: `El grupo está lleno (máximo ${MAX_MEMBERS}).` } };
      if (Object.values(group.members).some((m) => m.alias.toLowerCase() === alias.toLowerCase())) return { status: 409, body: { error: 'Ese alias ya está en el grupo. Prueba con otro.' } };
      const nm = newMember(alias);
      group.members[nm.id] = nm.rec;
      store.persist();
      return { status: 201, body: { code, memberId: nm.id, token: nm.token, group: view(code, group, null, nm.id) } };
    }

    const me = auth(group, headers['x-fff-member']);
    if (!me) return { status: 401, body: { error: 'No formas parte de este grupo.' } };

    if (action === '' && method === 'GET') {
      const week = DATE_RE.test(u.searchParams.get('week') || '') ? u.searchParams.get('week') : null;
      return { status: 200, body: view(code, group, week, me.id) };
    }
    if (action === 'score' && method === 'POST') {
      if (!DATE_RE.test(String(input.week || ''))) return { status: 400, body: { error: 'Semana no válida.' } };
      const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
      me.m.scores[input.week] = { points: n(input.points, 2000), mins: n(input.mins, 1680), sessions: n(input.sessions, 70), waterDays: n(input.waterDays, 7), at: new Date(now()).toISOString() };
      const av = cleanAvatar(input.avatar); if (av) me.m.avatar = av;
      prune(me.m);
      store.persist();
      return { status: 200, body: view(code, group, input.week, me.id) };
    }
    if (action === 'cheer' && method === 'POST') {
      const to = group.members[String(input.to || '')];
      if (!to) return { status: 404, body: { error: 'Esa persona ya no está en el grupo.' } };
      if (to === me.m) return { status: 400, body: { error: 'Los ánimos son para tus amigos.' } };
      const gift = input.gift == null ? null : String(input.gift);
      if (gift !== null && !GIFT_IDS[gift]) return { status: 400, body: { error: 'Regalo no válido.' } };
      const message = cleanText(input.message, 120);
      if (!gift && message.length < 2) return { status: 400, body: { error: 'Escribe un mensaje o elige un regalo.' } };
      const today = new Date(now()).toISOString().slice(0, 10);
      if (me.m.cheerDay !== today) { me.m.cheerDay = today; me.m.cheerCount = 0; }
      if (me.m.cheerCount >= CHEERS_PER_DAY) return { status: 429, body: { error: 'Ya mandaste muchos ánimos hoy. ¡Mañana más!' } };
      me.m.cheerCount++;
      to.inbox = Array.isArray(to.inbox) ? to.inbox : [];
      to.inbox.push({ id: crypto.randomBytes(6).toString('hex'), from: me.m.alias, fromAvatar: me.m.avatar || null, message, gift, value: gift ? GIFT_IDS[gift] : 0, at: new Date(now()).toISOString() });
      if (to.inbox.length > INBOX_MAX) to.inbox.splice(0, to.inbox.length - INBOX_MAX);
      store.persist();
      return { status: 201, body: { ok: true } };
    }
    if (action === 'seen' && method === 'POST') {
      const ids = new Set((Array.isArray(input.ids) ? input.ids : []).map(String));
      me.m.inbox = (me.m.inbox || []).filter((c) => !ids.has(c.id));
      store.persist();
      return { status: 200, body: { ok: true } };
    }
    if (action === 'leave' && method === 'POST') {
      delete group.members[me.id];
      if (!Object.keys(group.members).length) delete G[code];
      else if (group.owner === me.id) group.owner = Object.keys(group.members)[0];
      store.persist();
      return { status: 200, body: { ok: true } };
    }
    return { status: 405, body: { error: 'Operación no permitida.' } };
  }

  return { handle, _data: store.data };
}

module.exports = { createGroupsApi, normalizeCode, cleanAvatar, CODE_ALPHABET, MAX_MEMBERS, GIFT_IDS };
