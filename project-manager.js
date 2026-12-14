import { normalizeMapping } from './data-mapper.js';

const STORAGE_KEY = 'printlink.projects.v1';
const ALLOWED_TRIGGERS = new Set(['rest', 'sse', 'websocket', 'manual']);
const SENSITIVE_QUERY = /^(token|access_token|api[_-]?key|key|secret|password|auth|authorization)$/i;

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeProject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('El proyecto no tiene un formato válido.');
  const name = String(input.name ?? '').trim().slice(0, 70);
  const source = input.source && typeof input.source === 'object' ? input.source : {};
  const type = ALLOWED_TRIGGERS.has(source.type) ? source.type : 'manual';
  const url = String(source.url ?? '').trim();
  const intervalMs = Math.min(3_600_000, Math.max(5_000, Number(source.intervalMs) || 15_000));
  if (!name) throw new Error('El proyecto necesita un nombre.');
  if (type !== 'manual' && !url) throw new Error('Agrega la URL de la fuente.');
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('La URL de la fuente no es válida.'); }
    const protocols = type === 'websocket' ? ['ws:', 'wss:'] : ['http:', 'https:'];
    if (!protocols.includes(parsed.protocol)) throw new Error(`Este disparador requiere una URL ${type === 'websocket' ? 'ws:// o wss://' : 'http:// o https://'}.`);
  }
  return {
    id: String(input.id || makeId()),
    name,
    source: { type, url, intervalMs },
    template: String(input.template ?? '{{titulo}}\n{{numero}}\n{{fecha}}').slice(0, 6000),
    mapping: normalizeMapping(input.mapping),
    createdAt: input.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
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
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(value) ? value.flatMap(item => {
        try { return [normalizeProject(item)]; } catch { return []; }
      }) : [];
    } catch {
      return [];
    }
  }

  save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.projects));
    this.onChange(this.list());
  }

  list() { return [...this.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  get(id) { return this.projects.find(project => project.id === id) ?? null; }

  upsert(input) {
    const project = normalizeProject(input);
    const index = this.projects.findIndex(item => item.id === project.id);
    if (index >= 0) this.projects[index] = project;
    else this.projects.push(project);
    this.save();
    return project;
  }

  remove(id) {
    this.projects = this.projects.filter(project => project.id !== id);
    this.save();
  }

  makeShareUrl(id) {
    const project = this.get(id);
    if (!project) throw new Error('No se encontró ese proyecto.');
    if (project.source.url) {
      const parsed = new URL(project.source.url);
      for (const key of parsed.searchParams.keys()) {
        if (SENSITIVE_QUERY.test(key)) throw new Error('La URL contiene un parámetro que parece secreto. Elimínalo antes de compartir.');
      }
      if (parsed.username || parsed.password) throw new Error('La URL incluye credenciales. Elimínalas antes de compartir.');
    }
    const encoded = encodeBase64Url(JSON.stringify({ version: 1, project: { name: project.name, source: project.source, template: project.template, mapping: project.mapping } }));
    if (encoded.length > 30_000) throw new Error('El proyecto supera el tamaño permitido para compartirlo. Reduce el código o la configuración.');
    return `${location.origin}${location.pathname}?import=${encoded}`;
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
