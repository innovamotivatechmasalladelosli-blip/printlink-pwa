const ALLOWED_MODES = new Set(['visual', 'script']);
const ALLOWED_TRANSFORMS = new Set(['text', 'trim', 'uppercase', 'lowercase', 'number', 'date', 'json']);
const TARGET_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const MAX_SCRIPT_LENGTH = 12_000;
const MAX_EVENT_LENGTH = 500_000;
const SCRIPT_TIMEOUT_MS = 1_500;
const BLOCKED_PATH_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export const DEFAULT_SAMPLE_JSON = JSON.stringify({
  event: {
    type: 'Pedido nuevo',
    order_number: '1048',
    customer_name: 'Ana García',
    items_summary: '2 × Café\n1 × Pan artesanal',
    qr: 'https://ejemplo.com/pedidos/1048'
  },
  created_at: '2026-12-14T10:30:00-06:00'
}, null, 2);

export const EXAMPLE_EVENT = JSON.parse(DEFAULT_SAMPLE_JSON);

export const DEFAULT_SCRIPT = `return {
  titulo: helpers.get(event, 'event.type', 'Pedido recibido'),
  numero: helpers.get(event, 'event.order_number', event.id ?? ''),
  fecha: helpers.get(event, 'created_at', new Date().toLocaleString('es-MX')),
  detalle: helpers.get(event, 'event.items_summary', ''),
  qr: helpers.get(event, 'event.qr', '')
};`;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function tokenizePath(path) {
  const value = String(path ?? '').trim();
  if (!value || value.length > 240) return null;
  const tokens = [];
  let index = 0;

  while (index < value.length) {
    if (value[index] === '.') return null;
    let token = '';
    if (value[index] === '[') {
      index += 1;
      const quote = value[index] === '"' || value[index] === "'" ? value[index++] : '';
      if (quote) {
        while (index < value.length && value[index] !== quote) {
          if (value[index] === '\\' && index + 1 < value.length) index += 1;
          token += value[index++];
        }
        if (value[index] !== quote) return null;
        index += 1;
      } else {
        while (index < value.length && /\d/.test(value[index])) token += value[index++];
        if (!token) return null;
      }
      if (value[index] !== ']') return null;
      index += 1;
    } else {
      while (index < value.length && value[index] !== '.' && value[index] !== '[' && value[index] !== ']') token += value[index++];
      if (!token || token.trim() !== token) return null;
    }

    if (!token || BLOCKED_PATH_KEYS.has(token)) return null;
    tokens.push(token);
    if (index < value.length && value[index] !== '.' && value[index] !== '[') return null;
    if (value[index] === '.') {
      index += 1;
      if (index >= value.length || value[index] === '.' || value[index] === '[') return null;
    }
  }
  return tokens.length ? tokens : null;
}

export function getPathValue(value, path) {
  const tokens = tokenizePath(path);
  if (!tokens) return undefined;
  let current = value;
  for (const token of tokens) {
    if (current == null || (typeof current !== 'object' && typeof current !== 'string')) return undefined;
    if (!Object.prototype.hasOwnProperty.call(Object(current), token)) return undefined;
    current = current[token];
  }
  return current;
}

export function normalizeMapping(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const mode = ALLOWED_MODES.has(source.mode) ? source.mode : 'visual';
  if (Array.isArray(source.fields) && source.fields.length > 40) throw new Error('El mapeo permite hasta 40 campos.');
  const rawFields = Array.isArray(source.fields) ? source.fields.slice(0, 40) : [];
  const fields = [];
  const targets = new Set();

  for (const raw of rawFields) {
    const field = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const target = String(field.target ?? '').trim();
    const path = String(field.path ?? '').trim();
    const fallback = String(field.fallback ?? '').slice(0, 1_000);
    const transform = ALLOWED_TRANSFORMS.has(field.transform) ? field.transform : 'text';
    if (!target && !path) continue;
    if (!TARGET_PATTERN.test(target) || BLOCKED_PATH_KEYS.has(target)) throw new Error('Cada campo necesita un nombre de salida válido (letras, números, guion o guion bajo; empieza con una letra).');
    if (!tokenizePath(path)) throw new Error(`La ruta JSON de “${target}” no es válida.`);
    if (targets.has(target)) throw new Error(`El campo de salida “${target}” está repetido.`);
    targets.add(target);
    fields.push({ target, path, transform, fallback });
  }

  const script = String(source.script ?? '');
  if (script.length > MAX_SCRIPT_LENGTH) throw new Error('El script supera el límite de 12,000 caracteres.');
  if (mode === 'script' && !script.trim()) throw new Error('Escribe un script que devuelva un objeto con los campos del ticket.');
  return { mode, fields, script };
}

function transformValue(value, transform) {
  if (value == null) return '';
  if (transform === 'json') {
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }
  if (transform === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? number : '';
  }
  if (transform === 'date') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('es-MX');
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (transform === 'trim') return text.trim();
  if (transform === 'uppercase') return text.toLocaleUpperCase('es-MX');
  if (transform === 'lowercase') return text.toLocaleLowerCase('es-MX');
  return text;
}

export function applyVisualMapping(payload, inputMapping = {}) {
  const mapping = normalizeMapping({ ...inputMapping, mode: 'visual' });
  const output = isPlainObject(payload) ? { ...payload } : { value: payload };
  for (const field of mapping.fields) {
    let value = getPathValue(payload, field.path);
    if (value == null || value === '') value = field.fallback;
    output[field.target] = transformValue(value, field.transform);
  }
  return output;
}

const WORKER_SOURCE = `
const blocked = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','Worker','SharedWorker','BroadcastChannel','MessageChannel','WebTransport','RTCPeerConnection','RTCDataChannel','indexedDB','caches','openDatabase'];
for (const name of blocked) {
  let target = self;
  while (target) {
    try {
      if (Object.prototype.hasOwnProperty.call(target, name)) Object.defineProperty(target, name, { value: undefined, writable: false, configurable: false });
    } catch {}
    target = Object.getPrototypeOf(target);
  }
  try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch {}
}
function readPath(value, path) {
  const input = String(path ?? '').trim();
  if (!input || input.length > 240) return undefined;
  const parts = [];
  let index = 0;
  while (index < input.length) {
    let key;
    if (input[index] === '[') {
      const end = input.indexOf(']', index + 1);
      if (end < 0) return undefined;
      key = input.slice(index + 1, end);
      if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) key = key.slice(1, -1);
      index = end + 1;
    } else {
      let end = index;
      while (end < input.length && input[end] !== '.' && input[end] !== '[' && input[end] !== ']') end += 1;
      key = input.slice(index, end);
      index = end;
    }
    if (!key || key === '__proto__' || key === 'prototype' || key === 'constructor') return undefined;
    parts.push(key);
    if (index < input.length && input[index] === '.') {
      index += 1;
      if (index >= input.length || input[index] === '.' || input[index] === '[') return undefined;
    } else if (index < input.length && input[index] !== '[') return undefined;
  }
  let current = value;
  for (const key of parts) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor' || current == null || !Object.prototype.hasOwnProperty.call(Object(current), key)) return undefined;
    current = current[key];
  }
  return current;
}
self.addEventListener('message', async event => {
  const { token, script, payload } = event.data || {};
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const transform = new AsyncFunction('event', 'helpers', '\"use strict\";\\n' + script);
    const helpers = Object.freeze({
      get: (object, path, fallback = '') => { const value = readPath(object, path); return value == null ? fallback : value; },
      text: value => value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value),
      number: (value, fallback = null) => { const number = Number(value); return Number.isFinite(number) ? number : fallback; },
      currency: (value, currency = 'MXN', locale = 'es-MX') => {
        const amount = Number(value);
        return Number.isFinite(amount) ? new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount) : '';
      },
      date: (value, locale = 'es-MX', options = {}) => {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? String(value ?? '') : new Intl.DateTimeFormat(locale, options).format(date);
      },
      sum: (items, path = '') => Array.isArray(items) ? items.reduce((total, item) => {
        const value = path ? readPath(item, path) : item;
        const number = Number(value);
        return total + (Number.isFinite(number) ? number : 0);
      }, 0) : 0,
      round: (value, decimals = 2) => {
        const number = Number(value);
        const places = Math.max(0, Math.min(8, Math.trunc(Number(decimals) || 0)));
        return Number.isFinite(number) ? Number(number.toFixed(places)) : null;
      },
      join: (items, separator = ', ', path = '') => Array.isArray(items)
        ? items.map(item => path ? readPath(item, path) : item).filter(value => value != null && value !== '').map(value => typeof value === 'object' ? JSON.stringify(value) : String(value)).join(String(separator))
        : ''
    });
    const result = await transform(payload, helpers);
    self.postMessage({ type: 'result', token, ok: true, result });
  } catch (error) {
    self.postMessage({ type: 'result', token, ok: false, error: String(error?.message || error).slice(0, 500) });
  }
});
`;

function validateScriptResult(result) {
  if (!isPlainObject(result)) throw new Error('El script debe devolver un objeto, por ejemplo: { titulo: "Pedido" }.');
  let json;
  try { json = JSON.stringify(result); } catch { throw new Error('La salida del script no se puede convertir a JSON.'); }
  if (!json || json.length > 200_000) throw new Error('La salida del script supera el tamaño permitido.');
  const safe = JSON.parse(json);
  const clean = (value, depth = 0) => {
    if (depth > 16 || value == null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.slice(0, 2_000).map(item => clean(item, depth + 1));
    const resultObject = {};
    for (const [key, item] of Object.entries(value).slice(0, 200)) {
      if (BLOCKED_PATH_KEYS.has(key)) continue;
      resultObject[key] = clean(item, depth + 1);
    }
    return resultObject;
  };
  return clean(safe);
}

function runScript(payload, script) {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || !URL.createObjectURL) {
    return Promise.reject(new Error('Este navegador no permite ejecutar scripts aislados.'));
  }
  if (/\bimport\b/.test(script)) return Promise.reject(new Error('Los scripts no admiten importaciones de módulos.'));
  let serialized;
  try { serialized = JSON.stringify(payload); } catch { return Promise.reject(new Error('El evento recibido no se puede enviar al entorno de prueba.')); }
  if (!serialized || serialized.length > MAX_EVENT_LENGTH) return Promise.reject(new Error('El evento supera el tamaño permitido para el mapeo.'));

  const token = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const objectUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  let worker;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker?.terminate();
      URL.revokeObjectURL(objectUrl);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('El script tardó demasiado (límite de 1.5 s).')), SCRIPT_TIMEOUT_MS);
    try {
      worker = new Worker(objectUrl);
      worker.onmessage = event => {
        const message = event.data;
        if (message?.type !== 'result' || message.token !== token) return;
        if (!message.ok) finish(new Error(message.error || 'Error al ejecutar el script.'));
        else {
          try { finish(null, validateScriptResult(message.result)); }
          catch (error) { finish(error); }
        }
      };
      worker.onerror = event => {
        event.preventDefault?.();
        finish(new Error(event.message || 'No se pudo ejecutar el script.'));
      };
      worker.postMessage({ token, script, payload: JSON.parse(serialized) });
    } catch (error) {
      finish(new Error(`No se pudo iniciar el entorno aislado: ${error.message}`));
    }
  });
}

export async function applyMapping(payload, inputMapping = {}) {
  const mapping = normalizeMapping(inputMapping);
  if (mapping.mode === 'script') return runScript(payload, mapping.script);
  return applyVisualMapping(payload, mapping);
}

export function listSamplePaths(value, prefix = '', paths = [], depth = 0) {
  if (depth > 6 || paths.length >= 120 || value == null) return paths;
  if (Array.isArray(value)) {
    value.slice(0, 20).forEach((item, index) => listSamplePaths(item, prefix ? `${prefix}[${index}]` : `[${index}]`, paths, depth + 1));
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (BLOCKED_PATH_KEYS.has(key)) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (item && typeof item === 'object') listSamplePaths(item, path, paths, depth + 1);
      else paths.push(path);
      if (paths.length >= 120) break;
    }
  }
  return paths;
}
