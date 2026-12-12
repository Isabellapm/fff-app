/*
 * FFF core — pure, testable logic for the FFF PWA.
 * No DOM, no localStorage, no network. Browser and Node share this file.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FFFCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const APP_VERSION = '1.6.0';
  const STORAGE_KEY = 'fff-app-v1';
  const GOALS = ['Function', 'Freedom', 'Fitness', 'Integral'];
  const THEMES = ['alba', 'tierra'];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function dateKey(d) {
    const x = d instanceof Date ? d : new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  }

  function emptyDay() {
    return { mins: 0, sessions: [], water: 0, meals: [] };
  }

  function defaultState() {
    return {
      version: 1,
      onboarded: false,
      name: '',
      goal: 'Function',
      theme: 'alba',
      goalMins: 30,
      goalKcal: 2000,
      sample: false,
      migrated: false,
      shopping: [],
      avatar: defaultAvatar(),
      log: {},
      profile: { edad: null, estatura: null, sexo: null, actividad: null, sinCalorias: false },
      records: { peso: [], cintura: [] },
      objectives: [],
      health: emptyHealth(),
      groups: [],
      units: 'metric',
      emergency: { contacts: [], consent: false, shareLocation: false },
      a11y: { contrast: false, bigText: false }
    };
  }

  function normalizeDay(value) {
    const d = value && typeof value === 'object' ? value : {};
    const meals = Array.isArray(d.meals)
      ? d.meals
          .filter((m) => m && typeof m === 'object')
          .map((m) => ({
            name: String(m.name || '').slice(0, 80),
            kcal: Math.max(0, Math.round(Number(m.kcal) || 0)),
            p: Math.max(0, Math.round(Number(m.p) || 0)),
            c: Math.max(0, Math.round(Number(m.c) || 0)),
            f: Math.max(0, Math.round(Number(m.f) || 0)),
            time: String(m.time || '').slice(0, 5)
          }))
      : [];
    return {
      mins: Math.max(0, Math.round(Number(d.mins) || 0)),
      sessions: Array.isArray(d.sessions) ? [...new Set(d.sessions.filter((s) => typeof s === 'string'))] : [],
      water: Math.min(8, Math.max(0, Math.round(Number(d.water) || 0))),
      meals
    };
  }

  function normalizeState(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const out = defaultState();
    out.onboarded = Boolean(s.onboarded);
    out.name = String(s.name || '').slice(0, 20);
    out.goal = GOALS.includes(s.goal) ? s.goal : 'Function';
    out.theme = THEMES.includes(s.theme) ? s.theme : 'alba';
    out.goalMins = Number.isFinite(Number(s.goalMins)) ? Math.min(180, Math.max(5, Math.round(Number(s.goalMins)))) : 30;
    out.goalKcal = Number.isFinite(Number(s.goalKcal)) ? Math.min(5000, Math.max(1000, Math.round(Number(s.goalKcal)))) : 2000;
    out.sample = Boolean(s.sample);
    out.migrated = Boolean(s.migrated);
    out.shopping = Array.isArray(s.shopping)
      ? s.shopping.filter((i) => i && typeof i.name === 'string').slice(0, 200)
          .map((i) => ({ name: i.name.slice(0, 80), qty: String(i.qty || '').slice(0, 30), done: Boolean(i.done), from: String(i.from || '').slice(0, 60), cat: SHOP_CATS.some((c) => c.id === i.cat) ? i.cat : shopCategory(i.name) }))
      : [];
    out.profile = normalizeProfile(s.profile);
    out.records = normalizeRecords(s.records);
    out.objectives = normalizeObjectives(s.objectives);
    out.health = normalizeHealth(s.health);
    out.groups = normalizeGroups(s.groups);
    out.units = s.units === 'imperial' ? 'imperial' : 'metric';
    out.emergency = normalizeEmergency(s.emergency);
    out.avatar = normalizeAvatar(s.avatar);
    out.a11y = { contrast: Boolean(s.a11y && s.a11y.contrast), bigText: Boolean(s.a11y && s.a11y.bigText) };
    out.log = {};
    if (s.log && typeof s.log === 'object') {
      for (const [k, v] of Object.entries(s.log)) {
        if (!DATE_RE.test(k)) continue;
        const day = normalizeDay(v);
        if (day.mins > 0 || day.sessions.length || day.water > 0 || day.meals.length) out.log[k] = day;
      }
    }
    return out;
  }

  function progMins(p) {
    return Math.round(p.ex.reduce((sum, ex) => sum + ex[1] + p.rest, 0) / 60);
  }

  function buildSteps(p) {
    const steps = [{ type: 'prep', name: 'Prepárate', cue: 'Colócate en posición. Empezamos en breve.', secs: 5 }];
    p.ex.forEach((ex, i) => {
      steps.push({ type: 'work', name: ex[0], cue: ex[2], secs: ex[1], i });
      if (i < p.ex.length - 1 && p.rest) {
        steps.push({ type: 'rest', name: 'Descanso', cue: 'Respira profundo. Suelta tensión.', secs: p.rest, i });
      }
    });
    return steps;
  }

  function sessionMinutes(elapsedSeconds) {
    const s = Number(elapsedSeconds);
    if (!Number.isFinite(s) || s < 0) return 0;
    return Math.max(1, Math.round(s / 60));
  }

  function streak(log, today) {
    const base = today instanceof Date ? today : new Date(today);
    let s = 0;
    const d = new Date(base);
    if (!(log[dateKey(d)] && log[dateKey(d)].mins > 0)) d.setDate(d.getDate() - 1);
    while (log[dateKey(d)] && log[dateKey(d)].mins > 0) {
      s += 1;
      d.setDate(d.getDate() - 1);
    }
    return s;
  }

  function lastDays(n, today) {
    const base = today instanceof Date ? today : new Date(today);
    const out = [];
    for (let i = n - 1; i >= 0; i -= 1) {
      const d = new Date(base);
      d.setDate(d.getDate() - i);
      out.push(d);
    }
    return out;
  }

  function mealTotals(meals) {
    return (Array.isArray(meals) ? meals : []).reduce(
      (acc, m) => ({
        kcal: acc.kcal + (Number(m.kcal) || 0),
        p: acc.p + (Number(m.p) || 0),
        c: acc.c + (Number(m.c) || 0),
        f: acc.f + (Number(m.f) || 0)
      }),
      { kcal: 0, p: 0, c: 0, f: 0 }
    );
  }

  function macroTargets(goalKcal) {
    const k = Number(goalKcal) || 2000;
    return {
      p: Math.round((k * 0.3) / 4),
      c: Math.round((k * 0.4) / 4),
      f: Math.round((k * 0.3) / 9)
    };
  }

  function toggleWater(current, index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i > 7) return Math.max(0, Math.min(8, Math.round(Number(current) || 0)));
    return current === i + 1 ? i : i + 1;
  }

  function validateMeal(input) {
    const raw = input && typeof input === 'object' ? input : {};
    const name = String(raw.name || '').trim();
    const kcal = Number(raw.kcal);
    const p = Number(raw.p);
    const c = Number(raw.c);
    const f = Number(raw.f);
    const errors = [];

    if (!name) errors.push('Añade un nombre a la comida.');
    if (!Number.isFinite(kcal) || kcal <= 0) errors.push('Las kcal deben ser un número mayor que 0.');
    else if (kcal > 5000) errors.push('Las kcal no pueden superar 5000.');

    [['p', p, 'Proteína'], ['c', c, 'Carbohidratos'], ['f', f, 'Grasas']].forEach(([key, value, label]) => {
      if (value !== '' && value !== undefined && value !== null && (!Number.isFinite(Number(value)) || Number(value) < 0)) {
        errors.push(`${label} debe ser un número mayor o igual a 0.`);
      } else if (Number(value) > 500) {
        errors.push(`${label} no puede superar 500 g.`);
      }
    });

    const clean = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
    return {
      ok: errors.length === 0,
      errors,
      value: {
        name: name.slice(0, 80),
        kcal: clean(kcal),
        p: clean(p),
        c: clean(c),
        f: clean(f)
      }
    };
  }

  function withMeal(day, meal, now) {
    const d = now instanceof Date ? now : new Date(now || Date.now());
    const time = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
    return Object.assign({}, day, { meals: (day.meals || []).concat(Object.assign({}, meal, { time })) });
  }

  function withoutMeal(day, index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= (day.meals || []).length) return day;
    return Object.assign({}, day, { meals: day.meals.filter((_, idx) => idx !== i) });
  }

  /* ================= OBJETIVOS · motor de reglas (determinista y versionado) =================
   * Valores PROVISIONALES del prototipo: deben ser revisados y firmados por un profesional
   * licenciado antes de publicar (ver docs/objetivos-propuesta-funcional.md, S1).
   * El LLM nunca calcula: estos números son la única fuente de las metas.            */
  const RULES_VERSION = 'cat-2026.12-prov';
  const RULES_STATUS = 'Provisional · pendiente de revisión profesional';
  const SOURCES = {
    mifflin: 'Mifflin MD, St Jeor ST et al. (1990). Ecuación de gasto energético en reposo.',
    issn: 'ISSN Position Stand: protein and exercise (Jäger et al., 2017).',
    who: 'OMS · Directrices sobre actividad física y hábitos sedentarios (2020).',
    fff: 'Catálogo FFF (provisional, pendiente de firma profesional).'
  };
  const ACTIVITY = {
    sedentario: { f: 1.2, label: 'Sedentario (poco o nada de ejercicio)' },
    ligero: { f: 1.375, label: 'Ligero (1–3 días/sem)' },
    moderado: { f: 1.55, label: 'Moderado (3–5 días/sem)' },
    alto: { f: 1.725, label: 'Alto (6–7 días/sem)' }
  };
  const PARAMS = {
    peso: { label: 'Peso', unit: 'kg', plausible: [30, 300], step: 0.1 },
    cintura: { label: 'Cintura', unit: 'cm', plausible: [40, 200], step: 0.5 },
    minSemana: { label: 'Minutos activos / semana', unit: 'min', plausible: [0, 2000], step: 5 }
  };
  const PROFILE_PLAUSIBLE = { edad: [18, 100], estatura: [120, 230] };
  const KCAL_FLOOR = { mujer: 1200, hombre: 1500, ninguno: 1350 }; // provisional
  const KCAL_PER_KG = 7700; // aproximación de uso común, solo para estimar ritmo
  const CYCLES = {
    definicion: {
      id: 'definicion', name: 'Definición', purpose: 'Reducir grasa conservando fuerza.',
      who: 'Quien quiere bajar grasa de forma gradual.', weeks: [8, 16], metric: 'peso', dir: 'bajar',
      kcalPct: { def: -15, min: -20, max: -10 }, protein: { def: 1.8, min: 1.6, max: 2.0 },
      minWeek: { def: 200, min: 150, max: 300 }, strength: { def: 3, min: 2, max: 4 },
      maxRatePct: 1.0, next: ['mantenimiento', 'volumen']
    },
    volumen: {
      id: 'volumen', name: 'Volumen', purpose: 'Ganar fuerza y masa muscular de forma gradual.',
      who: 'Quien busca construir músculo con superávit moderado.', weeks: [12, 24], metric: 'peso', dir: 'subir',
      kcalPct: { def: 10, min: 5, max: 15 }, protein: { def: 1.8, min: 1.6, max: 2.0 },
      minWeek: { def: 150, min: 150, max: 300 }, strength: { def: 4, min: 3, max: 5 },
      maxRatePct: 0.5, next: ['mantenimiento', 'definicion']
    },
    mantenimiento: {
      id: 'mantenimiento', name: 'Mantenimiento', purpose: 'Sostener lo logrado con flexibilidad.',
      who: 'Quien está a gusto y quiere estabilidad.', weeks: [8, 52], metric: 'peso', dir: 'mantener',
      kcalPct: { def: 0, min: -5, max: 5 }, protein: { def: 1.6, min: 1.4, max: 2.0 },
      minWeek: { def: 150, min: 150, max: 300 }, strength: { def: 2, min: 2, max: 3 },
      maxRatePct: 0.25, next: ['definicion', 'volumen']
    },
    reacondicionamiento: {
      id: 'reacondicionamiento', name: 'Reacondicionamiento', purpose: 'Volver a moverte tras una pausa o un cambio de vida.',
      who: 'Quien retoma la actividad poco a poco.', weeks: [6, 12], metric: 'minSemana', dir: 'subir',
      kcalPct: { def: 0, min: -5, max: 5 }, protein: { def: 1.6, min: 1.4, max: 2.0 },
      minWeek: { def: 150, min: 60, max: 300 }, strength: { def: 2, min: 1, max: 3 },
      rampPerWeek: 20, next: ['mantenimiento', 'volumen']
    }
  };

  const round5 = (v) => Math.round(v / 5) * 5;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

  function normalizeRecords(raw) {
    const out = {};
    Object.keys(PARAMS).forEach((k) => {
      if (k === 'minSemana') return;
      const list = raw && Array.isArray(raw[k]) ? raw[k] : [];
      out[k] = list
        .filter((r) => r && DATE_RE.test(r.date) && Number.isFinite(Number(r.v)))
        .map((r) => ({ v: Number(r.v), date: r.date, src: String(r.src || 'manual').slice(0, 20) }))
        .filter((r) => r.v >= PARAMS[k].plausible[0] && r.v <= PARAMS[k].plausible[1])
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    });
    return out;
  }

  function normalizeProfile(raw) {
    const p = raw && typeof raw === 'object' ? raw : {};
    const num = (v, [a, b]) => (Number.isFinite(Number(v)) && Number(v) >= a && Number(v) <= b ? Number(v) : null);
    return {
      edad: num(p.edad, PROFILE_PLAUSIBLE.edad),
      estatura: num(p.estatura, PROFILE_PLAUSIBLE.estatura),
      sexo: ['mujer', 'hombre', 'ninguno'].includes(p.sexo) ? p.sexo : null,
      actividad: ACTIVITY[p.actividad] ? p.actividad : null,
      sinCalorias: Boolean(p.sinCalorias)
    };
  }

  function normalizeObjectives(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((o) => o && CYCLES[o.cycle] && typeof o.id === 'string').slice(0, 50);
  }

  function latestRecord(records, param) {
    const list = (records && records[param]) || [];
    return list.length ? list[list.length - 1] : null;
  }

  function weeklyMinutes(log, today, weeksBack) {
    const base = today instanceof Date ? today : new Date(today || Date.now());
    const out = [];
    for (let w = weeksBack - 1; w >= 0; w -= 1) {
      let sum = 0;
      for (let d = 0; d < 7; d += 1) {
        const x = new Date(base);
        x.setDate(x.getDate() - w * 7 - d);
        const day = log && log[dateKey(x)];
        if (day) sum += Number(day.mins) || 0;
      }
      const end = new Date(base); end.setDate(end.getDate() - w * 7);
      out.push({ date: dateKey(end), v: sum });
    }
    return out;
  }

  function hasHistory(records, log, cycleId, today) {
    const c = CYCLES[cycleId];
    if (!c) return false;
    if (c.metric === 'minSemana') {
      return Object.keys(log || {}).filter((k) => (log[k].mins || 0) > 0).length >= 7;
    }
    const list = (records && records.peso) || [];
    return list.length >= 4 && daysBetween(list[0].date, list[list.length - 1].date) >= 14;
  }






  /* ================= Contactos de emergencia ================= */
  function cleanPhone(raw) {
    const t = String(raw || '').trim(), plus = t.startsWith('+');
    const d = t.replace(/\D/g, '');
    return d.length >= 3 && d.length <= 15 ? (plus ? '+' : '') + d : null;
  }
  function normalizeEmergency(raw) {
    const e = raw && typeof raw === 'object' ? raw : {};
    const contacts = (Array.isArray(e.contacts) ? e.contacts : []).map((c) => c && ({
      id: String(c.id || '').slice(0, 20) || Math.random().toString(36).slice(2, 10),
      name: String(c.name || '').replace(/[<>]/g, '').trim().slice(0, 40),
      phone: cleanPhone(c.phone), rel: String(c.rel || '').replace(/[<>]/g, '').trim().slice(0, 30),
      confirmed: Boolean(c.confirmed), invitedAt: typeof c.invitedAt === 'string' ? c.invitedAt.slice(0, 30) : null
    })).filter((c) => c && c.name && c.phone).slice(0, 5);
    return { contacts, consent: Boolean(e.consent) && contacts.length > 0, shareLocation: Boolean(e.shareLocation) };
  }
  function sosMessage(name, mapsUrl) {
    return `Necesito ayuda${name ? `, soy ${name}` : ''}. Te escribo desde FFF porque eres mi contacto de emergencia.${mapsUrl ? ` Mi ubicación: ${mapsUrl}` : ''}`;
  }

  /* ================= Unidades ================= */
  const KG_PER_LB = 0.45359237, CM_PER_IN = 2.54;
  const toDisplayW = (kg, units) => (units === 'imperial' ? kg / KG_PER_LB : kg);
  const toDisplayL = (cm, units) => (units === 'imperial' ? cm / CM_PER_IN : cm);
  const fromDisplayW = (v, units) => (units === 'imperial' ? v * KG_PER_LB : v);
  const fromDisplayL = (v, units) => (units === 'imperial' ? v * CM_PER_IN : v);
  const unitW = (units) => (units === 'imperial' ? 'lb' : 'kg');
  const unitL = (units) => (units === 'imperial' ? 'in' : 'cm');

  /* ================= Copia de seguridad cifrada =================
   * AES-GCM 256 con clave derivada por PBKDF2-SHA256 (310 000 iteraciones, OWASP 2023).
   * Funciona igual en el navegador y en Node (WebCrypto).                       */
  const B64 = {
    enc: (u8) => (typeof btoa === 'function' ? btoa(String.fromCharCode(...u8)) : Buffer.from(u8).toString('base64')),
    dec: (s) => (typeof atob === 'function' ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(s, 'base64')))
  };
  const PBKDF2_ITER = 310000;
  async function deriveKey(pass, salt, iter) {
    const subtle = globalThis.crypto.subtle;
    const base = await subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encryptBackup(state, pass) {
    if (!pass || pass.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16)), iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pass, salt, PBKDF2_ITER);
    const data = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(state))));
    return { fff: 'backup-cifrado', v: 1, alg: 'AES-GCM-256', kdf: 'PBKDF2-SHA256', iter: PBKDF2_ITER, salt: B64.enc(salt), iv: B64.enc(iv), data: B64.enc(data), created: new Date().toISOString() };
  }
  async function decryptBackup(file, pass) {
    if (!file || file.fff !== 'backup-cifrado' || file.v !== 1) throw new Error('El archivo no es una copia cifrada de FFF.');
    const key = await deriveKey(pass, B64.dec(file.salt), Math.min(Number(file.iter) || PBKDF2_ITER, 2000000));
    let plain;
    try { plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: B64.dec(file.iv) }, key, B64.dec(file.data)); }
    catch { throw new Error('Contraseña incorrecta o archivo dañado.'); }
    return normalizeState(JSON.parse(new TextDecoder().decode(plain)));
  }

  /* ================= Grupos · puntos semanales =================
   * Se puntúa la constancia, no el cuerpo: nunca peso ni medidas.
   * Tope diario de minutos para no premiar el sobreentrenamiento.   */
  const POINTS = { perMin: 1, maxMinsDay: 90, perSession: 10, maxSessionsDay: 2, waterDay: 5 };
  function weekStart(today) {
    const d = today instanceof Date ? new Date(today) : new Date(today || Date.now());
    d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return dateKey(d);
  }
  function weeklyPoints(log, today) {
    const start = weekStart(today), d0 = new Date(start + 'T00:00:00');
    let points = 0, mins = 0, sessions = 0, waterDays = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(d0); d.setDate(d0.getDate() + i);
      const day = log && log[dateKey(d)]; if (!day) continue;
      const m = Math.max(0, Number(day.mins) || 0), ss = Array.isArray(day.sessions) ? day.sessions.length : 0;
      mins += m; sessions += ss;
      points += Math.min(m, POINTS.maxMinsDay) * POINTS.perMin + Math.min(ss, POINTS.maxSessionsDay) * POINTS.perSession;
      if ((Number(day.water) || 0) >= 8) { waterDays++; points += POINTS.waterDay; }
    }
    return { week: start, points, mins, sessions, waterDays };
  }
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function normalizeGroupCode(raw) {
    const c = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return c.length === 6 && [...c].every((ch) => CODE_ALPHABET.includes(ch)) ? c : null;
  }
  const formatGroupCode = (c) => (c ? c.slice(0, 3) + '-' + c.slice(3) : '');
  function normalizeGroups(raw) {
    return (Array.isArray(raw) ? raw : []).filter((g) => g && normalizeGroupCode(g.code) && typeof g.memberId === 'string' && typeof g.token === 'string')
      .slice(0, 10).map((g) => ({ code: normalizeGroupCode(g.code), name: String(g.name || '').slice(0, 40), alias: String(g.alias || '').slice(0, 20), memberId: g.memberId.slice(0, 40), token: g.token.slice(0, 80) }));
  }


  /* ================= Aguacatito · ávatar, puntos de por vida y clóset =================
   * El ávatar es cosmético: se desbloquea con puntos de constancia (mismas
   * reglas y topes diarios que el ranking). Nada depende del peso ni de medidas. */
  function dayPoints(day) {
    if (!day) return 0;
    const m = Math.max(0, Number(day.mins) || 0), ss = Array.isArray(day.sessions) ? day.sessions.length : 0;
    return Math.min(m, POINTS.maxMinsDay) * POINTS.perMin + Math.min(ss, POINTS.maxSessionsDay) * POINTS.perSession
      + ((Number(day.water) || 0) >= 8 ? POINTS.waterDay : 0);
  }
  function lifetimePoints(log) {
    return Object.values(log || {}).reduce((sum, d) => sum + dayPoints(d), 0);
  }
  const AVATAR_SLOTS = [
    { id: 'color', name: 'Variedad' }, { id: 'face', name: 'Carita' }, { id: 'hat', name: 'Cabeza' },
    { id: 'eyes', name: 'Lentes' }, { id: 'top', name: 'Ropa' }, { id: 'acc', name: 'Accesorio' },
  ];
  const AVATAR_ITEMS = {
    color: [
      { id: 'laguna', name: 'Laguna', cost: 0, skin: '#104F55', flesh: '#B2D0BC', cream: '#F4FDD9' },
      { id: 'hass', name: 'Hass', cost: 0, skin: '#2E3B1F', flesh: '#C9DD8F', cream: '#F1F7D2' },
      { id: 'lima', name: 'Lima', cost: 0, skin: '#4F7F2A', flesh: '#D3E9A0', cream: '#F6FBE0' },
      { id: 'dorado', name: 'Dorado', cost: 150, skin: '#8C6A1C', flesh: '#EBD48A', cream: '#FBF3D2' },
      { id: 'rosa', name: 'Rosa', cost: 250, skin: '#8E3F5A', flesh: '#F0C4CF', cream: '#FCEFF2' },
      { id: 'noche', name: 'Noche', cost: 400, skin: '#22223A', flesh: '#A9B4E0', cream: '#E9ECFA' },
    ],
    face: [
      { id: 'feliz', name: 'Feliz', cost: 0 }, { id: 'sereno', name: 'Tranqui', cost: 0 }, { id: 'risa', name: 'Con todo', cost: 0 },
      { id: 'guino', name: 'Guiño', cost: 40 }, { id: 'decidido', name: 'Decidido', cost: 60 }, { id: 'amor', name: 'Enamorado', cost: 120 },
    ],
    hat: [
      { id: 'ninguno', name: 'Nada', cost: 0 }, { id: 'brote', name: 'Brote', cost: 0 }, { id: 'banda', name: 'Banda', cost: 30 },
      { id: 'gorra', name: 'Gorra', cost: 60 }, { id: 'gorro', name: 'Gorro', cost: 90 }, { id: 'corona', name: 'Corona', cost: 300 },
    ],
    eyes: [
      { id: 'ninguno', name: 'Nada', cost: 0 }, { id: 'redondos', name: 'Redondos', cost: 50 },
      { id: 'sol', name: 'De sol', cost: 80 }, { id: 'deporte', name: 'Deportivos', cost: 120 },
    ],
    top: [
      { id: 'ninguno', name: 'Nada', cost: 0 }, { id: 'playera', name: 'Playera FFF', cost: 0 }, { id: 'tank', name: 'Tank', cost: 40 },
      { id: 'sudadera', name: 'Sudadera', cost: 100 }, { id: 'jersey', name: 'Jersey', cost: 180 },
    ],
    acc: [
      { id: 'ninguno', name: 'Nada', cost: 0 }, { id: 'botella', name: 'Botella', cost: 0 }, { id: 'pesita', name: 'Pesita', cost: 50 },
      { id: 'toalla', name: 'Toalla', cost: 70 }, { id: 'audifonos', name: 'Audífonos', cost: 110 }, { id: 'medalla', name: 'Medalla', cost: 500 },
    ],
  };
  const avatarItem = (slot, id) => (AVATAR_ITEMS[slot] || []).find((i) => i.id === id) || null;
  function defaultAvatar() {
    return { ready: false, name: '', color: 'laguna', face: 'feliz', hat: 'brote', eyes: 'ninguno', top: 'playera', acc: 'ninguno', owned: [], spent: 0, bonus: 0, seenCheers: [] };
  }
  function normalizeAvatar(raw) {
    const a = raw && typeof raw === 'object' ? raw : {}, out = defaultAvatar();
    out.ready = Boolean(a.ready);
    out.name = String(a.name || '').replace(/[<>]/g, '').slice(0, 20);
    out.owned = (Array.isArray(a.owned) ? a.owned : []).filter((k) => typeof k === 'string' && avatarItem(...k.split(':'))).slice(0, 80);
    out.owned = [...new Set(out.owned)];
    out.spent = Math.max(0, Math.round(Number(a.spent) || 0));
    out.bonus = Math.max(0, Math.min(100000, Math.round(Number(a.bonus) || 0)));
    out.seenCheers = (Array.isArray(a.seenCheers) ? a.seenCheers : []).filter((x) => typeof x === 'string').slice(-200);
    for (const { id: slot } of AVATAR_SLOTS) {
      const it = avatarItem(slot, a[slot]);
      if (it && (it.cost === 0 || out.owned.includes(slot + ':' + it.id))) out[slot] = it.id;
    }
    return out;
  }
  const ownsItem = (av, slot, id) => { const it = avatarItem(slot, id); return Boolean(it) && (it.cost === 0 || av.owned.includes(slot + ':' + id)); };
  function wallet(log, av) {
    const earned = lifetimePoints(log) + (av ? av.bonus : 0);
    const balance = Math.max(0, earned - (av ? av.spent : 0));
    // Nivel n requiere 50·n·(n−1) puntos ganados: 0, 100, 300, 600, 1000…
    let level = 1; while (50 * (level + 1) * level <= earned) level++;
    const from = 50 * level * (level - 1), to = 50 * (level + 1) * level;
    return { earned, balance, level, from, to, progress: Math.min(1, (earned - from) / (to - from)) };
  }
  /** Compra (si alcanza) y equipa. Devuelve { avatar } o { error }. */
  function buyItem(av, slot, id, balance) {
    const it = avatarItem(slot, id);
    if (!it) return { error: 'Ese artículo no existe.' };
    const next = normalizeAvatar(av);
    if (!ownsItem(next, slot, id)) {
      if (balance < it.cost) return { error: `Te faltan ${it.cost - balance} puntos.` };
      next.owned.push(slot + ':' + id); next.spent += it.cost;
    }
    next[slot] = id;
    return { avatar: next };
  }
  /** Regalo de bienvenida de Huesito: una prenda de pago sin costo (solo una vez). */
  function grantItem(av, slot, id) {
    const next = normalizeAvatar(av);
    if (avatarItem(slot, id) && !next.owned.includes(slot + ':' + id)) next.owned.push(slot + ':' + id);
    next[slot] = id;
    return next;
  }
  /** Configuración pública que se comparte con el grupo (solo ids de prendas). */
  const publicAvatar = (av) => { const o = {}; AVATAR_SLOTS.forEach(({ id }) => { o[id] = av[id]; }); return o; };

  /* Ánimos y regalos entre amigos (estilo «choca esos cinco»). Cuestan puntos
   * a quien regala y suman al clóset de quien recibe; no cambian el ranking. */
  const GIFTS = [
    { id: 'agua', name: 'Agua de coco', cost: 5, icon: '🥥' }, { id: 'fresa', name: 'Fresa', cost: 5, icon: '🍓' },
    { id: 'cinco', name: 'Choca esos cinco', cost: 10, icon: '🙌' }, { id: 'fuego', name: 'Racha en llamas', cost: 15, icon: '🔥' },
    { id: 'trofeo', name: 'Trofeo', cost: 25, icon: '🏆' },
  ];
  const CHEERS = [
    '¡Vas increíble esta semana!', '¡No sueltes la racha!', '¡Hoy toca moverse, vamos juntos!',
    '¡A hidratarse! 💧', '¡Qué orgullo verte avanzar!', 'Descansar también es entrenar 🌙',
  ];

  /* ================= Lista de compras · categorías ================= */
  const SHOP_CATS = [
    { id: 'frutas', label: 'Frutas y verduras', icon: '🥑', kw: ['aguacate', 'manzana', 'plátano', 'platano', 'fresa', 'mora', 'frutos rojos', 'limón', 'limon', 'naranja', 'tomate', 'jitomate', 'espinaca', 'lechuga', 'pepino', 'cebolla', 'ajo', 'zanahoria', 'brócoli', 'brocoli', 'calabaza', 'chile', 'cilantro', 'perejil', 'papa', 'camote', 'pimiento', 'fruta', 'verdura', 'mango', 'piña', 'uva', 'kiwi', 'champiñ', 'hongo', 'apio', 'arúgula', 'rúcula', 'kale', 'betabel', 'elote', 'nopal'] },
    { id: 'proteinas', label: 'Carnes, pescados y proteínas', icon: '🐟', kw: ['salmón', 'salmon', 'atún', 'atun', 'pollo', 'pavo', 'res', 'carne', 'cerdo', 'pescado', 'camarón', 'camaron', 'tofu', 'tempeh', 'jamón', 'jamon', 'filete', 'pechuga', 'sardina', 'proteína', 'proteina'] },
    { id: 'lacteos', label: 'Lácteos y huevo', icon: '🥚', kw: ['huevo', 'leche', 'yogur', 'yogurt', 'queso', 'mantequilla', 'crema', 'kéfir', 'kefir', 'requesón', 'requeson'] },
    { id: 'granos', label: 'Panadería, granos y cereales', icon: '🍞', kw: ['pan', 'tortilla', 'arroz', 'avena', 'quinoa', 'pasta', 'cereal', 'granola', 'harina', 'galleta', 'amaranto'] },
    { id: 'despensa', label: 'Despensa', icon: '🫙', kw: ['chile guajillo', 'chile ancho', 'chile morita', 'chile seco', 'chile piquín', 'chile piquin', 'chipotle', 'chili crunch', 'comino', 'orégano', 'oregano', 'vainilla', 'cacao', 'chocolate', 'aceite', 'sal', 'pimienta', 'miel', 'nuez', 'nueces', 'almendra', 'cacahuate', 'semilla', 'chía', 'chia', 'linaza', 'frijol', 'lenteja', 'garbanzo', 'lata', 'salsa', 'vinagre', 'especia', 'canela', 'azúcar', 'azucar', 'café', 'cafe', 'té', 'cacao', 'mermelada', 'crema de'] },
    { id: 'congelados', label: 'Congelados', icon: '🧊', kw: ['congelad', 'helado', 'hielo'] },
    { id: 'bebidas', label: 'Bebidas', icon: '🥤', kw: ['agua', 'jugo', 'bebida', 'refresco', 'vino', 'cerveza', 'kombucha', 'electrolito'] },
    { id: 'hogar', label: 'Hogar y cuidado personal', icon: '🧴', kw: ['jabón', 'jabon', 'papel', 'detergente', 'shampoo', 'champú', 'pasta dental', 'cloro', 'servilleta', 'bolsa', 'desodorante'] },
    { id: 'otros', label: 'Otros', icon: '🛒', kw: [] }
  ];
  function shopCategory(name) {
    const n = String(name || '').toLowerCase();
    // primero las frases más largas (p. ej. «crema de cacahuate» → despensa, no lácteos)
    let best = null, len = 0;
    SHOP_CATS.forEach((c) => c.kw.forEach((k) => { if (n.includes(k) && k.length > len) { best = c.id; len = k.length; } }));
    return best || 'otros';
  }

  /* ================= PERFIL DE SALUD · antecedentes clínicos =================
   * Cribado inspirado en PAR-Q+ / ACSM (2015). No diagnostica: decide cuándo pedir
   * autorización médica y qué propuestas NO hacer. Ante la duda, la app omite el
   * número y deriva al profesional (nunca inventa un valor clínico).          */
  const CONDITIONS = {
    cardio:   { label: 'Enfermedad del corazón, o dolor en el pecho al hacer esfuerzo', risk: 'alto' },
    mareo:    { label: 'Mareos, desmayos o pérdida de conciencia en el último año', risk: 'alto' },
    cirugia:  { label: 'Cirugía u hospitalización en los últimos 6 meses', risk: 'alto' },
    hta:      { label: 'Presión arterial alta (hipertensión)', risk: 'medio' },
    diabetes: { label: 'Diabetes (tipo 1 o tipo 2)', risk: 'medio' },
    renal:    { label: 'Enfermedad renal', risk: 'medio' },
    embarazo: { label: 'Embarazo o lactancia', risk: 'medio' },
    tca:      { label: 'Trastorno de la conducta alimentaria (actual o pasado)', risk: 'medio' },
    resp:     { label: 'Asma u otra enfermedad respiratoria', risk: 'bajo' },
    osteo:    { label: 'Osteoporosis u osteopenia', risk: 'bajo' },
    lesion:   { label: 'Lesión o dolor de articulaciones, músculos o espalda', risk: 'bajo' }
  };
  const ALLERGENS = ['gluten', 'huevo', 'lácteos', 'pescado', 'mariscos', 'frutos secos', 'cacahuate', 'soya', 'ajonjolí'];

  function emptyHealth() {
    return { answered: false, conditions: [], allergies: [], meds: '', notes: '', clearance: false, consent: false, legalVersion: null, updatedAt: null };
  }
  function normalizeHealth(raw) {
    const h = raw && typeof raw === 'object' ? raw : {};
    const out = emptyHealth();
    out.answered = Boolean(h.answered);
    out.conditions = Array.isArray(h.conditions) ? [...new Set(h.conditions.filter((c) => CONDITIONS[c]))] : [];
    out.allergies = Array.isArray(h.allergies) ? [...new Set(h.allergies.filter((a) => ALLERGENS.includes(a)))] : [];
    out.meds = String(h.meds || '').slice(0, 300);
    out.notes = String(h.notes || '').slice(0, 300);
    out.clearance = Boolean(h.clearance);
    out.consent = Boolean(h.consent);
    out.updatedAt = typeof h.updatedAt === 'string' ? h.updatedAt.slice(0, 30) : null;
    out.legalVersion = typeof h.legalVersion === 'string' ? h.legalVersion.slice(0, 20) : null;
    return out;
  }

  /** Qué falta para poder usar plan, objetivos y ejercicio. Todo es obligatorio. */
  function healthGaps(profile, records, health) {
    const gaps = [];
    const p = profile || {}, h = health || emptyHealth();
    if (p.sexo == null) gaps.push('sexo');
    if (p.edad == null) gaps.push('edad');
    if (p.estatura == null) gaps.push('estatura');
    if (!latestRecord(records, 'peso')) gaps.push('peso');
    if (!latestRecord(records, 'cintura')) gaps.push('cintura');
    if (p.actividad == null) gaps.push('actividad');
    if (!h.answered) gaps.push('antecedentes');
    if (!h.consent) gaps.push('consentimiento');
    return gaps;
  }

  /** Reglas clínicas derivadas de los antecedentes. */
  function clinicalRules(health) {
    const h = normalizeHealth(health);
    const has = (c) => h.conditions.includes(c);
    const r = { blockCycles: {}, noKcal: null, noProtein: null, needsClearance: false, restrictExercise: false, notes: [], allergies: h.allergies };
    const high = h.conditions.filter((c) => CONDITIONS[c].risk === 'alto');
    const med = h.conditions.filter((c) => CONDITIONS[c].risk === 'medio');
    if (high.length || med.length) r.needsClearance = true;
    if (high.length && !h.clearance) {
      r.restrictExercise = true;
      r.notes.push({ lvl: 'block', src: 'parq', t: 'Por tus antecedentes, antes de entrenar necesitas la autorización de tu médico. Mientras tanto solo verás sesiones suaves de movilidad (Freedom).' });
    } else if (r.needsClearance && !h.clearance) {
      r.notes.push({ lvl: 'warn', src: 'acsm', t: 'Te recomendamos consultar a tu médico antes de aumentar la intensidad del ejercicio.' });
    }
    if (has('embarazo')) {
      r.blockCycles.definicion = 'No proponemos déficit calórico durante el embarazo o la lactancia.';
      r.blockCycles.volumen = 'Durante el embarazo o la lactancia, las necesidades energéticas las define tu profesional de salud.';
      r.noKcal = 'Embarazo o lactancia: la meta de energía la define tu médico o nutriólogo/a.';
      r.notes.push({ lvl: 'warn', src: 'acog', t: 'Embarazo/lactancia: evita ejercicios boca arriba prolongados a partir del 2.º trimestre y los de riesgo de caída o impacto en el abdomen.' });
    }
    if (has('tca')) {
      r.blockCycles.definicion = 'Con antecedentes de trastorno de la conducta alimentaria no proponemos déficit calórico.';
      r.noKcal = 'Por tus antecedentes no mostramos metas de calorías. Te sugerimos acompañamiento profesional.';
      r.notes.push({ lvl: 'warn', src: 'nice-tca', t: 'No te proponemos metas de calorías, para cuidar tu relación con la comida.' });
    }
    if (has('renal')) {
      r.noProtein = 'Con enfermedad renal la ingesta de proteína la debe fijar tu nefrólogo/a o nutriólogo/a.';
      r.notes.push({ lvl: 'warn', src: 'kdigo', t: 'Enfermedad renal: no proponemos meta de proteína.' });
    }
    if (has('diabetes')) r.notes.push({ lvl: 'info', src: 'ada', t: 'Diabetes: sigue las indicaciones de tu equipo médico sobre la glucosa antes y después de entrenar y ten a mano una fuente de azúcar rápida.' });
    if (has('hta')) r.notes.push({ lvl: 'info', src: 'acsm-hta', t: 'Hipertensión: respira durante el esfuerzo (no aguantes la respiración) y evita cargas máximas.' });
    if (has('osteo')) r.notes.push({ lvl: 'info', src: 'acsm', t: 'Osteoporosis: prioriza ejercicios controlados y evita saltos e impactos bruscos.' });
    if (has('resp')) r.notes.push({ lvl: 'info', src: 'acsm', t: 'Asma: ten tu inhalador a mano y calienta de forma progresiva.' });
    if (has('lesion')) r.notes.push({ lvl: 'info', src: 'acsm', t: 'Lesión o dolor: detén el ejercicio si el dolor aumenta y adapta el rango de movimiento.' });
    if (h.allergies.length) r.notes.push({ lvl: 'info', src: 'alerg', t: `Alergias registradas: ${h.allergies.join(', ')}. Las retiramos del plan semanal y las marcamos en las recetas.` });
    return r;
  }

  /** IMC (OMS) e índice cintura/estatura. */
  function bodyIndexes(profile, records) {
    const w = latestRecord(records, 'peso'), c = latestRecord(records, 'cintura');
    const est = profile && profile.estatura;
    const out = { imc: null, imcCat: null, ice: null, iceCat: null };
    if (w && est) {
      const imc = Math.round((w.v / Math.pow(est / 100, 2)) * 10) / 10; // se clasifica el valor que se muestra
      out.imc = imc;
      out.imcCat = imc < 18.5 ? 'Bajo peso' : imc < 25 ? 'Peso normal' : imc < 30 ? 'Sobrepeso' : imc < 35 ? 'Obesidad grado I' : imc < 40 ? 'Obesidad grado II' : 'Obesidad grado III';
    }
    if (c && est) {
      const ice = Math.round((c.v / est) * 100) / 100;
      out.ice = ice;
      out.iceCat = ice < 0.5 ? 'Sin riesgo aumentado' : ice < 0.6 ? 'Riesgo aumentado' : 'Riesgo alto';
    }
    return out;
  }

  /** Bibliografía: publicaciones revisadas por pares y guías de organismos oficiales. */
  const BIBLIO = [
    { id: 'mifflin', area: 'Energía', use: 'Gasto energético en reposo (base de la meta de calorías).',
      ref: 'Mifflin MD, St Jeor ST, Hill LA, Scott BJ, Daugherty SA, Koh YO. A new predictive equation for resting energy expenditure in healthy individuals. Am J Clin Nutr. 1990;51(2):241-247.', url: 'https://doi.org/10.1093/ajcn/51.2.241' },
    { id: 'hall', area: 'Energía', use: 'Ritmo de cambio de peso esperado (por qué no usamos cambios bruscos).',
      ref: 'Hall KD, Sacks G, Chandramohan D, et al. Quantification of the effect of energy imbalance on bodyweight. Lancet. 2011;378(9793):826-837.', url: 'https://doi.org/10.1016/S0140-6736(11)60812-X' },
    { id: 'issn', area: 'Nutrición', use: 'Rangos de proteína por kg de peso para personas activas.',
      ref: 'Jäger R, Kerksick CM, Campbell BI, et al. International Society of Sports Nutrition Position Stand: protein and exercise. J Int Soc Sports Nutr. 2017;14:20.', url: 'https://doi.org/10.1186/s12970-017-0177-8' },
    { id: 'who', area: 'Actividad física', use: 'Minutos semanales de actividad y días de fuerza.',
      ref: 'Bull FC, Al-Ansari SS, Biddle S, et al. World Health Organization 2020 guidelines on physical activity and sedentary behaviour. Br J Sports Med. 2020;54(24):1451-1462.', url: 'https://doi.org/10.1136/bjsports-2020-102955' },
    { id: 'imc', area: 'Medidas', use: 'Clasificación del IMC.',
      ref: 'World Health Organization. Obesity: preventing and managing the global epidemic. Report of a WHO consultation. WHO Technical Report Series 894. Ginebra: OMS; 2000.', url: 'https://iris.who.int/handle/10665/42330' },
    { id: 'ice', area: 'Medidas', use: 'Índice cintura/estatura (≥ 0,5 indica riesgo aumentado).',
      ref: 'Ashwell M, Gunn P, Gibson S. Waist-to-height ratio is a better screening tool than waist circumference and BMI for adult cardiometabolic risk factors: systematic review and meta-analysis. Obes Rev. 2012;13(3):275-286.', url: 'https://doi.org/10.1111/j.1467-789X.2011.00952.x' },
    { id: 'parq', area: 'Seguridad', use: 'Cuestionario de aptitud para la actividad física (antecedentes clínicos).',
      ref: 'Warburton DER, Jamnik VK, Bredin SSD, Gledhill N. The Physical Activity Readiness Questionnaire for Everyone (PAR-Q+) and electronic Physical Activity Readiness Medical Examination (ePARmed-X+). Health Fit J Can. 2011;4(2):3-23.', url: 'https://eparmedx.com' },
    { id: 'acsm', area: 'Seguridad', use: 'Cuándo pedir autorización médica antes de hacer ejercicio.',
      ref: 'Riebe D, Franklin BA, Thompson PD, et al. Updating ACSM’s recommendations for exercise preparticipation health screening. Med Sci Sports Exerc. 2015;47(11):2473-2479.', url: 'https://doi.org/10.1249/MSS.0000000000000664' },
    { id: 'acsm-hta', area: 'Condiciones', use: 'Ejercicio con hipertensión.',
      ref: 'Pescatello LS, Franklin BA, Fagard R, et al. American College of Sports Medicine position stand. Exercise and hypertension. Med Sci Sports Exerc. 2004;36(3):533-553.', url: 'https://doi.org/10.1249/01.MSS.0000115224.88514.3A' },
    { id: 'ada', area: 'Condiciones', use: 'Ejercicio con diabetes.',
      ref: 'Colberg SR, Sigal RJ, Yardley JE, et al. Physical activity/exercise and diabetes: a position statement of the American Diabetes Association. Diabetes Care. 2016;39(11):2065-2079.', url: 'https://doi.org/10.2337/dc16-1728' },
    { id: 'acog', area: 'Condiciones', use: 'Ejercicio en el embarazo y el posparto.',
      ref: 'American College of Obstetricians and Gynecologists. Physical activity and exercise during pregnancy and the postpartum period. ACOG Committee Opinion No. 804. Obstet Gynecol. 2020;135(4):e178-e188.', url: 'https://doi.org/10.1097/AOG.0000000000003772' },
    { id: 'kdigo', area: 'Condiciones', use: 'Enfermedad renal crónica (por qué no proponemos proteína).',
      ref: 'Kidney Disease: Improving Global Outcomes (KDIGO) CKD Work Group. KDIGO 2024 Clinical Practice Guideline for the Evaluation and Management of Chronic Kidney Disease. Kidney Int. 2024;105(4S):S117-S314.', url: 'https://doi.org/10.1016/j.kint.2023.10.018' },
    { id: 'nice-tca', area: 'Condiciones', use: 'Trastornos de la conducta alimentaria (por qué ocultamos calorías).',
      ref: 'National Institute for Health and Care Excellence (NICE). Eating disorders: recognition and treatment. NICE guideline NG69. Londres: NICE; 2017.', url: 'https://www.nice.org.uk/guidance/ng69' },
    { id: 'alerg', area: 'Nutrición', use: 'Lista de alérgenos alimentarios de declaración obligatoria.',
      ref: 'Reglamento (UE) n.º 1169/2011 del Parlamento Europeo y del Consejo, sobre la información alimentaria facilitada al consumidor. Anexo II.', url: 'https://eur-lex.europa.eu/eli/reg/2011/1169/oj' }
  ];

  /** Qué datos faltan para calcular una propuesta de ese ciclo. */
  function missingData(cycleId, profile, records, log, today) {
    const c = CYCLES[cycleId];
    const miss = [];
    if (c.metric === 'minSemana') {
      if (profile.actividad == null) miss.push({ key: 'actividad', why: 'Para saber desde dónde empezamos a subir minutos.' });
      return miss;
    }
    if (profile.edad == null) miss.push({ key: 'edad', why: 'La ecuación de gasto energético depende de la edad.' });
    if (profile.estatura == null) miss.push({ key: 'estatura', why: 'Necesaria para estimar tu gasto energético.' });
    if (!latestRecord(records, 'peso')) miss.push({ key: 'peso', why: 'Base para energía, proteína y la gráfica del objetivo.' });
    if (profile.actividad == null) miss.push({ key: 'actividad', why: 'Multiplica tu gasto en reposo según tu actividad.' });
    return miss;
  }

  function confidenceFor(cycleId, profile, records, today) {
    const c = CYCLES[cycleId];
    const reasons = [];
    let level = 3;
    if (c.metric !== 'minSemana') {
      const r = latestRecord(records, 'peso');
      if (!r) { level = 1; reasons.push('Falta tu peso.'); }
      else {
        const age = daysBetween(r.date, dateKey(today || new Date()));
        if (age > 60) { level = Math.min(level, 1); reasons.push(`Tu último peso es de hace ${age} días.`); }
        else if (age > 14) { level = Math.min(level, 2); reasons.push(`Tu último peso es de hace ${age} días.`); }
      }
      if (profile.sexo === 'ninguno' || profile.sexo == null) { level = Math.min(level, 2); reasons.push('Usamos el promedio de las ecuaciones (sexo no indicado).'); }
    }
    return { level: ['', 'baja', 'media', 'alta'][level], reasons };
  }

  function bmr(profile, weight) {
    const base = 10 * weight + 6.25 * profile.estatura - 5 * profile.edad;
    const adj = profile.sexo === 'hombre' ? 5 : profile.sexo === 'mujer' ? -161 : -78;
    return base + adj;
  }

  /** Propuesta diaria orientativa. Devuelve números + justificación completa. */
  function computeProposal(cycleId, profile, records, log, today, health) {
    const c = CYCLES[cycleId];
    const clin = clinicalRules(health);
    const now = today instanceof Date ? today : new Date(today || Date.now());
    const missing = missingData(cycleId, profile, records, log, now);
    const conf = confidenceFor(cycleId, profile, records, now);
    const used = [];
    const assumptions = [];
    const rules = [];
    const metas = {};
    const ranges = {};

    // Actividad semanal (OMS 2020) + rampa para reacondicionamiento
    const recent = weeklyMinutes(log, now, 1)[0].v;
    if (c.metric === 'minSemana') {
      const start = Math.max(recent, profile.actividad === 'sedentario' ? 30 : profile.actividad === 'ligero' ? 60 : 90);
      metas.minSemana = round5(Math.min(c.minWeek.def, start + c.rampPerWeek));
      ranges.minSemana = [round5(start), round5(Math.min(c.minWeek.max, start + c.rampPerWeek * 2))];
      used.push({ k: 'Minutos activos últimos 7 días', v: `${recent} min`, src: 'Registros · sesiones' });
      rules.push({ id: 'ACT-REA', v: '1.0', src: SOURCES.who + ' Rampa: ' + SOURCES.fff });
      metas.metaFinal = c.minWeek.def;
    } else {
      metas.minSemana = c.minWeek.def;
      ranges.minSemana = [c.minWeek.min, c.minWeek.max];
      rules.push({ id: 'ACT-' + c.id.slice(0, 3).toUpperCase(), v: '1.0', src: SOURCES.who });
    }
    metas.fuerzaSemana = c.strength.def;
    ranges.fuerzaSemana = [c.strength.min, c.strength.max];
    metas.minDia = round5(metas.minSemana / 7);

    const w = latestRecord(records, 'peso');
    const canEnergy = w && profile.edad != null && profile.estatura != null && profile.actividad != null;
    if (w) used.push({ k: 'Peso', v: `${w.v} kg`, src: `${w.src} · ${w.date}` });
    if (profile.estatura != null) used.push({ k: 'Estatura', v: `${profile.estatura} cm`, src: 'Perfil' });
    if (profile.edad != null) used.push({ k: 'Edad', v: `${profile.edad} años`, src: 'Perfil' });
    if (profile.actividad) used.push({ k: 'Actividad', v: ACTIVITY[profile.actividad].label, src: 'Elegido por ti' });

    if (clin.noKcal) {
      assumptions.push(clin.noKcal);
    } else if (canEnergy && !profile.sinCalorias) {
      const tdee = bmr(profile, w.v) * ACTIVITY[profile.actividad].f;
      const floor = KCAL_FLOOR[profile.sexo || 'ninguno'];
      const k = (pct) => Math.max(floor, Math.round((tdee * (1 + pct / 100)) / 10) * 10);
      metas.tdee = Math.round(tdee / 10) * 10;
      metas.kcal = k(c.kcalPct.def);
      ranges.kcal = [k(c.kcalPct.min), k(c.kcalPct.max)];
      metas.kcalFloor = floor;
      rules.push({ id: 'EN-MSJ', v: '1.0', src: SOURCES.mifflin });
      rules.push({ id: 'EN-' + c.id.slice(0, 3).toUpperCase(), v: '0.1', src: SOURCES.fff + ` Ajuste ${c.kcalPct.def}% (rango ${c.kcalPct.min}…${c.kcalPct.max}%).` });
      if (profile.sexo == null || profile.sexo === 'ninguno') assumptions.push('Sexo no indicado: usamos el promedio de ambas ecuaciones.');
    } else if (profile.sinCalorias) {
      assumptions.push('Modo sin calorías: no proponemos kcal.');
    } else {
      assumptions.push('Sin datos suficientes para estimar energía: no proponemos kcal.');
    }
    if (w && clin.noProtein) {
      assumptions.push(clin.noProtein);
    } else if (w) {
      metas.proteina = Math.round(w.v * c.protein.def);
      ranges.proteina = [Math.round(w.v * c.protein.min), Math.round(w.v * c.protein.max)];
      rules.push({ id: 'PROT-' + c.id.slice(0, 3).toUpperCase(), v: '1.0', src: SOURCES.issn + ` ${c.protein.min}–${c.protein.max} g/kg.` });
    }
    metas.agua = 8;
    assumptions.push('Agua: recordatorio de 8 vasos (2 L), no es una meta clínica.');

    return {
      cycle: cycleId, rulesVersion: RULES_VERSION, rulesStatus: RULES_STATUS,
      metas, ranges, used, assumptions, rules, clinical: clin.notes, confidence: conf, missing, createdAt: now.toISOString()
    };
  }

  /** Clasifica un valor ajustado: ok · agresivo · extremo · imposible. */
  function classifyAdjust(param, value, proposal, profile) {
    const v = Number(value);
    const c = CYCLES[proposal.cycle];
    const plausible = { kcal: [500, 6000], proteina: [20, 400], minSemana: [0, 2000], fuerzaSemana: [0, 7] }[param];
    if (!Number.isFinite(v) || v < plausible[0] || v > plausible[1]) {
      return { level: 'imposible', msg: 'Parece un error de captura. Revisa el valor.' };
    }
    const r = proposal.ranges[param];
    if (!r) return { level: 'ok' };
    if (param === 'kcal' && v < proposal.metas.kcalFloor) {
      return { level: 'extremo', msg: `Por debajo del mínimo orientativo de ${proposal.metas.kcalFloor} kcal. Puede comprometer tu energía y tu salud.` };
    }
    if (param === 'kcal' && proposal.metas.tdee && c.maxRatePct) {
      const w = proposal.used.find((u) => u.k === 'Peso');
      const kg = w ? parseFloat(w.v) : null;
      const rate = kg ? (Math.abs(proposal.metas.tdee - v) * 7) / KCAL_PER_KG / kg * 100 : 0;
      if (rate > c.maxRatePct * 1.5) return { level: 'extremo', msg: `Cambio estimado de ${rate.toFixed(1)} % de tu peso por semana: demasiado rápido para este ciclo.` };
    }
    const span = r[1] - r[0];
    const tol = Math.max(span * 0.5, param === 'fuerzaSemana' ? 1 : param === 'minSemana' ? 60 : 1);
    if (v < r[0] - tol || v > r[1] + tol) return { level: 'extremo', msg: 'Muy lejos del rango orientativo de este ciclo.' };
    if (v < r[0] || v > r[1]) return { level: 'agresivo', msg: 'Fuera del rango sugerido. Puede ser difícil de sostener.' };
    const edge = span * 0.2;
    const demanding = (param === 'kcal' && c.dir === 'bajar') ? v < r[0] + edge : (param === 'kcal') ? v > r[1] - edge : v > r[1] - edge;
    if (span > 0 && demanding) return { level: 'agresivo', msg: 'En la parte más exigente del rango.' };
    return { level: 'ok' };
  }

  /** Alternativas conservadoras ante un valor extremo. */
  function conservativeAlternatives(param, proposal) {
    const r = proposal.ranges[param];
    if (!r) return [];
    const c = CYCLES[proposal.cycle];
    const sug = proposal.metas[param];
    const limit = (param === 'kcal' && c.dir === 'bajar') ? r[0] : r[1];
    const alts = [
      { label: 'Límite del rango', value: limit },
      { label: 'Valor sugerido', value: sug }
    ];
    if (param === 'kcal') alts.push({ label: 'Sugerido + alargar plazo 4 semanas', value: sug, extendWeeks: 4 });
    else alts.push({ label: 'Mitad del camino', value: Math.round((sug + limit) / 2) });
    return alts;
  }

  /** Panel de impacto: 5 dimensiones fijas, antes de confirmar. */
  function impactOf(changes, proposal) {
    const m = proposal.metas;
    const c = CYCLES[proposal.cycle];
    const kcal = changes.kcal != null ? Number(changes.kcal) : m.kcal;
    const prot = changes.proteina != null ? Number(changes.proteina) : m.proteina;
    const minW = changes.minSemana != null ? Number(changes.minSemana) : m.minSemana;
    const str = changes.fuerzaSemana != null ? Number(changes.fuerzaSemana) : m.fuerzaSemana;
    const w = proposal.used.find((u) => u.k === 'Peso');
    const kg = w ? parseFloat(w.v) : null;
    const rows = [];
    const dk = m.kcal != null ? kcal - m.kcal : 0;
    rows.push({ k: 'Qué cambia en el plan', v: m.kcal == null ? 'Tu menú se organiza por raciones, sin objetivo de kcal.' : dk === 0 ? `Tu menú semanal se arma con ~${kcal} kcal/día.` : `Tu menú tendrá ~${Math.abs(dk)} kcal ${dk < 0 ? 'menos' : 'más'} al día que lo sugerido (${kcal} kcal): ${dk < 0 ? 'porciones algo menores o un snack menos' : 'porciones algo mayores o un snack extra'}.` });
    rows.push({ k: 'Carga / entrenamiento', v: `${minW} min/semana (~${round5(minW / 7)} min/día) y ${str} sesiones de fuerza.${minW < 150 ? ' Por debajo de las 150 min/sem de referencia OMS.' : minW > 300 ? ' Por encima de 300 min/sem: planifica descanso.' : ''}` });
    rows.push({ k: 'Nutrición', v: prot != null ? `Proteína ${prot} g/día${kg ? ` (${(prot / kg).toFixed(1)} g/kg)` : ''} para ${c.dir === 'bajar' ? 'proteger tu masa muscular' : c.dir === 'subir' && c.metric === 'peso' ? 'apoyar la ganancia muscular' : 'sostener tu recuperación'}.` : 'Registra tu peso para estimar proteína.' });
    let sust = 'Ritmo pensado para sostenerse.';
    if (m.tdee && kg && kcal != null) {
      const rate = ((kcal - m.tdee) * 7) / KCAL_PER_KG;
      sust = `Ritmo estimado: ${rate > 0 ? '+' : ''}${rate.toFixed(2)} kg/sem (aprox.).` + (Math.abs(rate) / kg * 100 > c.maxRatePct ? ' Más rápido de lo recomendable para este ciclo: suele costar sostenerlo.' : '');
    }
    rows.push({ k: 'Sostenibilidad', v: sust });
    let risk = 'Escucha tu cuerpo: descanso, sueño y agua cuentan.';
    if (m.kcal != null && kcal < m.kcal) risk = 'Más hambre y cansancio. Si notas mareos o te cuesta concentrarte, vuelve al valor anterior y consulta a un profesional.';
    else if (minW > (proposal.ranges.minSemana || [0, 300])[1]) risk = 'Más carga = más riesgo de sobrecarga. Sube poco a poco y prioriza técnica.';
    rows.push({ k: 'Riesgos posibles', v: risk });
    return rows;
  }

  /** Días de entrenamiento que asigna el agente (0 = lunes) según el objetivo activo. */
  function trainingDays(metas) {
    const m = metas || {};
    const n = clamp(Math.round(((m.minSemana || 120) + (m.fuerzaSemana || 0) * 20) / 45), 2, 6);
    return { 2: [1, 4], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5] }[n];
  }

  function newObjective(proposal, changes, opts) {
    const c = CYCLES[proposal.cycle];
    const now = new Date(proposal.createdAt);
    const weeks = (opts && opts.weeks) || Math.round((c.weeks[0] + c.weeks[1]) / 2 / 2) * 2;
    const end = new Date(now); end.setDate(end.getDate() + weeks * 7);
    const metas = Object.assign({}, proposal.metas, changes || {});
    metas.minDia = round5((metas.minSemana || 0) / 7);
    return {
      id: 'obj-' + now.getTime().toString(36),
      cycle: c.id, title: (opts && opts.title) || c.name, status: 'activo',
      start: dateKey(now), end: dateKey(end), weeks, metric: c.metric,
      baseline: (opts && opts.baseline) || null, target: (opts && opts.target) || null,
      metas, proposal, adjusted: Boolean(changes && Object.keys(changes).length),
      history: [{ at: now.toISOString(), who: 'usuario', what: 'Confirmó la propuesta' + (changes && Object.keys(changes).length ? ' con ajustes' : '') }]
    };
  }

  return {
    APP_VERSION,
    STORAGE_KEY,
    GOALS,
    THEMES,
    dateKey,
    defaultState,
    normalizeState,
    normalizeDay,
    progMins,
    buildSteps,
    sessionMinutes,
    streak,
    lastDays,
    mealTotals,
    macroTargets,
    toggleWater,
    validateMeal,
    withMeal,
    withoutMeal,
    RULES_VERSION, RULES_STATUS, SOURCES, ACTIVITY, PARAMS, CYCLES, KCAL_FLOOR,
    normalizeRecords, normalizeProfile, normalizeObjectives, latestRecord, weeklyMinutes,
    hasHistory, missingData, confidenceFor, computeProposal, classifyAdjust,
    conservativeAlternatives, impactOf, newObjective, trainingDays,
    cleanPhone, normalizeEmergency, sosMessage, toDisplayW, toDisplayL, fromDisplayW, fromDisplayL, unitW, unitL, encryptBackup, decryptBackup, POINTS, weekStart, weeklyPoints, dayPoints, lifetimePoints, AVATAR_SLOTS, AVATAR_ITEMS, avatarItem, defaultAvatar, normalizeAvatar, ownsItem, wallet, buyItem, grantItem, publicAvatar, GIFTS, CHEERS, normalizeGroupCode, formatGroupCode, normalizeGroups, SHOP_CATS, shopCategory, CONDITIONS, ALLERGENS, BIBLIO, emptyHealth, normalizeHealth, healthGaps, clinicalRules, bodyIndexes
  };
});