import { normalizeMapping } from './data-mapper.js';
import { normalizeAllowedOrigins } from './web-bridge.js';

const STORAGE_KEY = 'printlink.projects.v1';
const ALLOWED_TRIGGERS = new Set(['rest', 'sse', 'websocket', 'manual']);
const SENSITIVE_QUERY = /(token|secret|password|authorization|api[_-]?key|access[_-]?key|^key$|^auth$)/i;

function sanitizedSourceUrl(value) {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) if (SENSITIVE_QUERY.test(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.toString();
  } catch { return String(value || ''); }
}

function restoreLocalUrlSecrets(candidate, original) {
  try {
    const next = new URL(candidate);
    const saved = new URL(original);
    if (next.origin !== saved.origin) return candidate;
    if (!next.username && saved.username) next.username = saved.username;
    if (!next.password && saved.password) next.password = saved.password;
    for (const [key, value] of saved.searchParams) {
      if (SENSITIVE_QUERY.test(key) && !next.searchParams.has(key)) next.searchParams.append(key, value);
    }
    return next.toString();
  } catch { return candidate; }
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeTimestamp(value, fallback) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return fallback;
  return new Date(value).toISOString();
}

function normalizePrinters(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 20).map((item, index) => {
    const printer = item && typeof item === 'object' ? item : {};
    const type = ['bluetooth', 'usb', 'serial'].includes(printer.type) ? printer.type : 'bluetooth';
    const profile = printer.profile && typeof printer.profile === 'object' ? printer.profile : {};
    const chunkSize = [20, 64, 128, 182, 244].includes(Number(profile.chunkSize)) ? Number(profile.chunkSize) : 20;
    const baudRate = [9600, 19200, 38400, 57600, 115200].includes(Number(profile.baudRate)) ? Number(profile.baudRate) : 9600;
    const uuid = value => /^(?:[0-9a-f]{4}|[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(String(value || '')) ? String(value).toLowerCase() : '';
    return {
      id: String(printer.id || `printer-${index + 1}`).slice(0, 120),
      type,
      name: String(printer.name || `Impresora ${index + 1}`).trim().slice(0, 80) || `Impresora ${index + 1}`,
      deviceId: String(printer.deviceId || '').slice(0, 240),
      enabled: printer.enabled !== false,
      profile: {
        service: uuid(profile.service),
        characteristic: uuid(profile.characteristic),
        chunkSize,
        baudRate
      }
    };
  });
}

function normalizeAssistantGrants(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 10).flatMap(grant => {
    if (!grant || typeof grant !== 'object') return [];
    const tokenHash = String(grant.tokenHash || '').toLowerCase();
    const expiresAt = Number(grant.expiresAt);
    if (!/^[a-f0-9]{64}$/.test(tokenHash) || !Number.isFinite(expiresAt)) return [];
    return [{
      id: String(grant.id || '').slice(0, 120),
      tokenHash,
      createdAt: normalizeTimestamp(grant.createdAt, new Date().toISOString()),
      expiresAt
    }];
  });
}

function normalizeProject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('El proyecto no tiene un formato válido.');
  const name = String(input.name ?? '').trim().slice(0, 70);
  const source = input.source && typeof input.source === 'object' ? input.source : {};
  const type = ALLOWED_TRIGGERS.has(source.type) ? source.type : 'manual';
  const url = String(source.url ?? '').trim();
  const eventName = String(source.eventName ?? '').trim();
  const intervalMs = Math.min(3_600_000, Math.max(5_000, Number(source.intervalMs) || 15_000));
  const allowedOrigins = normalizeAllowedOrigins(input.integration?.allowedOrigins);
  const assistantGrants = normalizeAssistantGrants(input.integration?.assistantGrants);
  if (!name) throw new Error('El proyecto necesita un nombre.');
  if (type !== 'manual' && !url) throw new Error('Agrega la URL de la fuente.');
  if (type === 'sse' && eventName && !/^[A-Za-z0-9_.-]{1,80}$/.test(eventName)) throw new Error('El nombre del evento SSE solo puede incluir letras, números, punto, guion y guion bajo.');
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('La URL de la fuente no es válida.'); }
    const protocols = type === 'websocket' ? ['ws:', 'wss:'] : ['http:', 'https:'];
    if (!protocols.includes(parsed.protocol)) throw new Error(`Este origen requiere una URL ${type === 'websocket' ? 'ws:// o wss://' : 'http:// o https://'}.`);
  }
  return {
    id: (() => {
      const value = String(input.id ?? '').trim();
      return value && value.length <= 120 ? value : makeId();
    })(),
    name,
    source: { type, url, eventName: type === 'sse' ? eventName : '', intervalMs, emitInitial: type === 'rest' && Boolean(source.emitInitial) },
    integration: { allowedOrigins, assistantGrants },
    printers: normalizePrinters(input.printers),
    paperWidth: input.paperWidth === 80 ? 80 : 58,
    template: String(input.template ?? '{{titulo}}\n{{numero}}\n{{fecha}}').slice(0, 6000),
    mapping: normalizeMapping(input.mapping),
    createdAt: normalizeTimestamp(input.createdAt, new Date().toISOString()),
    updatedAt: normalizeTimestamp(input.updatedAt, new Date().toISOString())
  };
}

function encodeBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class ProjectManager {
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.projects = this.read();
  }

  read() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || '[]';
      const value = JSON.parse(raw);
      if (!Array.isArray(value)) return [];
      const ids = new Set();
      const projects = [];
      for (const item of value) {
        try {
          const project = normalizeProject(item);
          if (ids.has(project.id)) project.id = makeId();
          ids.add(project.id);
          projects.push(project);
        } catch { /* Omite proyectos que no pueden repararse con seguridad. */ }
      }
      const serialized = JSON.stringify(projects);
      if (serialized !== raw) {
        try { localStorage.setItem(STORAGE_KEY, serialized); } catch { /* Sigue con la copia saneada en memoria. */ }
      }
      return projects;
    } catch {
      return [];
    }
  }

  save(nextProjects = this.projects) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextProjects));
    } catch (error) {
      const message = error?.name === 'QuotaExceededError'
        ? 'No hay espacio disponible para guardar este proyecto en el navegador.'
        : `No se pudo guardar en este navegador: ${error.message}`;
      throw new Error(message);
    }
    this.projects = nextProjects;
    this.onChange(this.list());
  }

  list() { return [...this.projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)); }
  get(id) { return this.projects.find(project => project.id === id) ?? null; }

  upsert(input) {
    const existing = this.projects.find(item => item.id === String(input?.id || ''));
    const now = new Date().toISOString();
    const project = normalizeProject({
      ...input,
      createdAt: input?.createdAt || existing?.createdAt || now,
      updatedAt: now
    });
    const nextProjects = [...this.projects];
    const index = nextProjects.findIndex(item => item.id === project.id);
    if (index >= 0) nextProjects[index] = project;
    else nextProjects.push(project);
    this.save(nextProjects);
    return project;
  }

  remove(id) {
    const nextProjects = this.projects.filter(project => project.id !== id);
    this.save(nextProjects);
  }

  makeShareUrl(id) {
    const project = this.get(id);
    if (!project) throw new Error('No se encontró ese proyecto.');
    if (project.source.url) {
      const parsed = new URL(project.source.url);
      const fragment = parsed.hash.replace(/^#/, '').replace(/^\//, '');
      const hashParams = new URLSearchParams(fragment);
      for (const key of [...parsed.searchParams.keys(), ...hashParams.keys()]) {
        if (SENSITIVE_QUERY.test(key)) throw new Error('La URL contiene un parámetro que parece secreto. Elimínalo antes de compartir.');
      }
      if (parsed.username || parsed.password) throw new Error('La URL incluye credenciales. Elimínalas antes de compartir.');
    }
    const encoded = encodeBase64Url(JSON.stringify({ version: 1, project: { name: project.name, source: project.source, template: project.template, mapping: project.mapping } }));
    if (encoded.length > 30_000) throw new Error('El proyecto supera el tamaño permitido para compartirlo. Reduce el código o la configuración.');
    return `${location.origin}${location.pathname}?import=${encoded}`;
  }

  makeProjectBundle(id) {
    const project = this.get(id);
    if (!project) throw new Error('No se encontró ese proyecto.');
    const copy = JSON.parse(JSON.stringify(project));
    if (copy.source?.url) copy.source.url = sanitizedSourceUrl(copy.source.url);
    return { version: 1, project: copy };
  }

  importProjectBundle(bundle, expectedId) {
    if (!bundle || bundle.version !== 1 || !bundle.project || typeof bundle.project !== 'object') {
      throw new Error('El archivo de proyecto no tiene un formato compatible.');
    }
    if (String(bundle.project.id || '') !== String(expectedId || '')) {
      throw new Error('El archivo no corresponde al proyecto seleccionado.');
    }
    const candidate = JSON.parse(JSON.stringify(bundle.project));
    const current = this.get(expectedId);
    if (current?.source?.url && candidate.source?.url) {
      candidate.source.url = restoreLocalUrlSecrets(candidate.source.url, current.source.url);
    }
    return this.upsert(candidate);
  }

  async importFromLocation() {
    const params = new URLSearchParams(location.search);
    const encoded = params.get('import');
    if (!encoded) return null;
    if (encoded.length > 30_000) throw new Error('El enlace de importación supera el tamaño permitido.');
    const decoded = JSON.parse(decodeBase64Url(encoded));
    const candidate = decoded?.version === 1 ? decoded.project : decoded;
    const project = this.upsert({ ...candidate, id: makeId() });
    params.delete('import');
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
    return project;
  }
}
